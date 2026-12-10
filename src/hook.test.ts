import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { activityLine, cwdFrom, isEntry } from './hook.js';

const HOOK = fileURLToPath(new URL('./hook.ts', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));

let home: string;
let server: Server | undefined;
beforeEach(() => {
  // Short path: unix socket paths are length-limited.
  home = mkdtempSync(join(tmpdir(), 'aph-'));
});
afterEach(() => {
  server?.close();
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

/** Run the hook as Claude would: argv + stdin, env pointing at a temp home. */
function runHook(args: string[], stdin: string) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [TSX, HOOK, ...args], {
      env: { ...process.env, ASYNC_PROMPTS_HOME: home },
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.stdin.end(stdin);
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - t0 }));
  });
}

const listen = (onConnection: (data: Promise<string>) => void, read = true) =>
  new Promise<void>((resolve) => {
    server = createServer((socket) => {
      if (!read) return;
      onConnection(
        new Promise((done) => {
          let text = '';
          socket.on('data', (d) => {
            text += d;
          });
          socket.on('end', () => done(text));
        }),
      );
    }).listen(join(home, 'hub.sock'), resolve);
  });

describe('hook', () => {
  it('with no hub listening: exit 0, no output', async () => {
    const r = await runHook(['busy', '123'], '{"cwd":"/x"}');
    expect(r).toMatchObject({ code: 0, out: '' });
  });

  it('with a hub: sends one activity line for the matching session', async () => {
    let got: Promise<string> | undefined;
    await listen((d) => {
      got = d;
    });
    const r = await runHook(['busy', '4242'], '{"cwd":"/work/p","hook_event_name":"Stop"}');
    expect(r).toMatchObject({ code: 0, out: '' });
    const line = await got;
    expect(line?.endsWith('\n')).toBe(true);
    expect(JSON.parse(line ?? '')).toEqual({
      t: 'activity',
      claudePid: 4242,
      cwd: '/work/p',
      state: 'busy',
    });
  });

  it('a hub that accepts but never reads: still exits 0 silently within 1s', async () => {
    await listen(() => {}, false);
    const r = await runHook(['idle', '1'], '{"cwd":"/x"}');
    expect(r).toMatchObject({ code: 0, out: '' });
    expect(r.ms).toBeLessThan(1000 + 400); // node + tsx startup is not the hook's budget
  });

  it('empty or invalid stdin falls back to process.cwd(); a bad state sends nothing', () => {
    expect(cwdFrom('')).toBe(process.cwd());
    expect(cwdFrom('{nope')).toBe(process.cwd());
    expect(cwdFrom('{"cwd":5}')).toBe(process.cwd());
    expect(cwdFrom('{"cwd":"/a"}')).toBe('/a');
    expect(JSON.parse(activityLine(['idle', 'x'], '') ?? '')).toEqual({
      t: 'activity',
      cwd: process.cwd(),
      state: 'idle',
    });
    expect(activityLine(['bogus', '1'], '{}')).toBeUndefined();
  });
});

describe('isEntry', () => {
  it('matches the module through a symlink, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aph-link-'));
    try {
      const link = join(dir, 'hook.js');
      symlinkSync(HOOK, link);
      const url = new URL('./hook.ts', import.meta.url).href;
      expect(isEntry(HOOK, url)).toBe(true);
      expect(isEntry(link, url)).toBe(true);
      expect(isEntry(join(dir, 'missing.js'), url)).toBe(false);
      expect(isEntry(undefined, url)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
