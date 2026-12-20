/**
 * The built Mac app against a real hub, both in temporary folders:
 *
 *   npm run desktop:check
 *
 * It builds the app and shows its tab for a few seconds, so `npm test` skips it.
 */
import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HubClient } from '../src/hub/client.js';
import { DESK_VERSION } from '../src/hub/desk.js';
import { PROTOCOL_VERSION, writeLine } from '../src/hub/protocol.js';
import { ensureHub } from '../src/hub/spawn.js';
import { APP, build, entitlements, install, remove, runningCopies } from './desktop.js';
import { checkFolderPrefix, removeLeftovers } from './desktop-leftovers.js';

const ID = 'io.github.ankitkumar746.asyncprompts.check';
const SLOW = 300_000;
/** An empty folder macOS makes for every sandboxed app. */
const scripts = join(homedir(), 'Library', 'Application Scripts', ID);
const skipped =
  process.platform !== 'darwin'
    ? 'needs a Mac'
    : !process.env.DESKTOP_CHECK && 'builds the Mac app: npm run desktop:check';

let dir: string;
let home: string;
let app: string;
/** A saved card, where the hub keeps it. */
let saved: string;
let hub: ChildProcess;
const started: ChildProcess[] = [];
const sessions: HubClient[] = [];

async function startHub(): Promise<void> {
  await ensureHub(home, {
    timeoutMs: 30_000,
    onSpawn: (child) => {
      hub = child;
      started.push(child);
    },
  });
}

/** Ends a process of ours, and waits until it is gone. */
async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  await exited;
}

/** A Claude session in a project of its own, with the given cards. */
async function ask(name: string, cards: string[]): Promise<{ key: string; client: HubClient }> {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const client = new HubClient();
  sessions.push(client);
  await client.connect(join(home, 'hub.sock'));
  const { projectKey } = await client.hello({
    protocol: PROTOCOL_VERSION,
    sessionId: randomUUID(),
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    roots: [folder],
    delivery: 'poll',
    sessionName: name,
    allowOpen: false,
  });
  await post(client, folder, cards);
  return { key: projectKey, client };
}

async function post(client: HubClient, folder: string, cards: string[]): Promise<void> {
  const items = cards.map((id) => ({
    id,
    kind: 'question',
    title: `Question ${id}?`,
    background: 'A made-up card for a test.',
    priority: 'P3',
    priority_reason: 'Nothing waits for it.',
  }));
  const result = await client.call('ask', { items }, [folder], new AbortController().signal);
  expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
}

/** Answers a card as the app will, over the hub's socket. */
async function answer(project: string, item: string): Promise<void> {
  const socket: Socket = createConnection(join(home, 'hub.sock'));
  const lines = createInterface({ input: socket });
  const action = { do: 'reply', item, input: { clientId: randomUUID(), text: 'Yes.' } };
  writeLine(socket, { t: 'desk', id: 1, desk: DESK_VERSION });
  writeLine(socket, { t: 'do', id: 2, project, action });
  for await (const line of lines) {
    const message = JSON.parse(line);
    if (message.t !== 'reply' || message.id !== 2) continue;
    expect(message.ok, line).toBe(true);
    break;
  }
  socket.destroy();
}

const binaryOf = (bundle: string) => join(bundle, 'Contents', 'MacOS', 'asyncPrompts');

/** What the app's own test prints, and how it exits. */
function selfTest(
  bundle: string,
  yours = fileURLToPath(import.meta.url),
): Promise<{ line: string; code: unknown }> {
  const { port } = JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
  return new Promise((done) => {
    const args = ['--self-test', `${port}`, yours, saved];
    execFile(binaryOf(bundle), args, { timeout: 20_000 }, (error, stdout) =>
      done({ line: stdout.trim(), code: error ? error.code : 0 }),
    );
  });
}

/** Where the last test installs; macOS opens that copy, so it outlives an interrupted check. */
const installFolder = (dir: string) => join(dir, 'Installed');

/** Quits and removes the apps in a check's folder, and the storage macOS made when they ran. */
async function forgetApp(dir: string): Promise<void> {
  const installed = installFolder(dir);
  if (existsSync(installed)) {
    chmodSync(installed, 0o700); // The last test takes this away for a moment.
    await remove({ id: ID, folder: installed }, () => {});
  }
  await remove({ id: ID, folder: join(dir, 'app') }, () => {});
  if (existsSync(scripts)) rmdirSync(scripts);
}

