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
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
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
const APPLICATIONS = join(homedir(), 'Applications');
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

type Say = (line: string) => void;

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

/** All the app may do: connect to the hub's socket, see that its folder changed (names only),
 * and read a file you hand it yourself, as a picture you copied in Finder and paste. */
export function entitlements(sock: string, folder: string): string {
  return plist(`<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.files.user-selected.read-only</key><true/>
<key>com.apple.security.temporary-exception.sbpl</key><array>
<string>${xml(`(allow network-outbound ${literal(sock)})`)}</string>
<string>${xml(`(allow file-read* ${literal(folder)})`)}</string>
</array>`);
}

export function infoPlist(o: { id: string; sock: string; build: number; commit: string }): string {
  return plist(`<key>CFBundleIdentifier</key><string>${xml(o.id)}</string>
<key>CFBundleName</key><string>asyncPrompts</string>
<key>CFBundleExecutable</key><string>asyncPrompts</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleVersion</key><string>${o.build}</string>
<key>LSMinimumSystemVersion</key><string>26.0</string>
<key>LSUIElement</key><true/>
<key>AsyncPromptsSocket</key><string>${xml(o.sock)}</string>
<key>${COMMIT}</key><string>${xml(o.commit)}</string>`);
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
  if (f.swift === undefined)
    problems.push("Apple's command line tools are missing. Run: xcode-select --install");
  else if (!swift || !atLeast(swift, '6.2'))
    problems.push(
      `The desktop app needs Swift 6.2 or later; this Mac has ${swift ?? f.swift}. Update Apple's command line tools in System Settings > General > Software Update.`,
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

/** Undefined without Apple's tools: `swift` alone would then open Apple's installer window. */
async function swiftVersion(): Promise<string | undefined> {
  const tools = await run('xcode-select', ['-p']).catch(() => undefined);
  return tools === undefined ? undefined : run('swift', ['--version']);
}

const git = (...args: string[]) => run('git', ['-C', ROOT, ...args]);

/** Counts commits, so a later copy has a higher number. 0 in a copy without git history. */
const buildNumber = async () => Number(await git('rev-list', '--count', 'HEAD').catch(() => 0));

/** Info.plist's key for the commit an app was built from; copies from before it lack it. */
const COMMIT = 'AsyncPromptsCommit';

/** One of the values in an app's Info.plist. */
const infoOf = (app: string, key: string) =>
  run('plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]).catch(
    () => undefined,
  );

/** Is the installed app older than the last change to it here? Undefined if git can't tell. */
export async function installedApp(
  folder = APPLICATIONS,
): Promise<'none' | 'current' | 'old' | undefined> {
  const app = join(folder, APP);
  if (!existsSync(app)) return 'none';
  const built = await infoOf(app, COMMIT);
  if (built === undefined) return 'old';
  try {
    const last = await git('rev-list', '-1', 'HEAD', '--', 'desktop', 'scripts/desktop.ts');
    // How many of them the app lacks; fails for a commit that isn't in this copy.
    return (await git('rev-list', '--count', last, `^${built}`)) === '0' ? 'current' : 'old';
  } catch {
    return undefined;
  }
}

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
  ]).catch(() => undefined);
  if (!found)
    throw new Error(
      `${app} has no readable id, so it may not be ours. It was left alone. If you don't need it, move it to the Trash, then run this again.`,
    );
  if (found !== id) throw new Error(`${app} is another program (${found}). It was left alone.`);
  return true;
}

/** The data folder as macOS spells it. Stops if the app can't be built here. */
async function ready(path: string): Promise<string> {
  const home = realFolder(resolve(path));
  const mac = process.platform === 'darwin';
  const problems = checkSetup({
    platform: process.platform,
    macos: mac ? await run('sw_vers', ['-productVersion']) : '',
    swift: mac ? await swiftVersion() : undefined,
    sock: join(home, 'hub.sock'),
  });
  if (problems.length) throw new Error(problems.join('\n'));
  return home;
}

async function compile(): Promise<string> {
  const args = ['build', '-c', 'release', '--package-path', PACKAGE, '--product', 'App'];
  await show('swift', args);
  return join(await run('swift', [...args, '--show-bin-path']), 'App');
}

/** Puts `fresh` in the place of `app`, which waits at `old` until that worked. */
export function swap(fresh: string, app: string, old: string): void {
  const replaces = existsSync(app);
  if (replaces) renameSync(app, old);
  try {
    renameSync(fresh, app);
  } catch (error) {
    if (replaces) renameSync(old, app);
    throw error;
  }
}

