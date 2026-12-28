import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewItemInput } from '../core/schema.js';
import type { Item, Message } from '../core/types.js';
import { TokenBucket } from '../http/security.js';
import type { ItemView } from '../http/views.js';
import { log } from '../log.js';
import { PNG } from '../test/fixtures.js';
import { tempDir } from '../test/temp.js';
import { HubClient } from './client.js';
import { type BriefCard, DESK_VERSION, DeskLink, type DeskMessage } from './desk.js';
import { type Hello, Hub } from './hub.js';
import { projectKey } from './persist.js';
import { MAX_LINE_BYTES, MAX_WRITE_BUFFER_BYTES, PROTOCOL_VERSION } from './protocol.js';
import { serveHub } from './socket-server.js';

/** Poll until `check` holds. Not timed with Date.now: some tests stop that clock. */
async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

const temp = (name: string) => realpathSync(tempDir(`ap-desk-${name}-`));

let home: string;
let sock: string;
let hub: Hub;
let stop: (() => Promise<void>) | undefined;
const sockets: Socket[] = [];
const clients: HubClient[] = [];

beforeEach(() => {
  home = temp('home');
  sock = join(home, 'hub.sock');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const c of clients.splice(0)) c.close();
  for (const s of sockets.splice(0)) s.destroy();
  await stop?.();
  stop = undefined;
  await hub.close();
});

async function serve(options: Partial<ConstructorParameters<typeof Hub>[0]> = {}) {
  hub = new Hub({ home, port: 0, webRoot: undefined, ...options });
  await hub.start();
  stop = await serveHub(hub, sock);
}

const hello = (folder: string, over: Partial<Hello> = {}): Hello => ({
  protocol: PROTOCOL_VERSION,
  sessionId: randomUUID(),
  pid: 1000,
  parentPid: 2000,
  cwd: folder,
  roots: [folder],
  delivery: 'auto',
  sessionName: 'demo',
  allowOpen: false,
  ...over,
});

const question = (id: string): NewItemInput => ({ id, kind: 'question', title: `About ${id}?` });

/** A project with these cards; the session that posted them has left. */
async function project(...cards: NewItemInput[]) {
  const { sessionId, projectKey: key } = await hub.attach(hello(temp('proj')), {
    push: async () => {},
  });
  const store = hub.project(key)!.store;
  if (cards.length) store.postItems(cards, sessionId);
  hub.detach(sessionId);
  return { key, store };
}

/** A card with a long conversation, as a saved project holds it. */
const longCard = (id: string, messages: number, characters: number): Item => ({
  id,
  kind: 'question',
  title: 'A long talk',
  optionsVersion: 1,
  thread: Array.from(
    { length: messages },
    (_, i): Message => ({
      id: `m${i}`,
      seq: i + 1,
      author: 'agent',
      event: i === 0 ? 'post' : 'reply',
      at: 1,
      text: 'x'.repeat(characters),
    }),
  ),
  resolution: { state: 'open' },
  createdAt: 1,
  updatedAt: 1,
  version: messages,
});

/** Write a saved project for the next hub to load. */
function saved(...items: Item[]): { key: string; path: string } {
  const path = temp('saved');
  const dir = join(home, 'projects', projectKey(path));
  mkdirSync(dir, { recursive: true });
  const seq = Math.max(...items.map((i) => i.thread.length));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ schema: 1, seq, path, items }));
  return { key: projectKey(path), path };
}

/** A 5 MB image, the largest a card takes. */
const bigImage = () => {
  const bytes = new Uint8Array(5 * 1024 * 1024);
  bytes.set(PNG);
  return bytes;
};

async function connect(): Promise<Socket> {
  const socket = createConnection(sock);
  sockets.push(socket);
  socket.on('error', () => {});
  await new Promise<void>((resolve) => socket.once('connect', resolve));
  return socket;
}

type Reply = Extract<DeskMessage, { t: 'reply' }>;
type DeskEvent = Extract<DeskMessage, { t: 'event' }>;

/** The app's side of the socket: raw lines out, replies and events in. */
async function desk(options: { agree?: boolean } = {}) {
  const socket = await connect();
  const replies: Reply[] = [];
  const events: DeskEvent[] = [];
  let parts: string[] = [];
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    const [head = '', ...rest] = chunk.split('\n');
    parts.push(head);
    for (const next of rest) {
      const message = JSON.parse(parts.join('')) as DeskMessage;
      if (message.t === 'reply') replies.push(message);
      else events.push(message);
      parts = [next];
    }
  });
  let nextId = 1;
  const send = (message: object): number => {
    const id = nextId++;
    socket.write(`${JSON.stringify({ ...message, id })}\n`);
    return id;
  };
  const ask = async (message: object): Promise<Reply> => {
    const id = send(message);
    await until(() => replies.some((r) => r.id === id));
    return replies.find((r) => r.id === id)!;
  };
  const app = {
    socket,
    replies,
    events,
    send,
    ask,
    names: () => events.map((e) => e.event),
    act: (key: string, action: object) => ask({ t: 'do', project: key, action }),
    /** Follow a project, and wait until all its cards are here. */
    open: async (key: string) => {
      const ready = () => events.filter((e) => e.event === 'ready' && e.project === key).length;
      const before = ready();
      const reply = await ask({ t: 'open', project: key });
      await until(() => ready() > before);
      return reply;
    },
    cards: (key: string) =>
      events.flatMap((e) => (e.event === 'card' && e.project === key ? [e.data] : [])),
  };
  if (options.agree !== false) {
    expect(await ask({ t: 'desk', desk: DESK_VERSION })).toMatchObject({ ok: true });
  }
  return app;
}

