import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureHub } from '../src/hub/spawn.js';
import { removeLeftovers, waitForOthers } from './desktop-leftovers.js';

/** No process has this pid: macOS stops at 99998. */
const NOBODY = 999_999;

let tmp: string;
let said: string[];
let started: ChildProcess[];
beforeEach(({ skip }) => {
  skip(process.platform !== 'darwin', 'needs a Mac, as the check it cleans up after');
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ap-left-')));
  said = [];
  started = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const child of started ?? []) child.kill('SIGKILL');
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const clean = (forgetApp = async (_dir: string) => {}) =>
  removeLeftovers(tmp, (line) => said.push(line), forgetApp);

/** The folder of a check run by `owner`, whose hub.json names `hub`. */
function left(owner: number, hub?: number): string {
  const dir = join(tmp, `ap-check-${owner}-abc`);
  mkdirSync(join(dir, 'home'), { recursive: true });
  if (hub) writeFileSync(join(dir, 'home', 'hub.json'), JSON.stringify({ pid: hub }));
  return dir;
}

describe('what an interrupted desktop:check left', () => {
  it.each(['runs', 'was halted'])(
    'goes, and so does its hub, which %s',
    {
      timeout: 60_000,
    },
    async (state) => {
      vi.stubEnv('ASYNC_PROMPTS_PORT', '0');
      const dir = left(NOBODY);
      const onSpawn = (child: ChildProcess) => void started.push(child);
      await ensureHub(join(dir, 'home'), { timeoutMs: 30_000, onSpawn });
      if (state === 'was halted') started[0]?.kill('SIGSTOP');
      await clean();
      expect(existsSync(dir)).toBe(false);
      await vi.waitFor(() => expect(started[0]?.exitCode).toBe(0));
    },
  );

  it('goes, and so does its hub, before the hub has named itself in hub.json', {
    timeout: 60_000,
  }, async () => {
    vi.stubEnv('ASYNC_PROMPTS_PORT', '0');
    const dir = left(NOBODY);
    const onSpawn = (child: ChildProcess) => void started.push(child);
    await ensureHub(join(dir, 'home'), { timeoutMs: 30_000, onSpawn });
    // It answers before it writes hub.json; only hub.lock names it then.
    const named = join(dir, 'home', 'hub.json');
    await vi.waitFor(() => expect(existsSync(named)).toBe(true), 10_000);
    rmSync(named);
    await clean();
    expect(existsSync(dir)).toBe(false);
    await vi.waitFor(() => expect(started[0]?.exitCode).toBe(0));
  });

  it('goes when its hub has ended, or never started', async () => {
    left(NOBODY, NOBODY);
    left(NOBODY - 1);
    await clean();
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('stays, and is named, when its app could not be removed', async () => {
    const dir = left(NOBODY);
    await clean(() => Promise.reject(new Error('it is still open')));
    expect(existsSync(dir)).toBe(true);
    expect(said).toEqual([`Left alone, as its app was not removed (it is still open): ${dir}`]);
  });

  it('goes when a younger program has the pid of its check', async () => {
    const dir = left(NOBODY);
    await wait(2100); // macOS tells in whole seconds when a program began
    const other = spawn('sleep', ['60']);
    started.push(other);
    renameSync(dir, join(tmp, `ap-check-${other.pid}-abc`));
    await clean();
    expect(readdirSync(tmp)).toEqual([]);
    expect(other.signalCode).toBeNull();
  });

  it('may disappear by itself meanwhile', async () => {
    const dirs = [left(NOBODY), left(NOBODY - 1)];
    const forgotten: string[] = [];
    await clean(async (dir) => {
      forgotten.push(dir);
      for (const other of dirs) if (other !== dir) rmSync(other, { recursive: true });
    });
    expect(forgotten).toHaveLength(1);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('stays, and is named, when the pid is now another program', async () => {
    const other = spawn('sleep', ['60']);
    started.push(other);
    const dir = left(NOBODY, other.pid);
    await clean();
    expect(existsSync(dir)).toBe(true);
    expect(other.signalCode).toBeNull();
    expect(said.join()).toContain(dir);
  });

  it('stays while its check is still running, and other folders always do', async () => {
    const running = left(process.pid, NOBODY);
    mkdirSync(join(tmp, 'ap-life-x'));
    mkdirSync(join(tmp, 'real'));
    symlinkSync(join(tmp, 'real'), join(tmp, `ap-check-${NOBODY}-link`));
    await clean();
    expect(existsSync(running)).toBe(true);
    expect(readdirSync(tmp)).toHaveLength(4);
    expect(said.join()).toContain(running);
  });
});

describe('a desktop:check that begins while another one runs', () => {
  const mine = () => {
    const dir = join(tmp, `ap-check-${process.pid}-mine`);
    mkdirSync(dir);
    return dir;
  };
  const waits = (dir: string, limit = 10_000) =>
    waitForOthers(dir, (line) => said.push(line), limit, 20);

  it('waits for it, and says so once', async () => {
    const other = spawn('sleep', ['60']);
    started.push(other);
    const first = left(other.pid ?? 0);
    const dir = mine();
    let isDone = false;
    const waiting = waits(dir).then(() => {
      isDone = true;
    });
    await wait(150);
    expect(isDone).toBe(false);
    expect(said).toEqual([expect.stringContaining(first)]);
    expect(said[0]).toMatch(/^Waiting .* up to \d+ minutes?/);
    other.kill(); // it ends, or is interrupted and leaves its folder
    await waiting;
    expect(said).toHaveLength(1);
  });

  it('gives up after a while, and names the one that runs', async () => {
    const first = left(process.pid);
    await expect(waits(mine(), 60)).rejects.toThrow(
      `Another desktop:check still runs (process ${process.pid}, ${first})`,
    );
  });

  it('does not wait for one that began later, so two never wait for each other', async () => {
    const dir = mine();
    await wait(20);
    left(process.pid);
    left(NOBODY);
    await waits(dir, 60);
    expect(said).toEqual([]);
  });

  it('does not count its own folder as a leftover', async () => {
    const dir = mine();
    await removeLeftovers(
      tmp,
      (line) => said.push(line),
      async () => {},
      dir,
    );
    expect(existsSync(dir)).toBe(true);
    expect(said).toEqual([]);
  });
});
