/**
 * Sets Claude Code's status line to asyncPrompts' (dist/server/statusline.js)
 * in ~/.claude/settings.json (or --settings <file>), so the page's project
 * list can show each session's context and your plan's usage. Your own
 * status line keeps printing: its command is saved in
 * <ASYNC_PROMPTS_HOME>/statusline.json and run by ours, with the same input.
 *
 *   npm run statusline:install
 *   npm run statusline:install -- --remove   # puts yours back
 *   npm run statusline:install -- --print    # show the JSON, change nothing
 *
 * Keeps every other setting; keeps the original file as
 * settings.json.asyncprompts.bak (written once, never overwritten).
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubHome } from '../src/config.js';

type StatusLine = { type?: string; command?: string; [k: string]: unknown };
export type Settings = { statusLine?: StatusLine; [k: string]: unknown };
/** What statusline.json keeps: the command ours runs after it, and the setting to restore. */
export type Saved = { next?: string; previous?: StatusLine };

const JS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'dist',
  'server',
  'statusline.js',
);
const HOME = process.env.ASYNC_PROMPTS_HOME ? resolve(process.env.ASYNC_PROMPTS_HOME) : undefined;

const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const ours = (line: StatusLine | undefined) =>
  line?.type === 'command' &&
  /^(?:ASYNC_PROMPTS_HOME=.+ )?node "[^"]*[\\/]dist[\\/]server[\\/]statusline\.js" "\$PPID"$/.test(
    line.command ?? '',
  );

const commandFor = (js: string, home: string | undefined) =>
  `${home ? `ASYNC_PROMPTS_HOME=${shQuote(home)} ` : ''}node "${js}" "$PPID"`;

/** Is our status line set (`installed`), set for another copy or home, or not ours? */
export function statusLineState(
  settings: Settings,
  js = JS,
  home: string | undefined = HOME,
): 'installed' | 'outdated' | 'missing' {
  if (!ours(settings.statusLine)) return 'missing';
  return settings.statusLine?.command === commandFor(js, home) ? 'installed' : 'outdated';
}

/** The settings and statusline.json after installing (or, with `remove`, removing) ours. */
export function applyStatusLine(
  settings: Settings,
  saved: Saved | undefined,
  remove = false,
  js = JS,
  home: string | undefined = HOME,
): { settings: Settings; saved: Saved | undefined } {
  const current = settings.statusLine;
  if (remove) {
    if (!ours(current)) return { settings, saved: undefined };
    const { statusLine: _ours, ...rest } = settings;
    return {
      settings: saved?.previous ? { ...rest, statusLine: saved.previous } : rest,
      saved: undefined,
    };
  }
  // Installing again: the human's line is the saved one, not ours.
  const keep: Saved = ours(current)
    ? (saved ?? {})
    : current?.type === 'command' && current.command
      ? { next: current.command, previous: current }
      : current
        ? { previous: current }
        : {};
  const { type: _t, command: _c, ...extra } = (keep.previous ?? {}) as StatusLine;
  const command = commandFor(js, home);
  return {
    settings: { ...settings, statusLine: { type: 'command', command, ...extra } },
    saved: keep,
  };
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  const raw = readFileSync(file, 'utf8');
  if (!raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(`${file} is not valid JSON (${(error as Error).message}). Nothing was changed.`);
    process.exit(1);
  }
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const target = existsSync(file) ? realpathSync(file) : file;
  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, target);
}

function main(args = process.argv.slice(2)): void {
  const flag = (name: string) => args.includes(`--${name}`);
  const i = args.indexOf('--settings');
  const file = resolve(
    i >= 0 && args[i + 1] ? (args[i + 1] as string) : join(homedir(), '.claude', 'settings.json'),
  );
  const savedFile = join(hubHome(), 'statusline.json');
  const current = readJson<Settings>(file) ?? {};
  const remove = flag('remove');
  const next = applyStatusLine(current, readJson<Saved>(savedFile), remove);
  if (flag('print')) {
    process.stdout.write(`${JSON.stringify(next.settings, null, 2)}\n`);
    return;
  }
  if (JSON.stringify(next.settings) !== JSON.stringify(current)) {
    const backup = `${file}.asyncprompts.bak`;
    if (existsSync(file) && !existsSync(backup)) copyFileSync(file, backup);
    writeAtomic(file, `${JSON.stringify(next.settings, null, 2)}\n`);
  }
  if (next.saved) writeAtomic(savedFile, `${JSON.stringify(next.saved, null, 2)}\n`);
  else rmSync(savedFile, { force: true });
  if (remove) {
    console.log(`Removed the asyncPrompts status line from ${file}.`);
    return;
  }
  console.log(`Installed the asyncPrompts status line in ${file}.`);
  if (next.saved?.next) console.log(`Your status line still prints: ${next.saved.next}`);
  if (!existsSync(JS)) console.warn(`Note: ${JS} is missing; run npm run build.`);
  console.log('Claude Code picks it up on its next status line update.');
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) main();
