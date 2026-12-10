/**
 * The thin MCP server: one per Claude Code session. It holds no cards. Every
 * tool call is relayed to the hub over its socket, and what the hub pushes
 * becomes a channel notification to Claude.
 *
 * The hub connection is opened when the client finishes initializing, and
 * again on the next call after it is lost: each opening is a new HubClient
 * and a new hello, carrying the same session id (one per thin server), so
 * after a hub restart this session's cards are its own again.
 *
 * Protocol mismatches: a hub newer than us means this server is out of date
 * (Claude Code must restart it), and that is final. A hub older than us is
 * told to retire, and goes once its other sessions have: we wait a moment for
 * it and attach once more (to a new hub), so an upgrade with no other session
 * running is seamless. If it stays, the call fails; the next one tries again.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type CallToolResult,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { DeliveryMode } from '../core/types.js';
import { type HubClient, HubError } from '../hub/client.js';
import { type Hello, UNREADABLE_MESSAGE } from '../hub/hub.js';
import { isAlive } from '../hub/lock.js';
import { answers } from '../hub/spawn.js';
import { log } from '../log.js';
import { clientRoots, newMcpServer, pushToChannel } from './server.js';
import { TOOL_DEFS, type ToolName } from './tools.js';

export const HUB_LOST_MESSAGE = 'asyncPrompts lost its hub; call again.';
export const UPGRADED_MESSAGE = 'asyncPrompts was upgraded: restart this Claude Code session.';

/** How long a hub that accepted the connection has to answer hello before it counts as lost. */
export const HELLO_TIMEOUT_MS = 10_000;

/** How long to wait for an older hub we asked to retire to go away. */
export const OLD_HUB_WAIT_MS = 3_000;

