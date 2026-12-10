/**
 * hub.lock: one hub per data dir. The file holds the owner's pid. A lock is
 * taken over when its pid is dead (a hub killed with -9), or when nobody
 * answers on the hub's socket and the lock is older than STALE_MS (its pid
 * was reused by another process, e.g. after a reboot).
 */
import {
  linkSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { answers } from './spawn.js';

/**
 * A live pid's lock this old, with no hub answering on the socket, is not a
 * hub's. A hub refreshes its lock as it starts to shut down, so a hub still
 * saving after closing its socket is never taken over.
 */
export const STALE_MS = 30_000;

export interface Lock {
  /** Mark the lock as in use now (see STALE_MS). */
  touch(): void;
  release(): void;
}

/**
 * Take `<home>/hub.lock` for this process, or resolve to null if a hub holds
 * it. A stale lock is removed and the take retried once.
 */
export async function acquireLock(home: string): Promise<Lock | null> {
  const path = join(home, 'hub.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    if (tryCreate(path)) {
      return { touch: () => touchLock(path), release: () => releaseLock(path) };
    }
    const holder = readPid(path);
    if (holder === 'gone') continue; // released between our create and read
    if (holder !== undefined && isAlive(holder) && !(await abandoned(path, home))) return null;
    if (!removeStale(path, holder)) return null;
  }
  return null;
}

/**
 * Create the lock with our pid in one step: write a private temp file, then
 * hard-link it into place (fails if the lock exists). A reader never sees a
 * half-written lock, which `open('wx')` then `write` would allow.
 */
function tryCreate(path: string): boolean {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${process.pid}\n`, { mode: 0o600 });
  try {
    linkSync(temp, path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    unlinkSync(temp);
  }
}

/** The holder's pid; undefined when the file isn't a pid; 'gone' when there is no file. */
function readPid(path: string): number | undefined | 'gone' {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'gone';
    throw err;
  }
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else. Count it as alive.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A live pid's lock that is old with no hub answering on the socket. Never
 * true for a serving hub: its socket answers, however old its lock.
 */
async function abandoned(path: string, home: string): Promise<boolean> {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return false; // gone: the next attempt takes it
  }
  if (Date.now() - mtimeMs < STALE_MS) return false;
  return !(await answers(join(home, 'hub.sock')).catch(() => false));
}

/**
 * Remove a stale lock without removing a fresh one another process just
 * took: move it aside (only one remover wins), then check it is the one we
 * judged stale. If it isn't, put it back and report the lock as held.
 */
function removeStale(path: string, stalePid: number | undefined): boolean {
  const aside = `${path}.${process.pid}.stale`;
  try {
    renameSync(path, aside);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true; // someone else removed it
    throw err;
  }
  const moved = readPid(aside);
  if (moved === stalePid) {
    unlinkSync(aside);
    return true;
  }
  try {
    linkSync(aside, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally {
    unlinkSync(aside);
  }
  return false;
}

function touchLock(path: string): void {
  if (readPid(path) !== process.pid) return;
  const now = new Date();
  utimesSync(path, now, now);
}

/** Remove the lock if it is still ours. */
function releaseLock(path: string): void {
  if (readPid(path) !== process.pid) return;
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
