/**
 * Builds the native Mac app in desktop/, puts it in ~/Applications and opens it.
 * Run it again to update.
 *
 *   npm run desktop
 *   npm run desktop:remove                # deletes the app and its own storage
 *   npm run desktop -- --out <folder>     # only builds it there
 *
 * Needs Apple's command line tools: no Xcode, no Apple account, no certificate.
 * The app may do two things, and macOS refuses it the rest (see `entitlements`).
 * Both name this Mac's data folder, so everyone builds their own copy.
 */
import { execFile, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { hubHome } from '../src/config.js';
import { ensureHome } from '../src/hub/spawn.js';
import { atLeast } from './doctor.js';

export const APP = 'asyncPrompts.app';
const ID = 'io.github.ankitkumar746.asyncprompts';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE = join(ROOT, 'desktop');
/** The page's fonts. */
const FONTS = [
  '@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2',
  '@fontsource-variable/newsreader/files/newsreader-latin-opsz-italic.woff2',
  '@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2',
  '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
];
/** macOS cuts a socket's path here, so a longer one would reach the wrong file. */
const MAX_SOCKET_BYTES = 103;
const QUIT_WAIT_MS = 5000;

/** Where an app is installed. Tests use their own id and folders. */
export interface Place {
  id?: string;
  folder?: string;
  /** Where macOS keeps each sandboxed app's own storage. */
  containers?: string;
}

/** Runs a program without a shell, so any character in a path is just that character. */
const run = async (file: string, args: string[]) =>
  (await promisify(execFile)(file, args)).stdout.trim();

/** The same, showing what it prints. */
const show = (file: string, args: string[]) =>
  new Promise<void>((done, fail) => {
    spawn(file, args, { stdio: 'inherit' })
      .once('error', fail)
      .once('exit', (code) =>
        code === 0 ? done() : fail(new Error(`${file} failed; the lines above say why.`)),
      );
  });

const xml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/** A path in a sandbox rule: only `"` and `\` mean something there. */
const literal = (path: string) => `(literal "${path.replace(/["\\]/g, '\\$&')}")`;
const plist = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${body}\n</dict></plist>\n`;

/** All the app may do: connect to the hub's socket, and see that its folder changed (names only). */
export function entitlements(sock: string, folder: string): string {
  return plist(`<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.temporary-exception.sbpl</key><array>
<string>${xml(`(allow network-outbound ${literal(sock)})`)}</string>
<string>${xml(`(allow file-read* ${literal(folder)})`)}</string>
</array>`);
}

export function infoPlist(o: { id: string; sock: string; build: number }): string {
  return plist(`<key>CFBundleIdentifier</key><string>${xml(o.id)}</string>
<key>CFBundleName</key><string>asyncPrompts</string>
<key>CFBundleExecutable</key><string>asyncPrompts</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${o.build}</string>
<key>LSMinimumSystemVersion</key><string>26.0</string>
<key>LSUIElement</key><true/>
<key>AsyncPromptsSocket</key><string>${xml(o.sock)}</string>`);
}

/** What stands in the way of building, in plain words. `swift` is what `swift --version` printed. */
export function checkSetup(f: {
  platform: string;
  macos: string;
  swift: string | undefined;
  sock: string;
}): string[] {
  if (f.platform !== 'darwin') return ['The desktop app needs a Mac.'];
  const problems: string[] = [];
  if (!atLeast(f.macos, '26'))
    problems.push(`The desktop app needs macOS 26 or later; this Mac has ${f.macos}.`);
  const swift = f.swift?.match(/Swift version (\d+(?:\.\d+)*)/)?.[1];
  if (!swift) problems.push("Apple's command line tools are missing. Run: xcode-select --install");
  else if (!atLeast(swift, '6.2'))
    problems.push(
      `The desktop app needs Swift 6.2 or later; this Mac has ${swift}. Update Apple's command line tools in System Settings > General > Software Update.`,
    );
  const bytes = Buffer.byteLength(f.sock);
  if (bytes > MAX_SOCKET_BYTES)
    problems.push(
      `The path ${f.sock} is ${bytes} bytes; macOS allows ${MAX_SOCKET_BYTES}. Set ASYNC_PROMPTS_HOME to a shorter folder.`,
    );
  return problems;
}

/** The path as macOS spells it (links followed), also for a folder that isn't there yet. */
function realFolder(path: string): string {
  return existsSync(path)
    ? realpathSync.native(path)
    : join(realFolder(dirname(path)), basename(path));
}

/** `swift` alone would open Apple's installer window when the tools are missing. */
const swiftVersion = () =>
  run('xcode-select', ['-p'])
    .then(() => run('swift', ['--version']))
    .catch(() => undefined);

/** Counts commits, so a later copy has a higher number. 0 in a copy without git history. */
const buildNumber = async () =>
  Number(await run('git', ['-C', ROOT, 'rev-list', '--count', 'HEAD']).catch(() => 0));

/** Is our app at this path? Stops if another program is. */
async function isOurs(app: string, id: string): Promise<boolean> {
  if (!existsSync(app)) return false;
  const info = join(app, 'Contents', 'Info.plist');
  const found = await run('plutil', [
    '-extract',
    'CFBundleIdentifier',
    'raw',
    '-o',
    '-',
    info,
  ]).catch(() => 'no id');
  if (found !== id) throw new Error(`${app} is another program (${found}). It was left alone.`);
  return true;
}

