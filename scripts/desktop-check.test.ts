/**
 * The built Mac app against a real hub, both in temporary folders:
 *
 *   npm run desktop:check
 *
 * It builds the app and shows its tab and window for a few seconds, so `npm test` skips it.
 */
import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item, Message } from '../src/core/types.js';
import { HubClient, type PushHandler } from '../src/hub/client.js';
import { DESK_VERSION } from '../src/hub/desk.js';
import { PROTOCOL_VERSION, writeLine } from '../src/hub/protocol.js';
import { ensureHub } from '../src/hub/spawn.js';
import { APP, build, entitlements, install, remove, runningCopies } from './desktop.js';
import { allChecks } from './desktop-check-all.js';
import { bigChecks } from './desktop-check-big.js';
import { darkChecks } from './desktop-check-dark.js';
import { listChecks } from './desktop-check-lists.js';
import { messageChecks } from './desktop-check-message.js';
import { pictureChecks } from './desktop-check-pictures.js';
import { placeChecks } from './desktop-check-places.js';
import { stackChecks, type World } from './desktop-check-stack.js';
import { type AppState, binaryOf, DrivenApp } from './desktop-driver.js';
import {
  checkFolderPrefix,
  OTHERS_WAIT_MS,
  removeLeftovers,
  waitForOthers,
} from './desktop-leftovers.js';

const ID = 'io.github.ankitkumar746.asyncprompts.check';
const SLOW = 300_000;
/** The menu line that lets captures show the tab. */
const CAPTURES = 'Show icon in screenshots and recordings';
/** An empty folder macOS makes for every sandboxed app. */
const scripts = join(homedir(), 'Library', 'Application Scripts', ID);
const skipped =
  process.platform !== 'darwin'
    ? 'needs a Mac'
    : !process.env.DESKTOP_CHECK && 'builds the Mac app: npm run desktop:check';

/** The checks of the cards' window press buttons of several cards at once, so these must fit. */
const ROOM = 900;
function shortScreen(): string | false {
  const code = "ObjC.import('AppKit'); $.NSScreen.mainScreen.visibleFrame.size.height";
  const room = Number(execFileSync('osascript', ['-l', 'JavaScript', '-e', code]).toString());
  return !(room >= ROOM) && `needs a screen with ${ROOM} points of room, this one has ${room}`;
}
/** Why the checks of the cards' window can't run. */
const noWindow = skipped || shortScreen();

let dir: string;
let home: string;
let app: string;
/** A saved card, where the hub keeps it. */
let saved: string;
let hub: ChildProcess;
const started: ChildProcess[] = [];
const sessions: HubClient[] = [];

async function startHub(): Promise<void> {
  await ensureHub(home, {
    timeoutMs: 30_000,
    onSpawn: (child) => {
      hub = child;
      started.push(child);
    },
  });
}

/** Ends a process of ours, and waits until it is gone. */
async function end(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill(signal);
  await exited;
}

/**
 * A Claude session in a project of its own, with the given cards. With `onPush`
 * it also hears what you say while it runs.
 */
async function ask(
  name: string,
  items: object[],
  onPush?: PushHandler,
): Promise<{ key: string; client: HubClient }> {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const client = new HubClient();
  sessions.push(client);
  if (onPush) client.onPush(onPush);
  await client.connect(join(home, 'hub.sock'));
  const { projectKey } = await client.hello({
    protocol: PROTOCOL_VERSION,
    sessionId: randomUUID(),
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    roots: [folder],
    delivery: onPush ? 'channel' : 'poll',
    sessionName: name,
    allowOpen: false,
  });
  await call(client, folder, 'ask', { items });
  return { key: projectKey, client };
}

/** A made-up card, a question unless told otherwise. */
const card = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  kind: 'question',
  title: `Question ${id}?`,
  background: 'A made-up card for a test.',
  priority: 'P3',
  priority_reason: 'Nothing waits for it.',
  ...more,
});

async function call(
  client: HubClient,
  folder: string,
  tool: Parameters<HubClient['call']>[0],
  args: Record<string, unknown>,
): Promise<void> {
  const result = await client.call(tool, args, [folder], new AbortController().signal);
  expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
}

/** Answers a card as the app will, over the hub's socket. */
async function answer(project: string, item: string): Promise<void> {
  const socket: Socket = createConnection(join(home, 'hub.sock'));
  const lines = createInterface({ input: socket });
  const action = { do: 'reply', item, input: { clientId: randomUUID(), text: 'Yes.' } };
  writeLine(socket, { t: 'desk', id: 1, desk: DESK_VERSION });
  writeLine(socket, { t: 'do', id: 2, project, action });
  for await (const line of lines) {
    const message = JSON.parse(line);
    if (message.t !== 'reply' || message.id !== 2) continue;
    expect(message.ok, line).toBe(true);
    break;
  }
  socket.destroy();
}

/** A PNG of about 5 MB: noise, which can't be made smaller. */
function largePng(): Buffer {
  const side = 1290;
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const around = Buffer.alloc(8);
    around.writeUInt32BE(data.length, 0);
    around.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([around.subarray(0, 4), body, around.subarray(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2], 8); // 8 bits each of red, green and blue
  const rows = randomBytes(side * (1 + 3 * side));
  for (let y = 0; y < side; y++) rows[y * (1 + 3 * side)] = 0; // no filter
  const start = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.of())];
  return Buffer.concat([start, ...parts]);
}

/** What the app's own test prints, and how it exits. */
function selfTest(
  bundle: string,
  yours = fileURLToPath(import.meta.url),
): Promise<{ line: string; code: unknown }> {
  const { port } = JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
  return new Promise((done) => {
    const args = ['--self-test', `${port}`, yours, saved];
    execFile(binaryOf(bundle), args, { timeout: 20_000 }, (error, stdout) =>
      done({ line: stdout.trim(), code: error ? error.code : 0 }),
    );
  });
}

/** Where the last test installs; macOS opens that copy, so it outlives an interrupted check. */
const installFolder = (dir: string) => join(dir, 'Installed');

/** Quits and removes the apps in a check's folder, and the storage macOS made when they ran. */
async function forgetApp(dir: string): Promise<void> {
  const installed = installFolder(dir);
  if (existsSync(installed)) {
    chmodSync(installed, 0o700); // The last test takes this away for a moment.
    await remove({ id: ID, folder: installed }, () => {});
  }
  await remove({ id: ID, folder: join(dir, 'app') }, () => {});
  if (existsSync(scripts)) rmdirSync(scripts);
}

beforeAll(async () => {
  if (skipped) return;
  vi.stubEnv('ASYNC_PROMPTS_PORT', '0'); // any free one
  const tmp = realpathSync(tmpdir());
  const mine = mkdtempSync(join(tmp, checkFolderPrefix));
  await waitForOthers(mine, console.warn).catch((error) => {
    rmSync(mine, { recursive: true });
    throw error;
  });
  dir = mine;
  await removeLeftovers(tmp, console.warn, forgetApp, dir);
  home = join(dir, 'home');
  app = await build({ home, out: join(dir, 'app'), id: ID });
  await startHub();
  const { key } = await ask('shop', [card('a'), card('b')]);
  saved = join(home, 'projects', key, 'state.json');
  await vi.waitFor(() => expect(existsSync(saved)).toBe(true), 10_000);
}, SLOW + OTHERS_WAIT_MS);

