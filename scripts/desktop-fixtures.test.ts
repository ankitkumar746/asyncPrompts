/**
 * What the hub and the Mac app say to each other, written by the hub's own
 * code into desktop/Tests/fixtures, where the app's Swift tests read it. If a
 * change here alters a message, this test fails until the files are made again
 * (`npx vitest run scripts/desktop-fixtures.test.ts -u`); then `swift test`
 * says whether the app still understands them.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { NewItemInput } from '../src/core/schema.js';
import { ITEM_KINDS } from '../src/core/types.js';
import { DeskLink, type DeskMessage, type DeskTransport, newDeskLimit } from '../src/hub/desk.js';
import { Hub } from '../src/hub/hub.js';
import { projectKey } from '../src/hub/persist.js';
import { MAX_WRITE_BUFFER_BYTES, parseThinMessage } from '../src/hub/protocol.js';
import type { SessionLink } from '../src/hub/session.js';
import { PNG } from '../src/test/fixtures.js';

const FIXTURES = new URL('../desktop/Tests/fixtures/', import.meta.url).pathname;
const FOLDER = '/demo/shop';
const KEY = projectKey(FOLDER);
const NOW = 1_750_000_000_000;
const SESSION = 'fedcba9876543210';
/** Written instead of the image's id, which the hub draws at random. */
const IMAGE = '0123456789abcdef0123456789abcdef';
/** The same for a picture the human pastes. */
const PASTED = 'fedcba9876543210fedcba9876543210';

/** File name (without .json) → what it holds. */
const fixtures = new Map<string, unknown>();
let hub: Hub;

const cards = (image: NewItemInput['attachments']): NewItemInput[] => [
  {
    id: 'shop-name',
    kind: 'question',
    title: 'What should the shop be called?',
    background: 'The name goes on every page. “Café” is taken.',
    recommendation: 'A short name.',
    impact: 'I register the domain.',
    body: '| Name | Free |\n|---|---|\n| Corner | yes |',
    otherFacts: ['Two letters are never free.'],
    group: 'Launch',
    priority: { level: 1, reason: 'Blocks the launch.' },
    attachments: image,
  },
  {
    id: 'payment',
    kind: 'single_choice',
    title: 'Which payment service?',
    options: [
      { id: 'card', label: 'Card', description: 'Costs 2%.' },
      { id: 'bank', label: 'Bank transfer' },
    ],
    allowOther: true,
  },
  {
    id: 'countries',
    kind: 'multi_choice',
    title: 'Where do we sell first?',
    options: [
      { id: 'in', label: 'India' },
      { id: 'de', label: 'Germany' },
    ],
    allowOther: true,
    priority: { level: 3, reason: 'Can wait.' },
  },
  { id: 'dark-mode', kind: 'suggestion', title: 'Add a dark mode?' },
  { id: 'speed', kind: 'result', title: 'Pages load in 0.4 s' },
  { id: 'old-result', kind: 'result', title: 'The first build works' },
];

/** A hub with one saved project whose cards have been through everything a card can. */
async function demoHub(home: string) {
  const dir = join(home, 'projects', KEY);
  mkdirSync(dir, { recursive: true });
  const saved = { schema: 1, seq: 0, path: FOLDER, items: [] };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(saved));
  hub = new Hub({ home, port: 0, webRoot: undefined, now: () => NOW });
  await hub.start();
  vi.spyOn(hub, 'launchUrl').mockReturnValue('http://127.0.0.1:4545/launch/code');

  const { store } = hub.project(KEY)!;
  const image = store.attachments.add('plan.png', PNG);
  store.postItems(cards([image]), 'claude');
  store.setHumanPriority('payment', 2);
  store.setPinned('payment', true);
  store.renameItem('payment', 'Payments');
  store.humanReply('shop-name', { text: 'Corner', clientId: 'a1' });
  store.agentReply('shop-name', {
    text: 'Registering it.',
    update: { title: 'Is “Corner” final?', priority: { level: 2, reason: 'Needed soon.' } },
    work: { state: 'blocked', note: 'Waiting for the payment answer.', blockedBy: 'payment' },
  });
  store.humanReply('countries', { choices: ['in', 'de'], other: 'Nepal', clientId: 'a2' });
  store.humanReply('dark-mode', { verdict: 'approve', clientId: 'a3' });
  store.resolve('dark-mode', 'agent', 'propose', { summary: 'Dark mode is in.' });
  store.resolve('old-result', 'agent', 'propose', { summary: 'It works.' });
  store.resolve('old-result', 'human', 'accept', { clientId: 'a4' });
  // As much of a connected session as the project list and a new message ask for.
  hub.project(KEY)!.sessions.add({
    id: SESSION,
    startedAt: NOW - 60_000,
    lastActiveAt: NOW,
    inbox: { health: 'channel_live', listening: false },
    activity: { state: 'busy', idle: () => {} },
    flush: () => {},
  } as unknown as SessionLink);
  store.postPrompt('claude', { text: 'Also check the footer.', clientId: 'a5' });
  return { store, image: image.id };
}

