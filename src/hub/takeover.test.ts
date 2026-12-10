// Over the real socket: a session's connection taken over by a newer one.
// Its own file because it mocks node:fs/promises to stall one realpath.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HubClient } from './client.js';
import { type Hello, Hub } from './hub.js';
import { projectKey } from './persist.js';
import { PROTOCOL_VERSION } from './protocol.js';
import { serveHub } from './socket-server.js';

// A one-shot hold on the next realpath call (as a slow/hung filesystem would).
const gate = vi.hoisted(() => ({
  armed: false,
  taken: false,
  release: () => {},
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const realpath = async (...args: Parameters<typeof actual.realpath>) => {
    const r = await actual.realpath(...args);
    if (gate.armed) {
      gate.armed = false;
      gate.taken = true;
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
    }
    return r;
  };
  return { ...actual, default: { ...actual, realpath }, realpath };
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await tick(10);
  }
}

let home: string;
let folder: string;
let sock: string;
let hub: Hub;
let stop: (() => Promise<void>) | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'ap-takeover-home-'));
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'ap-takeover-proj-')));
  sock = join(home, 'hub.sock');
  hub = new Hub({ home, port: 0, webRoot: undefined });
  await hub.start();
  stop = await serveHub(hub, sock);
});
afterEach(async () => {
  await stop?.();
  await hub.close();
});

const hello = (over: Partial<Hello> = {}): Hello => ({
  protocol: PROTOCOL_VERSION,
  sessionId: randomUUID(),
  pid: 1000,
  parentPid: 2000,
  cwd: folder,
  roots: [folder],
  delivery: 'auto',
  sessionName: 'demo',
  allowOpen: false,
  ...over,
});

it('a stale hello finishing after its reconnect is dropped; the live connection stays', async () => {
  const sessionId = randomUUID();
  // A: says hello; its attach stalls in realpath; the client gives up and closes.
  const a = createConnection(sock);
  await new Promise<void>((r) => a.once('connect', () => r()));
  a.on('error', () => {});
  gate.armed = true;
  a.write(`${JSON.stringify({ t: 'hello', id: 1, hello: hello({ sessionId }) })}\n`);
  await until(() => gate.taken);
  a.destroy();
  await tick(50); // the hub sees A close (mid-attach)

  // B: the reconnect, attaches fine.
  const b = new HubClient();
  let bClosed = false;
  b.onClose(() => {
    bClosed = true;
  });
  await b.connect(sock);
  expect((await b.hello(hello({ sessionId }))).sessionId).toBe(sessionId);
  const project = hub.project(projectKey(folder));
  const linkB = [...(project?.sessions ?? [])].find((l) => l.id === sessionId);
  expect(project?.isLive(sessionId)).toBe(true);

  // A's stalled attach finishes: it must change nothing.
  gate.release();
  await tick(100);
  expect(bClosed).toBe(false);
  expect(project?.isLive(sessionId)).toBe(true);
  expect(project?.sessions.size).toBe(1);
  expect([...(project?.sessions ?? [])].find((l) => l.id === sessionId)).toBe(linkB);
  // And B still works end to end.
  const listed = await b.call('list_items', {}, [folder], new AbortController().signal);
  expect(listed.isError).not.toBe(true);
  b.close();
});

it('a takeover while Claude is idle (hooked) still holds answers on a tool call', async () => {
  const sessionId = randomUUID();
  const a = new HubClient();
  await a.connect(sock);
  await a.hello(hello({ sessionId, parentPid: 4242 }));
  hub.activity({ claudePid: 4242 }, 'idle'); // hooks are installed; Claude is idle
  const project = hub.project(projectKey(folder));

  const b = new HubClient();
  await b.connect(sock);
  await b.hello(hello({ sessionId, parentPid: 4242 }));
  const after = [...(project?.sessions ?? [])].find((l) => l.id === sessionId);
  expect(after?.activity.hooked).toBe(true);
  after?.activity.busy('tool'); // Claude calls a tool mid-turn
  expect(after?.activity.canPush).toBe(false); // held, as before the takeover
  a.close();
  b.close();
});