/** Counts the listeners a desk leaves on the hub and on a project. */
function countListeners(key?: string) {
  let count = 0;
  const counted = <T, A extends unknown[]>(on: T, subscribe: (...args: A) => () => void) => {
    const original = subscribe.bind(on);
    return (...args: A) => {
      const unsubscribe = original(...args);
      count++;
      return () => {
        count--;
        unsubscribe();
      };
    };
  };
  const onHubEvent = counted(hub, hub.onHubEvent);
  vi.spyOn(hub, 'onHubEvent').mockImplementation(onHubEvent);
  const p = key ? hub.project(key) : undefined;
  if (p) {
    const subscribe = counted(p.store, p.store.subscribe);
    const onLiveChange = counted(p, p.onLiveChange);
    vi.spyOn(p.store, 'subscribe').mockImplementation(subscribe);
    vi.spyOn(p, 'onLiveChange').mockImplementation(onLiveChange);
  }
  return () => count;
}

const resultOf = <T>(reply: Reply): T => {
  if (!reply.ok) throw new Error(`refused: ${reply.error.code} ${reply.error.message}`);
  return reply.result as T;
};
const codeOf = (reply: Reply) => (reply.ok ? 'ok' : reply.error.code);

describe('what a desk is sent', () => {
  it("a desk gets the projects, then the opened project's cards in order, then ready", async () => {
    await serve();
    const { key, store } = await project(question('a'), question('b'), question('c'));
    const app = await desk();
    await until(() => app.events.length > 0);
    expect(app.events[0]).toMatchObject({ event: 'projects', data: [{ key, needs: 3 }] });

    await app.open(key);
    expect(app.events.slice(1)).toMatchObject([
      { event: 'session', project: key, data: { id: key, name: 'demo' } },
      { event: 'cards', project: key, data: ['a', 'b', 'c'] },
      { event: 'card', project: key, data: { id: 'a', status: 'awaiting_human' } },
      { event: 'card', project: key, data: { id: 'b' } },
      { event: 'card', project: key, data: { id: 'c' } },
      { event: 'ready', project: key },
    ]);

    // Then each change as it happens, in the card and in the list's count.
    store.humanReply('b', { text: 'from the page' });
    await until(() => app.events.at(-1)?.event === 'projects');
    expect(app.cards(key).at(-1)).toMatchObject({ id: 'b', status: 'awaiting_agent' });
    expect(app.events.at(-1)).toMatchObject({ data: [{ key, needs: 2, working: 1 }] });
  });

  it('half an emoji arrives as a replacement character: Swift refuses the half', async () => {
    const half = (text: string) => `${text} 👍`.slice(0, -1);
    const repaired = (text: string) => `${text} \ufffd`;
    await serve();
    const { key, store } = await project({
      ...question('a'),
      title: half('Title'),
      otherFacts: [half('Fact'), 'Whole 👍'],
    });
    hub.renameProject(key, half('Shop'));
    const app = await desk();
    await app.open(key);
    expect(app.events[0]).toMatchObject({ event: 'projects', data: [{ name: repaired('Shop') }] });
    expect(app.events[1]).toMatchObject({ event: 'session', data: { name: repaired('Shop') } });
    const card = { title: repaired('Title'), otherFacts: [repaired('Fact'), 'Whole 👍'] };
    expect(app.cards(key)).toMatchObject([card]);
    expect(resultOf(await app.act(key, { do: 'card', item: 'a' }))).toMatchObject(card);
    expect(store.get('a')?.title).toBe(half('Title')); // what others get is as it was
  });

  it('resolved cards are brief; "card" returns the whole one', async () => {
    await serve();
    const { key, store } = await project({ ...question('a'), body: 'The evidence.' });
    store.resolve('a', 'agent', 'propose', { summary: 'Settled' });
    store.resolve('a', 'human', 'accept');
    const app = await desk();
    await app.open(key);
    const item = store.get('a')!;
    expect(app.cards(key)).toEqual([
      {
        brief: true,
        id: 'a',
        kind: 'question',
        title: 'About a?',
        status: 'resolved',
        ownerGone: true,
        resolution: item.resolution,
        updatedAt: item.updatedAt,
        version: item.version,
      },
    ]);
    const whole = resultOf<ItemView>(await app.act(key, { do: 'card', item: 'a' }));
    expect(whole).toMatchObject({ id: 'a', body: 'The evidence.', status: 'resolved' });
    expect(whole.thread).toHaveLength(3);
    expect(whole).not.toHaveProperty('brief');

    // Reopened, it is needed whole again.
    store.resolve('a', 'human', 'reopen');
    await until(() => app.cards(key).length === 2);
    expect(app.cards(key)[1]).toMatchObject({ id: 'a', body: 'The evidence.' });
  });

  it('cards removed for good send the whole list again', async () => {
    await serve();
    const { key, store } = await project(question('a'), question('b'));
    store.resolve('a', 'agent', 'propose');
    store.resolve('a', 'human', 'accept');
    const app = await desk();
    await app.open(key);
    app.events.length = 0;
    hub.clearResolved(key);
    await until(() => app.names().includes('ready'));
    expect(app.events.slice(0, 4)).toMatchObject([
      { event: 'session' },
      { event: 'cards', data: ['b'] },
      { event: 'card', data: { id: 'b' } },
      { event: 'ready' },
    ]);
  });

  it("opening another project stops the first one's events", async () => {
    await serve();
    const first = await project(question('a'));
    const second = await project(question('b'));
    const app = await desk();
    await app.open(first.key);
    await app.open(second.key);
    const before = app.cards(first.key).length;
    first.store.humanReply('a', { text: 'unseen' });
    second.store.humanReply('b', { text: 'seen' });
    await until(() => app.cards(second.key).length === 2);
    expect(app.cards(first.key)).toHaveLength(before);
  });

  it('"open" without a project stops the cards; the project list keeps coming', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const listeners = countListeners(key);
    const app = await desk();
    await app.open(key);
    expect(listeners()).toBe(3); // the list, the cards, who is live
    app.events.length = 0;
    expect(resultOf(await app.ask({ t: 'open' }))).toEqual({});
    expect(listeners()).toBe(1); // the list only
    store.humanReply('a', { text: 'unseen' });
    await until(() => app.events.length > 0);
    expect(app.events).toMatchObject([{ event: 'projects', data: [{ key, working: 1 }] }]);

    app.events.length = 0;
    await app.open(key);
    expect(app.names()).toEqual(['session', 'cards', 'card', 'ready']);
    expect(app.cards(key)).toMatchObject([{ id: 'a', status: 'awaiting_agent' }]);
    expect(listeners()).toBe(3);
  });

  it('every project can be followed at once, also one that starts later', async () => {
    await serve();
    const first = await project(question('a'));
    const second = await project(question('b'));
    const app = await desk();
    await app.open(first.key);
    app.events.length = 0;
    expect(resultOf(await app.ask({ t: 'open', all: true }))).toEqual({ all: true });
    const isReady = (key: string) =>
      app.events.some((e) => e.event === 'ready' && e.project === key);
    await until(() => isReady('*'));
    expect(app.events.at(-1)).toEqual({ t: 'event', event: 'ready', project: '*' });
    expect(app.cards(first.key)).toMatchObject([{ id: 'a' }]);
    expect(app.cards(second.key)).toMatchObject([{ id: 'b' }]);

    second.store.humanReply('b', { text: 'seen' });
    await until(() => app.cards(second.key).length === 2);
    const third = await project(question('c'));
    await until(() => isReady(third.key));
    expect(app.cards(third.key)).toMatchObject([{ id: 'c' }]);

    // One that is removed only leaves the list.
    hub.removeProject(first.key);
    await until(() => {
      const last = app.events.findLast((e) => e.event === 'projects');
      return last?.event === 'projects' && !last.data.some((p) => p.key === first.key);
    });
    expect(app.names()).not.toContain('missing');
    expect(app.cards(first.key)).toHaveLength(1);

    // Opening one of them stops the others.
    await app.open(second.key);
    app.events.length = 0;
    third.store.humanReply('c', { text: 'unseen' });
    second.store.humanReply('b', { text: 'seen too' });
    await until(() => app.cards(second.key).length === 1);
    expect(app.cards(third.key)).toEqual([]);
  });

  it('a desk that followed every project leaves no listener', async () => {
    await serve();
    const { key } = await project(question('a'));
    const listeners = countListeners(key);
    const app = await desk();
    app.send({ t: 'open', all: true });
    await until(() => listeners() === 3);
    // Asked again, as after "Load the cards again".
    expect(resultOf(await app.ask({ t: 'open', all: true }))).toEqual({ all: true });
    expect(listeners()).toBe(3);
    await app.ask({ t: 'open' });
    expect(listeners()).toBe(1);
  });

  it('a removed project sends missing', async () => {
    await serve();
    const { key } = await project(question('a'));
    const app = await desk();
    await app.open(key);
    hub.removeProject(key);
    await until(() => app.names().includes('missing'));
    expect(app.events.slice(-2)).toEqual([
      { t: 'event', event: 'projects', data: [] },
      { t: 'event', event: 'missing', project: key },
    ]);
    expect(codeOf(await app.act(key, { do: 'card', item: 'a' }))).toBe('not_found');

    // One that never was is missing too, and the list keeps coming.
    await app.ask({ t: 'open', project: 'nope' });
    await until(() => app.names().filter((n) => n === 'missing').length === 2);
    const other = await project(question('b'));
    await until(() => {
      const last = app.events.at(-1);
      return last?.event === 'projects' && last.data.some((p) => p.key === other.key);
    });
  });

  it('a project removed and started again at once is followed afresh', async () => {
    await serve();
    const folder = temp('again');
    const join = async (id: string) => {
      const { sessionId, projectKey: key } = await hub.attach(hello(folder), {
        push: async () => {},
      });
      hub.project(key)?.store.postItems([question(id)], sessionId);
      return { sessionId, key };
    };
    const { sessionId, key } = await join('old');
    hub.detach(sessionId);
    const app = await desk();
    await app.open(key);
    hub.removeProject(key);
    await join('new');
    await until(() => app.cards(key).some((c) => c.id === 'new'));
    expect(app.names()).not.toContain('missing');
  });

  it('a card over the line limit arrives cut, and the connection stays open', async () => {
    const { key } = saved(longCard('long', 490, 20_000), longCard('short', 2, 10));
    await serve();
    const app = await desk();
    await app.open(key);
    const ids = ['m0', ...Array.from({ length: 20 }, (_, i) => `m${470 + i}`)];
    const threadOf = (card: object) => (card as ItemView).thread.map((m) => m.id);
    const [long, short] = app.cards(key);
    expect(long).toMatchObject({ id: 'long', cut: true });
    expect(threadOf(long!)).toEqual(ids);
    expect(short).not.toHaveProperty('cut');

    // The same in an answer's reply, which holds the card too.
    const whole = await app.act(key, { do: 'card', item: 'long' });
    expect(resultOf(whole)).toMatchObject({ id: 'long', cut: true });
    const replied = await app.act(key, {
      do: 'reply',
      item: 'long',
      input: { text: 'Go on', clientId: 'c1' },
    });
    const { item } = resultOf<{ item: ItemView }>(replied);
    expect(item).toMatchObject({ cut: true });
    expect(item.thread).toHaveLength(21);
    expect(item.thread.at(-1)).toMatchObject({ text: 'Go on' });
    expect(app.socket.destroyed).toBe(false);
  });

  describe('a project with more open cards than a desk may leave unread', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    /** Six open cards of 7 MB, posted by session `owner`. */
    const heavy = (owner?: string) => {
      const cards = ids.map((id) => ({ ...longCard(id, 350, 20_000), owner }));
      expect(cards.length * 350 * 20_000).toBeGreaterThan(MAX_WRITE_BUFFER_BYTES);
      return saved(...cards);
    };
    const isBrief = (card: object): card is BriefCard => 'brief' in card;

    it('opens: the cards past the budget come brief, and "card" returns a whole one', async () => {
      const { key } = heavy();
      await serve();
      const app = await desk();
      await app.open(key);
      const cards = app.cards(key);
      expect(cards.map((c) => c.id)).toEqual(ids);
      // Whole ones first, then brief ones; a brief open card still says it is open.
      const whole = cards.filter((c) => !isBrief(c)).length;
      expect(whole).toBeGreaterThan(0);
      expect(cards.slice(whole)).not.toHaveLength(0);
      for (const card of cards.slice(whole)) {
        expect(card).toMatchObject({
          brief: true,
          status: 'awaiting_human',
          resolution: { state: 'open' },
        });
        expect(card).not.toHaveProperty('thread');
      }

      const asked = resultOf<ItemView>(await app.act(key, { do: 'card', item: 'f' }));
      expect(asked.thread).toHaveLength(350);
      expect(asked).not.toHaveProperty('brief');
      // One card that changes later is sent whole: the rest has left by now.
      hub.project(key)?.store.setHumanPriority('f', 1);
      await until(() => app.cards(key).length === ids.length + 1);
      expect(isBrief(app.cards(key).at(-1)!)).toBe(false);
      expect(app.socket.destroyed).toBe(false);
    }, 30_000);

    it('stays connected when its session comes back and every card is sent again', async () => {
      const sessionId = randomUUID();
      const { key, path } = heavy(sessionId);
      await serve();
      const app = await desk();
      await app.open(key);
      expect(app.cards(key).every((c) => isBrief(c) || c.ownerGone)).toBe(true);
      resultOf(await app.act(key, { do: 'card', item: 'a' })); // everything before it has left
      app.events.length = 0;
      await hub.attach(hello(path, { sessionId }), { push: async () => {} });
      await until(() => app.cards(key).length === ids.length);
      const cards = app.cards(key);
      expect(cards.map((c) => c.id)).toEqual(ids);
      expect(cards[0]).toMatchObject({ ownerGone: false });
      expect(isBrief(cards[0]!)).toBe(false);
      const last = { id: 'f', brief: true, status: 'awaiting_human' };
      expect(cards.at(-1)).toMatchObject({ ...last, ownerGone: false });

      // It leaves again: the brief cards say so too.
      resultOf(await app.act(key, { do: 'card', item: 'a' }));
      app.events.length = 0;
      hub.detach(sessionId);
      await until(() => app.cards(key).length === ids.length);
      expect(app.cards(key).at(-1)).toMatchObject({ ...last, ownerGone: true });
      expect(app.socket.destroyed).toBe(false);
    }, 30_000);

    it('all its cards can be asked for whole at once', async () => {
      const { key } = heavy();
      await serve();
      const app = await desk();
      const asked = ids.map((item) =>
        app.send({ t: 'do', project: key, action: { do: 'card', item } }),
      );
      await until(() => asked.every((id) => app.replies.some((r) => r.id === id)), 25_000);
      const cards = app.replies.filter((r) => asked.includes(r.id)).map((r) => resultOf(r));
      expect(cards.map((c) => (c as ItemView).id)).toEqual(ids);
      for (const card of cards) expect((card as ItemView).thread).toHaveLength(350);
      expect(app.socket.destroyed).toBe(false);
    }, 30_000);

    it('an answer sent while too much is unread gets its card back brief', async () => {
      const { key } = heavy();
      await serve();
      const store = hub.project(key)!.store;
      store.resolve('b', 'agent', 'propose');
      const app = await desk();
      app.socket.pause();
      app.send({ t: 'open', project: key });
      const act = (action: object) => app.send({ t: 'do', project: key, action });
      const replied = act({ do: 'reply', item: 'a', input: { text: 'Yes', clientId: 'c1' } });
      const resolved = act({ do: 'resolve', item: 'b', action: 'accept', clientId: 'c2' });
      await until(() => store.get('b')?.resolution.state === 'resolved');
      app.socket.resume();
      await until(() => app.replies.some((r) => r.id === resolved), 25_000);
      const result = (id: number) =>
        resultOf<{ item: BriefCard }>(app.replies.find((r) => r.id === id)!);
      expect(result(replied)).toMatchObject({
        duplicate: false,
        item: { id: 'a', brief: true, status: 'awaiting_agent' },
      });
      expect(result(replied).item).not.toHaveProperty('thread');
      expect(result(resolved)).toMatchObject({
        item: { id: 'b', brief: true, status: 'resolved' },
      });

      // With nothing unsent, the card comes back whole.
      const later = { do: 'reply', item: 'c', input: { text: 'Yes', clientId: 'c3' } };
      const { item } = resultOf<{ item: ItemView }>(await app.act(key, later));
      expect(item).not.toHaveProperty('brief');
      expect(item.thread).toHaveLength(351);
    }, 30_000);
  });
});

