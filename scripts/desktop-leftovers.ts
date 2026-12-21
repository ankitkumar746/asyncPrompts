/**
 * What an interrupted `npm run desktop:check` left in the temporary folder:
 * `ap-check-<pid of the check>-…`, and perhaps the hub it had started there.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isAlive } from '../src/hub/lock.js';

const HUB_WAIT_MS = 10_000;
/** Longer than a whole check takes. */
export const OTHERS_WAIT_MS = 8 * 60_000;

export const checkFolderPrefix = `ap-check-${process.pid}-`;

/** The pid in the folder's own hub.json, if that process still runs. */
function livePid(home: string): number | undefined {
  const read = (name: string, pid: (text: string) => unknown) => {
    try {
      const found = pid(readFileSync(join(home, name), 'utf8'));
      return Number.isInteger(found) && Number(found) > 0 ? Number(found) : undefined;
    } catch {
      return undefined;
    }
  };
  // A hub takes hub.lock first, and writes hub.json only once it answers; a
  // hub.json may also be left by one that ended before.
  return [
    read('hub.json', (text) => JSON.parse(text).pid),
    read('hub.lock', (text) => Number(text.trim())),
  ].find((pid) => pid !== undefined && isAlive(pid));
}

/** Is this process a hub, started in this folder? Its pid may be another program's by now. */
function isHubOf(home: string, pid: number): boolean {
  try {
    const print = (file: string, args: string[]) => execFileSync(file, args, { encoding: 'utf8' });
    const command = print('ps', ['-o', 'command=', '-p', `${pid}`]);
    const folder = print('lsof', ['-a', '-p', `${pid}`, '-d', 'cwd', '-Fn']);
    return /[\\/]hub[\\/]main\.[jt]s\b/.test(command) && folder.split('\n').includes(`n${home}`);
  } catch {
    return false;
  }
}

/** Does the check that made this folder still run? Its pid may be another program's by now. */
function isRunning({ owner, madeAt }: CheckFolder): boolean {
  if (!isAlive(owner)) return false;
  try {
    const began = execFileSync('ps', ['-o', 'lstart=', '-p', `${owner}`], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    });
    // In whole seconds. When in doubt it still runs.
    return !(Date.parse(began) > madeAt + 1000);
  } catch {
    return isAlive(owner);
  }
}

interface CheckFolder {
  dir: string;
  /** The process that made it. */
  owner: number;
  madeAt: number;
}

/** The folders of all checks, also of those that still run. */
function checkFolders(tmp: string): CheckFolder[] {
  return readdirSync(tmp).flatMap((name) => {
    const owner = /^ap-check-(\d+)-/.exec(name)?.[1];
    if (!owner) return [];
    const dir = join(tmp, name);
    const info = lstatSync(dir, { throwIfNoEntry: false }); // It may be gone by now.
    if (!info?.isDirectory() || info.uid !== process.getuid?.()) return [];
    return [{ dir, owner: Number(owner), madeAt: info.birthtimeMs }];
  });
}

/**
 * Waits while a check that began before this one runs. Both apps have the same
 * id, so macOS would take one for the other. `mine` is this check's own folder:
 * it must be there by now, so that of two checks only the later one waits.
 */
export async function waitForOthers(
  mine: string,
  say: (line: string) => void,
  limit = OTHERS_WAIT_MS,
  pause = 2000,
): Promise<void> {
  const tmp = dirname(mine);
  const { birthtimeMs } = lstatSync(mine);
  const isBefore = ({ dir, madeAt }: CheckFolder) =>
    madeAt < birthtimeMs || (madeAt === birthtimeMs && dir < mine);
  const deadline = Date.now() + limit;
  for (let hasSaid = false; ; hasSaid = true) {
    const other = checkFolders(tmp).find((folder) => isBefore(folder) && isRunning(folder));
    if (!other) return;
    const which = `process ${other.owner}, ${other.dir}`;
    if (Date.now() > deadline) {
      throw new Error(`Another desktop:check still runs (${which}). Try again when it has ended.`);
    }
    if (!hasSaid) {
      const minutes = Math.ceil(limit / 60_000);
      say(
        `Waiting for another desktop:check to end (${which}), up to ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      );
    }
    await wait(pause);
  }
}

/**
 * Removes them, first calling `forgetApp` for the app in each. `tmp` is spelled
 * as macOS does. `mine` is the folder of the check that asks.
 */
export async function removeLeftovers(
  tmp: string,
  say: (line: string) => void,
  forgetApp: (dir: string) => Promise<void>,
  mine?: string,
): Promise<void> {
  for (const folder of checkFolders(tmp)) {
    const { dir } = folder;
    if (dir === mine || !existsSync(dir)) continue;
    if (isRunning(folder)) {
      say(`Left alone, its check still runs: ${dir}`);
      continue;
    }
    const home = join(dir, 'home');
    const hub = livePid(home);
    if (hub && !isHubOf(home, hub)) {
      say(`Left alone, as process ${hub} in its hub.json is not its hub: ${dir}`);
      continue;
    }
    if (hub) {
      process.kill(hub, 'SIGTERM');
      process.kill(hub, 'SIGCONT'); // a check may have halted it
    }
    const deadline = Date.now() + HUB_WAIT_MS;
    while (hub && isAlive(hub) && Date.now() < deadline) await wait(100);
    if (hub && isAlive(hub)) {
      say(`Left alone, as its hub (process ${hub}) does not stop: ${dir}`);
      continue;
    }
    try {
      await forgetApp(dir);
    } catch (error) {
      say(`Left alone, as its app was not removed (${(error as Error).message}): ${dir}`);
      continue;
    }
    rmSync(dir, { recursive: true, force: true });
    say(`Removed what an interrupted check left: ${dir}`);
  }
}