afterAll(async () => {
  if (skipped || !dir) return;
  for (const client of sessions) client.close();
  for (const child of started) await end(child);
  vi.unstubAllEnvs();
  // If that fails the folder stays, for the next check to try again.
  await forgetApp(dir).then(() => rmSync(dir, { recursive: true, force: true }), console.warn);
}, SLOW);

describe('the built Mac app', () => {
  beforeEach(({ skip }) => skip(Boolean(skipped), skipped || undefined));

  it('is signed with exactly the permissions written here', () => {
    const args = ['-d', '--entitlements', '-', '--xml', app];
    const json = (input: string) =>
      JSON.parse(
        execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input }).toString(),
      );
    const signed = execFileSync('codesign', args, { encoding: 'utf8', stdio: 'pipe' });
    expect(json(signed)).toEqual(json(entitlements(join(home, 'hub.sock'), home)));
  });

  it('reaches the hub, and macOS refuses it everything else', { timeout: SLOW }, async () => {
    expect(await selfTest(app)).toEqual({
      line: 'socket yes, network no, home file no, saved cards no',
      code: 0,
    });
  });

  it('can do all of it without the sandbox, so the test above can fail', {
    timeout: SLOW,
  }, async () => {
    const open = join(dir, 'open', APP);
    cpSync(app, open, { recursive: true });
    execFileSync('codesign', ['--force', '--sign', '-', open], { stdio: 'pipe' });
    expect(await selfTest(open)).toEqual({
      line: 'socket yes, network yes, home file yes, saved cards yes',
      code: 1,
    });
    // A named pipe without a writer holds up a plain open for good.
    const pipe = join(dir, 'pipe');
    execFileSync('mkfifo', [pipe]);
    expect((await selfTest(open, pipe)).line).toContain('home file yes');
  });

  it('shows the number of waiting cards, and fades while the hub is away', {
    timeout: SLOW,
  }, async () => {
    const tab = spawn(binaryOf(app), ['--print-state'], { stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(tab);
    const seen: string[] = [];
    createInterface({ input: tab.stdout }).on('line', (line) => seen.push(line));
    const shows = (line: string) =>
      vi.waitFor(() => expect(seen.at(-1)).toBe(line), { timeout: 30_000, interval: 50 });

    await shows('tab 2: 2 waiting for you');
    const { key } = await ask('blog', [card('c')]);
    await shows('tab 3: 3 waiting for you');
    await answer(key, 'c');
    await shows('tab 2: 2 waiting for you');
    await end(hub);
    await shows('tab faded: Starts with your next Claude Code session');
    await startHub();
    await shows('tab 2: 2 waiting for you');
    await end(tab);
    console.log(seen.join('\n'));
  });

  it("opens the old copy again when the new one can't be put in place", {
    timeout: SLOW,
  }, async () => {
    const folder = installFolder(dir);
    const place = { id: ID, folder, home };
    const installed = await install(place, () => {});
    const said: string[] = [];
    try {
      const again = install(place, (line) => {
        said.push(line);
        if (line.startsWith('Replacing')) chmodSync(folder, 0o500);
      });
      await expect(again).rejects.toThrow(/EACCES/);
      expect(said.join('\n')).toContain('the old one is open again');
      await vi.waitFor(async () =>
        expect((await runningCopies(ID)).map((copy) => realpathSync(copy.path))).toEqual([
          installed,
        ]),
      );
    } finally {
      chmodSync(folder, 0o700);
      await remove({ id: ID, folder }, () => {});
    }
  });

  it('takes orders from a script only for a hub in a temporary folder', {
    timeout: SLOW,
  }, async () => {
    const other = join(dir, 'other', APP);
    cpSync(app, other, { recursive: true });
    const plist = join(other, 'Contents', 'Info.plist');
    const socket = '/nowhere/hub.sock';
    execFileSync('plutil', ['-replace', 'AsyncPromptsSocket', '-string', socket, plist]);
    execFileSync('codesign', ['--force', '--sign', '-', other], { stdio: 'pipe' });
    const driven = new DrivenApp(other);
    started.push(driven.process);
    const code = await new Promise((done) => driven.process.once('close', done));
    expect(code).toBe(1);
    expect(driven.said).toEqual([
      '--check is only for an app built for a hub in a temporary folder',
    ]);
  });
});

// Before anything has chosen "All cards", so it also shows what comes first.
const world: World = {
  dir: () => dir,
  home: () => home,
  app: () => app,
  skipped: noWindow,
  ask,
  call,
  card,
  stopHub: () => end(hub),
  holdHub: () => void hub.kill('SIGSTOP'),
  releaseHub: () => void hub.kill('SIGCONT'),
  startHub,
  largePicture: () => {
    const file = join(dir, 'stack-large.png');
    writeFileSync(file, largePng());
    return file;
  },
};
stackChecks(world);
listChecks(world);
messageChecks(world);
pictureChecks(world);
bigChecks(world);
placeChecks(world);
darkChecks(world);
allChecks(world);

