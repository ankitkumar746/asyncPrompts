#!/usr/bin/env node
/**
 * Composition root of the thin MCP server: config → relay to the hub (found
 * or started on demand) → MCP over stdio. The cards live in the hub.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { HubClient } from './hub/client.js';
import { BUILD, PROTOCOL_VERSION } from './hub/protocol.js';
import { ensureHub } from './hub/spawn.js';
import { log } from './log.js';
import { createRelayServer } from './mcp/relay.js';

/** Works from both dist/server/index.js and src/index.ts (tsx). */
function readVersion(): string {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
      if (pkg.name === 'async-prompts') return String(pkg.version);
    } catch {
      // try the next candidate
    }
  }
  return '0.0.0';
}
const version = readVersion();

async function main(): Promise<void> {
  const config = loadConfig();
  // One id for this process's whole life: after a hub restart it reattaches as
  // the same session, so its cards are still its own.
  const sessionId = randomUUID();
  const mcp = createRelayServer({
    version,
    delivery: config.delivery,
    connect: async () => {
      const sock = await ensureHub(config.home);
      const client = new HubClient();
      await client.connect(sock);
      return client;
    },
    home: config.home,
    hello: () => ({
      protocol: PROTOCOL_VERSION,
      ...(BUILD !== undefined && { build: BUILD }),
      sessionId,
      pid: process.pid,
      // The Claude Code process: hooks report its pid, and the hub pairs them by it.
      parentPid: process.ppid,
      cwd: process.cwd(),
      delivery: config.delivery,
      sessionName: config.sessionName,
      allowOpen: config.openBrowser,
    }),
  });

  let shuttingDown = false;
  const shutdown = async (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`shutting down (${reason})`);
    // Exiting closes the hub socket: the hub detaches this session.
    await mcp.close().catch(() => {});
    process.exit(0);
  };

  mcp.server.onclose = () => void shutdown('client disconnected');
  process.stdin.on('end', () => void shutdown('stdin closed'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await mcp.connect(new StdioServerTransport());
  log.info(`ready (delivery=${config.delivery}, session="${config.sessionName}")`);
}

main().catch((error: unknown) => {
  log.error('fatal:', error);
  process.exit(1);
});
