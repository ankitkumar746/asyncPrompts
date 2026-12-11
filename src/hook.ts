/**
 * The Claude Code command hook: `node hook.js busy|idle <claudePid>`.
 *
 * Reads the hook JSON on stdin for `cwd`, sends one `activity` line to the
 * hub socket, and leaves. Silent and fast by design: it never prints, never
 * starts a hub (no listener means nothing to tell), and always exits 0 within
 * HARD_TIMEOUT_MS, even if the socket accepts but never reads.
 */
import { realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubHome } from './config.js';

const STDIN_CAP_BYTES = 64 * 1024;
const STDIN_TIMEOUT_MS = 300;
const HARD_TIMEOUT_MS = 900;

/** The hook's stdin JSON → its `cwd`; process.cwd() when absent or unparseable (Claude runs hooks in the session's cwd). */
export function cwdFrom(stdin: string): string {
  try {
    const cwd = (JSON.parse(stdin) as { cwd?: unknown } | null)?.cwd;
    if (typeof cwd === 'string' && cwd) return cwd;
  } catch {
    // Empty or invalid JSON: fall through.
  }
  return process.cwd();
}

/** The `activity` line for these argv values, or undefined when the state is not busy|idle. */
export function activityLine(argv: string[], stdin: string): string | undefined {
  const [state, pid] = argv;
  if (state !== 'busy' && state !== 'idle') return undefined;
  const claudePid = /^[1-9]\d{0,9}$/.test(pid ?? '') ? Number(pid) : undefined;
  return `${JSON.stringify({ t: 'activity', ...(claudePid ? { claudePid } : {}), cwd: cwdFrom(stdin), state })}\n`;
}

export function readStdin(input: NodeJS.ReadableStream & { isTTY?: boolean }): Promise<string> {
  if (input.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = () => {
      clearTimeout(timer);
      input.removeAllListeners('data');
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
    input.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      chunks.push(buf);
      size += buf.length;
      if (size > STDIN_CAP_BYTES) finish();
    });
    input.on('end', finish);
    input.on('error', finish);
  });
}

/** Send the line to the hub socket; resolves (never rejects) once written, refused, or failed. */
export function send(sock: string, line: string): Promise<void> {
  return new Promise((resolve) => {
    const socket = createConnection(sock);
    socket.on('error', () => resolve()); // no hub listening: nothing to do
    socket.on('close', () => resolve());
    socket.on('connect', () => socket.end(line, () => resolve())); // written to the kernel: don't wait for the hub to read
  });
}

export async function main(argv = process.argv.slice(2), env = process.env): Promise<void> {
  const hard = setTimeout(() => process.exit(0), HARD_TIMEOUT_MS);
  hard.unref?.();
  try {
    const line = activityLine(argv, await readStdin(process.stdin));
    if (line) await send(join(hubHome(env), 'hub.sock'), line);
  } catch {
    // A hook must never disturb Claude Code.
  }
  process.exit(0);
}

/** Whether this module is the script being run. Real paths: argv[1] may be a symlink. */
export function isEntry(argv1: string | undefined, moduleUrl = import.meta.url): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false; // e.g. argv[1] is not a file: not us
  }
}

if (isEntry(process.argv[1])) void main();
