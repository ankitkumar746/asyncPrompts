import { describe, expect, it } from 'vitest';
import { AgentActivity } from '../core/activity.js';
import { DomainError } from '../core/errors.js';
import { Inbox } from '../core/inbox.js';
import { SessionStore } from '../core/store.js';
import { PNG } from '../test/fixtures.js';
import { createToolHandlers, makeClaim, makeEarlierCount, type ToolHandlers } from './tools.js';

const CARD = {
  id: 'port',
  kind: 'question' as const,
  title: 'Which port?',
  background: 'Need it for config',
  priority: 'P2' as const,
  priority_reason: 'Test card.',
};

function setup(live: Set<string> = new Set(['me', 'other'])) {
  const store = new SessionStore({ session: { id: 'me', name: 't', delivery: 'poll' } });
  const isLive = (owner?: string) => owner !== undefined && live.has(owner);
  const reads: string[] = [];
  const inbox = new Inbox(store, { mode: 'poll', sessionId: 'me', isLive });
  const handlers: ToolHandlers = createToolHandlers({
    store,
    inbox,
    activity: new AgentActivity(),
    sessionId: 'me',
    claim: makeClaim(store, 'me', isLive),
    ui: {
      ready: async () => {},
      ensureOpen: async () => ({ url: 'http://127.0.0.1:1', state: 'opened' }),
    },
    readAttachment: async (path: string) => {
      reads.push(path);
      throw new DomainError('invalid', 'No such file.'); // as the real reader says it
    },
    earlierCount: makeEarlierCount(store, 'me', isLive),
    isLive,
  });
  const signal = new AbortController().signal;
  const textOf = (r: { content: { type: string; text?: string }[] }) => r.content[0]?.text ?? '';
  const earlierCard = () => {
    store.postItems([{ id: 'old', kind: 'question', title: 'Old?', background: 'b' }], 'other');
  };
  return { store, live, handlers, signal, textOf, earlierCard, reads };
}

describe('claim', () => {
  it('reply on a card owned by another live session is a conflict naming list_items', async () => {
    const t = setup();
    t.earlierCard();
    const r = await t.handlers.reply({ item_id: 'old', text: 'hi' }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('list_items');
    expect(t.store.get('old')?.owner).toBe('other');
    expect(t.store.get('old')?.thread).toHaveLength(1);
  });

  it('reply on an orphan adopts it', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    const r = await t.handlers.reply({ item_id: 'old', text: 'hi' }, t.signal);
    expect(r.isError).toBeUndefined();
    expect(t.store.get('old')?.owner).toBe('me');
  });

  it('a card with no owner counts as an orphan', async () => {
    const t = setup();
    t.store.postItems([{ id: 'old', kind: 'question', title: 'Old?', background: 'b' }]);
    const r = await t.handlers.set_status({ item_id: 'old', status: 'working' }, t.signal);
    expect(r.isError).toBeUndefined();
    expect(t.store.get('old')?.owner).toBe('me');
  });

  it('re-posting a card owned by a live session is a conflict', async () => {
    const t = setup();
    t.earlierCard();
    const r = await t.handlers.ask({ items: [{ ...CARD, id: 'old' }] }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('list_items');
  });

  it('ask never adopts: an orphan keeps its owner, and its answer stays pending', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    t.store.humanReply('old', { text: 'use 80' });
    const r = await t.handlers.ask({ items: [{ ...CARD, id: 'old' }] }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('list_items');
    expect(t.textOf(r)).toContain('Replying on the card (reply) takes it over');
    // The pending answer was not handed to this session with the error.
    expect(t.textOf(r)).not.toContain('use 80');
    const old = t.store.get('old');
    expect(old?.owner).toBe('other');
    expect(old?.title).toBe('Old?');
    expect(old?.thread.at(-1)?.delivery).toBe('pending');
  });

  it('ask on a card with no owner is refused too', async () => {
    const t = setup();
    t.store.postItems([{ id: 'old', kind: 'question', title: 'Old?', background: 'b' }]);
    const r = await t.handlers.ask({ items: [{ ...CARD, id: 'old' }] }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.store.get('old')?.owner).toBeUndefined();
  });

  it('ask may still replace its own unanswered card', async () => {
    const t = setup();
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const r = await t.handlers.ask(
      { items: [{ ...CARD, title: 'Which port, really?' }] },
      t.signal,
    );
    expect(t.textOf(r)).toContain('(replaced the earlier version)');
    expect(t.store.get('port')?.title).toBe('Which port, really?');
  });

  it("reply on a live session's card fails before reading or storing any file", async () => {
    const t = setup();
    t.earlierCard(); // owned by 'other', which is live
    const r = await t.handlers.reply(
      { item_id: 'old', text: 'hi', attachments: ['/shot.png'] },
      t.signal,
    );
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('still connected');
    expect(t.reads).toEqual([]);
    expect(t.store.attachments.refs()).toEqual([]);
  });

  it('reply failing on a bad attachment path leaves the owner and the answer as they were', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    t.store.humanReply('old', { text: 'use 80' });
    const r = await t.handlers.reply(
      { item_id: 'old', text: 'hi', attachments: ['/nope.png'] },
      t.signal,
    );
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).not.toContain('use 80');
    expect(t.store.get('old')?.owner).toBe('other');
    expect(t.store.get('old')?.thread.at(-1)?.delivery).toBe('pending');
  });

  it('reply failing in the store (bad blocked_by) leaves the owner as it was', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    const r = await t.handlers.reply(
      { item_id: 'old', text: 'hi', status: 'blocked', blocked_by: 'missing' },
      t.signal,
    );
    expect(r.isError).toBe(true);
    expect(t.store.get('old')?.owner).toBe('other');
  });

  it('set_status and resolve failing leave the owner as it was', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    const bad = await t.handlers.set_status(
      { item_id: 'old', status: 'blocked', blocked_by: 'missing' },
      t.signal,
    );
    expect(bad.isError).toBe(true);
    expect(t.store.get('old')?.owner).toBe('other');
    const accept = await t.handlers.resolve({ item_id: 'old', action: 'accept' }, t.signal);
    expect(accept.isError).toBe(true); // nothing proposed: nothing to accept
    expect(t.store.get('old')?.owner).toBe('other');
    const ok = await t.handlers.resolve({ item_id: 'old', action: 'propose' }, t.signal);
    expect(ok.isError).toBeUndefined();
    expect(t.store.get('old')?.owner).toBe('me');
  });

  it('a successful reply on an orphan hands over its waiting answer, marked unseen', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    t.store.humanReply('old', { text: 'use 80' });
    const r = await t.handlers.reply({ item_id: 'old', text: 'on it' }, t.signal);
    expect(r.isError).toBeUndefined();
    expect(t.textOf(r)).toContain('use 80');
    expect(t.store.get('old')?.owner).toBe('me');
  });
});

