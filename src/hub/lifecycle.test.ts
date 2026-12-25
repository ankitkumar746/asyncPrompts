/**
 * The hub as a real background process: spawned by ensureHub (through tsx,
 * so no build is needed), one per home, cleaned up after a crash.
 */
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../test/temp.js';
import { HubClient } from './client.js';
import { acquireLock, STALE_MS } from './lock.js';
import { PROTOCOL_VERSION } from './protocol.js';
import { answers, ensureHub, hubEnv } from './spawn.js';

// A hub started through tsx compiles on the fly: give it time on a busy machine.
const START_MS = 20_000;
const TEST_MS = 60_000;

let home: string;
let children: ChildProcess[];

beforeEach(() => {
  home = join(tempDir('ap-life-'), 'home');
  children = [];
  vi.stubEnv('ASYNC_PROMPTS_PORT', '0');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  // Always kill what we spawned, by its ChildProcess (never a pid read from disk).
  await Promise.all(children.map((child) => killAndWait(child, 'SIGKILL')));
  rmSync(join(home, '..'), { recursive: true, force: true });
});

const start = () =>
  ensureHub(home, { timeoutMs: START_MS, onSpawn: (child) => children.push(child) });

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

function killAndWait(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  if (!running(child)) return Promise.resolve();
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill(signal);
  return exited;
}

async function until(condition: () => boolean, ms = START_MS): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const readHubJson = () => JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
const mode = (path: string) => statSync(path).mode & 0o777;

/** Attach a session for `folder` (a fresh one by default); the caller closes it. */
async function session(sock: string, folder = newFolder()): Promise<HubClient> {
  const client = new HubClient();
  await client.connect(sock);
  const attached = await client.hello({
    protocol: PROTOCOL_VERSION,
    sessionId: randomUUID(),
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    roots: [folder],
    delivery: 'poll',
    sessionName: 'life',
    allowOpen: false,
  });
  expect(attached.sessionId).toBeTruthy();
  return client;
}

/** A project folder inside the test's temp dir (removed by afterEach). */
function newFolder(): string {
  return realpathSync(mkdtempSync(join(home, '..', 'proj-')));
}

async function attaches(sock: string): Promise<void> {
  (await session(sock)).close();
}