/** Where the hub's files are, as macOS spells it. Stops if the app can't be built here. */
async function ready(path: string): Promise<{ home: string; sock: string }> {
  const home = realFolder(resolve(path));
  const sock = join(home, 'hub.sock');
  const mac = process.platform === 'darwin';
  const problems = checkSetup({
    platform: process.platform,
    macos: mac ? await run('sw_vers', ['-productVersion']) : '',
    swift: mac ? await swiftVersion() : undefined,
    sock,
  });
  if (problems.length) throw new Error(problems.join('\n'));
  return { home, sock };
}

/** Builds and signs the app for the data folder `home`, as `<out>/asyncPrompts.app`. */
export async function build(o: { home: string; out: string; id?: string }): Promise<string> {
  const { id = ID } = o;
  const { home, sock } = await ready(o.home);
  const app = join(resolve(o.out), APP);
  await isOurs(app, id);
  ensureHome(home); // The app can't watch a folder that isn't there.

  const swift = ['build', '-c', 'release', '--package-path', PACKAGE, '--product', 'App'];
  await show('swift', swift);
  const binary = join(await run('swift', [...swift, '--show-bin-path']), 'App');

  rmSync(app, { recursive: true, force: true });
  const contents = join(app, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'));
  copyFileSync(binary, join(contents, 'MacOS', 'asyncPrompts'));
  for (const font of FONTS)
    copyFileSync(join(ROOT, 'node_modules', font), join(contents, 'Resources', basename(font)));
  writeFileSync(join(contents, 'Info.plist'), infoPlist({ id, sock, build: await buildNumber() }));

  // "-" is the unnamed signature: enough for macOS to apply the permissions.
  const rules = join(resolve(o.out), 'app.entitlements');
  writeFileSync(rules, entitlements(sock, home));
  const sign = ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', rules, app];
  await run('codesign', sign);
  await run('codesign', ['--verify', '--strict', app]);
  rmSync(rules);
  return app;
}

/** Asks macOS about running apps. The id and pid arrive as arguments, not inside the script. */
const jxa = (body: string, ...args: string[]) =>
  run('osascript', [
    '-l',
    'JavaScript',
    '-e',
    `ObjC.import('AppKit');
     function run([id, pid]) {
       const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).js;
       ${body}
     }`,
    ...args,
  ]);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Asks the app at this path to quit, and waits. Never forces it, and leaves other copies alone. */
async function quit(app: string, id: string): Promise<void> {
  const running: { pid: number; path: string }[] = JSON.parse(
    await jxa(
      'return JSON.stringify(apps.map((a) => ({ pid: a.processIdentifier, path: a.bundleURL.path.js })));',
      id,
    ),
  );
  const ours = running.filter((a) => realFolder(a.path) === realFolder(app)).map((a) => a.pid);
  for (const pid of ours)
    await jxa(
      'apps.filter((a) => a.processIdentifier == pid).forEach((a) => a.terminate);',
      id,
      `${pid}`,
    );
  const deadline = Date.now() + QUIT_WAIT_MS;
  while (ours.some(alive)) {
    if (Date.now() > deadline)
      throw new Error(
        'asyncPrompts was asked to quit but is still running, so nothing was changed. Quit it (right-click its tab) and run this again.',
      );
    await wait(100);
  }
}

/** Builds the app, then swaps it with the installed copy and opens it behind your work. */
export async function install(o: Place & { home: string }): Promise<string> {
  const { id = ID, folder = join(homedir(), 'Applications') } = o;
  const app = join(resolve(folder), APP);
  await ready(o.home);
  await isOurs(app, id);
  mkdirSync(dirname(app), { recursive: true });
  // Built next to its place, so a failed build leaves the installed copy as it was.
  const stage = mkdtempSync(join(dirname(app), '.asyncPrompts-'));
  try {
    const fresh = await build({ home: o.home, out: stage, id });
    await quit(app, id);
    rmSync(app, { recursive: true, force: true });
    renameSync(fresh, app);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  await run('open', ['-g', app]); // -g: the app you work in stays in front.
  return app;
}

/** Deletes the installed app and its own storage, after saying so. */
export async function remove(o: Place, say: (line: string) => void): Promise<void> {
  const {
    id = ID,
    folder = join(homedir(), 'Applications'),
    containers = join(homedir(), 'Library', 'Containers'),
  } = o;
  const app = join(resolve(folder), APP);
  const storage = join(containers, id);
  const installed = await isOurs(app, id);
  const stored = existsSync(storage);
  if (!installed && !stored) return say('The desktop app is not installed.');
  say('Deleting:');
  if (installed) say(`  ${app}`);
  if (stored) say(`  ${storage} (the app's own storage, with answers you haven't sent)`);
  if (installed) await quit(app, id);
  rmSync(app, { recursive: true, force: true });
  try {
    rmSync(storage, { recursive: true, force: true });
  } catch {
    throw new Error(
      `macOS did not let this terminal delete the app's storage. Move it to the Trash in Finder: ${storage}`,
    );
  }
  say('Done. Your cards are untouched.');
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { remove: { type: 'boolean' }, out: { type: 'string' } },
  });
  if (values.remove) return remove({}, console.log);
  const home = hubHome();
  if (values.out) return console.log(`Built ${await build({ home, out: values.out })}`);
  const app = await install({ home });
  console.log(`Installed ${app}. Its tab is at the right edge of your screen, near the top.`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)))
  await main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