export interface RelayDeps {
  version: string;
  delivery: DeliveryMode;
  /** Find or start the hub and connect a new HubClient to it. Called once per (re)attach. */
  connect: () => Promise<HubClient>;
  /** This session's hello; the relay adds `roots` (the client's current roots). */
  hello: () => Omit<Hello, 'roots'>;
  /** The data dir: its `hub.json` (the hub's pid) and `hub.sock` tell when an older hub has gone. */
  home: string;
  helloTimeoutMs?: number;
  oldHubWaitMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The pid in `hub.json`, if it can be read. */
function hubPid(hubJson: string): number | undefined {
  try {
    const value = (JSON.parse(readFileSync(hubJson, 'utf8')) as { pid?: unknown } | null)?.pid;
    return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Wait (up to `waitMs`) for the hub serving `home` now to go away: its pid
 * exits, hub.json names another hub, or nothing answers on the socket.
 */
async function hubGone(home: string, waitMs: number): Promise<boolean> {
  const hubJson = join(home, 'hub.json');
  const sock = join(home, 'hub.sock');
  const old = hubPid(hubJson);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const pid = hubPid(hubJson);
    if (old !== undefined && (!isAlive(old) || pid !== old)) return true;
    if (!(await answers(sock).catch(() => true))) return true;
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
}

/**
 * This server is newer than the hub, which is still serving other sessions.
 * Names the hub's pid from `hubJson` when it can be read.
 */
export function olderHubMessage(hubJson: string): string {
  const pid = hubPid(hubJson);
  const which = pid ? `pid ${pid} in ${hubJson}` : `see ${hubJson}`;
  return `asyncPrompts was upgraded, but its older hub (${which}) is still serving other Claude Code sessions. Restart every Claude Code session using asyncPrompts${pid ? ` (or kill ${pid})` : ''}, then call again.`;
}

const failure = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

export function createRelayServer({
  version,
  delivery,
  connect,
  hello,
  home,
  helloTimeoutMs = HELLO_TIMEOUT_MS,
  oldHubWaitMs = OLD_HUB_WAIT_MS,
}: RelayDeps): McpServer {
  const mcp = newMcpServer(version, delivery);

  /** The client's roots, asked once and again after roots/list_changed. */
  let roots: Promise<string[]> | undefined;
  const currentRoots = () => {
    roots ??= clientRoots(mcp);
    return roots;
  };
  mcp.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    roots = undefined;
  });

  /** The attached hub connection (or the attach in progress); undefined once lost. */
  let session: Promise<HubClient> | undefined;
  /** The hub speaks another protocol: nothing works until Claude Code restarts this server. */
  let upgraded = false;

  const attach = (): Promise<HubClient> => {
    if (session) return session;
    const opening = open(() => {
      if (session === opening) session = undefined;
    });
    session = opening;
    opening.catch(() => {
      if (session === opening) session = undefined;
    });
    return opening;
  };

  /** Connect and say hello; `onLost` runs (and must not throw) when this connection closes. */
  const open = async (onLost: () => void): Promise<HubClient> => {
    const attachRoots = await currentRoots();
    const client = await connect();
    // Before hello: the hub may push as soon as the session attaches.
    client.onPush(deliver);
    client.onClose(onLost);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.hello({ ...hello(), roots: attachRoots }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new HubError('closed', `the hub did not answer hello in ${helloTimeoutMs} ms`),
              ),
            helloTimeoutMs,
          );
        }),
      ]);
    } catch (error) {
      client.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return client;
  };

  /** An older hub (protocol, or build of this protocol) refused us, and was told to go. */
  const olderHub = (error: unknown) => {
    if (!(error instanceof HubError) || error.code !== 'protocol') return false;
    const { protocol, build } = hello();
    if (error.hubProtocol !== undefined && error.hubProtocol < protocol) return true;
    return (
      error.hubProtocol === protocol &&
      error.hubBuild !== undefined &&
      build !== undefined &&
      error.hubBuild < build
    );
  };

  /**
   * attach(); if an older hub refused us, wait for it to go and attach once
   * more (ensureHub starts a new hub). Rejects with the refusal if it stays.
   */
  const attachUpgrading = async (): Promise<HubClient> => {
    try {
      return await attach();
    } catch (error) {
      if (!olderHub(error) || !(await hubGone(home, oldHubWaitMs))) throw error;
      return attach();
    }
  };

  /** A hub push → the channel notification. Resolving tells the hub it was delivered. */
  const deliver = async (content: string, meta: Record<string, string>): Promise<void> => {
    if (delivery === 'poll') throw new Error('this session polls; it takes no pushes');
    if (!mcp.isConnected()) throw new Error('Claude Code is not connected');
    await pushToChannel(mcp, content, meta);
  };

  /** A HubError as the tool result Claude sees; undefined for any other error. */
  const hubFailure = (error: unknown): CallToolResult | undefined => {
    if (!(error instanceof HubError)) return undefined;
    switch (error.code) {
      case 'protocol': {
        const lost = session;
        session = undefined;
        lost?.then((c) => c.close()).catch(() => {});
        // An older hub: it retires once its sessions leave, so not final.
        if (olderHub(error)) return failure(olderHubMessage(join(home, 'hub.json')));
        upgraded = true;
        return failure(UPGRADED_MESSAGE);
      }
      case 'unreadable':
        return failure(UNREADABLE_MESSAGE);
      case 'closed':
        return failure(HUB_LOST_MESSAGE);
      case 'internal':
        return failure(error.message);
    }
  };

  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const attachFailure = (error: unknown): CallToolResult => {
    const known = hubFailure(error);
    if (known) return known;
    return failure(`asyncPrompts could not reach its hub (${message(error)}); call again.`);
  };

  const relay = async (
    name: ToolName,
    args: unknown,
    signal: AbortSignal,
  ): Promise<CallToolResult> => {
    if (upgraded) return failure(UPGRADED_MESSAGE);
    let client: HubClient;
    try {
      client = await attachUpgrading();
    } catch (error) {
      return attachFailure(error);
    }
    try {
      return await client.call(name, args, await currentRoots(), signal);
    } catch (error) {
      return hubFailure(error) ?? failure(message(error));
    }
  };

  for (const name of Object.keys(TOOL_DEFS) as ToolName[]) {
    mcp.registerTool(name, TOOL_DEFS[name], ((args: unknown, extra: { signal: AbortSignal }) =>
      relay(name, args, extra.signal)) as never);
  }

  // Attach at startup (roots are known once the client has initialized), so the
  // session is in the hub before its first call. A failure here is retried by that call.
  mcp.server.oninitialized = () => {
    if (upgraded) return;
    attachUpgrading().catch((error: unknown) => {
      const first = attachFailure(error).content[0];
      log.warn('could not attach to the hub at startup:', first?.type === 'text' ? first.text : '');
    });
  };

  return mcp;
}
