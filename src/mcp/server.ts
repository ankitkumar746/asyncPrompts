/**
 * The MCP server pieces the thin server (relay.ts) is built from: the server
 * with this app's name, instructions and channel capability, the client's
 * roots, and the channel push. See docs/ARCHITECTURE.md §5.
 */

import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { DeliveryMode } from '../core/types.js';
import { buildInstructions } from './instructions.js';

export const SERVER_NAME = 'asyncPrompts';
export const CHANNEL_METHOD = 'notifications/claude/channel';

/**
 * The MCP server with this app's name and instructions for `mode`. It
 * declares the channel only when answers will be pushed over it (not `poll`).
 */
export function newMcpServer(version: string, mode: DeliveryMode): McpServer {
  return new McpServer(
    { name: SERVER_NAME, version },
    {
      capabilities: {
        ...(mode !== 'poll' ? { experimental: { 'claude/channel': {} } } : {}),
        tools: {},
      },
      instructions: buildInstructions(mode),
    },
  );
}

/** The project folders: the client's MCP roots when it offers them, else cwd. */
export async function clientRoots(mcp: McpServer): Promise<string[]> {
  if (mcp.server.getClientCapabilities()?.roots) {
    try {
      const { roots } = await mcp.server.listRoots();
      const dirs = roots
        .filter((r) => r.uri.startsWith('file://'))
        .map((r) => fileURLToPath(r.uri));
      if (dirs.length) return dirs;
    } catch {
      // fall back to cwd
    }
  }
  return [process.cwd()];
}

/** Write one human message to Claude as a channel notification; resolves once written. */
export async function pushToChannel(
  mcp: McpServer,
  content: string,
  meta: Record<string, string>,
): Promise<void> {
  await mcp.server.notification({
    method: CHANNEL_METHOD,
    params: { content, meta },
  } as unknown as Parameters<typeof mcp.server.notification>[0]);
}