describe('earlier sessions', () => {
  it("first result mentions earlier sessions' open cards once", async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    const first = await t.handlers.list_items({}, t.signal);
    expect(t.textOf(first)).toContain(
      '1 open card(s) from earlier sessions in this folder: call list_items to see them. Their answers are not pushed to you: reply on a card (which takes it over) or call get_updates to get them.',
    );
    const second = await t.handlers.list_items({}, t.signal);
    expect(t.textOf(second)).not.toContain('from earlier sessions in this folder');
  });

  it('says nothing when no earlier card is open', async () => {
    const t = setup();
    t.earlierCard(); // its owner is live
    const r = await t.handlers.list_items({}, t.signal);
    expect(t.textOf(r)).not.toContain('from earlier sessions in this folder');
  });

  it('list_items marks cards this session does not own: another (live) or an earlier session', async () => {
    const t = setup();
    t.earlierCard();
    t.store.postItems([{ id: 'gone', kind: 'question', title: 'Gone?', background: 'b' }], 'left');
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const text = t.textOf(await t.handlers.list_items({}, t.signal));
    expect(text).toMatch(/\[old\].*\(asked by another session\)/);
    expect(text).toMatch(/\[gone\].*\(asked by an earlier session\)/);
    expect(text).not.toMatch(/\[port\].*asked by/);
    expect(text).toContain("Answers on an earlier session's card are not pushed to you");
    // Without earlier cards, no such note.
    t.live.add('left');
    const live = t.textOf(await t.handlers.list_items({}, t.signal));
    expect(live).not.toContain('not pushed to you');
  });

  it('get_updates adopts an orphan answer and marks it', async () => {
    const t = setup(new Set(['me']));
    t.earlierCard();
    t.store.humanReply('old', { text: 'use 80' });
    const text = t.textOf(await t.handlers.get_updates({}, t.signal));
    expect(text).toMatch(/\[old\].*\(asked by an earlier session\)/);
    expect(text).toContain('use 80');
    expect(t.store.get('old')?.owner).toBe('me');
  });
});