let home: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'ap-desktop-fixtures-'));
  const { store, image } = await demoHub(home);

  const sent: DeskMessage[] = [];
  /** When set, a card only fits once its thread is cut. */
  let narrow = false;
  /** What the app has not read yet, in bytes. */
  let unsent = 0;
  const transport: DeskTransport = {
    send: (message, onFlushed) => {
      onFlushed?.();
      if (narrow && !JSON.stringify(message).includes('"cut":true')) return false;
      sent.push(message);
      return true;
    },
    unsent: () => unsent,
  };
  const newLink = () => new DeskLink(hub, transport, newDeskLimit());
  let link = newLink();

  const keep = (name: string, message: unknown) => {
    expect(fixtures.has(name), `two fixtures called ${name}`).toBe(false);
    const text = JSON.stringify(message).replace(/\b[0-9a-f]{32}\b/g, (id) =>
      id === image ? IMAGE : PASTED,
    );
    fixtures.set(name, JSON.parse(text));
  };
  /** Send one request as the app does; keep it and its reply. Returns the events that came with it. */
  let id = 0;
  const ask = async (name: string, request: object) => {
    const whole = { ...request, id: ++id };
    const parsed = parseThinMessage(JSON.stringify(whole));
    if (parsed?.t !== 'desk' && parsed?.t !== 'open' && parsed?.t !== 'do') {
      throw new Error(`the hub does not take the request "${name}"`);
    }
    sent.length = 0;
    await link.handle(parsed);
    keep(`request-${name}`, whole);
    keep(
      `reply-${name}`,
      sent.find((m) => m.t === 'reply'),
    );
    return sent.flatMap((m) => (m.t === 'event' ? [m] : []));
  };
  const act = (name: string, action: object) => ask(name, { t: 'do', project: KEY, action });

  await ask('newer-desk', { t: 'desk', desk: 999 });
  link = newLink();
  const [projects] = await ask('desk', { t: 'desk', desk: 1 });
  keep('event-projects', projects);
  for (const event of await ask('open', { t: 'open', project: KEY })) {
    if (event.event !== 'card') keep(`event-${event.event}`, event);
    else keep(`event-card-${'brief' in event.data ? 'brief' : event.data.kind}`, event);
  }

  const { id: revision, seq: readUpTo } = store.get('payment')!.thread[0]!;
  const answer = { clientId: 'b1', text: 'For now.', choices: ['card'] };
  await act('reply', {
    do: 'reply',
    item: 'payment',
    input: { ...answer, optionsVersion: 1, revision, readUpTo },
  });
  await act('reply-other', {
    do: 'reply',
    item: 'payment',
    input: { clientId: 'b2', other: 'Cash' },
  });
  await act('reply-verdict', {
    do: 'reply',
    item: 'speed',
    input: { clientId: 'b3', verdict: 'acknowledge' },
  });
  await act('reply-refused', {
    do: 'reply',
    item: 'payment',
    input: { clientId: 'b4', choices: ['card'], optionsVersion: 9 },
  });
  await act('decline', { do: 'resolve', item: 'dark-mode', action: 'decline', clientId: 'b5' });
  store.resolve('dark-mode', 'agent', 'propose', {});
  await act('accept', { do: 'resolve', item: 'dark-mode', action: 'accept', clientId: 'b6' });
  const message = { do: 'prompt', text: 'Add a CSV export.' };
  await act('prompt', { ...message, clientId: 'b7' });
  await act('prompt-named', { ...message, session: SESSION, clientId: 'b8' });
  await act('image', { do: 'image', attachment: image });
  await act('link', { do: 'link' });
  sent.length = 0;
  unsent = MAX_WRITE_BUFFER_BYTES;
  store.setHumanPriority('countries', 1);
  const [briefOpen] = sent.splice(0);
  store.setLater('countries', true);
  unsent = 0;
  keep('event-card-brief-open', briefOpen);
  keep('event-card-brief-later', sent[0]);
  narrow = true;
  await act('card', { do: 'card', item: 'shop-name' });
  narrow = false;
  await act('later', { do: 'later', item: 'payment', later: true });
  store.setOwner('payment', 'left');
  await act('hand-over', { do: 'handOver', item: 'payment' });
  await act('deliver-now', { do: 'deliverNow' });

  const picture = { name: 'page.png', base64: Buffer.from(PNG).toString('base64') };
  const pasted = () => store.attachments.refs().find((ref) => ref.id !== image)?.id;
  await act('add-image', { do: 'addImage', ...picture });
  await act('prompt-picture', { do: 'prompt', attachments: [pasted()], clientId: 'b9' });
  await act('remove-image', { do: 'removeImage', attachment: pasted() });
  const pictures = { clientId: 'b10', attachments: [store.addPicture('page.png', PNG).id] };
  await act('reply-picture', { do: 'reply', item: 'shop-name', input: pictures });
  link.close();

  link = newLink();
  await link.handle({ t: 'desk', id: 0, desk: 1 });
  const all = await ask('open-all', { t: 'open', all: true });
  keep('event-ready-all', all.at(-1));
  const [missing] = await ask('open-missing', { t: 'open', project: 'gone' });
  keep('event-missing', missing);
  link.close();
  await hub.close();
});
afterAll(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

it('the files the Mac app is tested with are what the hub sends and takes now', async () => {
  for (const [name, message] of fixtures) {
    await expect(`${JSON.stringify(message, null, 2)}\n`).toMatchFileSnapshot(
      join(FIXTURES, `${name}.json`),
    );
  }
  const left = readdirSync(FIXTURES).filter((file) => !fixtures.has(file.replace(/\.json$/, '')));
  expect(left, 'files no message belongs to any more').toEqual([]);
});

it('there is a card of every kind', () => {
  const kinds = [...fixtures.keys()].flatMap((name) => name.match(/^event-card-(.*)$/)?.[1] ?? []);
  expect(kinds.sort()).toEqual([...ITEM_KINDS, 'brief', 'brief-open', 'brief-later'].sort());
});