beforeAll(async () => {
  if (skipped) return;
  vi.stubEnv('ASYNC_PROMPTS_PORT', '0'); // any free one
  const tmp = realpathSync(tmpdir());
  await removeLeftovers(tmp, console.warn, forgetApp);
  dir = mkdtempSync(join(tmp, checkFolderPrefix));
  home = join(dir, 'home');
  app = await build({ home, out: join(dir, 'app'), id: ID });
  await startHub();
  const { key } = await ask('shop', ['a', 'b']);
  saved = join(home, 'projects', key, 'state.json');
  await vi.waitFor(() => expect(existsSync(saved)).toBe(true), 10_000);
}, SLOW);

afterAll(async () => {
  if (skipped) return;
  for (const client of sessions) client.close();
  for (const child of started) await end(child);
  vi.unstubAllEnvs();
  // If that fails the folder stays, for the next check to try again.
  await forgetApp(dir).then(() => rmSync(dir, { recursive: true, force: true }), console.warn);
}, SLOW);

describe('the built Mac app', () => {
  beforeEach(({ skip }) => skip(Boolean(skipped), skipped || undefined));

  it('is signed with exactly the permissions written here', () => {
    const args = ['-d', '--entitlements', '-', '--xml', app];
    const json = (input: string) =>
      JSON.parse(
        execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input }).toString(),
      );
    const signed = execFileSync('codesign', args, { encoding: 'utf8', stdio: 'pipe' });
    expect(json(signed)).toEqual(json(entitlements(join(home, 'hub.sock'), home)));
  });

  it('reaches the hub, and macOS refuses it everything else', { timeout: SLOW }, async () => {
    expect(await selfTest(app)).toEqual({
      line: 'socket yes, network no, home file no, saved cards no',
      code: 0,
    });
  });

  it('can do all of it without the sandbox, so the test above can fail', {
    timeout: SLOW,
  }, async () => {
    const open = join(dir, 'open', APP);
    cpSync(app, open, { recursive: true });
    execFileSync('codesign', ['--force', '--sign', '-', open], { stdio: 'pipe' });
    expect(await selfTest(open)).toEqual({
      line: 'socket yes, network yes, home file yes, saved cards yes',
      code: 1,
    });
    // A named pipe without a writer holds up a plain open for good.
    const pipe = join(dir, 'pipe');
    execFileSync('mkfifo', [pipe]);
    expect((await selfTest(open, pipe)).line).toContain('home file yes');
  });

  it('shows the number of waiting cards, and fades while the hub is away', {
    timeout: SLOW,
  }, async () => {
    const tab = spawn(binaryOf(app), ['--print-state'], { stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(tab);
    const seen: string[] = [];
    createInterface({ input: tab.stdout }).on('line', (line) => seen.push(line));
    const shows = (line: string) =>
      vi.waitFor(() => expect(seen.at(-1)).toBe(line), { timeout: 30_000, interval: 50 });

    await shows('tab 2: 2 waiting for you');
    const { key } = await ask('blog', ['c']);
    await shows('tab 3: 3 waiting for you');
    await answer(key, 'c');
    await shows('tab 2: 2 waiting for you');
    await end(hub);
    await shows('tab faded: Starts with your next Claude Code session');
    await startHub();
    await shows('tab 2: 2 waiting for you');
    await end(tab);
    console.log(seen.join('\n'));
  });

  it("opens the old copy again when the new one can't be put in place", {
    timeout: SLOW,
  }, async () => {
    const folder = installFolder(dir);
    const place = { id: ID, folder, home };
    const installed = await install(place, () => {});
    const said: string[] = [];
    try {
      const again = install(place, (line) => {
        said.push(line);
        if (line.startsWith('Replacing')) chmodSync(folder, 0o500);
      });
      await expect(again).rejects.toThrow(/EACCES/);
      expect(said.join('\n')).toContain('the old one is open again');
      await vi.waitFor(async () =>
        expect((await runningCopies(ID)).map((copy) => realpathSync(copy.path))).toEqual([
          installed,
        ]),
      );
    } finally {
      chmodSync(folder, 0o700);
      await remove({ id: ID, folder }, () => {});
    }
  });
});
