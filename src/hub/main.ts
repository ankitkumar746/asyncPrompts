#!/usr/bin/env node
/**
 * The hub process (`dist/server/hub/main.js`), started detached by
 * ensureHub. Its stdout and stderr go to `<home>/hub.log`.
 *
 * One per data dir: it takes hub.lock first (or exits 0, another hub is
 * up), then serves the page and the socket and records itself in hub.json.
 * On SIGTERM, SIGINT, idle exit or retiring (a client speaking a newer
 * protocol asked it to go, and its last session left) it saves every project and removes
 * hub.json, hub.sock and the lock, in that order: the next hub can't start
 * before this one has saved.
 */
import { readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubHome, loadConfig } from '../config.js';
import { log } from '../log.js';
import { Hub } from './hub.js';
import { acquireLock, isAlive } from './lock.js';
import { PROTOCOL_VERSION } from './protocol.js';
import { serveHub } from './socket-server.js';
import { ensureHome } from './spawn.js';

const DEFAULT_PORT = 4545;
/** How long a shutdown may take before the process is ended anyway. */
const SHUTDOWN_MS = 10_000;
/** Temp files a crashed process can leave: `hub.lock.<pid>.tmp|stale`, `hub.json.<pid>.tmp`. */
const TEMP_FILE = /^hub\.(?:lock|json)\.(\d+)\.(?:tmp|stale)$/;

/** What hub.json says (0600): how to reach this hub. */
interface HubInfo {
  pid: number;
  port: number;
  origin: string;
  protocol: number;
  sock: string;
}

async function main(): Promise<void> {
  const home = hubHome();
  // Read first: a bad setting exits before the lock is touched.
  const config = loadConfig(process.env, home);
  // 0700 before anything is created in it: covers the socket's listen→chmod window.
  ensureHome(home);
  const lock = await acquireLock(home);
  if (!lock) {
    log.info(`hub ${process.pid}: another hub holds ${join(home, 'hub.lock')}; exiting`);
    return;
  }

  const sock = join(home, 'hub.sock');
  const infoPath = join(home, 'hub.json');
  // We hold the lock, so any hub.json is a dead hub's.
  rmSync(infoPath, { force: true });
  removeOrphanTemps(home);
  let closeSocket: (() => Promise<void>) | undefined;
  let wroteInfo = false;
  let shuttingDown = false;

  const shutdown = async (reason: string, code: number): Promise<void> => {
    if (shuttingDown) {
      // A second signal: stop waiting.
      log.warn(`hub ${process.pid}: ${reason} during shutdown; exiting now`);
      process.exit(code || 1);
    }
    shuttingDown = true;
    process.exitCode = code;
    setTimeout(() => {
      log.error(`hub ${process.pid}: shutdown took over ${SHUTDOWN_MS} ms; exiting`);
      process.exit(code || 1);
    }, SHUTDOWN_MS).unref();
    log.info(`hub ${process.pid} shutting down (${reason})`);
    try {
      // A fresh lock tells a starting hub we are saving, not abandoned (see STALE_MS).
      lock.touch();
      // Stop taking sessions, then save, then let the next hub in.
      await closeSocket?.().catch((err) => log.error('closing the socket failed:', err));
      await hub.close().catch((err) => log.error('closing the hub failed:', err));
      if (wroteInfo) rmSync(infoPath, { force: true });
      if (closeSocket) rmSync(sock, { force: true });
      lock.release();
    } catch (err) {
      log.error('cleanup after shutdown failed:', err);
    } finally {
      process.exit(code);
    }
  };

  const hub = new Hub({
    home,
    port: process.env.ASYNC_PROMPTS_PORT ? config.port : DEFAULT_PORT,
    webRoot: config.webRoot,
    onIdleExit: () => void shutdown('idle', 0),
    onRetire: () => void shutdown('retired for a newer asyncPrompts', 0),
  });

  process.on('uncaughtException', (err) => {
    // State may be inconsistent: save what we can and exit non-zero.
    log.error('uncaught exception; saving and exiting:', err);
    void shutdown('uncaught exception', 1);
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled rejection (still serving):', reason);
  });
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('SIGINT', () => void shutdown('SIGINT', 0));

  try {
    const { origin } = await hub.start();
    closeSocket = await serveHub(hub, sock);
    const info: HubInfo = {
      pid: process.pid,
      port: Number(new URL(origin).port),
      origin,
      protocol: PROTOCOL_VERSION,
      sock,
    };
    const temp = `${infoPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, infoPath);
    wroteInfo = true;
    log.info(`hub ${process.pid} serving at ${origin} on ${sock} (${new Date().toISOString()})`);
  } catch (error) {
    log.error('the hub could not start:', error);
    await shutdown('start failed', 1);
  }
}

/** Remove temp files whose writer is dead (a live one may be mid-write). */
function removeOrphanTemps(home: string): void {
  for (const name of readdirSync(home)) {
    const pid = Number(TEMP_FILE.exec(name)?.[1]);
    if (pid && pid !== process.pid && !isAlive(pid)) rmSync(join(home, name), { force: true });
  }
}

main().catch((error: unknown) => {
  log.error('fatal:', error);
  process.exit(1);
});