describe('summarize', () => {
  /** "port", owned by this session, with six alternating replies Claude has seen. */
  async function longCard(t: ReturnType<typeof setup>) {
    await t.handlers.ask({ items: [CARD] }, t.signal);
    for (let i = 0; i < 3; i++) {
      const { message } = t.store.humanReply('port', { text: `folded answer ${i}` });
      t.store.setDelivery(new Set([message.id]), 'delivered');
      t.store.agentReply('port', { text: `reply ${i}` });
    }
  }

  it('summarize without a request is an error naming the Summarize button', async () => {
    const t = setup();
    await longCard(t);
    const r = await t.handlers.summarize({ item_id: 'port', summary: 'S' }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('Summarize button');
  });

  it('a summarize request reaches get_updates with the summarize next step', async () => {
    const t = setup();
    await longCard(t);
    t.store.requestSummary('port', { mode: 'fold' });
    const text = t.textOf(await t.handlers.get_updates({}, t.signal));
    expect(text).toContain("Human asked you to summarize this card's conversation");
    expect(text).toContain('summarize(item_id="port"');
  });

  it('summarize appends the summary and acknowledges the request', async () => {
    const t = setup();
    await longCard(t);
    const { message } = t.store.requestSummary('port', { mode: 'delete' });
    const r = await t.handlers.summarize({ item_id: 'port', summary: 'You chose 8080.' }, t.signal);
    expect(r.isError).toBeUndefined();
    expect(t.textOf(r)).toContain('Summarized "port": 7 earlier messages are folded away');
    expect(t.textOf(r)).toContain('The human can delete them.');
    const thread = t.store.get('port')?.thread ?? [];
    expect(thread.find((m) => m.id === message.id)?.delivery).toBe('delivered');
    expect(thread.at(-1)).toMatchObject({ event: 'summary', text: 'You chose 8080.' });
  });

  it('list_items shows the summary and leaves folded messages out', async () => {
    const t = setup();
    await longCard(t);
    t.store.requestSummary('port', { mode: 'fold' });
    await t.handlers.summarize({ item_id: 'port', summary: 'You chose 8080.' }, t.signal);
    const text = t.textOf(await t.handlers.list_items({ item_id: 'port' }, t.signal));
    expect(text).toContain('(7 earlier messages summarized)');
    expect(text).toContain('Your summary: You chose 8080.');
    expect(text).not.toContain('folded answer');
  });

  it("summarize on another live session's card is a conflict", async () => {
    const t = setup();
    t.earlierCard();
    const r = await t.handlers.summarize({ item_id: 'old', summary: 'S' }, t.signal);
    expect(r.isError).toBe(true);
    expect(t.textOf(r)).toContain('list_items');
  });
});

describe('pictures the human pasted', () => {
  const CALL = /view_images\(item_id="port", images=\["([0-9a-f]{8})"\]\)/;

  it('an answer says how to see its pictures, and view_images shows them', async () => {
    const t = setup();
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const { id } = t.store.addPicture('image.png', PNG);
    t.store.humanReply('port', { text: 'This one', attachments: [id], clientId: 'c' });
    const told = t.textOf(await t.handlers.get_updates({}, t.signal));
    expect(told).toContain('Human attached 1 picture');
    const short = CALL.exec(told)?.[1] ?? '';
    expect(id.startsWith(short)).toBe(true);

    const shown = await t.handlers.view_images({ item_id: 'port', images: [short] }, t.signal);
    expect(shown.isError).toBeFalsy();
    expect(shown.content.at(-1)).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from(PNG).toString('base64'),
    });
  });

  it('a thread shows the ids too, so they can be seen after a compaction', async () => {
    const t = setup();
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const { id } = t.store.addPicture('image.png', PNG);
    t.store.humanReply('port', { attachments: [id], clientId: 'c' });
    await t.handlers.get_updates({}, t.signal);
    const listed = t.textOf(await t.handlers.list_items({ item_id: 'port' }, t.signal));
    expect(listed).toContain(id.slice(0, 8));
  });

  it('what is too much for one answer is named, to be asked for next', async () => {
    const t = setup();
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const big = new Uint8Array(3 * 1024 * 1024);
    big.set(PNG);
    const ids = [1, 2, 3].map((n) => t.store.addPicture(`${n}.png`, big).id);
    t.store.humanReply('port', { attachments: ids, clientId: 'c' });
    await t.handlers.get_updates({}, t.signal);
    const images = ids.map((id) => id.slice(0, 8));
    const shown = await t.handlers.view_images({ item_id: 'port', images }, t.signal);
    expect(shown.content.filter((c) => c.type === 'image')).toHaveLength(1);
    expect(t.textOf(shown)).toContain(`images=["${images[1]}", "${images[2]}"]`);
    expect(JSON.stringify(shown).length).toBeLessThan(8 * 1024 * 1024);
  });

  it('an unknown card or picture is refused in words', async () => {
    const t = setup();
    await t.handlers.ask({ items: [CARD] }, t.signal);
    const none = await t.handlers.view_images({ item_id: 'nope', images: ['00000000'] }, t.signal);
    expect(none.isError).toBe(true);
    const gone = await t.handlers.view_images({ item_id: 'port', images: ['00000000'] }, t.signal);
    expect(gone.isError).toBe(true);
    expect(t.textOf(gone)).toContain('list_items');
  });

  it('an acknowledgement with a picture still asks Claude to look', async () => {
    const t = setup();
    t.store.postItems([{ id: 'done', kind: 'result', title: 'Done' }], 'me');
    const { id } = t.store.addPicture('image.png', PNG);
    t.store.humanReply('done', { verdict: 'acknowledge', attachments: [id], clientId: 'c' });
    const told = t.textOf(await t.handlers.get_updates({}, t.signal));
    expect(told).not.toContain('No reply needed');
  });
});