async function callText(client: HubClient, folder: string, name: 'ask' | 'list_items', args = {}) {
  const result = await client.call(name, args, [folder], new AbortController().signal);
  const first = result.content[0];
  const text = first?.type === 'text' ? first.text : '';
  expect(result.isError ?? false, text).toBe(false);
  return text;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

describe('hub lifecycle (real processes)', () => {
  it(
    'two concurrent ensureHub calls start exactly one hub',
    async () => {
      const [a, b] = await Promise.all([start(), start()]);
      expect(a).toBe(join(home, 'hub.sock'));
      expect(b).toBe(a);
      // Both found no socket, so both spawned: the lock is what kept it to one.
      expect(children).toHaveLength(2);
      // Each call that found no socket spawned a hub; every one but the winner exits by itself.
      await until(() => children.filter(running).length === 1);
      const winner = children.find(running)!;
      for (const loser of children.filter((c) => c !== winner)) expect(loser.exitCode).toBe(0);
      expect(readHubJson().pid).toBe(winner.pid);
      expect(readFileSync(join(home, 'hub.lock'), 'utf8').trim()).toBe(String(winner.pid));
      const log = readFileSync(join(home, 'hub.log'), 'utf8');
      expect(log.match(/hub \d+ serving/g)).toHaveLength(1);
      await attaches(a);
    },
    TEST_MS,
  );

  it(
    'after kill -9, a stale lock and socket are cleaned and a new hub starts',
    async () => {
      const sock = await start();
      const first = children[0]!;
      await until(() => existsSync(join(home, 'hub.json')));
      const folder = newFolder();
      const poster = await session(sock, folder);
      await callText(poster, folder, 'ask', {
        items: [
          {
            id: 'survives-kill',
            kind: 'question',
            title: 'Does this card survive kill -9?',
            background: 'Posted just before the hub is killed.',
            priority: 'P2',
            priority_reason: 'Test card.',
          },
        ],
      });
      // Saved (debounced) before the crash.
      await until(() =>
        (existsSync(join(home, 'projects')) ? readdirSync(join(home, 'projects')) : []).some(
          (key) => existsSync(join(home, 'projects', key, 'state.json')),
        ),
      );
      await killAndWait(first, 'SIGKILL');
      poster.close();
      // The crash left everything behind.
      expect(existsSync(join(home, 'hub.lock'))).toBe(true);
      expect(existsSync(sock)).toBe(true);
      expect(readHubJson().pid).toBe(first.pid);

      expect(await start()).toBe(sock);
      const second = children.at(-1)!;
      expect(second).not.toBe(first);
      await until(() => existsSync(join(home, 'hub.json')) && readHubJson().pid === second.pid);
      expect(readFileSync(join(home, 'hub.lock'), 'utf8').trim()).toBe(String(second.pid));
      const again = await session(sock, folder);
      expect(await callText(again, folder, 'list_items')).toContain('survives-kill');
      again.close();
    },
    TEST_MS,
  );

  it(
    'hub.json has the port and mode 0600',
    async () => {
      const port = await freePort();
      vi.stubEnv('ASYNC_PROMPTS_PORT', String(port));
      const sock = await start();
      await until(() => existsSync(join(home, 'hub.json')));
      const json = readHubJson();
      expect(json).toEqual({
        pid: children[0]!.pid,
        port,
        origin: `http://127.0.0.1:${port}`,
        protocol: PROTOCOL_VERSION,
        sock,
      });
      expect(mode(join(home, 'hub.json'))).toBe(0o600);
      expect(mode(join(home, 'hub.lock'))).toBe(0o600);
      expect(mode(sock)).toBe(0o600);
      expect(mode(home)).toBe(0o700);
      // The page answers there: 200 with a built UI, 503 ("not built") without.
      const res = await fetch(`${json.origin}/`);
      expect([200, 503]).toContain(res.status);
    },
    TEST_MS,
  );

  it(
    'SIGTERM flushes and removes hub.json, the socket and the lock',
    async () => {
      const sock = await start();
      const hub = children[0]!;
      await until(() => existsSync(join(home, 'hub.json')));
      const exited = new Promise<number | null>((resolve) => hub.once('exit', resolve));
      hub.kill('SIGTERM');
      expect(await exited).toBe(0);
      expect(existsSync(join(home, 'hub.json'))).toBe(false);
      expect(existsSync(sock)).toBe(false);
      expect(existsSync(join(home, 'hub.lock'))).toBe(false);
    },
    TEST_MS,
  );

  it(
    'ensureHub right after a SIGTERM starts a new hub',
    async () => {
      const sock = await start();
      const old = children[0]!;
      await until(() => existsSync(join(home, 'hub.json')));
      old.kill('SIGTERM');
      // The socket closes first; the old hub still holds the lock while it saves.
      await until(() => !existsSync(sock) || !running(old));
      expect(await start()).toBe(sock);
      await attaches(sock);
      expect(running(old)).toBe(false);
    },
    TEST_MS,
  );

  it(
    'a spawned hub that loses the lock to a hub going away is spawned again',
    async () => {
      // A live, fresh lock with no socket: a hub still saving after closing its socket.
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'hub.lock'), String(process.pid));
      // Released once the first hub has lost it, however long that hub took to start.
      const sock = await ensureHub(home, {
        timeoutMs: START_MS,
        onSpawn: (child) => {
          if (children.push(child) === 1) {
            child.once('exit', () => rmSync(join(home, 'hub.lock'), { force: true }));
          }
        },
      });
      await attaches(sock);
      expect(children.length).toBeGreaterThanOrEqual(2);
      expect(children[0]!.exitCode).toBe(0);
      // The socket answers a moment before the hub writes this file.
      await until(() => existsSync(join(home, 'hub.json')));
      expect(readHubJson().pid).toBe(children.at(-1)!.pid);
    },
    TEST_MS,
  );

  it(
    'a new hub removes temp files left by dead processes',
    async () => {
      mkdirSync(home, { recursive: true });
      const orphans = ['hub.lock.999999.tmp', 'hub.lock.999999.stale', 'hub.json.999999.tmp'];
      for (const name of orphans) writeFileSync(join(home, name), '999999');
      writeFileSync(join(home, 'hub.json'), JSON.stringify({ pid: 999999 }));
      await start();
      await until(() => existsSync(join(home, 'hub.json')) && readHubJson().pid !== 999999);
      for (const name of orphans) expect(existsSync(join(home, name))).toBe(false);
    },
    TEST_MS,
  );
});