/** Gives the app the unnamed signature ("-"): enough for macOS to apply the permissions. */
async function sign(app: string, permissions: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'asyncPrompts-'));
  try {
    const file = join(dir, 'app.entitlements');
    writeFileSync(file, permissions);
    const args = ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', file, app];
    await run('codesign', args);
    await run('codesign', ['--verify', '--strict', app]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs right before the old app makes place. What it returns runs if the swap then fails. */
type BeforeSwap = () => Promise<() => Promise<void>>;

/** Makes a signed app around `binary`, as `<out>/asyncPrompts.app`. `home` is spelled as macOS does. */
export async function pack(
  o: { binary: string; home: string; out: string; id: string },
  beforeSwap: BeforeSwap = async () => async () => {},
  say: Say = console.log,
): Promise<string> {
  const app = join(resolve(o.out), APP);
  const sock = join(o.home, 'hub.sock');
  mkdirSync(dirname(app), { recursive: true });
  const stage = mkdtempSync(join(dirname(app), '.asyncPrompts-'));
  const fresh = join(stage, APP);
  const old = join(stage, 'old.app');
  const cleanUp = () => {
    // Unless the old app could not be put back: then this is the only copy.
    if (existsSync(app) || !existsSync(old)) rmSync(stage, { recursive: true, force: true });
  };
  try {
    const contents = join(fresh, 'Contents');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    mkdirSync(join(contents, 'Resources'));
    copyFileSync(o.binary, join(contents, 'MacOS', 'asyncPrompts'));
    for (const font of FONTS)
      copyFileSync(join(ROOT, 'node_modules', font), join(contents, 'Resources', basename(font)));
    // Drawn from AppIcon.svg beside it, in every size macOS asks for.
    const icon = 'AppIcon.icns';
    copyFileSync(join(ROOT, 'desktop', icon), join(contents, 'Resources', icon));
    const info = infoPlist({
      id: o.id,
      sock,
      build: await buildNumber(),
      commit: await git('rev-parse', 'HEAD').catch(() => ''),
    });
    writeFileSync(join(contents, 'Info.plist'), info);
    await sign(fresh, entitlements(sock, o.home));
    const undo = await beforeSwap();
    await isOurs(app, o.id); // Asked again: building took a while.
    try {
      swap(fresh, app, old);
    } catch (error) {
      await undo();
      throw error;
    }
  } catch (error) {
    try {
      cleanUp();
    } catch {} // The first error says what went wrong.
    throw error;
  }
  try {
    cleanUp();
  } catch (error) {
    say(
      `The new copy is in place, but the old copy could not be deleted. Delete this folder yourself: ${stage}\n${(error as Error).message}`,
    );
  }
  return app;
}

/** Builds the app for the data folder `home`, as `<out>/asyncPrompts.app`. */
export async function build(
  o: { home: string; out: string; id?: string },
  beforeSwap?: BeforeSwap,
  say?: Say,
): Promise<string> {
  const { id = ID } = o;
  const app = join(resolve(o.out), APP);
  if (!existsSync(app) && lstatSync(app, { throwIfNoEntry: false }))
    throw new Error(`${app} is a link to something that is gone. Delete it and run this again.`);
  await isOurs(app, id);
  const home = await ready(o.home);
  ensureHome(home); // The app can't watch a folder that isn't there.
  return pack({ binary: await compile(), home, out: o.out, id }, beforeSwap, say);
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

type Running = { pid: number; path: string };

export const runningCopies = async (id: string): Promise<Running[]> =>
  JSON.parse(
    await jxa(
      'return JSON.stringify(apps.map((a) => ({ pid: a.processIdentifier, path: a.bundleURL.path.js })));',
      id,
    ),
  );

const isAt = (app: string) => (copy: Running) => realFolder(copy.path) === realFolder(app);

/**
 * Asks the app at this path to quit, and waits. Never forces it, and leaves
 * other copies alone. True if it was open.
 */
async function quit(app: string, id: string): Promise<boolean> {
  const pids = (await runningCopies(id)).filter(isAt(app)).map((copy) => copy.pid);
  for (const pid of pids)
    await jxa(
      'apps.filter((a) => a.processIdentifier == pid).forEach((a) => a.terminate);',
      id,
      `${pid}`,
    );
  const deadline = Date.now() + QUIT_WAIT_MS;
  while (pids.some(alive)) {
    if (Date.now() > deadline)
      throw new Error(
        'asyncPrompts was asked to quit but is still running, so nothing was changed. Quit it (right-click its tab) and run this again.',
      );
    await wait(100);
  }
  return pids.length > 0;
}

/** Says that the installed copy, if any, is replaced, then makes it quit. True if it was open. */
export async function makeWay(app: string, id: string, say: Say): Promise<boolean> {
  if (!(await isOurs(app, id))) return false;
  say(`Replacing ${app}. If it is open, it quits and opens again.`);
  return quit(app, id);
}

/** Opens the app behind your work: -g keeps the app you work in in front. */
const openBehind = (app: string) => run('open', ['-g', app]);

/** After a failed swap: opens the old copy, if it is back in its place. Only says so if it can't. */
export async function openAgain(app: string, say: Say, open = openBehind): Promise<void> {
  if (!existsSync(app)) return;
  const failed = 'The new copy could not be put in place';
  await open(app).then(
    () => say(`${failed}, so the old one is open again.`),
    (error: Error) => say(`${failed}. The old one is back, but did not open: ${error.message}`),
  );
}

/** Builds the app, swaps it with the installed copy and opens it behind your work. */
export async function install(o: Place & { home: string }, say: Say): Promise<string> {
  const { id = ID, folder = APPLICATIONS } = o;
  const target = join(resolve(folder), APP);
  const beforeSwap = async () => {
    const closed = await makeWay(target, id, say);
    return async () => {
      if (closed) await openAgain(target, say);
    };
  };
  const app = await build({ home: o.home, out: folder, id }, beforeSwap, say);
  await openBehind(app);
  return app;
}

/** Turns off "Open when you log in", which only the app itself can. */
async function forgetLogin(app: string, say: Say): Promise<void> {
  if ((await infoOf(app, COMMIT)) === undefined) return; // From before there was a switch.
  const program = join(app, 'Contents', 'MacOS', 'asyncPrompts');
  await promisify(execFile)(program, ['--forget-login'], { timeout: QUIT_WAIT_MS }).catch(() =>
    say(
      'If asyncPrompts opens when you log in, remove it in System Settings > General > Login Items.',
    ),
  );
}

/** Deletes the installed app and its own storage, after saying so. */
export async function remove(o: Place, say: Say, running = runningCopies): Promise<void> {
  const {
    id = ID,
    folder = APPLICATIONS,
    containers = join(homedir(), 'Library', 'Containers'),
  } = o;
  const app = join(resolve(folder), APP);
  const storage = join(containers, id);
  const installed = await isOurs(app, id);
  const stored = existsSync(storage);
  if (!installed && !stored) return say('The desktop app is not installed.');
  const other = (await running(id)).find((copy) => !isAt(app)(copy));
  if (other)
    throw new Error(
      `Another copy is open and uses the same storage: ${other.path}. Quit it (right-click its tab) and run this again. Nothing was deleted.`,
    );
  say('Deleting:');
  if (installed) say(`  ${app}`);
  if (stored) say(`  ${storage} (the app's own storage, with answers you haven't sent)`);
  if (installed) {
    await quit(app, id);
    await forgetLogin(app, say);
    if (await isOurs(app, id)) rmSync(app, { recursive: true });
  }
  try {
    // Looked for again: asking the app about the login items makes it.
    if (existsSync(storage)) rmSync(storage, { recursive: true });
  } catch (error) {
    throw new Error(
      `The app's storage could not be deleted. Move it to the Trash in Finder: ${storage}\n${(error as Error).message}`,
    );
  }
  say('Done. Your cards are untouched.');
}

/** What was asked for on the command line. */
export function options(args: string[], installFolder = APPLICATIONS) {
  const { values } = parseArgs({
    args,
    options: { remove: { type: 'boolean' }, out: { type: 'string' } },
  });
  if (values.out === '') throw new Error('--out needs a folder.');
  if (values.out && realFolder(resolve(values.out)) === realFolder(installFolder))
    throw new Error(`To install in ${installFolder}, use: npm run desktop (without --out)`);
  return values;
}

async function main(): Promise<void> {
  const { remove: removing, out } = options(process.argv.slice(2));
  if (removing) return remove({}, console.log);
  const home = hubHome();
  if (out !== undefined) return console.log(`Built ${await build({ home, out })}`);
  const app = await install({ home }, console.log);
  console.log(`Installed ${app}. Its tab is at the right edge of your screen, near the top.`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)))
  await main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
