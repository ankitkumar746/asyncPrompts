/**
 * Adds the Claude Code hooks asyncPrompts uses to tell when Claude is busy
 * (mid-turn) or idle, to ~/.claude/settings.json (or --settings <file>).
 * Idempotent; keeps every other setting and hook; keeps the original file
 * as settings.json.asyncprompts.bak (written once, never overwritten).
 *
 *   npm run hooks:install                # silent command hook (dist/server/hook.js)
 *   npm run hooks:install -- --settings ./.claude/settings.json
 *   npm run hooks:install -- --remove
 *   npm run hooks:install -- --print     # show the JSON, change nothing
 *
 * Why: Claude Code labels a channel event that arrives mid-turn as "not from
 * your user". Knowing busy/idle lets asyncPrompts hold answers until Claude
 * finishes, so they arrive as a fresh turn. See docs/ARCHITECTURE.md §3.1.
 *
 * The hook is a command (`node dist/server/hook.js busy|idle "$PPID"`, run
 * `npm run build` first) that talks to the hub socket directly. The earlier
 * mcp_tool form is replaced on install and removed by --remove.
 *
 * Hooks don't get the MCP server's environment: if ASYNC_PROMPTS_HOME is set
 * when you install, its resolved path is written into the command
 * (`ASYNC_PROMPTS_HOME='…' node …`), so the hook finds the same hub. Run the
 * installer again if you change it.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? (args[i + 1] as string) : fallback;
};

const file = resolve(option('settings', join(homedir(), '.claude', 'settings.json')));
const TOOL = 'hook_activity';
const HOOK_JS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server', 'hook.js');

type Hook = {
  type: string;
  server?: string;
  tool?: string;
  command?: string;
  [k: string]: unknown;
};
type Group = { matcher?: string; hooks: Hook[] };
export type Settings = { hooks?: Record<string, Group[]>; [k: string]: unknown };

// SessionStart: only after /clear or /resume; at launch the thin server is
// not up yet, and on `compact` it can fire mid-turn, which would push
// held answers into the middle of a task.
const EVENTS: Record<string, { state: 'busy' | 'idle'; matcher?: string }> = {
  UserPromptSubmit: { state: 'busy' },
  SessionStart: { state: 'idle', matcher: 'clear|resume' },
  Stop: { state: 'idle' },
  StopFailure: { state: 'idle' },
};

// Both forms count as ours: the old mcp_tool one and the command one (any
// path, with or without a baked-in ASYNC_PROMPTS_HOME).
const ours = (h: Hook) =>
  (h.type === 'mcp_tool' && h.tool === TOOL) ||
  (h.type === 'command' &&
    /^(?:ASYNC_PROMPTS_HOME=.+ )?node "[^"]*[\\/]dist[\\/]server[\\/]hook\.js" (busy|idle) "\$PPID"$/.test(
      h.command ?? '',
    ));

/** `value` as one sh word: single-quoted, with any ' inside closed, escaped and reopened. */
const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const hookFor = (state: 'busy' | 'idle', hookJs: string, home: string | undefined): Hook => ({
  type: 'command',
  command: `${home ? `ASYNC_PROMPTS_HOME=${shQuote(home)} ` : ''}node "${hookJs}" ${state} "$PPID"`,
  async: true,
  timeout: 5,
});

/** The installer's ASYNC_PROMPTS_HOME, resolved, if set (else the hooks use the default home). */
const HOME = process.env.ASYNC_PROMPTS_HOME ? resolve(process.env.ASYNC_PROMPTS_HOME) : undefined;

export function applyHooks(
  settings: Settings,
  remove = false,
  hookJs = HOOK_JS,
  home: string | undefined = HOME,
): Settings {
  const hooks = { ...(settings.hooks ?? {}) };
  for (const [event, { state, matcher }] of Object.entries(EVENTS)) {
    // Drop any earlier asyncPrompts hook, keep everything else.
    const groups = (hooks[event] ?? [])
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !ours(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (!remove) {
      groups.push({ ...(matcher ? { matcher } : {}), hooks: [hookFor(state, hookJs, home)] });
    }
    if (groups.length) hooks[event] = groups;
    else delete hooks[event];
  }
  const next: Settings = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete next.hooks;
  return next;
}

/** Are the hooks `applyHooks` would add all there (`installed`), some or older ones, or none? */
export function hooksState(
  settings: Settings,
  hookJs = HOOK_JS,
  home: string | undefined = HOME,
): 'installed' | 'outdated' | 'missing' {
  const all = Object.values(settings.hooks ?? {}).flat();
  if (!all.some((g) => g.hooks.some(ours))) return 'missing';
  const complete = Object.entries(EVENTS).every(([event, { state, matcher }]) => {
    const { command } = hookFor(state, hookJs, home);
    return (settings.hooks?.[event] ?? []).some(
      (g) => g.matcher === matcher && g.hooks.some((h) => h.command === command),
    );
  });
  return complete ? 'installed' : 'outdated';
}

function read(): Settings {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as Settings;
  } catch (error) {
    console.error(
      `${file} is not valid JSON (${(error as Error).message}). Fix it first; nothing was changed.`,
    );
    process.exit(1);
  }
}

function main(): void {
  const current = read();
  const next = applyHooks(current, flag('remove'));
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (flag('print')) {
    process.stdout.write(text);
    return;
  }
  const verb = flag('remove') ? 'Removed' : 'Installed';
  if (JSON.stringify(next) === JSON.stringify(current)) {
    console.log(
      `asyncPrompts hooks already ${flag('remove') ? 'absent' : 'up to date'} in ${file}`,
    );
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  // Keep the first backup: a later run must not replace the pristine file.
  const backup = `${file}.asyncprompts.bak`;
  if (existsSync(file) && !existsSync(backup)) copyFileSync(file, backup);
  // Write through a symlinked settings file, atomically.
  const target = existsSync(file) ? realpathSync(file) : file;
  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, target);
  console.log(`${verb} asyncPrompts hooks in ${file}`);
  if (!flag('remove') && !existsSync(HOOK_JS))
    console.warn(`Note: ${HOOK_JS} is missing; run npm run build.`);
  if (existsSync(backup)) console.log(`Original kept at ${backup}`);
  if (!flag('remove') && HOME) console.log(`The hooks use ASYNC_PROMPTS_HOME=${HOME}.`);
  console.log('Restart running Claude Code sessions (or open /hooks) to pick them up.');
}

// Run as a script (not when imported by tests). Compare real paths: argv[1]
// may be a symlink or contain spaces, which import.meta.url encodes.
const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) main();