describe("the cards' window, with all cards in a list", () => {
  let driven: DrivenApp;
  let claude: HubClient;
  let folder: string;
  let store: string;

  const choices = [
    { id: 'one', label: 'One' },
    { id: 'two', label: 'Two' },
  ];
  const cards = [
    card('single', { kind: 'single_choice', options: choices, allow_other: true }),
    card('multi', { kind: 'multi_choice', options: choices }),
    card('other', { kind: 'single_choice', options: choices, allow_other: true }),
    card('verdict', { kind: 'suggestion' }),
    card('text'),
    card('result', { kind: 'result' }),
  ];

  /** The card as the hub has saved it. */
  const stored = (id: string): Item | undefined =>
    JSON.parse(readFileSync(store, 'utf8')).items.find((item: Item) => item.id === id);
  /** What the person has said on it. */
  const answers = (id: string): Message[] =>
    (stored(id)?.thread ?? []).filter((message) => message.author === 'human');
  const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
    vi.waitFor(check, { timeout, interval: 50 });
  const state = (check: (state: AppState) => unknown) =>
    until(async () => check(await driven.state()));

  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  /** A row of a picture; nothing for one without words. */
  type Row = Buffer | undefined;
  interface Picture {
    /** From the top. A pixel starts with blue, green and red. */
    rows: Buffer[];
    width: number;
  }

  /** The list as it is on screen, also what lies below the window's edge. */
  async function list(): Promise<Picture> {
    const order = { width: 0, height: 0, bright: false, floor: 0, scale: 1, live: true };
    const [png, bmp] = [join(dir, 'list.png'), join(dir, 'list.bmp')];
    writeFileSync(png, Buffer.from(await driven.tell('picture', { picture: order }), 'base64'));
    execFileSync('sips', ['-s', 'format', 'bmp', png, '--out', bmp], { stdio: 'pipe' });
    const file = readFileSync(bmp);
    const [start, width, height] = [10, 18, 22].map((at) => file.readInt32LE(at)) as [
      number,
      number,
      number,
    ];
    const bytes = file.readUInt16LE(28) / 8;
    const line = Math.ceil((width * bytes) / 4) * 4;
    const rows = Array.from({ length: Math.abs(height) }, (_, i) =>
      file.subarray(start + i * line, start + i * line + width * bytes),
    );
    return { rows: height > 0 ? rows.reverse() : rows, width };
  }

  /** The middle of each blue button, from the top. */
  function buttons({ rows, width }: Picture): { x: number; y: number }[] {
    const x = width - 78; // beside its words
    const isBlue = (row: Buffer) => {
      const [blue = 0, , red = 0] = row.subarray(x * (row.length / width));
      return blue - red > 120;
    };
    const runs: number[][] = [];
    rows.forEach((row, y) => {
      if (!isBlue(row)) return;
      if (runs.at(-1)?.at(-1) === y - 1) runs.at(-1)?.push(y);
      else runs.push([y]);
    });
    return runs
      .filter((run) => run.length > 50)
      .map((run) => ({ x, y: run[Math.floor(run.length / 2)] as number }));
  }

  /** The middle of each line that has blue words at its start, from the top. */
  function blueLines({ rows, width }: Picture): number[] {
    const isBlue = (row: Buffer) => {
      const bytes = row.length / width;
      for (let x = 64; x < 300; x++) {
        const [blue = 0, , red = 0] = row.subarray(x * bytes);
        if (blue - red > 120) return true;
      }
      return false;
    };
    const runs: [number, number][] = [];
    rows.forEach((row, y) => {
      if (!isBlue(row)) return;
      const last = runs.at(-1);
      if (last && y - last[1] < 8) last[1] = y;
      else runs.push([y, y]);
    });
    return runs.map(([from, to]) => Math.round((from + to) / 2));
  }

  /** Puts the cursor in the first field with this hint, once it is there. */
  const cursorIn = (hint: string) =>
    until(async () => expect(await driven.tell('focus', { text: hint })).toBe('true'));

  /** Shows a project, once the app has heard of it. */
  const show = (project: string) =>
    until(async () => {
      await driven.tell('show', { text: project });
      expect((await driven.state()).project).toBe(project);
    });

  async function start(): Promise<void> {
    driven = new DrivenApp(app);
    started.push(driven.process);
    await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
    await driven.tell('arrange', { text: 'all' });
    await driven.tell('open all');
  }

  beforeAll(async () => {
    if (noWindow) return;
    folder = join(dir, 'window');
    const { key, client } = await ask('window', cards);
    claude = client;
    store = join(home, 'projects', key, 'state.json');
    await until(() => expect(existsSync(store)).toBe(true));
    await start();
  }, SLOW);

  afterAll(async () => {
    if (!noWindow) await driven?.quit();
  });

  beforeEach(({ skip }) => skip(Boolean(noWindow), noWindow || undefined));

  it('is drawn like any window, but does not cover your screen', async () => {
    if (process.env.DESKTOP_CHECK_SEEN) return;
    await driven.tell('click');
    await state((now) => {
      expect(now.opacity).toBeCloseTo(0.002, 3);
      expect(now.isDrawn).toBe(true);
    });
    await driven.tell('click');
    await state((now) => expect(now.isVisible).toBe(false));
  });

  it('opens and closes with a click on the tab and with the shortcut', async () => {
    const number = driven.said.at(-1);
    for (const way of ['click', 'shortcut']) {
      await driven.tell(way);
      await state((now) => expect(now).toMatchObject({ isOpen: true, isVisible: true }));
      await driven.tell(way);
      await state((now) => expect(now).toMatchObject({ isOpen: false, isVisible: false }));
    }
    expect(driven.said.at(-1)).toBe(number);
  });

  it('goes along the edges of the screen when you drag its tab, and stays there', async () => {
    const drag = (...moments: number[]) => driven.tell('drag the tab', { moments });
    /** For the eye, with ALL_PICTURES=<folder>. */
    const keepTab = async (name: string) => {
      const folder = process.env.ALL_PICTURES;
      if (!folder) return;
      const png = await driven.tell('tab picture');
      writeFileSync(join(folder, `tab-${name}.png`), Buffer.from(png, 'base64'));
    };
    const before = await driven.state();
    await keepTab('right');
    expect(before).toMatchObject({ tabEdge: 'right', isOpen: false, showsTab: true });
    expect(before.tab[1]).toBe(0);

    const edges = [
      ['left', 0, [0.4, 0.5, 0.01, 0.5]],
      ['top', 2, [0.3, 0.2, 0.3, 0.01]],
      ['bottom', 3, [0.6, 0.8, 0.6, 0.99]],
    ] as const;
    for (const [edge, side, way] of edges) {
      await drag(...way);
      const now = await driven.state();
      expect(now).toMatchObject({ tabEdge: edge, isOpen: false, showsTab: true });
      expect(now.tab[side]).toBeCloseTo(0, 1);
      await keepTab(edge);
      // Out of the cards' way while they are open.
      await driven.tell('click');
      await state((open) => expect(open).toMatchObject({ isOpen: true, showsTab: false }));
      await driven.tell('click');
      await state((shut) => expect(shut).toMatchObject({ isOpen: false, showsTab: true }));
    }

    // It is there again after a restart.
    const { tab } = await driven.state();
    await driven.quit();
    await start();
    expect(await driven.state()).toMatchObject({ tabEdge: 'bottom', tab });

    await drag(0.99, 0.1);
    expect(await driven.state()).toMatchObject({ tabEdge: 'right', isOpen: false });
    // Pressed without moving, it is still a button.
    await drag();
    await state((now) => expect(now).toMatchObject({ isOpen: true, showsTab: true }));
    await drag();
    await state((now) => expect(now.isOpen).toBe(false));
  });

  /** The lines of the tab's own menu; with a text, that line is pressed. */
  const menu = async (text = '') => (await driven.tell('menu', { text })).split(' | ');

  it('offers to open when you log in, off until you say so', async () => {
    const line = 'Open when you log in';
    expect(await menu()).toEqual([line, CAPTURES, 'Light or dark', 'Quit']);
    await menu(line);
    expect(await menu()).toEqual([`✓ ${line}`, CAPTURES, 'Light or dark', 'Quit']);
    await menu(line);
    expect((await menu())[0]).toBe(line);
  });

  it('keeps the tab out of screenshots and recordings until you say so', async () => {
    const isCaptured = (isTabCaptured: boolean) =>
      state((now) => expect(now).toMatchObject({ showsTab: true, isTabCaptured }));
    expect((await menu())[1]).toBe(CAPTURES);
    await isCaptured(false);
    await menu(CAPTURES);
    expect((await menu())[1]).toBe(`✓ ${CAPTURES}`);
    await isCaptured(true);

    // Your choice is there again after a restart.
    await driven.quit();
    await start();
    expect((await menu())[1]).toBe(`✓ ${CAPTURES}`);
    await isCaptured(true);
    await menu(CAPTURES);
    expect((await menu())[1]).toBe(CAPTURES);
    await isCaptured(false);
  });

  it('draws a picture of itself without disturbing the window', async () => {
    await driven.tell('click');
    await driven.tell('show', { text: 'window' });
    await state((now) => expect(now.onScreen).not.toEqual([]));
    const { onScreen } = await driven.state();
    const order = { width: 900, height: 700, bright: true, floor: 36, scale: 1, live: false };
    const png = Buffer.from(await driven.tell('picture', { picture: order }), 'base64');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([900, 700]);
    expect((await driven.state()).onScreen).toEqual(onScreen);
    await driven.tell('click');
  });

  it('answers every kind of card once', async () => {
    await driven.tell('click');
    await driven.tell('show', { text: 'window' });
    await state((now) => expect(now.whole).toEqual(expect.arrayContaining(['single', 'text'])));

    await driven.tell('pick', { card: 'single', text: 'two' });
    await driven.tell('write', { card: 'single', text: 'With a note.' });
    await driven.tell('pick', { card: 'multi', text: 'one' });
    await driven.tell('pick', { card: 'multi', text: 'two' });
    await driven.tell('other', { card: 'other', text: 'Neither' });
    await driven.tell('pick', { card: 'verdict', text: 'reject' });
    await driven.tell('write', { card: 'text', text: 'In words.' });
    // A second press sends nothing more.
    for (const { id } of cards) {
      await driven.tell('send', { card: id });
      await driven.tell('send', { card: id });
    }
    await until(() => expect(cards.map(({ id }) => answers(id).length)).toEqual(Array(6).fill(1)));
    const said = (id: string) => answers(id)[0];
    expect(said('single')).toMatchObject({ choices: [{ id: 'two' }], text: 'With a note.' });
    expect(said('multi')).toMatchObject({ choices: [{ id: 'one' }, { id: 'two' }] });
    expect(said('other')).toMatchObject({ other: 'Neither' });
    expect(said('verdict')).toMatchObject({ verdict: 'reject' });
    expect(said('text')).toMatchObject({ text: 'In words.' });
    await state((now) => expect(now).toMatchObject({ needs: [], drafts: {}, errors: {} }));
  });

  it('agrees to a proposal, and keeps another one open', async () => {
    for (const id of ['text', 'multi']) {
      await call(claude, folder, 'resolve', { item_id: id, action: 'propose', summary: 'Done.' });
    }
    await state((now) => expect(now.needs.toSorted()).toEqual(['multi', 'text']));
    await driven.tell('agree', { card: 'text' });
    await driven.tell('keep open', { card: 'multi' });
    await until(() => {
      expect(stored('text')?.resolution.state).toBe('resolved');
      expect(stored('multi')?.resolution.state).toBe('open');
    });
  });

  it('gives a key to the field you type in, and never sends with Return alone', async () => {
    await call(claude, folder, 'ask', { items: [card('keys')] });
    await state((now) => expect(now.onScreen).toContain('keys'));
    await cursorIn('Your answer…');
    for (const key of ['x', 'return', 'x']) await driven.tell('key', { text: key });
    await state((now) => expect(now.drafts.keys?.text).toBe('x\nx'));
    expect(answers('keys')).toEqual([]);
    await driven.tell('key', { text: 'command return' });
    await until(() => expect(answers('keys').map(({ text }) => text)).toEqual(['x\nx']));
  });

  it('lets you write on while the card moves to another section', async () => {
    await call(claude, folder, 'ask', { items: [card('moving')] });
    await state((now) => expect(now.onScreen).toContain('moving'));
    await cursorIn('Your answer…');
    await driven.tell('key', { text: 'x' });
    const working = { item_id: 'moving', text: 'On it.', status: 'working' };
    await call(claude, folder, 'reply', working);
    await state((now) => expect(now.working).toContain('moving'));
    expect((await driven.state()).sections['Needs you']).toContain('moving');
    await driven.tell('key', { text: 'x' });
    await state((now) => expect(now.drafts.moving?.text).toBe('xx'));
    expect((await driven.state()).onScreen).toContain('moving');
    await driven.tell('key', { text: 'command return' });
    await until(() => expect(answers('moving').map(({ text }) => text)).toEqual(['xx']));
    await state((now) => expect(now.sections['Claude is working']).toContain('moving'));
  });

  it('shows every option of a card that can be sent', async () => {
    const options = Array.from({ length: 14 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` }));
    await ask('many', [
      card('many', { kind: 'multi_choice', options, background: 'Long. '.repeat(90) }),
    ]);
    await show('many');
    await state((now) => expect(now.onScreen).toEqual(['many']));
    await driven.tell('pick', { card: 'many', text: 'o0' }); // Send is enabled now
    await pause(500);
    let before = await list();
    let end = 0;
    // The right half has the scroll bar, which comes and goes.
    const left = (row: Buffer | undefined) =>
      Buffer.from(row ?? []).subarray(0, (row?.length ?? 0) / 2);
    for (const { id } of options.slice(1)) {
      await driven.tell('pick', { card: 'many', text: id });
      let changed: number[] = [];
      const picture = await until(async () => {
        const now = await list();
        changed = now.rows.flatMap((row, y) => (left(row).equals(left(before.rows[y])) ? [] : [y]));
        expect(changed.length).toBeGreaterThan(40);
        return now;
      });
      expect(changed[0], id).toBeGreaterThan(end);
      end = changed.at(-1) as number;
      before = picture;
    }
    await driven.tell('show', { text: 'window' });
  }, 60_000);

  it('never answers the next card with the second click of a double-click', async () => {
    const { key, client } = await ask(
      'clicks',
      ['one', 'two', 'three'].map((id) => card(id, { kind: 'result' })),
    );
    const there = join(home, 'projects', key, 'state.json');
    const answered = () =>
      JSON.parse(readFileSync(there, 'utf8'))
        .items.filter((item: Item) => item.thread.some(({ author }) => author === 'human'))
        .map((item: Item) => item.id);
    await show('clicks');
    await state((now) => expect(now.onScreen).toEqual(['one', 'three', 'two']));
    await pause(500);
    const { x, y } = await until(async () => buttons(await list())[0] ?? expect.fail('no button'));

    await driven.tell('mouse', { mouse: { x, y, click: 1 } });
    await state((now) => expect(now.needs).toEqual(['two', 'three']));
    await driven.tell('mouse', { mouse: { x, y, click: 2 } });
    await driven.tell('mouse', { mouse: { x, y, click: 1 } }); // too soon as well
    await pause(700);
    expect(answered()).toEqual(['one']);

    await driven.tell('mouse', { mouse: { x, y, click: 1 } });
    await until(() => expect(answered()).toEqual(['one', 'two']));
    client.close();
    await driven.tell('show', { text: 'window' });
  }, 30_000);

  it('takes a click right after scrolling, but none when the list moved by itself', async () => {
    const names = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const { key, client } = await ask(
      'glide',
      names.map((id) => card(id, { kind: 'result' })),
    );
    const there = join(home, 'projects', key, 'state.json');
    const answered = () =>
      JSON.parse(readFileSync(there, 'utf8'))
        .items.filter((item: Item) => item.thread.some(({ author }) => author === 'human'))
        .map((item: Item) => item.id);
    // The list learns how long it is only on the way.
    const toTheEnd = async () => {
      let before = -1;
      for (let now = 0; now > before; now = (await driven.state()).scrolled) {
        before = now;
        for (let i = 0; i < 4; i++) await driven.tell('wheel', { text: '500' });
        await pause(40);
      }
    };
    await show('glide');
    await state((now) => expect(now.onScreen).toContain('1'));
    await pause(500);
    const [first, second] = buttons(await list());
    if (!first || !second) return expect.fail('no buttons');
    // All are as tall. The last one is built only when the list gets there.
    const last = { ...first, y: first.y + 7 * (second.y - first.y) };
    await toTheEnd();
    await driven.tell('mouse', { mouse: { ...last, click: 1 } });
    await until(() => expect(answered()).toEqual(['8']));

    // Now the list is shorter than it was, and has to scroll back.
    await pause(500);
    await toTheEnd();
    await pause(500);
    const { scrolled } = await driven.state();
    const above = buttons(await list()).at(-2) ?? expect.fail('no button');
    await driven.tell('send', { card: '7' });
    await state((now) => {
      expect(now.working).toContain('7');
      expect(now.scrolled).toBeLessThan(scrolled);
    });
    await driven.tell('mouse', { mouse: { ...above, click: 1 } });
    await until(async () => expect(buttons(await list()).map(({ y }) => y)).not.toContain(above.y));
    await pause(700);
    expect(answered()).toEqual(['7', '8']);
    expect(buttons(await list()).map(({ y }) => y)).toContain(above.y); // no longer dimmed
    // Nor when it comes into view again.
    for (const way of ['-500', '500']) {
      for (let i = 0; i < 4; i++) await driven.tell('wheel', { text: way });
      await pause(60);
    }
    expect(buttons(await list()).map(({ y }) => y)).toContain(above.y);
    await pause(500);
    await driven.tell('mouse', { mouse: { ...above, click: 1 } });
    await until(() => expect(answered()).toEqual(['6', '7', '8']));
    client.close();
    await show('window');
  }, 30_000);

  // Proves what you see, not the `version` in ListView's `Place`: it passes without that
  // too, because SwiftUI builds the new card elsewhere and moves it, which `PressRule`
  // notices by itself. `version` is there in case a card is built in its place at once.
  it('takes no click on a card that came up because the one above got shorter', async () => {
    const options = Array.from({ length: 14 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` }));
    const result = { kind: 'result' };
    await ask('three', [card('1', result), card('2', result), card('3', result)]);
    await show('three');
    await state((now) => expect(now.onScreen).toEqual(['1', '2', '3']));
    await pause(500);
    const third = buttons(await list())[2] ?? expect.fail('no button');

    const tall = { kind: 'multi_choice', options };
    const { client } = await ask('shorter', [
      card('1', tall),
      card('2', result),
      card('3', result),
    ]);
    await show('shorter');
    await state((now) => expect(now.needs).toEqual(['1', '2', '3']));
    await pause(500);
    expect((await driven.state()).onScreen).not.toContain('3'); // not built yet
    await call(client, join(dir, 'shorter'), 'ask', { items: [card('1', result)] });
    await state((now) => expect(now.onScreen).toContain('3'));
    await driven.tell('mouse', { mouse: { ...third, click: 1 } });
    await until(async () => expect(buttons(await list()).map(({ y }) => y)).not.toContain(third.y));
    await pause(700);
    expect((await driven.state()).needs).toEqual(['1', '2', '3']);
    await driven.tell('mouse', { mouse: { ...third, click: 1 } });
    await state((now) => expect(now.needs).toEqual(['1', '2']));
    client.close();
    await show('window');
  }, 20_000);

  it('lets go of a card you wrote on once you scrolled away from it', async () => {
    const names = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const { client } = await ask(
      'away',
      names.map((id) => card(id)),
    );
    await show('away');
    await state((now) => expect(now.onScreen).toContain('1'));
    await cursorIn('Your answer…');
    await driven.tell('key', { text: 'x' });
    await state((now) => expect(now.drafts['1']?.text).toBe('x'));
    for (let i = 0; i < 9; i++) await driven.tell('wheel', { text: '500' });
    await state((now) => expect(now.onScreen).not.toContain('1'));
    await call(client, join(dir, 'away'), 'reply', {
      item_id: '1',
      text: 'On it.',
      status: 'working',
    });
    await state((now) => expect(now.sections['Claude is working']).toEqual(['1']));
    expect((await driven.state()).drafts['1']?.text).toBe('x');
    client.close();
    await show('window');
  }, 20_000);

  it('sends with Command+Return only a card you chose, by a click into its field', async () => {
    const kind = { kind: 'result' };
    const { key, client } = await ask('chosen', [card('first', kind), card('second', kind)]);
    const there = join(home, 'projects', key, 'state.json');
    await driven.tell('click');
    await driven.tell('click');
    await show('chosen');
    await state((now) => expect(now.onScreen).toEqual(['first', 'second']));
    expect(await driven.state()).toMatchObject({ hasCursor: false });
    await driven.tell('key', { text: 'command return' });
    await cursorIn('Add a note…'); // as macOS might, by itself
    await driven.tell('key', { text: 'command return' });
    await pause(300);
    expect((await driven.state()).needs).toEqual(['first', 'second']);

    const { y } = await until(async () => buttons(await list())[1] ?? expect.fail('no button'));
    await driven.tell('mouse', { mouse: { x: 200, y, click: 1 } });
    await state((now) => expect(now).toMatchObject({ marked: 'second', hasCursor: true }));
    await driven.tell('key', { text: 'command return' });
    await state((now) => expect(now.needs).toEqual(['first']));
    await until(() =>
      expect(
        JSON.parse(readFileSync(there, 'utf8')).items.map((i: Item) => i.thread.length),
      ).toEqual([1, 2]),
    );
    client.close();
    await show('window');
  }, 30_000);

  it('keeps the closed window for a moment, out of use, and opens it again as it was', async () => {
    await call(claude, folder, 'ask', { items: [card('kept')] });
    await state((now) => expect(now.onScreen).toContain('kept'));
    await cursorIn('Your answer…');
    await driven.tell('key', { text: 'x' });
    const before = await driven.state();
    await driven.tell('click');
    await state((now) => expect(now).toMatchObject({ isVisible: false, onScreen: [] }));
    await cursorIn('Your answer…'); // even so, it takes no letters
    // The first one would only replace the same letter, which is selected.
    for (const key of ['x', 'x', 'command return', 'escape'])
      await driven.tell('key', { text: key });
    const closed = await driven.state();
    expect(closed.window).toBe(before.window);
    expect(closed.drafts).toEqual(before.drafts);

    await driven.tell('click');
    await state((now) => expect(now.onScreen).toEqual(before.onScreen));
    expect(await driven.state()).toMatchObject({ window: before.window, hasCursor: false });
    await driven.tell('key', { text: 'command return' });
    await until(() => expect(answers('kept').map(({ text }) => text)).toEqual(['x']));

    // Closed and opened while it still fades.
    await driven.tell('click');
    await driven.tell('click');
    await pause(400);
    expect(await driven.state()).toMatchObject({ window: before.window, isVisible: true });
  }, 20_000);

  it('makes a new window when the Dock or the screen has changed', async () => {
    const { window, onScreen } = await driven.state();
    await driven.tell('click');
    await driven.tell('move the Dock');
    await driven.tell('click');
    await state((now) => expect(now.onScreen).toEqual(onScreen));
    const now = await driven.state();
    expect(now.window).not.toBe(window);
    expect(now.isVisible).toBe(true);
  });

  it('scrolls the list with the arrow and page keys, unless you are in a text', async () => {
    const names = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const { client } = await ask(
      'tall',
      names.map((id) => card(id)),
    );
    await show('tall');
    await state((now) => expect(now.onScreen).toContain('1'));
    const scrolledBy = async (key: string) => {
      await driven.tell('key', { text: key });
      return (await driven.state()).scrolled;
    };
    const top = (await driven.state()).scrolled;
    await cursorIn('Your answer…');
    expect(await scrolledBy('down')).toBeCloseTo(top, 0);
    for (const _ of ['closed', 'open']) await driven.tell('click'); // and no cursor
    const line = await scrolledBy('down');
    expect(line).toBeGreaterThan(top);
    expect(await scrolledBy('page down')).toBeGreaterThan(line + 200);
    expect(await scrolledBy('page up')).toBeCloseTo(line, 0);
    expect(await scrolledBy('up')).toBeCloseTo(top, 0);
    expect(await scrolledBy('up')).toBeCloseTo(top, 0); // no further
    for (let i = 0; i < 12; i++) await scrolledBy('page down');
    await state((now) => expect(now.onScreen).toContain('8'));
    client.close();
    await show('window');
  }, 20_000);

  it('opens the web page of this hub, and only names it to the browser', async () => {
    await driven.tell('web page', { card: 'single' });
    const { port } = JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
    const address = driven.said.findLast((line) => line.startsWith('browser '))?.slice(8) ?? '';
    expect(new URL(address)).toMatchObject({ protocol: 'http:', port: `${port}` });
    expect(['127.0.0.1', 'localhost']).toContain(new URL(address).hostname);
  });

  it('names the address of a link beside the pointer, and opens that one', async () => {
    const columns = Array.from({ length: 25 }, (_, i) => `C${i}`);
    const body = [
      '[the docs](https://docs.example.com/a)',
      '[apple.com](https://other.example/b)',
      [columns, columns.map(() => '---'), columns]
        .map((row) => `| ${row.join(' | ')} |`)
        .join('\n'),
    ].join('\n\n');
    const { client } = await ask('links', [card('links', { kind: 'result', body })]);
    await show('links');
    await state((now) => expect(now.whole).toEqual(['links']));
    await driven.tell('details', { card: 'links' });
    await pause(500);
    const lines = await until(async () => {
      const found = blueLines(await list());
      expect(found).toHaveLength(3);
      return found;
    });
    const at = async (y = 0, click: 0 | 1 = 0) => {
      const before = driven.said.length;
      await driven.tell('mouse', { mouse: { x: 90, y, click } });
      await pause(300);
      return driven.said.slice(before).filter((line) => line.startsWith('browser '));
    };
    for (const [i, link] of ['https://docs.example.com/a', 'https://other.example/b'].entries()) {
      expect(await at(lines[i])).toEqual([]); // pointing opens nothing
      expect((await driven.state()).namedLink).toBe(link);
      expect(await at(lines[i], 1)).toEqual([`browser ${link}`]);
    }
    // A table with more columns than fit has a button for the web page.
    expect(await at(lines[2])).toEqual([]);
    expect((await driven.state()).namedLink).toBeUndefined();
    const [page, ...more] = await at(lines[2], 1);
    expect(page).toMatch(/^browser http:\/\/127\.0\.0\.1:\d+\//);
    expect(more).toEqual([]);
    client.close();
    await show('window');
  }, 20_000);

  it('stays small with a picture of 5 MB and a long text', async () => {
    const paragraph = 'A made-up paragraph with *some* words and [a link](https://example.com/). ';
    const body = `${paragraph.repeat(5)}\n\n`.repeat(60).slice(0, 19_500);
    mkdirSync(join(dir, 'photo'));
    const picture = join(dir, 'photo', 'large.png');
    writeFileSync(picture, largePng());
    const { client } = await ask('photo', [card('photo', { body, attachments: [picture] })]);
    await driven.quit();
    await start();
    await driven.tell('click');
    await show('photo');
    await state((now) => expect(now.whole).toEqual(['photo']));
    await driven.tell('details', { card: 'photo' });
    // The picture stands under the text and is fetched when it comes near.
    await until(async () => {
      await driven.tell('wheel', { card: 'photo', text: '400' });
      expect((await driven.state()).pictures).toBe(1);
    }, 20_000);
    // While it comes, the app holds it as the hub's message, as JSON and as a file.
    const { memory: arriving } = await driven.state();
    // macOS takes back what is no longer used a little later, on some days much later.
    // That a long line stays out of the app's usual memory: LineBufferTests.
    let settled = arriving;
    for (let i = 0; i < 30 && settled >= 65; i++) {
      await pause(1000);
      settled = (await driven.state()).memory;
    }
    const mb = [arriving, settled].map((memory) => memory.toFixed(1));
    console.log(
      `memory with a picture of 5 MB and a long text: ${mb[0]} MB as it came, then ${mb[1]}`,
    );
    // The same app settles at 36 to 58 MB, depending on what else the Mac does.
    expect(settled).toBeLessThan(65);

    // It stays for as long as the cards do.
    await driven.tell('click');
    expect((await driven.state()).pictures).toBe(1);
    await state((now) => expect(now.window).toBeUndefined());
    expect((await driven.state()).pictures).toBe(0);
    await driven.tell('click');
    client.close();
    await show('window');
  }, 90_000);

  const scrollIn = (id: string) => async (points: number) => {
    await driven.tell('wheel', { card: id, text: `${points}` });
    await pause(60);
  };
  // The text without the edges that fade: rows with something dark, the others empty.
  // Only left of "Scroll to end", which stands still while the text moves under it.
  const textInSight = async () => {
    const { rows, width } = await list();
    return rows.slice(390, 1070).map((row) => {
      const part = row.subarray(64 * (row.length / width), 620 * (row.length / width));
      return part.some((value, i) => i % 4 === 1 && value < 150) ? part : undefined;
    });
  };
  // Two pixels a point.
  const isMovedBy = (points: number, before: Row[], after: Row[]) => {
    const pairs = before.map((row, y) => [row, after[y + 2 * points]] as const);
    const inSight = pairs.filter(([a], y) => a && after.length > y + 2 * points);
    const same = inSight.filter(([a, b]) => a && b?.equals(a));
    return inSight.length > 100 && same.length > 0.95 * inSight.length;
  };

  it('moves a long conversation by just as much as you scroll', async () => {
    const { client } = await ask('talk', [card('talk')]);
    // As tall as three kinds of messages are, so no height can be guessed from the others.
    const texts = [
      (i: number) => `Message ${i}`,
      (i: number) => `Message ${i}\n\n${`Some more words for ${i}. `.repeat(20)}\n\n- one\n- two`,
      (i: number) =>
        `Message ${i}\n\n| A | B |\n|---|---|\n| ${i} | x |\n\n\`\`\`\na = ${i}\n\`\`\``,
    ];
    for (let i = 1; i <= 42; i++) {
      // One is so long that each of its paragraphs stands in the list by itself.
      const short = (texts[i % 3] as (i: number) => string)(i);
      const long = Array.from({ length: 25 }, (_, k) => `Part ${k} ${'of a long one '.repeat(k)}`);
      const text = i === 39 ? long.join('\n\n') : short;
      await call(client, join(dir, 'talk'), 'reply', { item_id: 'talk', text });
    }
    await show('talk');
    await state((now) => expect(now.whole).toEqual(['talk']));
    for (let i = 0; i < 4; i++) await driven.tell('earlier', { card: 'talk' });
    await pause(500);
    const scroll = scrollIn('talk');
    for (let i = 0; i < 40; i++) await scroll(400);
    const off: number[] = [];
    let before = await textInSight();
    for (let i = 0; i < 60; i++) {
      await scroll(-40);
      const after = await textInSight();
      if (!isMovedBy(40, before, after)) off.push(i);
      before = after;
    }
    expect(off).toEqual([]);
    client.close();
    await show('window');
  }, 60_000);

  it.each([
    // The oldest that are shown stand in the list as one row for each paragraph.
    { id: 'news', said: 60, isLong: (i: number) => i >= 15 && i <= 30 },
    // Of more than 20 only those in sight are built.
    { id: 'few', said: 17, isLong: (i: number) => i % 4 === 0 },
  ])(
    'leaves a conversation of $said messages where you read it when Claude writes',
    async ({ id, said, isLong }) => {
      const { client } = await ask(id, [card(id)]);
      const say = (text: string) => call(client, join(dir, id), 'reply', { item_id: id, text });
      const long = Array.from({ length: 25 }, (_, k) => `Part ${k} ${'of a long one '.repeat(k)}`);
      for (let i = 1; i <= said; i++) {
        await say(isLong(i) ? `Message ${i}\n\n${long.join('\n\n')}` : `Message ${i}`);
      }
      await show(id);
      await state((now) => expect(now.whole).toEqual([id]));
      for (let i = 0; i < 2; i++) await driven.tell('earlier', { card: id });
      await pause(500);
      const scroll = scrollIn(id);
      for (let i = 0; i < 60; i++) await scroll(400);
      for (let i = 0; i < 25; i++) await scroll(-40);
      const before = await textInSight();
      const moved: number[] = [];
      for (let i = 1; i <= 8; i++) {
        const { cardsHeard } = await driven.state();
        await say(`New message ${i}`);
        await state((now) => expect(now.cardsHeard).toBeGreaterThan(cardsHeard));
        await pause(300);
        if (!isMovedBy(0, before, await textInSight())) moved.push(i);
      }
      expect(moved).toEqual([]);
      client.close();
      await show('window');
    },
    60_000,
  );

  it('leaves a card you read in its place when Claude answers on it', async () => {
    const { client } = await ask('moves', [card('moves')]);
    const say = (text: string) =>
      call(client, join(dir, 'moves'), 'reply', { item_id: 'moves', text });
    await say(Array.from({ length: 30 }, (_, i) => `Part ${i} ${'of it '.repeat(i)}`).join('\n\n'));
    await show('moves');
    await state((now) => expect(now.whole).toEqual(['moves']));
    await driven.tell('write', { card: 'moves', text: 'Go on' });
    await driven.tell('send', { card: 'moves' });
    await state((now) => expect(now.sections).toEqual({ 'Claude is working': ['moves'] }));
    await driven.tell('fold', { card: 'moves' });
    await pause(500);
    const scroll = scrollIn('moves');
    for (let i = 0; i < 12; i++) await scroll(40);
    const before = await textInSight();
    for (const text of ['On it', 'One more question']) {
      await say(text);
      await state((now) => expect(now.needs).toEqual(['moves']));
      await pause(400);
      expect(isMovedBy(0, before, await textInSight())).toBe(true);
    }
    expect((await driven.state()).sections).toEqual({ 'Claude is working': ['moves'] });
    for (let i = 0; i < 14; i++) await scroll(-40);
    await state((now) => expect(now.sections).toEqual({ 'Needs you': ['moves'] }));
    client.close();
    await show('window');
  }, 60_000);

  it('leaves the text you read in sight when the card is closed elsewhere', async () => {
    const { client } = await ask('closes', [card('closes'), card('other')]);
    const text = Array.from({ length: 30 }, (_, i) => `Part ${i} ${'of it '.repeat(i)}`);
    const args = { item_id: 'closes', text: text.join('\n\n') };
    await call(client, join(dir, 'closes'), 'reply', args);
    await show('closes');
    await state((now) => expect(now.whole).toHaveLength(2));
    await pause(500);
    const scroll = scrollIn('closes');
    for (let i = 0; i < 12; i++) await scroll(40);
    const before = await textInSight();
    await call(client, join(dir, 'closes'), 'resolve', {
      item_id: 'closes',
      action: 'propose',
      summary: 'Done',
    });
    // Another window, which stands in for the web page.
    const other = new DrivenApp(app);
    started.push(other.process);
    try {
      await until(async () => {
        await other.tell('click');
        await other.tell('show', { text: 'closes' });
        // Only what Claude wants to close.
        await other.tell('filter', { text: 'R' });
        await other.tell('arrange', { text: 'all' });
        expect((await other.state()).sections).toEqual({ 'Needs you': ['closes'] });
      });
      await other.tell('agree', { card: 'closes' });
    } finally {
      await other.quit();
    }
    await state((now) => expect(now.resolved).toEqual(['closes']));
    await pause(400);
    expect((await driven.state()).sections).toEqual({ 'Needs you': ['closes', 'other'] });
    expect(isMovedBy(0, before, await textInSight())).toBe(true);
    client.close();
    await show('window');
  }, 60_000);

  it('still holds a card you read after you scrolled past it and back', async () => {
    const others = ['b', 'c', 'd', 'e', 'f'];
    const { client } = await ask(
      'past',
      ['past', ...others].map((id) => card(id)),
    );
    const say = (text: string, more = {}) =>
      call(client, join(dir, 'past'), 'reply', { item_id: 'past', text, ...more });
    await say(Array.from({ length: 30 }, (_, i) => `Part ${i} ${'of it '.repeat(i)}`).join('\n\n'));
    await show('past');
    await state((now) => expect(now.whole).toHaveLength(6));
    await pause(500);
    const scroll = scrollIn('past');
    for (let i = 0; i < 12; i++) await scroll(40);
    const before = await textInSight();
    for (const points of [900, -900]) {
      await driven.tell('wheel', { text: `${points}` });
      await pause(400);
    }
    expect(isMovedBy(0, before, await textInSight())).toBe(true);
    await say('On it', { status: 'working' });
    await state((now) => expect(now.working).toEqual(['past']));
    await pause(400);
    expect((await driven.state()).sections).toEqual({ 'Needs you': ['past', ...others] });
    expect(isMovedBy(0, before, await textInSight())).toBe(true);
    client.close();
    await show('window');
  }, 60_000);

  it('shows a card with 500 messages and one with a large picture', async () => {
    const picture = join(folder, 'large.png');
    writeFileSync(picture, largePng());
    await call(claude, folder, 'ask', {
      items: [card('long'), card('large', { attachments: [picture] })],
    });
    // With the post and the answer that is 500, the most a card can hold.
    for (let i = 1; i <= 498; i++) {
      await call(claude, folder, 'reply', { item_id: 'long', text: `Message ${i}` });
    }
    // A new app: the pictures drawn for the checks above take memory too.
    await driven.quit();
    await start();
    await driven.tell('click');
    await show('window');
    await state((now) => expect(now.whole).toContain('large'));
    for (let i = 0; i < 25; i++) await driven.tell('earlier', { card: 'long' });
    await pause(1000);
    const { memory } = await driven.state();
    console.log(`memory with a conversation of 500 messages open: ${memory.toFixed(1)} MB`);
    expect(memory).toBeLessThan(50);
    await driven.tell('write', { card: 'long', text: 'Read it all.' });
    await driven.tell('send', { card: 'long' });
    await until(() => expect(answers('long')).toHaveLength(1));
  }, 60_000);

  it('shows another project and comes back, with what you wrote', async () => {
    await driven.tell('write', { card: 'large', text: 'Half a tho' });
    await driven.tell('show', { text: 'shop' });
    await state((now) => {
      expect(now).toMatchObject({ project: 'shop', needs: ['a', 'b'] });
      expect(now.onScreen.toSorted()).toEqual(['a', 'b']);
    });
    await driven.tell('show', { text: 'window' });
    await state((now) => expect(now.drafts.large?.text).toBe('Half a tho'));
  });

  it('keeps what you wrote while the hub is away, and sends it once after', {
    timeout: SLOW,
  }, async () => {
    await end(hub);
    await until(() => expect(driven.said.at(-1)).toMatch(/^tab faded/), 30_000);
    await driven.tell('send', { card: 'large' });
    await state((now) => {
      expect(now.errors.large).toContain("can't be reached");
      expect(now.drafts.large?.text).toBe('Half a tho');
    });
    await startHub();
    await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
    await state((now) => expect(now.whole).toContain('large'));
    await driven.tell('send', { card: 'large' });
    await until(() => expect(answers('large').map(({ text }) => text)).toEqual(['Half a tho']));
  });

  it('saves what you wrote when it closes and when the app quits', {
    timeout: SLOW,
  }, async () => {
    ({ client: claude } = await ask('window', [card('early'), card('late')]));
    await state((now) => expect(now.whole).toEqual(expect.arrayContaining(['early', 'late'])));
    await driven.tell('write', { card: 'early', text: 'Closed over this.' });
    await driven.tell('key', { text: 'escape' });
    await state((now) => expect(now.isVisible).toBe(false));
    await driven.tell('click');
    await driven.tell('write', { card: 'late', text: 'Quit over this.' });
    await driven.quit();
    await start();
    await driven.tell('click');
    await state((now) => {
      expect(now.project).toBe('window'); // the one shown last
      expect(now.drafts.early?.text).toBe('Closed over this.');
      expect(now.drafts.late?.text).toBe('Quit over this.');
    });
  });

  it('opens the project shown last, also after the app was killed', { timeout: SLOW }, async () => {
    await show('shop');
    await end(driven.process, 'SIGKILL');
    await start();
    await driven.tell('click');
    await state((now) => expect(now.project).toBe('shop'));
    await show('window');
  });

  it('lets go of the cards three seconds after closing, and costs nothing at rest', {
    timeout: SLOW,
  }, async () => {
    await driven.quit();
    await start();
    await pause(1000);
    const rest = await driven.state();
    const first = Number(await driven.tell('open'));
    await state((now) => expect(now.whole.length).toBeGreaterThan(0));
    await pause(1000);
    const open = await driven.state();
    await pause(5000);
    const still = await driven.state();

    const again: number[] = [];
    for (let i = 0; i < 9; i++) {
      await driven.tell('click');
      await pause(500);
      again.push(Number(await driven.tell('open')));
      await pause(300);
    }
    const median = again.toSorted((a, b) => a - b)[4] as number;
    await driven.tell('click');
    await pause(3500);
    const closed = await driven.state();
    expect(closed).toMatchObject({ isVisible: false, needs: [], onScreen: [] });
    expect(closed.window).toBeUndefined();
    expect(closed.project).toBeUndefined();

    // Then the hub sends no cards any more, but the tab's number still changes.
    const waiting = () => Number(/^tab (\d+):/.exec(driven.said.at(-1) ?? '')?.[1]);
    const number = waiting();
    await call(claude, folder, 'ask', { items: [card('unseen')] });
    await until(() => expect(waiting()).toBe(number + 1));
    expect((await driven.state()).cardsHeard).toBe(closed.cardsHeard);

    const mb = (now: AppState) => `${now.memory.toFixed(1)} MB`;
    console.log(
      [
        `memory: ${mb(rest)} never opened, ${mb(open)} open, ${mb(closed)} closed`,
        `until a card is there: ${first} ms, again ${again.join(' ')} ms`,
        `processor over 5 s with the window open: ${(still.processor - open.processor).toFixed(3)} s`,
      ].join('\n'),
    );
    expect(first).toBeLessThan(400);
    expect(median).toBeLessThan(50);
    // Of this macOS takes 12 MB for itself, or 16 for hours, also with older builds.
    expect(rest.memory).toBeLessThan(18);
    expect(open.memory - rest.memory).toBeLessThan(35);
    expect(still.processor - open.processor).toBeLessThan(0.05);
  });
});