describe('what a desk can do', () => {
  it('a reply is stored once when sent twice with one clientId', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const app = await desk();
    const reply = { do: 'reply', item: 'a', input: { text: 'Yes', clientId: 'c1' } };
    const first = resultOf(await app.act(key, reply));
    expect(first).toMatchObject({ duplicate: false, item: { id: 'a', status: 'awaiting_agent' } });
    expect(resultOf(await app.act(key, reply))).toMatchObject({ duplicate: true });
    expect(store.get('a')?.thread).toHaveLength(2);
  });

  it('an answer from the desk reaches the session that asked', async () => {
    await serve();
    const folder = temp('live');
    const claude = new HubClient();
    clients.push(claude);
    await claude.connect(sock);
    const pushed: string[] = [];
    claude.onPush(async (content) => {
      pushed.push(content);
    });
    const { projectKey: key } = await claude.hello(hello(folder));
    const card = {
      ...question('db'),
      background: 'Context for a cold reader.',
      priority: 'P2',
      priority_reason: 'Test card.',
    };
    await claude.call('ask', { items: [card] }, [folder], new AbortController().signal);
    const app = await desk();
    await app.act(key, { do: 'reply', item: 'db', input: { text: 'Postgres', clientId: 'c1' } });
    await until(() => pushed.length === 1);
    expect(pushed[0]).toContain('Postgres');
  });

  describe('a new message to Claude', () => {
    /** A Claude session in `folder`, and what is pushed to it. */
    const session = async (folder: string) => {
      const claude = new HubClient();
      clients.push(claude);
      await claude.connect(sock);
      const pushed: string[] = [];
      claude.onPush(async (content) => {
        pushed.push(content);
      });
      const { projectKey: key } = await claude.hello(hello(folder));
      return { key, pushed };
    };

    it('goes to the session it names, or else to the one active last', async () => {
      await serve();
      const folder = temp('prompt');
      const one = await session(folder);
      const two = await session(folder);
      const app = await desk();
      const ids = hub.project(one.key)!.sessions;
      const latest = [...ids].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]!;
      const other = [...ids].find((l) => l !== latest)!;
      const named = resultOf(
        await app.act(one.key, {
          do: 'prompt',
          text: ' To you ',
          session: other.id,
          clientId: 'c1',
        }),
      );
      expect(named).toMatchObject({
        duplicate: false,
        item: { kind: 'prompt', owner: other.id, thread: [{ author: 'human', text: 'To you' }] },
      });
      const any = resultOf(
        await app.act(one.key, { do: 'prompt', text: 'To anyone', clientId: 'c2' }),
      );
      expect(any).toMatchObject({ item: { owner: latest.id } });
      await until(() => one.pushed.length + two.pushed.length === 2);
    });

    it('is stored once when sent twice with one clientId', async () => {
      await serve();
      const { key } = await session(temp('twice'));
      const app = await desk();
      const message = { do: 'prompt', text: 'Add a CSV export', clientId: 'c1' };
      await app.act(key, message);
      expect(resultOf(await app.act(key, message))).toMatchObject({
        duplicate: true,
        item: { thread: [{ text: 'Add a CSV export' }] },
      });
    });

    it('is refused when empty, to a session that ended, or with none open', async () => {
      await serve();
      const { key } = await session(temp('refused'));
      const alone = await project();
      const app = await desk();
      const send = async (to: string, action: object) =>
        codeOf(await app.act(to, { do: 'prompt', text: 'Hi', clientId: 'c1', ...action }));
      expect(await send(key, { text: '  ' })).toBe('invalid');
      expect(await send(key, { session: '0123456789abcdef' })).toBe('not_found');
      expect(await send(alone.key, {})).toBe('invalid_state');
    });
  });

  it('picks for old options are refused', async () => {
    await serve();
    const options = [
      { id: 'pg', label: 'Postgres' },
      { id: 'my', label: 'MySQL' },
    ];
    const { key, store } = await project({ ...question('db'), kind: 'single_choice', options });
    store.agentReply('db', {
      text: 'Changed',
      update: { options: [{ id: 'pg', label: 'Postgres 18' }, options[1]!] },
    });
    const app = await desk();
    const reply = await app.act(key, {
      do: 'reply',
      item: 'db',
      input: { choices: ['pg'], optionsVersion: 1, clientId: 'c1' },
    });
    expect(codeOf(reply)).toBe('conflict');
    expect(store.get('db')?.thread).toHaveLength(2);
  });

  it('approve on a question is refused', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const app = await desk();
    const reply = await app.act(key, {
      do: 'reply',
      item: 'a',
      input: { verdict: 'approve', clientId: 'c1' },
    });
    expect(codeOf(reply)).toBe('invalid'); // as the page's route answers
    expect(store.get('a')?.thread).toHaveLength(1);
  });

  it('a card can be put aside for later, and then no longer counts as waiting', async () => {
    await serve();
    const { key, store } = await project(question('a'), question('b'));
    const app = await desk();
    const later = (item: string, value: unknown) =>
      app.act(key, { do: 'later', item, later: value });
    const needs = () => hub.projects().find((p) => p.key === key)?.needs;

    expect(needs()).toBe(2);
    expect(resultOf(await later('a', true))).toMatchObject({ item: { id: 'a', later: true } });
    expect(store.get('a')?.later).toBe(true);
    expect(needs()).toBe(1);
    const { item } = resultOf<{ item: ItemView }>(await later('a', false));
    expect(item).not.toHaveProperty('later');
    expect(needs()).toBe(2);
    expect(codeOf(await later('a', 'yes'))).toBe('invalid');
    expect(codeOf(await later('gone', true))).toBe('not_found');
  });

  it('a card of a session that has gone can be handed to the one open now', async () => {
    await serve();
    const folder = temp('proj');
    const morning = await hub.attach(hello(folder), { push: async () => {} });
    const key = morning.projectKey;
    const { store } = hub.project(key)!;
    store.postItems([question('a')], morning.sessionId);
    const app = await desk();
    const handOver = (item: string) => app.act(key, { do: 'handOver', item });
    expect(codeOf(await handOver('gone'))).toBe('not_found');
    expect(codeOf(await handOver('a'))).toBe('invalid_state'); // the one that asked is here
    store.humanReply('a', { text: 'Yes' });
    hub.detach(morning.sessionId);
    expect(codeOf(await handOver('a'))).toBe('invalid_state'); // nobody is

    const evening = await hub.attach(hello(folder), { push: async () => {} });
    const { item } = resultOf<{ item: ItemView }>(await handOver('a'));
    expect(item).toMatchObject({ id: 'a', owner: evening.sessionId, ownerGone: false });
  });

  it('answers held while Claude is busy can be delivered now', async () => {
    await serve();
    const claude = await hub.attach(hello(temp('proj')), { push: async () => {} });
    const key = claude.projectKey;
    const [link] = hub.project(key)!.sessions;
    link!.activity.busy('hook');
    const app = await desk();
    expect(resultOf(await app.act(key, { do: 'deliverNow' }))).toEqual({});
    expect(link!.activity.state).toBe('idle');
  });

  it("Claude's proposal to close can be agreed to or declined, and nothing else", async () => {
    await serve();
    const { key, store } = await project(question('a'), question('b'));
    const app = await desk();
    const resolve = (item: string, action: string, clientId: string) =>
      app.act(key, { do: 'resolve', item, action, clientId });

    expect(codeOf(await resolve('a', 'accept', 'c0'))).toBe('invalid_state'); // nothing proposed
    store.resolve('a', 'agent', 'propose');
    store.resolve('b', 'agent', 'propose');
    expect(codeOf(await resolve('a', 'propose', 'c1'))).toBe('invalid');
    expect(codeOf(await resolve('a', 'reopen', 'c1'))).toBe('invalid');
    expect(resultOf(await resolve('a', 'accept', 'c2'))).toMatchObject({
      item: { id: 'a', status: 'resolved' },
    });
    expect(resultOf(await resolve('b', 'decline', 'c3'))).toMatchObject({
      item: { id: 'b', resolution: { state: 'open' } },
    });
    // Sent again, it changes nothing.
    const length = store.get('a')?.thread.length;
    expect(codeOf(await resolve('a', 'accept', 'c2'))).toBe('ok');
    expect(store.get('a')?.thread).toHaveLength(length!);
  });

  it('an answer without a usable clientId is refused', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    store.resolve('a', 'agent', 'propose');
    const app = await desk();
    for (const id of [{}, { clientId: '' }, { clientId: 'x'.repeat(101) }]) {
      const reply = { do: 'reply', item: 'a', input: { text: 'Yes', ...id } };
      expect(codeOf(await app.act(key, reply))).toBe('invalid');
      const accept = { do: 'resolve', item: 'a', action: 'accept', ...id };
      expect(codeOf(await app.act(key, accept))).toBe('invalid');
    }
    expect(store.get('a')?.thread).toHaveLength(2);
  });

  describe('the limit on changes', () => {
    let now: number;
    beforeEach(() => {
      now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now);
    });
    let sent = 0;
    const reply = (app: Awaited<ReturnType<typeof desk>>, key: string) =>
      app.act(key, { do: 'reply', item: 'a', input: { text: 'Yes', clientId: `c${sent++}` } });

    it('the 61st change in a second is rate_limited; reads are not counted', async () => {
      await serve();
      const { key, store } = await project(question('a'));
      const app = await desk();
      for (let n = 0; n < 5; n++) await app.act(key, { do: 'card', item: 'a' });
      for (let n = 0; n < 60; n++) expect(codeOf(await reply(app, key))).toBe('ok');
      expect(codeOf(await reply(app, key))).toBe('rate_limited');
      expect(store.get('a')?.thread).toHaveLength(61);
      expect(codeOf(await app.act(key, { do: 'card', item: 'a' }))).toBe('ok');
    });

    it('a second later one more change passes, and only one', async () => {
      await serve();
      const { key } = await project(question('a'));
      const app = await desk();
      for (let n = 0; n < 60; n++) await reply(app, key);
      now += 999;
      expect(codeOf(await reply(app, key))).toBe('rate_limited');
      now += 1;
      expect(codeOf(await reply(app, key))).toBe('ok');
      expect(codeOf(await reply(app, key))).toBe('rate_limited');
    });

    it('asking for a link counts; an invalid action does not', async () => {
      await serve();
      const { key } = await project(question('a'));
      const app = await desk();
      expect(codeOf(await app.act(key, { do: 'reply', item: 'a', input: {} }))).toBe('invalid');
      for (let n = 0; n < 59; n++) await reply(app, key);
      expect(codeOf(await app.act(key, { do: 'link' }))).toBe('ok');
      expect(codeOf(await app.act(key, { do: 'link' }))).toBe('rate_limited');
      expect(codeOf(await reply(app, key))).toBe('rate_limited');
    });

    it('is shared by every desk, so connecting again does not start it afresh', async () => {
      await serve();
      const { key } = await project(question('a'));
      const first = await desk();
      for (let n = 0; n < 60; n++) await reply(first, key);
      const second = await desk();
      expect(codeOf(await reply(second, key))).toBe('rate_limited');
      now += 1000;
      expect(codeOf(await reply(second, key))).toBe('ok');
      expect(codeOf(await reply(first, key))).toBe('rate_limited');
    });
  });

  it("an image comes back with its type; another project's image is not_found", async () => {
    await serve();
    const mine = await project(question('a'));
    const other = await project(question('b'));
    const image = mine.store.attachments.add('shot.png', PNG).id;
    const app = await desk();
    expect(resultOf(await app.act(mine.key, { do: 'image', attachment: image }))).toEqual({
      mime: 'image/png',
      base64: Buffer.from(PNG).toString('base64'),
    });
    const elsewhere = await app.act(other.key, { do: 'image', attachment: image });
    expect(codeOf(elsewhere)).toBe('not_found');
    const unknown = randomBytes(16).toString('hex');
    expect(codeOf(await app.act(mine.key, { do: 'image', attachment: unknown }))).toBe('not_found');
  });

  it('a pasted picture is kept, goes with an answer or a message, or is taken back', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const app = await desk();
    const paste = async (name: string, bytes: Uint8Array) =>
      app.act(key, { do: 'addImage', name, base64: Buffer.from(bytes).toString('base64') });
    const first = resultOf(await paste('image.png', PNG)) as { attachment: { id: string } };
    expect(first.attachment).toMatchObject({ name: 'image.png', mime: 'image/png', size: 12 });
    const input = { attachments: [first.attachment.id], clientId: 'c1' };
    expect(codeOf(await app.act(key, { do: 'reply', item: 'a', input }))).toBe('ok');
    expect(store.get('a')?.thread.at(-1)?.attachments).toEqual([first.attachment]);

    const second = resultOf(await paste('image.png', PNG)) as { attachment: { id: string } };
    const attachment = second.attachment.id;
    expect(codeOf(await app.act(key, { do: 'removeImage', attachment }))).toBe('ok');
    expect(store.attachments.has(attachment)).toBe(false);
    expect(codeOf(await paste('page.png', new TextEncoder().encode('<html>')))).toBe('invalid');
  });

  it('the largest picture fits a line on the way in', async () => {
    await serve();
    const { key } = await project(question('a'));
    const app = await desk();
    const base64 = Buffer.from(bigImage()).toString('base64');
    expect(codeOf(await app.act(key, { do: 'addImage', name: 'big.png', base64 }))).toBe('ok');
  });

  it('a file that cannot be read fails that image only', async () => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
    await serve();
    const { key, store } = await project(question('a'));
    const [bad, good] = [store.attachments.add('1.png', PNG), store.attachments.add('2.png', PNG)];
    writeFileSync(join(home, 'projects', key, 'blobs', good.id), PNG);
    rmSync(join(home, 'projects', key, 'blobs', bad.id));
    const app = await desk();
    const refused = await app.act(key, { do: 'image', attachment: bad.id });
    expect(codeOf(refused)).toBe('internal');
    expect(JSON.stringify(refused)).not.toContain(home); // details go to hub.log only
    expect(codeOf(await app.act(key, { do: 'image', attachment: good.id }))).toBe('ok');
  });

  it('a link opens the page once', async () => {
    await serve();
    const { key } = await project(question('a'));
    const app = await desk();
    const link = new URL(resultOf<{ url: string }>(await app.act(key, { do: 'link' })).url);
    const code = new URLSearchParams(link.hash.slice(1)).get('code');
    const res = await fetch(`${link.origin}/api/session`, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    expect(await res.json()).toMatchObject({ project: key });
    expect(codeOf(await app.act('nope', { do: 'link' }))).toBe('not_found');
  });
});

