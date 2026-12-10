import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type CallToolResult, ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryMode } from '../core/types.js';
import { HubClient } from '../hub/client.js';
import { type Hello, Hub, UNREADABLE_MESSAGE } from '../hub/hub.js';
import { projectKey } from '../hub/persist.js';
import { PROTOCOL_VERSION } from '../hub/protocol.js';
import { serveHub } from '../hub/socket-server.js';
import { log } from '../log.js';
import { createRelayServer, HUB_LOST_MESSAGE, UPGRADED_MESSAGE } from './relay.js';
import { CHANNEL_METHOD } from './server.js';
import { TOOL_DEFS } from './tools.js';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await tick(10);
  }
}

let home: string;
let folder: string;
let sock: string;
/** The hub "process": started on demand by connect(), as ensureHub would. */
let hub: Hub | undefined;
let hubReady: Promise<void> | undefined;
let stopSocket: (() => Promise<void>) | undefined;
let hubStarts = 0;
const cleanup: (() => Promise<void> | void)[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ap-relay-home-'));
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'ap-relay-proj-')));
  sock = join(home, 'hub.sock');
  hubStarts = 0;
  onRetire = undefined;
  hubProtocol = PROTOCOL_VERSION;
  hubBuild = BUILD;
  closing = undefined;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) await fn();
  await closing;
  await killHub();
});

/** Set by a test: what the hub does when it retires (main.ts shuts down). */
let onRetire: (() => void) | undefined;
/** The protocol the next hub started speaks (a test stands in a newer build). */
let hubProtocol = PROTOCOL_VERSION;
/** A build stamp (dist/build.json): later builds have higher ones. */
const BUILD = 1_700_000_000_000;
/** The build the next hub started is (a test stands in an older one). */
let hubBuild = BUILD;
/** A shutdown started by shutDownNow, still saving. */
let closing: Promise<void> | undefined;

async function startHub(): Promise<void> {
  hubStarts++;
  hub = new Hub({ home, port: 0, webRoot: undefined, onRetire: () => onRetire?.() });
  await hub.start();
  stopSocket = await serveHub(hub, sock, { protocol: hubProtocol, build: hubBuild });
}

/**
 * As main.ts shuts down: every connection is closed at once (synchronously),
 * then the hub saves. The next connect() starts a new hub.
 */
function shutDownNow(): void {
  const [stop, old] = [stopSocket, hub];
  stopSocket = undefined;
  hub = undefined;
  hubReady = undefined;
  const closed = stop?.();
  closing = (async () => {
    await closed;
    await old?.close();
  })();
}

/** Like the hub process dying: drop every connection, save, stop. */
async function killHub(): Promise<void> {
  await hubReady?.catch(() => {});
  hubReady = undefined;
  await stopSocket?.();
  stopSocket = undefined;
  await hub?.close();
  hub = undefined;
}

/** What index.ts does: ensureHub (here: start one in-process if none runs), then connect. */
async function connect(): Promise<HubClient> {
  hubReady ??= startHub();
  await hubReady;
  const c = new HubClient();
  await c.connect(sock);
  return c;
}

/** One session id per thin server, the same in every hello (as index.ts does). */
const helloFor = (over: Partial<Hello> = {}) => {
  const sessionId = randomUUID();
  return () => ({
    protocol: PROTOCOL_VERSION,
    sessionId,
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    delivery: 'auto' as DeliveryMode,
    sessionName: 'demo',
    allowOpen: false,
    ...over,
  });
};

interface SetupOptions {
  oldHubWaitMs?: number;
  delivery?: DeliveryMode;
  hello?: Partial<Hello>;
  connect?: () => Promise<HubClient>;
  helloTimeoutMs?: number;
  /** The MCP client offers these roots (else none, and the relay uses cwd). */
  roots?: string[];
}

