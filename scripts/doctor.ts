/**
 * Checks the asyncPrompts setup and says how to fix what is wrong. Read-only:
 * it starts nothing (not even the hub) and changes no file.
 *
 *   npm run doctor
 *   npm run doctor -- --settings ./.claude/settings.json
 *
 * Exits 1 if something asyncPrompts needs is missing; optional parts only warn.
 * Whether live delivery works in a session is not checked: only that session
 * knows, and the page's badge shows it.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubHome } from '../src/config.js';
import { installedApp } from './desktop.js';
import { type Settings as HookSettings, hooksState } from './install-hooks.js';
import { type Settings as LineSettings, statusLineState } from './install-statusline.js';

type Server = { command?: string; args?: string[] };

/** Everything the checks look at, gathered first so they stay pure. */
export interface Facts {
  /** This copy of asyncPrompts. */
  root: string;
  /** ASYNC_PROMPTS_HOME, resolved, if set: the installers write it into their commands. */
  home: string | undefined;
  node: string;
  /** What `claude --version` printed; undefined if it could not run. */
  claude: string | undefined;
  exists: (path: string) => boolean;
  /** Claude Code's settings.json, or why it can't be read. */
  settings: (HookSettings & LineSettings) | Error;
  /** MCP servers registered with Claude Code. */
  servers: Record<string, Server>;
  hubRunning: boolean;
  /** The desktop app; undefined where it can't run. */
  desktop: { state: Awaited<ReturnType<typeof installedApp>> } | undefined;
}

export interface Check {
  name: string;
  /** `fail`: asyncPrompts needs it. `warn`: worse without it. `info`: optional. */
  state: 'ok' | 'warn' | 'fail' | 'info';
  detail: string;
  fix?: string;
}

/** Is `version` at least `min`? Both "a.b.c", compared as numbers. */
export function atLeast(version: string, min: string): boolean {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (const [i, want] of b.entries()) {
    const have = a[i] ?? 0;
    if (have !== want) return have > want;
  }
  return true;
}

function checkClaude(printed: string | undefined): Check {
  const name = 'Claude Code';
  const version = printed?.match(/^\d+\.\d+\.\d+/)?.[0];
  if (!version) {
    const detail = printed ? `unexpected version: ${printed}` : '`claude --version` did not run';
    return { name, state: 'fail', detail, fix: 'install or reinstall Claude Code' };
  }
  const fix = 'claude update';
  if (!atLeast(version, '2.1.80'))
    return {
      name,
      state: 'fail',
      detail: `${version}: live delivery needs 2.1.80+ (Team and Enterprise plans: 2.1.105+)`,
      fix,
    };
  if (!atLeast(version, '2.1.105'))
    return {
      name,
      state: 'warn',
      detail: `${version}: live delivery needs 2.1.105+ on Team and Enterprise plans, 2.1.128+ with an API key`,
      fix,
    };
  if (!atLeast(version, '2.1.128'))
    return {
      name,
      state: 'warn',
      detail: `${version}: live delivery with an API key needs 2.1.128+`,
      fix,
    };
  return { name, state: 'ok', detail: version };
}

function checkRegistered({ root, servers, exists }: Facts): Check {
  const name = 'Registered with Claude Code';
  const here = join(root, 'dist', 'server', 'index.js');
  const add = `claude mcp add --scope user asyncPrompts -- node "${here}"`;
  const again = `claude mcp remove --scope user asyncPrompts && ${add}`;
  const server = servers.asyncPrompts;
  if (!server) return { name, state: 'fail', detail: 'not registered', fix: add };
  const path = server.args?.find((arg) => /[\\/]index\.[jt]s$/.test(arg));
  if (path && !exists(path))
    return { name, state: 'fail', detail: `its file is missing: ${path}`, fix: again };
  if (path && resolve(path) !== here)
    return { name, state: 'warn', detail: `runs another copy: ${path}`, fix: again };
  return { name, state: 'ok', detail: path ?? server.command ?? 'yes' };
}

function checkHooks({ root, home, settings }: Facts): Check {
  const name = 'Busy hooks';
  if (settings instanceof Error)
    return {
      name,
      state: 'fail',
      detail: `can't read Claude Code's settings: ${settings.message}`,
    };
  const state = hooksState(settings, join(root, 'dist', 'server', 'hook.js'), home);
  if (state === 'installed') return { name, state: 'ok', detail: 'installed' };
  return {
    name,
    state: 'warn',
    detail:
      state === 'outdated'
        ? 'out of date (incomplete, for another copy, or another ASYNC_PROMPTS_HOME)'
        : 'not installed: an answer sent while Claude is busy may not count as yours',
    fix: 'npm run hooks:install',
  };
}

