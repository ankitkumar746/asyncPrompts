/**
 * What an interrupted `npm run desktop:check` left in the temporary folder:
 * `ap-check-<pid of the check>-…`, and perhaps the hub it had started there.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isAlive } from '../src/hub/lock.js';

const HUB_WAIT_MS = 10_000;

export const checkFolderPrefix = `ap-check-${process.pid}-`;

/** The pid in the folder's own hub.json, if that process still runs. */
function livePid(home: string): number | undefined {
  try {
    const { pid } = JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 && isAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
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

/** Removes them, first calling `forgetApp` for the app in each. `tmp` is spelled as macOS does. */
export async function removeLeftovers(
  tmp: string,
  say: (line: string) => void,
  forgetApp: (dir: string) => Promise<void>,
): Promise<void> {
  for (const name of readdirSync(tmp)) {
    const owner = /^ap-check-(\d+)-/.exec(name)?.[1];
    if (!owner) continue;
    const dir = join(tmp, name);
    const info = lstatSync(dir, { throwIfNoEntry: false }); // It may be gone by now.
    if (!info?.isDirectory() || info.uid !== process.getuid?.()) continue;
    if (isAlive(Number(owner))) {
      say(`Left alone, its check still runs: ${dir}`);
      continue;
    }
    const home = join(dir, 'home');
    const hub = livePid(home);
    if (hub && !isHubOf(home, hub)) {
      say(`Left alone, as process ${hub} in its hub.json is not its hub: ${dir}`);
      continue;
    }
    if (hub) process.kill(hub, 'SIGTERM');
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