async function setup(options: SetupOptions = {}) {
  const delivery = options.delivery ?? 'auto';
  let connects = 0;
  const server: McpServer = createRelayServer({
    version: '0.0.0-test',
    delivery,
    connect: () => {
      connects++;
      return (options.connect ?? connect)();
    },
    hello: helloFor({ delivery, ...options.hello }),
    home,
    ...(options.oldHubWaitMs !== undefined ? { oldHubWaitMs: options.oldHubWaitMs } : {}),
    ...(options.helloTimeoutMs !== undefined ? { helloTimeoutMs: options.helloTimeoutMs } : {}),
  });
  const roots = options.roots;
  const client = new Client(
    { name: 'test-client', version: '0.0.0' },
    roots ? { capabilities: { roots: { listChanged: true } } } : {},
  );
  let currentRoots = roots ?? [];
  if (roots) {
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: currentRoots.map((dir) => ({ uri: pathToFileURL(dir).href })),
    }));
  }
  const notifications: { method: string; params?: Record<string, unknown> | undefined }[] = [];
  client.fallbackNotificationHandler = async (n) => {
    notifications.push(n);
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanup.push(async () => {
    await client.close();
    await server.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const first = result.content[0];
    return { text: first?.type === 'text' ? first.text : '', isError: result.isError ?? false };
  };
  return {
    client,
    server,
    call,
    notifications,
    connects: () => connects,
    setRoots: async (dirs: string[]) => {
      currentRoots = dirs;
      await client.sendRootsListChanged();
    },
  };
}

const card = (id: string) => ({
  items: [
    {
      id,
      kind: 'question',
      title: `Question ${id}?`,
      background: 'Context for a cold reader.',
      priority: 'P2',
      priority_reason: 'Test card.',
    },
  ],
});

describe('relay server', () => {
  it('tools listed match TOOL_DEFS', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_DEFS).sort());
  });

  it('declares the channel unless delivery is poll', async () => {
    const auto = await setup({ delivery: 'auto' });
    expect(auto.client.getServerCapabilities()?.experimental).toHaveProperty('claude/channel');
    const poll = await setup({ delivery: 'poll' });
    expect(poll.client.getServerCapabilities()?.experimental?.['claude/channel']).toBeUndefined();
  });

  it('ask via relay posts to the hub', async () => {
    const { call } = await setup({ roots: [folder] });
    const result = await call('ask', card('db'));
    expect(result.isError).toBe(false);
    // The project is the client's root, and the card is in the hub's store.
    expect(hub?.project(projectKey(folder))?.store.get('db')?.title).toBe('Question db?');
  });

  it('attaches at startup, before any tool call', async () => {
    const { connects } = await setup({ roots: [folder] });
    await until(() => hub?.project(projectKey(folder))?.sessions.size === 1);
    expect(connects()).toBe(1);
  });

  it("roots: the client's roots go with each call, refreshed on roots/list_changed", async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'ap-relay-other-')));
    const calls = vi.spyOn(HubClient.prototype, 'call');
    const { call, setRoots } = await setup({ roots: [folder] });
    await call('list_items');
    expect(calls.mock.calls.at(-1)?.[2]).toEqual([folder]);
    await setRoots([other, folder]);
    await tick(50);
    await call('list_items');
    expect(calls.mock.calls.at(-1)?.[2]).toEqual([other, folder]);
  });

  it('roots: cwd when the client has none', async () => {
    const calls = vi.spyOn(HubClient.prototype, 'call');
    const { call } = await setup();
    await call('list_items');
    expect(calls.mock.calls.at(-1)?.[2]).toEqual([process.cwd()]);
  });

  it('a push becomes a channel notification and is confirmed delivered', async () => {
    const { call, notifications } = await setup({ roots: [folder] });
    await call('ask', card('db'));
    const store = hub?.project(projectKey(folder))?.store;
    store?.humanReply('db', { text: 'Postgres' });
    await until(() => notifications.some((n) => n.method === CHANNEL_METHOD));
    const pushed = notifications.find((n) => n.method === CHANNEL_METHOD);
    expect(pushed?.params).toMatchObject({ meta: { item_id: 'db' } });
    expect(String(pushed?.params?.content)).toContain('Postgres');
    await until(() => store?.get('db')?.thread.at(-1)?.delivery === 'pushed');
  });

  it('a push after the MCP transport closed is answered not delivered', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { call, client } = await setup({ roots: [folder] });
    await call('ask', card('db'));
    await client.close();
    const store = hub?.project(projectKey(folder))?.store;
    store?.humanReply('db', { text: 'Postgres' });
    await until(() => warn.mock.calls.some((c) => c[0] === 'channel push failed:'));
    expect(store?.get('db')?.thread.at(-1)?.delivery).toBe('pending');
  });

  it('hub killed mid-call: clear error; next call respawns and works', async () => {
    const { call } = await setup({ roots: [folder], delivery: 'poll' });
    await call('ask', card('db'));
    const key = projectKey(folder);
    const inbox = [...(hub?.project(key)?.sessions ?? [])][0]?.inbox;
    const waiting = call('get_updates', { wait_seconds: 300 });
    await until(() => inbox?.listening === true);
    await killHub();
    expect(await waiting).toEqual({ text: HUB_LOST_MESSAGE, isError: true });
    expect(HUB_LOST_MESSAGE).toBe('asyncPrompts lost its hub; call again.');
    // The next call starts a hub and attaches anew; the saved card is still listed.
    const listed = await call('list_items');
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain('db');
    expect(hubStarts).toBe(2);
    expect(hub?.project(key)?.sessions.size).toBe(1);
  });

  it('a hub newer than this server: upgrade message, final', async () => {
    const { call, connects } = await setup({ hello: { protocol: PROTOCOL_VERSION - 1 } });
    const first = await call('list_items');
    expect(first).toEqual({ text: UPGRADED_MESSAGE, isError: true });
    expect(UPGRADED_MESSAGE).toBe('asyncPrompts was upgraded: restart this Claude Code session.');
    // Every later call too, without trying the hub again.
    const n = connects();
    expect(await call('ask', card('db'))).toEqual({ text: UPGRADED_MESSAGE, isError: true });
    expect(connects()).toBe(n);
    expect(hub?.retiring).toBe(false); // an older client never retires the hub
  });

  it('a hub older than this server, still serving others: names its pid, and is tried again', async () => {
    // Another (old) session keeps the old hub up.
    await connect();
    const other = new HubClient();
    await other.connect(sock);
    await other.hello({ ...helloFor()(), roots: [folder] });
    cleanup.push(() => other.close());
    // Its pid is alive (this process): the relay waits for it, in vain.
    writeFileSync(join(home, 'hub.json'), JSON.stringify({ pid: process.pid }));
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    onRetire = shutDownNow;
    const { call, connects } = await setup({
      hello: { protocol: PROTOCOL_VERSION + 1 },
      oldHubWaitMs: 300,
    });
    const started = Date.now();
    const first = await call('list_items');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250); // it waited for the old hub
    expect(first.isError).toBe(true);
    expect(first.text).toBe(
      `asyncPrompts was upgraded, but its older hub (pid ${process.pid} in ${join(home, 'hub.json')}) is still serving other Claude Code sessions. Restart every Claude Code session using asyncPrompts (or kill ${process.pid}), then call again.`,
    );
    expect(hub?.retiring).toBe(true);
    // Not final: the next call tries the hub again.
    const n = connects();
    await call('list_items');
    expect(connects()).toBeGreaterThan(n);
  });

  it('a hub older than this server with no other session: it retires, and the call succeeds on a new hub', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    // The old hub (this protocol) is running; the relay is a newer build.
    await connect();
    writeFileSync(join(home, 'hub.json'), JSON.stringify({ pid: process.pid }));
    onRetire = () => {
      hubProtocol = PROTOCOL_VERSION + 1; // what ensureHub starts next is the new build
      shutDownNow(); // closes every connection at once, as main.ts does
    };
    const { call } = await setup({ roots: [folder], hello: { protocol: PROTOCOL_VERSION + 1 } });
    const result = await call('ask', card('db'));
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain('upgraded');
    expect(result.text).not.toContain('lost its hub');
    expect(hubStarts).toBe(2);
    expect(hub?.project(projectKey(folder))?.store.get('db')).toBeDefined();
    // The refusal reached the relay before the old hub closed the connection:
    // the startup attach never saw "lost".
    expect(warn).not.toHaveBeenCalledWith(
      'could not attach to the hub at startup:',
      expect.anything(),
    );
  });

  it('a hub from an older build hands over at once, even while other sessions use it', async () => {
    // An old session keeps the old hub busy: a build change still replaces it now.
    await connect();
    const other = new HubClient();
    await other.connect(sock);
    await other.hello({ ...helloFor()(), roots: [folder] });
    cleanup.push(() => other.close());
    writeFileSync(join(home, 'hub.json'), JSON.stringify({ pid: process.pid }));
    onRetire = () => {
      hubBuild = BUILD + 1; // what ensureHub starts next is the new build
      shutDownNow();
    };
    const { call } = await setup({ roots: [folder], hello: { build: BUILD + 1 } });
    const result = await call('ask', card('db'));
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain('upgraded');
    expect(hubStarts).toBe(2);
    expect(hub?.project(projectKey(folder))?.store.get('db')).toBeDefined();
  });

  it('a session from an older build (or one that names none) works with a newer hub', async () => {
    hubBuild = BUILD + 1;
    const older = await setup({ roots: [folder], hello: { build: BUILD } });
    expect((await older.call('ask', card('db'))).isError).toBe(false);
    const unnamed = await setup({ roots: [folder] });
    expect((await unnamed.call('list_items')).isError).toBe(false);
    expect(hub?.retiring).toBe(false);
    expect(hubStarts).toBe(1);
  });

  it('after the hub restarts, this session is the same: answers on its own cards are pushed, unmarked', async () => {
    const { call, notifications } = await setup({ roots: [folder] });
    await call('ask', card('db'));
    const key = projectKey(folder);
    const before = hub?.project(key)?.store.get('db')?.owner;
    await killHub();
    await tick(50); // the relay sees its connection close
    const listed = await call('list_items'); // reattaches to a new hub
    expect(listed.text).toContain('db');
    expect(listed.text).not.toContain('asked by');
    expect(listed.text).not.toContain('earlier session');
    expect(hubStarts).toBe(2);
    const store = hub?.project(key)?.store;
    expect(store?.get('db')?.owner).toBe(before);
    store?.humanReply('db', { text: 'Postgres' });
    await until(() => notifications.some((n) => n.method === CHANNEL_METHOD));
    const pushed = notifications.find((n) => n.method === CHANNEL_METHOD);
    expect(String(pushed?.params?.content)).toContain('Postgres');
    expect(String(pushed?.params?.content)).not.toContain('earlier session');
  });

  it('an unreadable project returns the unreadable message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = join(home, 'projects', projectKey(folder));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'state.json'), '{"schema": 99, "items": []}');
    const { call } = await setup({ roots: [folder] });
    expect(await call('list_items')).toEqual({ text: UNREADABLE_MESSAGE, isError: true });
  });

  it('a hub that accepts but never answers hello counts as lost', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const silent: Server = createServer((s: Socket) => {
      s.on('error', () => {});
      cleanup.push(() => void s.destroy());
    });
    const silentSock = join(home, 'silent.sock');
    await new Promise<void>((resolve) => silent.listen(silentSock, resolve));
    cleanup.push(() => new Promise<void>((resolve) => silent.close(() => resolve())));
    const { call } = await setup({
      helloTimeoutMs: 100,
      connect: async () => {
        const c = new HubClient();
        await c.connect(silentSock);
        return c;
      },
    });
    expect(await call('list_items')).toEqual({ text: HUB_LOST_MESSAGE, isError: true });
  });

  it('a hub that cannot be started is a tool error, not a crash', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { call } = await setup({
      connect: async () => {
        throw new Error('the asyncPrompts hub exited with code 1 (see hub.log)');
      },
    });
    const result = await call('list_items');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('exited with code 1');
  });
});