function checkStatusLine({ root, home, settings }: Facts): Check {
  const name = 'Status line';
  if (settings instanceof Error)
    return { name, state: 'info', detail: "can't read Claude Code's settings" };
  const state = statusLineState(settings, join(root, 'dist', 'server', 'statusline.js'), home);
  const fix = 'npm run statusline:install';
  if (state === 'installed') return { name, state: 'ok', detail: 'installed' };
  if (state === 'outdated')
    return {
      name,
      state: 'warn',
      detail: 'out of date (for another copy, or another ASYNC_PROMPTS_HOME)',
      fix,
    };
  return {
    name,
    state: 'info',
    detail: 'not installed (optional: shows model, cost and plan usage)',
    fix,
  };
}

function checkDesktop({ state }: NonNullable<Facts['desktop']>): Check {
  const name = 'Desktop app';
  const fix = 'npm run desktop';
  if (state === 'none')
    return {
      name,
      state: 'info',
      detail: 'not installed (optional: your cards over any app)',
      fix,
    };
  if (state === 'old') return { name, state: 'warn', detail: 'older than its last change', fix };
  const detail = state ? 'installed' : "installed; git can't tell whether it is up to date";
  return { name, state: 'ok', detail };
}

export function diagnose(facts: Facts): Check[] {
  const built = ['dist/server/index.js', 'dist/web/index.html'].every((file) =>
    facts.exists(join(facts.root, file)),
  );
  return [
    atLeast(facts.node, '20.11.0')
      ? { name: 'Node.js', state: 'ok', detail: facts.node }
      : { name: 'Node.js', state: 'fail', detail: `${facts.node}: needs 20.11+` },
    built
      ? { name: 'Built', state: 'ok', detail: join(facts.root, 'dist') }
      : { name: 'Built', state: 'fail', detail: 'not built yet', fix: 'npm run build' },
    checkClaude(facts.claude),
    checkRegistered(facts),
    checkHooks(facts),
    checkStatusLine(facts),
    facts.hubRunning
      ? { name: 'Hub', state: 'ok', detail: 'running' }
      : {
          name: 'Hub',
          state: 'info',
          detail: 'not running (the next Claude Code session that loads asyncPrompts starts it)',
        },
    ...(facts.desktop ? [checkDesktop(facts.desktop)] : []),
  ];
}

const MARK = { ok: '✓', warn: '!', fail: '✗', info: '·' } as const;

export function render(checks: Check[]): string {
  const lines = checks.flatMap((c) => [
    `${MARK[c.state]} ${c.name}: ${c.detail}`,
    ...(c.fix ? [`    → ${c.fix}`] : []),
  ]);
  return [
    ...lines,
    '',
    'Live delivery is per session: start Claude with the claude-ap alias (see the',
    "README) and look at the badge at the top of the page. It's on when it says so.",
  ].join('\n');
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  const raw = readFileSync(file, 'utf8');
  return raw.trim() ? (JSON.parse(raw) as T) : undefined;
}

type ClaudeJson = {
  mcpServers?: Record<string, Server>;
  projects?: Record<string, { mcpServers?: Record<string, Server> }>;
};

/** Registered for every project, else for any one project. */
function readServers(): Record<string, Server> {
  try {
    const config = readJson<ClaudeJson>(join(homedir(), '.claude.json'));
    const perProject = Object.values(config?.projects ?? {}).map((p) => p.mcpServers ?? {});
    return Object.assign({}, ...perProject, config?.mcpServers ?? {});
  } catch {
    return {};
  }
}

const claudeVersion = () =>
  new Promise<string | undefined>((done) => {
    execFile('claude', ['--version'], { timeout: 10_000 }, (error, stdout) =>
      done(error ? undefined : stdout.trim()),
    );
  });

const answers = (sock: string) =>
  new Promise<boolean>((done) => {
    const socket = createConnection(sock);
    const finish = (up: boolean) => {
      socket.destroy();
      done(up);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });

async function main(args = process.argv.slice(2)): Promise<void> {
  const i = args.indexOf('--settings');
  const file = resolve(
    i >= 0 && args[i + 1] ? (args[i + 1] as string) : join(homedir(), '.claude', 'settings.json'),
  );
  let settings: Facts['settings'];
  try {
    settings = readJson<HookSettings & LineSettings>(file) ?? {};
  } catch (error) {
    settings = new Error(`${file}: ${(error as Error).message}`);
  }
  const [claude, hubRunning, desktop] = await Promise.all([
    claudeVersion(),
    answers(join(hubHome(), 'hub.sock')),
    process.platform === 'darwin' ? installedApp().then((state) => ({ state })) : undefined,
  ]);
  const checks = diagnose({
    root: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    home: process.env.ASYNC_PROMPTS_HOME ? hubHome() : undefined,
    node: process.versions.node,
    claude,
    exists: existsSync,
    settings,
    servers: readServers(),
    hubRunning,
    desktop,
  });
  console.log(render(checks));
  if (checks.some((c) => c.state === 'fail')) process.exitCode = 1;
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) await main();