describe('a desk the hub does not trust', () => {
  it("a desk of another version is told the hub's version", async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const app = await desk({ agree: false });
    const refused = { ok: false, error: { code: 'version', desk: 1 } };
    expect(await app.ask({ t: 'desk', desk: DESK_VERSION + 1 })).toMatchObject(refused);
    // It is told again, and neither served nor sent anything.
    const reply = { do: 'reply', item: 'a', input: { text: 'Yes', clientId: 'c1' } };
    expect(await app.act(key, reply)).toMatchObject(refused);
    expect(await app.ask({ t: 'open', project: key })).toMatchObject(refused);
    expect(app.events).toEqual([]);
    expect(store.get('a')?.thread).toHaveLength(1);

    const current = await desk(); // the hub keeps serving
    expect(codeOf(await current.act(key, reply))).toBe('ok');
  });

  it.each([
    ['open before desk', [{ t: 'open', id: 1, project: 'p' }]],
    ['do before desk', [{ t: 'do', id: 1, project: 'p', action: { do: 'link' } }]],
    [
      'a second desk',
      [
        { t: 'desk', id: 1, desk: 1 },
        { t: 'desk', id: 2, desk: 1 },
      ],
    ],
    [
      'desk after hello',
      [
        { t: 'hello', id: 1, hello: hello(tmpdir()) },
        { t: 'desk', id: 2, desk: 1 },
      ],
    ],
    [
      'hello after desk',
      [
        { t: 'desk', id: 1, desk: 1 },
        { t: 'hello', id: 2, hello: hello(tmpdir()) },
      ],
    ],
    [
      'a malformed project key',
      [
        { t: 'desk', id: 1, desk: 1 },
        { t: 'open', id: 2, project: '../x' },
      ],
    ],
  ])('%s drops the connection; the hub keeps serving', async (_, messages) => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    await serve();
    const listeners = countListeners();
    const socket = await connect();
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    socket.resume();
    for (const message of messages) socket.write(`${JSON.stringify(message)}\n`);
    await closed;
    await until(() => listeners() === 0);
    await until(() => [...hub.projects()].every((p) => p.sessions.length === 0));
    await desk();
  });

  it('what it sends is never echoed at length', async () => {
    await serve();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { key } = await project(question('a'));
    const app = await desk();
    const long = 'x'.repeat(100_000);
    const input = { text: 'Yes', clientId: 'c1' };
    for (const action of [
      null,
      long,
      { do: long },
      { do: 'card', item: long },
      { do: 'image', attachment: long },
      { do: 'resolve', item: 'a', action: long, clientId: 'c1' },
      { do: 'reply', item: long, input },
      { do: 'reply', item: 'a', input: { ...input, verdict: long } },
      { do: 'reply', item: 'a', input: { ...input, choices: Array(5000).fill(long.slice(0, 80)) } },
    ]) {
      const reply = await app.act(key, action as object);
      expect(codeOf(reply)).toBe('invalid');
      expect(JSON.stringify(reply).length).toBeLessThan(500);
      expect(JSON.stringify(reply)).not.toContain('xxxx');
    }
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('a desk and the life of the hub', () => {
  it('a connected desk does not hold off idle exit', async () => {
    const onIdleExit = vi.fn();
    await serve({ onIdleExit });
    const { key } = await project(question('a'));
    const app = await desk();
    await app.open(key);
    const claude = await hub.attach(hello(temp('proj')), { push: async () => {} });
    vi.useFakeTimers();
    hub.detach(claude.sessionId);
    vi.advanceTimersByTime(29 * 60_000);
    expect(onIdleExit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60_000);
    expect(onIdleExit).toHaveBeenCalledTimes(1);
    expect(app.socket.destroyed).toBe(false);
  });

  it('a retiring hub still serves a desk, and does not wait for it', async () => {
    const onRetire = vi.fn();
    await serve({ onRetire });
    const { key } = await project(question('a'));
    const claude = await hub.attach(hello(temp('proj')), { push: async () => {} });
    const app = await desk();
    hub.retire();
    const reply = { do: 'reply', item: 'a', input: { text: 'Yes', clientId: 'c1' } };
    expect(codeOf(await app.act(key, reply))).toBe('ok');
    expect(onRetire).not.toHaveBeenCalled();
    hub.detach(claude.sessionId);
    expect(onRetire).toHaveBeenCalledTimes(1);
  });

  it('a desk that leaves stops listening', async () => {
    await serve();
    const { key } = await project(question('a'));
    const listeners = countListeners(key);
    const app = await desk();
    await app.open(key);
    expect(listeners()).toBe(3); // the list, the cards, who is live
    app.socket.destroy();
    await until(() => listeners() === 0);
  });

  /** A link with no socket: what it sends goes to `got`, and has left at once. */
  const linkTo = (got: (message: DeskMessage) => void) =>
    new DeskLink(
      hub,
      {
        send: (message, onFlushed) => {
          onFlushed?.();
          got(message);
          return true;
        },
        unsent: () => 0,
      },
      new TokenBucket({ capacity: 60, refillPerSecond: 1 }),
    );

  it('a second "desk" on one link does not leave the first one listening', async () => {
    await serve();
    const listeners = countListeners();
    const link = linkTo(() => {});
    await link.handle({ t: 'desk', id: 1, desk: 1 });
    await link.handle({ t: 'desk', id: 2, desk: 1 });
    expect(listeners()).toBe(1);
    link.close();
    expect(listeners()).toBe(0);
  });

  it('a link closed during the first send leaves no listener', async () => {
    await serve();
    const { key } = await project(question('a'));
    const listeners = countListeners(key);
    /** A link whose connection closes as `event` is sent. */
    const closesOn = (event: string) => {
      const link: DeskLink = linkTo((message) => {
        if (message.t === 'event' && message.event === event) link.close();
      });
      return link;
    };
    const first = closesOn('projects');
    await first.handle({ t: 'desk', id: 1, desk: 1 });
    expect(listeners()).toBe(0);

    const second = closesOn('cards');
    await second.handle({ t: 'desk', id: 1, desk: 1 });
    await second.handle({ t: 'open', id: 2, project: key });
    expect(listeners()).toBe(0);
    await second.handle({ t: 'open', id: 3, project: key }); // closed: does nothing
    expect(listeners()).toBe(0);
  });

  it('a desk that does not read is dropped, and nothing stays behind', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const resolution = { state: 'resolved', at: Date.now() } as const;
    const title = 't'.repeat(2000);
    const cards = Array.from({ length: 500 }, (_, i) => ({ ...longCard(`r${i}`, 1, 1), title }));
    const { key } = saved(...cards.map((c) => ({ ...c, resolution }))); // 1 MB, even brief
    await serve();
    const listeners = countListeners(key);
    const socket = await connect(); // never reads
    const lines = [{ t: 'desk', desk: 1 }, ...Array(50).fill({ t: 'open', project: key })];
    socket.write(lines.map((l, id) => `${JSON.stringify({ ...l, id })}\n`).join(''));
    await until(() => warn.mock.calls.some((c) => String(c[1]).includes('not reading')));
    await until(() => listeners() === 0);
    await desk(); // the hub keeps serving
  });

  it('many large images asked for at once all arrive, one in memory at a time', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const bytes = bigImage();
    expect((bytes.length * 4) / 3).toBeLessThan(MAX_LINE_BYTES);
    const ids = Array.from({ length: 7 }, (_, i) => store.attachments.add(`${i}.png`, bytes).id);
    let reads = 0;
    const get = store.attachments.get.bind(store.attachments);
    vi.spyOn(store.attachments, 'get').mockImplementation((id) => {
      const file = get(id);
      return (
        file && {
          ...file,
          read: () => {
            reads++;
            return file.read();
          },
        }
      );
    });
    const app = await desk();
    app.socket.pause();
    const asked = ids.map((attachment) =>
      app.send({ t: 'do', project: key, action: { do: 'image', attachment } }),
    );
    await until(() => reads > 0);
    await tick(200);
    expect(reads).toBe(1); // the second waits until the first has left
    app.socket.resume();
    await until(() => asked.every((id) => app.replies.some((r) => r.id === id)), 15_000);
    const images = app.replies.filter((r) => asked.includes(r.id));
    expect(images.map((r) => r.id)).toEqual(asked);
    expect(images.every((r) => r.ok)).toBe(true);
  }, 20_000);

  it('a card asked for behind others is sent as it is when its turn comes', async () => {
    await serve();
    const { key, store } = await project(question('a'), question('b'));
    const image = store.attachments.add('big.png', bigImage()).id;
    const app = await desk();
    app.socket.pause();
    app.send({ t: 'do', project: key, action: { do: 'image', attachment: image } });
    const ask = (item: string) => app.send({ t: 'do', project: key, action: { do: 'card', item } });
    const [changed, removed] = [ask('a'), ask('b')];
    await tick(200);
    store.humanReply('a', { text: 'Meanwhile' });
    store.resolve('b', 'agent', 'propose');
    store.resolve('b', 'human', 'accept');
    hub.clearResolved(key);
    app.socket.resume();
    await until(() => app.replies.some((r) => r.id === removed));
    const reply = (id: number) => app.replies.find((r) => r.id === id)!;
    expect(resultOf<ItemView>(reply(changed)).thread.at(-1)).toMatchObject({ text: 'Meanwhile' });
    expect(codeOf(reply(removed))).toBe('not_found');
  });

  it('only so many images and cards can wait; more are refused, not kept', async () => {
    await serve();
    const { key, store } = await project(question('a'));
    const image = store.attachments.add('some.png', bigImage().slice(0, 500_000)).id;
    const app = await desk();
    app.socket.pause();
    const asked = Array.from({ length: 150 }, (_, i) => {
      const action = i % 2 ? { do: 'card', item: 'a' } : { do: 'image', attachment: image };
      return app.send({ t: 'do', project: key, action });
    });
    await tick(200);
    app.socket.resume();
    await until(() => asked.every((id) => app.replies.some((r) => r.id === id)), 25_000);
    const codes = app.replies.filter((r) => asked.includes(r.id)).map(codeOf);
    expect(codes.filter((c) => c === 'rate_limited')).toHaveLength(50);
    expect(codes.filter((c) => c === 'ok')).toHaveLength(100);
  }, 30_000);

  it.each([
    [
      'its card',
      (key: string, image: string) => hub.project(key)?.store.attachments.remove([image]),
    ],
    ['its project', (key: string) => hub.removeProject(key)],
  ])('an image removed with %s while it waits is not_found, and no fault', async (_, remove) => {
    const errors = vi.spyOn(log, 'error').mockImplementation(() => {});
    await serve();
    const { key, store } = await project(question('a'));
    const image = store.attachments.add('big.png', bigImage()).id;
    const app = await desk();
    app.socket.pause();
    const asked = [1, 2].map(() =>
      app.send({ t: 'do', project: key, action: { do: 'image', attachment: image } }),
    );
    await tick(300); // the first is read, and can't leave; the second waits for it
    remove(key, image);
    app.socket.resume();
    await until(() => asked.every((id) => app.replies.some((r) => r.id === id)));
    expect(app.replies.filter((r) => asked.includes(r.id)).map(codeOf)).toEqual([
      'ok',
      'not_found',
    ]);
    expect(errors).not.toHaveBeenCalled();
  });
});