describe('hubEnv', () => {
  it("keeps the hub's settings and drops preloads and per-session settings", () => {
    expect(
      hubEnv({
        PATH: '/bin',
        LC_ALL: 'C',
        ASYNC_PROMPTS_PORT: '4545',
        ASYNC_PROMPTS_SESSION_NAME: 'mine',
        NODE_OPTIONS: '--require evil.js',
        SECRET_TOKEN: 'x',
        DISPLAY: ':0',
        WAYLAND_DISPLAY: 'wayland-0',
        XDG_RUNTIME_DIR: '/run/user/1',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1/bus',
        BROWSER: 'firefox',
      }),
    ).toEqual({
      PATH: '/bin',
      LC_ALL: 'C',
      ASYNC_PROMPTS_PORT: '4545',
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_RUNTIME_DIR: '/run/user/1',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1/bus',
      BROWSER: 'firefox',
    });
  });
});

describe('acquireLock', () => {
  // A plain directory with no hub in it (removed by afterEach).
  const dir = () => join(home, '..');
  const lockPath = () => join(dir(), 'hub.lock');
  const age = (ms: number) => {
    const then = new Date(Date.now() - ms);
    utimesSync(lockPath(), then, then);
  };
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  it('takes a free lock (0600, our pid) and releases it', async () => {
    const lock = await acquireLock(dir());
    expect(lock).not.toBeNull();
    expect(readFileSync(lockPath(), 'utf8').trim()).toBe(String(process.pid));
    expect(mode(lockPath())).toBe(0o600);
    lock!.release();
    expect(existsSync(lockPath())).toBe(false);
  });

  it('refuses a fresh lock held by a live pid, socket or not', async () => {
    writeFileSync(lockPath(), String(process.ppid));
    expect(await acquireLock(dir())).toBeNull();
    expect(readFileSync(lockPath(), 'utf8')).toBe(String(process.ppid));
  });

  it('refuses an old lock held by a live pid whose hub answers on the socket', async () => {
    writeFileSync(lockPath(), String(process.ppid));
    age(STALE_MS * 10);
    server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server!.listen(join(dir(), 'hub.sock'), resolve));
    expect(await answers(join(dir(), 'hub.sock'))).toBe(true);
    expect(await acquireLock(dir())).toBeNull();
  });

  it('replaces an old lock with no hub answering, even if its pid is alive (reused)', async () => {
    writeFileSync(lockPath(), String(process.ppid));
    age(STALE_MS + 5_000);
    const lock = await acquireLock(dir());
    expect(lock).not.toBeNull();
    expect(readFileSync(lockPath(), 'utf8').trim()).toBe(String(process.pid));
    lock!.release();
  });

  it('touch makes an old lock fresh again', async () => {
    const lock = (await acquireLock(dir()))!;
    age(STALE_MS * 10);
    lock.touch();
    expect(Date.now() - statSync(lockPath()).mtimeMs).toBeLessThan(STALE_MS);
    lock.release();
  });

  it('replaces a lock whose pid is dead', async () => {
    writeFileSync(lockPath(), '999999');
    const lock = await acquireLock(dir());
    expect(lock).not.toBeNull();
    expect(readFileSync(lockPath(), 'utf8').trim()).toBe(String(process.pid));
    lock!.release();
  });
});
