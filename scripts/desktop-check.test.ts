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
import { HubClient } from '../src/hub/client.js';
import { DESK_VERSION } from '../src/hub/desk.js';
import { PROTOCOL_VERSION, writeLine } from '../src/hub/protocol.js';
import { ensureHub } from '../src/hub/spawn.js';
import { APP, build, entitlements, install, remove, runningCopies } from './desktop.js';
import { type AppState, binaryOf, DrivenApp } from './desktop-driver.js';
import { checkFolderPrefix, removeLeftovers } from './desktop-leftovers.js';

const ID = 'io.github.ankitkumar746.asyncprompts.check';
const SLOW = 300_000;
/** An empty folder macOS makes for every sandboxed app. */
const scripts = join(homedir(), 'Library', 'Application Scripts', ID);
const skipped =
  process.platform !== 'darwin'
    ? 'needs a Mac'
    : !process.env.DESKTOP_CHECK && 'builds the Mac app: npm run desktop:check';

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
async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  await exited;
}

/** A Claude session in a project of its own, with the given cards. */
async function ask(name: string, items: object[]): Promise<{ key: string; client: HubClient }> {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const client = new HubClient();
  sessions.push(client);
  await client.connect(join(home, 'hub.sock'));
  const { projectKey } = await client.hello({
    protocol: PROTOCOL_VERSION,
    sessionId: randomUUID(),
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    roots: [folder],
    delivery: 'poll',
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
  await removeLeftovers(tmp, console.warn, forgetApp);
  dir = mkdtempSync(join(tmp, checkFolderPrefix));
  home = join(dir, 'home');
  app = await build({ home, out: join(dir, 'app'), id: ID });
  await startHub();
  const { key } = await ask('shop', [card('a'), card('b')]);
  saved = join(home, 'projects', key, 'state.json');
  await vi.waitFor(() => expect(existsSync(saved)).toBe(true), 10_000);
}, SLOW);

afterAll(async () => {
  if (skipped) return;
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

describe("the cards' window", () => {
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
  const until = (check: () => unknown, timeout = 10_000) =>
    vi.waitFor(check, { timeout, interval: 50 });
  const state = (check: (state: AppState) => unknown) =>
    until(async () => check(await driven.state()));

  async function start(): Promise<void> {
    driven = new DrivenApp(app);
    started.push(driven.process);
    await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
  }

  beforeAll(async () => {
    if (skipped) return;
    folder = join(dir, 'window');
    const { key, client } = await ask('window', cards);
    claude = client;
    store = join(home, 'projects', key, 'state.json');
    await until(() => expect(existsSync(store)).toBe(true));
    await start();
  }, SLOW);

  afterAll(async () => {
    if (!skipped) await driven?.quit();
  });

  beforeEach(({ skip }) => skip(Boolean(skipped), skipped || undefined));

  it('opens and closes with a click on the tab and with the shortcut', async () => {
    const number = driven.said.at(-1);
    for (const way of ['click', 'shortcut']) {
      await driven.tell(way);
      await state((now) => expect(now).toMatchObject({ isOpen: true, hasWindow: true }));
      await driven.tell(way);
      await state((now) => expect(now).toMatchObject({ isOpen: false, hasWindow: false }));
    }
    expect(driven.said.at(-1)).toBe(number);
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
    expect(await driven.tell('focus', { text: 'Your answer…' })).toBe('true');
    for (const key of ['x', 'return', 'x']) await driven.tell('key', { text: key });
    await state((now) => expect(now.drafts.keys?.text).toBe('x\nx'));
    expect(answers('keys')).toEqual([]);
    await driven.tell('key', { text: 'command return' });
    await until(() => expect(answers('keys').map(({ text }) => text)).toEqual(['x\nx']));
  });

  it('opens the web page of this hub, and only names it to the browser', async () => {
    await driven.tell('web page', { card: 'single' });
    const { port } = JSON.parse(readFileSync(join(home, 'hub.json'), 'utf8'));
    const address = driven.said.findLast((line) => line.startsWith('browser '))?.slice(8) ?? '';
    expect(new URL(address)).toMatchObject({ protocol: 'http:', port: `${port}` });
    expect(['127.0.0.1', 'localhost']).toContain(new URL(address).hostname);
  });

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
    await state((now) => expect(now.whole).toEqual(expect.arrayContaining(['long', 'large'])));
    for (let i = 0; i < 3; i++) await driven.tell('earlier', { card: 'long' });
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
    ({ client: claude } = await ask('window', [card('kept'), card('late')]));
    await state((now) => expect(now.whole).toEqual(expect.arrayContaining(['kept', 'late'])));
    await driven.tell('write', { card: 'kept', text: 'Closed over this.' });
    await driven.tell('key', { text: 'escape' });
    await state((now) => expect(now.hasWindow).toBe(false));
    await driven.tell('click');
    await driven.tell('write', { card: 'late', text: 'Quit over this.' });
    await driven.quit();
    await start();
    await driven.tell('click');
    await state((now) => {
      expect(now.project).toBe('window'); // the one shown last
      expect(now.drafts.kept?.text).toBe('Closed over this.');
      expect(now.drafts.late?.text).toBe('Quit over this.');
    });
  });

  it('lets go of the cards three seconds after closing, and costs nothing at rest', {
    timeout: SLOW,
  }, async () => {
    await driven.quit();
    await start();
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    await pause(1000);
    const rest = await driven.state();
    const first = Number(await driven.tell('open'));
    await state((now) => expect(now.whole.length).toBeGreaterThan(0));
    await pause(1000);
    const open = await driven.state();
    await pause(5000);
    const still = await driven.state();

    await driven.tell('click');
    await pause(1000);
    expect((await driven.state()).project).toBe('window');
    const again = Number(await driven.tell('open'));
    await driven.tell('click');
    await pause(3500);
    const closed = await driven.state();
    expect(closed).toMatchObject({ hasWindow: false, needs: [], onScreen: [] });
    expect(closed.project).toBeUndefined();
    expect(driven.said.at(-1)).toMatch(/^tab \d+:/);

    const mb = (now: AppState) => `${now.memory.toFixed(1)} MB`;
    console.log(
      [
        `memory: ${mb(rest)} never opened, ${mb(open)} open, ${mb(closed)} closed`,
        `until a card is there: ${first} ms, again ${again} ms`,
        `processor over 5 s with the window open: ${(still.processor - open.processor).toFixed(3)} s`,
      ].join('\n'),
    );
    expect(rest.memory).toBeLessThan(15);
    expect(open.memory).toBeLessThan(50);
    expect(still.processor - open.processor).toBeLessThan(0.05);
  });
});
