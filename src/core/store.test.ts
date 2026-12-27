import { beforeEach, describe, expect, it } from 'vitest';
import { PNG } from '../test/fixtures.js';
import { DomainError } from './errors.js';
import type { NewItemInput } from './schema.js';
import { SessionStore, type StoreEvent, statusOf } from './store.js';
import type { Item } from './types.js';

const question: NewItemInput = { id: 'q1', kind: 'question', title: 'Which port?' };
const choice: NewItemInput = {
  id: 'db',
  kind: 'single_choice',
  title: 'Database?',
  options: [
    { id: 'pg', label: 'Postgres' },
    { id: 'sqlite', label: 'SQLite' },
  ],
  allowOther: true,
};
const multi: NewItemInput = {
  id: 'feat',
  kind: 'multi_choice',
  title: 'Features?',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
};
const suggestion: NewItemInput = { id: 's1', kind: 'suggestion', title: 'Rename module?' };

function makeStore() {
  let t = 1000;
  return new SessionStore({
    session: { id: 's', name: 'test', delivery: 'poll' },
    now: () => ++t,
  });
}

const expectDomainError = (fn: () => unknown, code: DomainError['code']) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe(code);
    return;
  }
  throw new Error('expected DomainError');
};

describe('SessionStore', () => {
  let store: SessionStore;
  let events: StoreEvent[];

  beforeEach(() => {
    store = makeStore();
    events = [];
    store.subscribe((e) => events.push(e));
  });

  describe('postItems', () => {
    it('creates items with a post message and awaiting_human status', () => {
      const [item] = store.postItems([question]);
      expect(item?.thread).toHaveLength(1);
      expect(item?.thread[0]).toMatchObject({ author: 'agent', event: 'post', seq: 1 });
      expect(statusOf(item!)).toBe('awaiting_human');
      expect(events).toHaveLength(1);
    });

    it('rejects a duplicate id atomically once the human has replied', () => {
      store.postItems([question]);
      store.humanReply(question.id, { text: 'hi' });
      expectDomainError(() => store.postItems([choice, question]), 'conflict');
      expect(store.get('db')).toBeUndefined();
    });

    it('replaces a card posted again under its id before anyone replied', () => {
      const [first] = store.postItems([{ ...question, background: 'Old.', otherFacts: ['a'] }]);
      const [second] = store.postItems([{ ...question, background: 'New.' }]);
      expect(second?.background).toBe('New.');
      expect(second?.otherFacts).toBeUndefined();
      expect(second?.thread).toHaveLength(1);
      expect(second?.createdAt).toBe(first?.createdAt);
      expect(second!.version).toBeGreaterThan(first!.version); // clients take the newer one
    });

    it('says when Claude last changed a card, whatever you do to it', () => {
      let now = 100;
      store = new SessionStore({ session: store.session, now: () => now });
      const at = () => store.get(question.id)?.agentAt;
      store.postItems([question]);
      expect(at()).toBeUndefined();
      const steps: [string, () => unknown, boolean][] = [
        ['a post again', () => store.postItems([{ ...question, background: 'New.' }]), true],
        ['your answer', () => store.humanReply(question.id, { text: 'hi' }), false],
        ['your pin', () => store.setPinned(question.id, true), false],
        ['a status', () => store.setWork(question.id, { state: 'working' }), true],
        ['a reply', () => store.agentReply(question.id, { text: 'Done.' }), true],
        [
          'your thanks',
          () => {
            for (let n = 0; n < 5; n++) store.humanReply(question.id, { text: `Good ${n}.` });
          },
          false,
        ],
        ['your request', () => store.requestSummary(question.id, { mode: 'fold' }), false],
        ['a summary', () => store.agentSummary(question.id, { text: 'All of it.' }), true],
        ['a proposal', () => store.resolve(question.id, 'agent', 'propose'), true],
        ['your yes', () => store.resolve(question.id, 'human', 'accept'), false],
      ];
      for (const [name, step, isClaude] of steps) {
        const before = at();
        now += 10;
        step();
        expect(at(), name).toBe(isClaude ? now : before);
      }
    });

    it('refuses an answer written against a card Claude has since rewritten', () => {
      const [v1] = store.postItems([{ ...question, background: 'Old.' }]);
      const [v2] = store.postItems([{ ...question, background: 'New.' }]);
      expect(v2?.thread[0]?.id).not.toBe(v1?.thread[0]?.id);
      expectDomainError(
        () => store.humanReply(question.id, { text: 'yes', revision: v1?.thread[0]?.id }),
        'conflict',
      );
      store.humanReply(question.id, { text: 'yes', revision: v2?.thread[0]?.id });
    });

    it('counts a verdict or a pick only for the text that was read', () => {
      store.postItems([{ ...question, id: 'drop', kind: 'suggestion', title: 'Drop table A?' }]);
      store.postItems([choice]);
      const read = (id: string) => store.get(id)!.thread.at(-1)!.seq;
      const [drop, pick] = [read('drop'), read(choice.id)];
      // Changes nothing the card says: what was read still stands.
      store.agentReply('drop', {
        text: 'Any news?',
        update: { priority: { level: 1, reason: 'Blocks.' } },
      });
      expect(store.humanReply('drop', { verdict: 'reject', readUpTo: drop }).message.verdict).toBe(
        'reject',
      );

      store.agentReply('drop', { text: 'Better so.', update: { title: 'Drop table B?' } });
      store.agentReply(choice.id, { text: 'Sorry.', update: { background: 'For live data.' } });
      expectDomainError(
        () => store.humanReply('drop', { verdict: 'approve', readUpTo: drop }),
        'conflict',
      );
      const picks = [choice.options![0]!.id];
      expectDomainError(
        () => store.humanReply(choice.id, { choices: picks, readUpTo: pick }),
        'conflict',
      );
      expect(store.get('drop')!.thread.at(-1)!.author).toBe('agent');

      // Words say for themselves what they are about.
      store.humanReply('drop', { text: 'Why?', readUpTo: drop });
      store.humanReply('drop', { verdict: 'approve', readUpTo: read('drop') });
      store.humanReply(choice.id, { choices: picks, readUpTo: read(choice.id) });
      expect(store.get('drop')!.thread.at(-1)!.verdict).toBe('approve');
    });

    it('bumps optionsVersion when a replacement changes the kind', () => {
      store.postItems([{ ...choice, kind: 'multi_choice' }]);
      const [single] = store.postItems([choice]);
      expect(single?.optionsVersion).toBe(2);
    });

    it('validates every image in a batch before replacing anything', () => {
      const ref = store.attachments.add('a.png', PNG);
      store.postItems([{ ...question, attachments: [ref] }]);
      const ghost = { ...ref, id: 'f'.repeat(32) };
      expectDomainError(
        () => store.postItems([question, { ...choice, attachments: [ghost] }]),
        'invalid',
      );
      expect(store.get(question.id)?.thread[0]?.attachments).toEqual([ref]); // untouched
      expect(store.attachments.has(ref.id)).toBe(true);
      expect(store.get(choice.id)).toBeUndefined();
    });

    it('bumps optionsVersion when a replacement changes the options', () => {
      store.postItems([choice]);
      const [same] = store.postItems([choice]);
      expect(same?.optionsVersion).toBe(1);
      const [changed] = store.postItems([
        {
          ...choice,
          options: [
            { id: 'x', label: 'X' },
            { id: 'y', label: 'Y' },
          ],
        },
      ]);
      expect(changed?.optionsVersion).toBe(2);
    });

    it('returns copies that cannot mutate store state', () => {
      const [item] = store.postItems([question]);
      item!.title = 'hacked';
      expect(store.get('q1')?.title).toBe('Which port?');
    });
  });

  describe('humanReply', () => {
    beforeEach(() => store.postItems([question, choice, multi, suggestion]));

    it('appends a pending human message and flips status to awaiting_agent', () => {
      const { item, message } = store.humanReply('q1', { text: '8080' });
      expect(message).toMatchObject({ author: 'human', text: '8080', delivery: 'pending' });
      expect(statusOf(item)).toBe('awaiting_agent');
    });

    it('snapshots choice labels', () => {
      const { message } = store.humanReply('db', { choices: ['pg'] });
      expect(message.choices).toEqual([{ id: 'pg', label: 'Postgres' }]);
    });

    it('is idempotent on clientId', () => {
      const first = store.humanReply('q1', { text: 'x', clientId: 'c1' });
      const again = store.humanReply('q1', { text: 'x', clientId: 'c1' });
      expect(again.duplicate).toBe(true);
      expect(again.message.id).toBe(first.message.id);
      expect(store.get('q1')?.thread).toHaveLength(2);
    });

    it.each([
      ['unknown option', 'db', { choices: ['mysql'] }],
      ['two choices on single_choice', 'db', { choices: ['pg', 'sqlite'] }],
      ['choice + other on single_choice', 'db', { choices: ['pg'], other: 'x' }],
      ['other when not allowed', 'feat', { other: 'c' }],
      ['choices on a question', 'q1', { choices: ['pg'] }],
      ['acknowledge on a suggestion', 's1', { verdict: 'acknowledge' as const }],
    ])('rejects %s', (_label, id, input) => {
      expectDomainError(() => store.humanReply(id, input), 'invalid');
    });

    it('allows several choices on multi_choice', () => {
      const { message } = store.humanReply('feat', { choices: ['a', 'b'] });
      expect(message.choices).toHaveLength(2);
    });

    it('404s on unknown items', () => {
      expectDomainError(() => store.humanReply('nope', { text: 'x' }), 'not_found');
    });
  });

  describe('agentReply', () => {
    beforeEach(() => store.postItems([question, choice]));

    it('appends a reply and records changed fields', () => {
      store.humanReply('db', { text: 'what is sqlite?' });
      const item = store.agentReply('db', {
        text: 'SQLite is an embedded DB.',
        update: { title: 'Database?', body: 'More detail' },
      });
      expect(statusOf(item)).toBe('awaiting_human');
      expect(item.body).toBe('More detail');
      expect(item.thread.at(-1)?.changes).toEqual(['body']);
    });

    it('rejects option patches on non-choice items', () => {
      expectDomainError(
        () =>
          store.agentReply('q1', {
            text: 'x',
            update: {
              options: [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' },
              ],
            },
          }),
        'invalid',
      );
    });
  });

  describe('resolution protocol', () => {
    beforeEach(() => store.postItems([question]));

    it('requires the other party to accept', () => {
      store.resolve('q1', 'agent', 'propose', { summary: 'Port is 8080' });
      expectDomainError(() => store.resolve('q1', 'agent', 'accept'), 'invalid_state');
      const item = store.resolve('q1', 'human', 'accept');
      expect(item.resolution).toMatchObject({ state: 'resolved', summary: 'Port is 8080' });
      expect(statusOf(item)).toBe('resolved');
    });

    it('treats a counter-proposal as acceptance', () => {
      store.resolve('q1', 'human', 'propose');
      const item = store.resolve('q1', 'agent', 'propose', { summary: 'done' });
      expect(item.resolution.state).toBe('resolved');
      expect(item.thread.at(-1)?.event).toBe('resolve_accept');
    });

    it('decline reopens, and the human decline awaits the agent', () => {
      store.resolve('q1', 'agent', 'propose');
      const item = store.resolve('q1', 'human', 'decline', { summary: 'not yet' });
      expect(item.resolution.state).toBe('open');
      expect(statusOf(item)).toBe('awaiting_agent');
      expect(item.thread.at(-1)).toMatchObject({ delivery: 'pending', text: 'not yet' });
    });

    it('a new reply cancels a pending proposal', () => {
      store.resolve('q1', 'agent', 'propose');
      const { item } = store.humanReply('q1', { text: 'wait, one more thing' });
      expect(item.resolution.state).toBe('open');
    });

    it('blocks replies on resolved items until reopened', () => {
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept');
      expectDomainError(() => store.humanReply('q1', { text: 'x' }), 'invalid_state');
      expectDomainError(() => store.agentReply('q1', { text: 'x' }), 'invalid_state');
      store.resolve('q1', 'human', 'reopen');
      expect(() => store.humanReply('q1', { text: 'x' })).not.toThrow();
    });

    it('rejects reopen on open items and propose on resolved items', () => {
      expectDomainError(() => store.resolve('q1', 'human', 'reopen'), 'invalid_state');
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept');
      expectDomainError(() => store.resolve('q1', 'agent', 'propose'), 'invalid_state');
    });
  });

  describe('agent work state (feedback: approved card jumped back to Needs you)', () => {
    const status = (id: string) => statusOf(store.get(id) as Item);

    it("a progress reply keeps an approved card off the human's list", () => {
      store.postItems([suggestion]);
      store.humanReply('s1', { verdict: 'approve' });
      expect(status('s1')).toBe('awaiting_agent');
      store.agentReply('s1', {
        text: 'Approved, building now.',
        work: { state: 'working', note: 'Building demo16' },
      });
      expect(status('s1')).toBe('awaiting_agent');
      expect(store.get('s1')?.work).toMatchObject({ state: 'working', note: 'Building demo16' });
      expect(store.get('s1')?.thread.at(-1)?.work).toBe('working');
    });

    it('a reply without a status asks the human again', () => {
      store.postItems([suggestion]);
      store.agentReply('s1', { text: 'On it.', work: { state: 'working' } });
      store.agentReply('s1', { text: 'Which branch should I merge into?' });
      expect(status('s1')).toBe('awaiting_human');
      expect(store.get('s1')?.work).toBeUndefined();
    });

    it('setWork moves a card without a thread message, and null puts it back', () => {
      store.postItems([suggestion, question]);
      const before = store.get('s1')?.thread.length;
      store.setWork('s1', { state: 'blocked', blockedBy: 'q1', note: 'needs the port first' });
      expect(status('s1')).toBe('awaiting_agent');
      expect(store.get('s1')?.thread.length).toBe(before);
      store.setWork('s1', null);
      expect(status('s1')).toBe('awaiting_human');
    });

    it('rejects a blocker that does not exist or is the card itself', () => {
      store.postItems([suggestion]);
      expectDomainError(
        () => store.setWork('s1', { state: 'blocked', blockedBy: 'nope' }),
        'not_found',
      );
      expectDomainError(
        () => store.setWork('s1', { state: 'blocked', blockedBy: 's1' }),
        'invalid',
      );
    });

    it("an agent proposal is the human's move, and resolving clears the work state", () => {
      store.postItems([suggestion]);
      store.setWork('s1', { state: 'working' });
      store.resolve('s1', 'agent', 'propose', { summary: 'Built.' });
      expect(status('s1')).toBe('awaiting_human');
      expect(store.get('s1')?.work).toBeUndefined();
    });

    it('a second identical approval while Claude works on it is not delivered twice', () => {
      store.postItems([suggestion]);
      const first = store.humanReply('s1', { verdict: 'approve' });
      store.agentReply('s1', { text: 'Building.', work: { state: 'working' } });
      const again = store.humanReply('s1', { verdict: 'approve' });
      expect(again.duplicate).toBe(true);
      expect(again.message.id).toBe(first.message.id);
      // A different verdict, or one with a message, is new.
      expect(store.humanReply('s1', { verdict: 'reject' }).duplicate).toBe(false);
    });

    it('a verdict answering a newer question is not swallowed (review #5)', () => {
      store.postItems([suggestion]);
      store.humanReply('s1', { verdict: 'approve' });
      store.agentReply('s1', { text: 'Approve the force-push too?' });
      store.setWork('s1', { state: 'working' });
      expect(store.humanReply('s1', { verdict: 'approve' }).duplicate).toBe(false);
    });

    it('a re-post keeps the work state (review #7)', () => {
      store.postItems([suggestion, question]);
      store.setWork('s1', { state: 'blocked', blockedBy: 'q1' });
      store.postItems([{ ...suggestion, title: 'Rename the module?' }]);
      expect(store.get('s1')?.work).toMatchObject({ state: 'blocked', blockedBy: 'q1' });
      expect(statusOf(store.get('s1') as Item)).toBe('awaiting_agent');
    });

    it('blockedBy lists open cards waiting on an item (review #4)', () => {
      store.postItems([suggestion, question]);
      store.setWork('s1', { state: 'blocked', blockedBy: 'q1' });
      expect(store.blockedBy('q1')).toEqual(['s1']);
      expect(store.blockedBy('s1')).toEqual([]);
    });

    it('the same verdict is new again once Claude asks again', () => {
      store.postItems([suggestion]);
      store.humanReply('s1', { verdict: 'approve' });
      store.agentReply('s1', { text: 'Approve the force-push too?' });
      expect(store.humanReply('s1', { verdict: 'approve' }).duplicate).toBe(false);
    });
  });

  describe('setDelivery', () => {
    it('only moves delivery forward and emits once per changed item', () => {
      store.postItems([question]);
      const { message } = store.humanReply('q1', { text: 'x' });
      const ids = new Set([message.id]);
      store.setDelivery(ids, 'delivered');
      const before = events.length;
      store.setDelivery(ids, 'pushed');
      expect(events.length).toBe(before);
      expect(store.get('q1')?.thread.at(-1)?.delivery).toBe('delivered');
    });
  });

  it("keeps the human's name for a card through rewrites, without telling Claude", () => {
    store.postItems([question]);
    const thread = store.get('q1')?.thread.length;
    expect(store.renameItem('q1', '  Port pick  ').humanTitle).toBe('Port pick');
    expect(store.get('q1')?.thread.length).toBe(thread);
    store.postItems([{ ...question, title: 'Re-posted' }]);
    expect(store.get('q1')).toMatchObject({ title: 'Re-posted', humanTitle: 'Port pick' });
    store.agentReply('q1', { text: 'x', update: { title: 'Which port now?' } });
    expect(store.get('q1')).toMatchObject({ title: 'Which port now?', humanTitle: 'Port pick' });
    expect(store.renameItem('q1', ' ').humanTitle).toBeUndefined();
  });

  describe('priority and pin (the human has the last word)', () => {
    it("takes Claude's priority on post and keeps the human's own through a re-post", () => {
      store.postItems([{ ...question, priority: { level: 2, reason: 'Needed for the plan' } }]);
      expect(store.get('q1')?.agentPriority).toMatchObject({
        level: 2,
        reason: 'Needed for the plan',
      });
      const thread = store.get('q1')?.thread.length;
      expect(store.setHumanPriority('q1', 1).humanPriority).toBe(1);
      expect(store.get('q1')?.thread.length).toBe(thread); // page-only, nothing sent
      store.postItems([{ ...question, priority: { level: 3, reason: 'Can wait now' } }]);
      expect(store.get('q1')).toMatchObject({ humanPriority: 1, agentPriority: { level: 3 } });
      expect(store.setHumanPriority('q1', undefined).humanPriority).toBeUndefined();
    });

    it('logs a priority change in the thread, with its reason, and only when it changes', () => {
      store.postItems([{ ...question, priority: { level: 2, reason: 'Soon' } }]);
      const item = store.agentReply('q1', {
        text: 'The date moved.',
        update: { priority: { level: 1, reason: 'The cut-over date moved' } },
      });
      expect(item.agentPriority).toMatchObject({ level: 1, reason: 'The cut-over date moved' });
      expect(item.thread.at(-1)).toMatchObject({
        changes: ['priority'],
        priority: { level: 1, reason: 'The cut-over date moved' },
      });
      const same = store.agentReply('q1', {
        text: 'Again.',
        update: { priority: { level: 1, reason: 'The cut-over date moved' } },
      });
      expect(same.thread.at(-1)?.changes).toBeUndefined();
      expect(same.thread.at(-1)?.priority).toBeUndefined();
    });

    it("Claude's change doesn't override the human's priority", () => {
      store.postItems([question]);
      store.setHumanPriority('q1', 3);
      const item = store.agentReply('q1', {
        text: 'x',
        update: { priority: { level: 1, reason: 'Blocks everything' } },
      });
      expect(item).toMatchObject({ humanPriority: 3, agentPriority: { level: 1 } });
    });

    it('pins and unpins; a re-post keeps the pin; resolving clears it', () => {
      store.postItems([question]);
      const thread = store.get('q1')?.thread.length;
      expect(store.setPinned('q1', true).pinned).toBe(true);
      expect(store.get('q1')?.thread.length).toBe(thread);
      store.postItems([{ ...question, title: 'Re-posted' }]);
      expect(store.get('q1')?.pinned).toBe(true);
      expect(store.setPinned('q1', false).pinned).toBeUndefined();
      store.setPinned('q1', true);
      store.resolve('q1', 'agent', 'propose');
      expect(store.resolve('q1', 'human', 'accept').pinned).toBeUndefined();
      expectDomainError(() => store.setPinned('q1', true), 'invalid_state');
    });

    it('puts a card aside for later, until the human brings it back or acts on it', () => {
      store.postItems([question]);
      const thread = store.get('q1')?.thread.length;
      expect(store.setLater('q1', true).later).toBe(true);
      expect(store.get('q1')?.thread.length).toBe(thread);
      expect(store.setLater('q1', false).later).toBeUndefined();

      // Whatever Claude does, it stays aside: only the human brings it back.
      store.setLater('q1', true);
      store.postItems([{ ...question, title: 'Re-posted' }]);
      store.agentReply('q1', { text: 'One more thing.' });
      store.resolve('q1', 'agent', 'propose');
      expect(store.get('q1')?.later).toBe(true);

      expect(store.resolve('q1', 'human', 'decline').later).toBeUndefined();
      store.setLater('q1', true);
      expect(store.humanReply('q1', { text: 'Yes' }).item.later).toBeUndefined();
      store.setLater('q1', true);
      store.resolve('q1', 'human', 'propose');
      expect(store.resolve('q1', 'agent', 'accept').later).toBeUndefined();
      expectDomainError(() => store.setLater('q1', true), 'invalid_state');
    });

    it('closing a card that is put aside brings it back', () => {
      store.postItems([question]);
      store.resolve('q1', 'human', 'propose');
      store.setLater('q1', true);
      expect(store.resolve('q1', 'agent', 'accept').later).toBeUndefined();
    });

    it('reopening a resolved card keeps its priority; the pin stays cleared', () => {
      store.postItems([{ ...question, priority: { level: 2, reason: 'Needed soon' } }]);
      store.setHumanPriority('q1', 1);
      store.setPinned('q1', true);
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept');
      const reopened = store.resolve('q1', 'human', 'reopen');
      expect(reopened).toMatchObject({ humanPriority: 1, agentPriority: { level: 2 } });
      expect(reopened.pinned).toBeUndefined();
      expect(store.setPinned('q1', true).pinned).toBe(true);
    });

    it('emits nothing when the value does not change', () => {
      store.postItems([question]);
      const before = events.length;
      store.setPinned('q1', false);
      store.setHumanPriority('q1', undefined);
      expect(events.length).toBe(before);
    });
  });

  it('keeps going when a listener throws', () => {
    store.subscribe(() => {
      throw new Error('boom');
    });
    const original = console.error;
    console.error = () => {};
    try {
      expect(() => store.postItems([question])).not.toThrow();
    } finally {
      console.error = original;
    }
  });

  describe('review hardening', () => {
    beforeEach(() => store.postItems([question, choice]));

    it('rejects in-batch duplicate ids even without schema validation', () => {
      expectDomainError(() => store.postItems([suggestion, suggestion]), 'invalid');
      expect(store.get('s1')).toBeUndefined();
    });

    it('does not alias caller-owned option arrays', () => {
      const options = [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ];
      store.postItems([{ id: 'x', kind: 'single_choice', title: 'X', options }]);
      options[0]!.label = 'mutated';
      expect(store.get('x')?.options?.[0]?.label).toBe('A');
    });

    it('rejects choices made against stale options', () => {
      expect(store.get('db')?.optionsVersion).toBe(1);
      store.agentReply('db', {
        text: 'relabelled',
        update: {
          options: [
            { id: 'pg', label: 'MySQL' },
            { id: 'sqlite', label: 'SQLite' },
          ],
        },
      });
      expect(store.get('db')?.optionsVersion).toBe(2);
      expectDomainError(
        () => store.humanReply('db', { choices: ['pg'], optionsVersion: 1 }),
        'conflict',
      );
      const { message } = store.humanReply('db', { choices: ['pg'], optionsVersion: 2 });
      expect(message.choices).toEqual([{ id: 'pg', label: 'MySQL' }]);
    });

    it('an empty summary does not wipe the proposal summary', () => {
      store.resolve('q1', 'agent', 'propose', { summary: 'Port 8080' });
      const item = store.resolve('q1', 'human', 'accept', { summary: '' });
      expect(item.resolution).toMatchObject({ state: 'resolved', summary: 'Port 8080' });
      expect(item.thread.at(-1)?.text).toBeUndefined();
    });

    it('resolution actions are idempotent on clientId', () => {
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept', { clientId: 'r1' });
      const again = store.resolve('q1', 'human', 'accept', { clientId: 'r1' });
      expect(again.resolution.state).toBe('resolved');
      expect(again.thread.filter((m) => m.event === 'resolve_accept')).toHaveLength(1);
    });

    it('a duplicate human clientId after resolution returns the original', () => {
      store.humanReply('q1', { text: 'x', clientId: 'c9' });
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept');
      expect(store.humanReply('q1', { text: 'x', clientId: 'c9' }).duplicate).toBe(true);
    });

    it('derives status after human propose and agent decline', () => {
      expect(statusOf(store.resolve('q1', 'human', 'propose'))).toBe('awaiting_agent');
      expect(statusOf(store.resolve('q1', 'agent', 'decline'))).toBe('awaiting_human');
    });

    it('an agent reply cancels a human proposal', () => {
      store.resolve('q1', 'human', 'propose');
      expect(store.agentReply('q1', { text: 'one more question' }).resolution.state).toBe('open');
    });

    it('either side may reopen', () => {
      store.resolve('q1', 'agent', 'propose');
      store.resolve('q1', 'human', 'accept');
      expect(store.resolve('q1', 'agent', 'reopen').resolution.state).toBe('open');
    });

    it('gives each listener an independent copy', () => {
      const seen: string[] = [];
      store.subscribe((e) => {
        if (e.type === 'item') e.item.title = 'tampered';
      });
      store.subscribe((e) => {
        if (e.type === 'item') seen.push(e.item.title);
      });
      store.agentReply('q1', { text: 'x' });
      expect(seen).toEqual(['Which port?']);
    });
  });
});

describe('persistence', () => {
  const DAY = 24 * 3600_000;
  const session = { id: 's', name: 'test', delivery: 'poll' } as const;

  it('restores items, threads and seq from a snapshot', () => {
    const a = makeStore();
    a.postItems([question, choice]);
    a.agentReply('q1', { text: 'More context?' });
    const snap = a.snapshot();
    expect(snap.schema).toBe(1);
    const b = new SessionStore({ session, restore: snap });
    expect(b.list()).toEqual(a.list());
    expect(b.seq).toBe(a.seq);
    b.agentReply('db', { text: 'Hi' });
    expect(b.get('db')?.thread.at(-1)?.id).toBe(`m${a.seq + 1}`);
  });

  it('snapshot is a copy, not a view of live state', () => {
    const a = makeStore();
    a.postItems([question]);
    const snap = a.snapshot();
    snap.items[0]!.title = 'mutated';
    expect(a.get('q1')?.title).toBe('Which port?');
  });

  it('prunes resolved items older than retention on restore', () => {
    const now = 100 * DAY;
    const a = new SessionStore({ session, now: () => now - 31 * DAY });
    a.postItems([question]);
    a.resolve('q1', 'agent', 'propose', {});
    a.resolve('q1', 'human', 'accept', {});
    const open = new SessionStore({ session, now: () => now });
    open.postItems([choice]);
    const snap = a.snapshot();
    snap.items.push(...open.snapshot().items);
    const b = new SessionStore({ session, restore: snap, now: () => now });
    expect(b.list().map((i) => i.id)).toEqual(['db']);
  });

  it('keeps recently resolved items on restore', () => {
    const a = makeStore();
    a.postItems([question]);
    a.resolve('q1', 'agent', 'propose', {});
    a.resolve('q1', 'human', 'accept', {});
    const b = new SessionStore({ session, restore: a.snapshot(), now: () => 2000 });
    expect(b.list()).toHaveLength(1);
  });

  it('a card handed over by the human is marked until Claude writes on it', () => {
    const store = makeStore();
    store.postItems([question], 'sess-a');
    const { message } = store.humanReply('q1', { text: 'Yes' });
    store.setDelivery(new Set([message.id]), 'pushed');
    const handed = store.setOwner('q1', 'sess-b', true);
    expect(handed.handedOver).toBe(true);
    expect(handed.thread.at(-1)?.delivery).toBe('pending'); // the push went to sess-a
    store.setDelivery(new Set([message.id]), 'pushed');
    expect(store.setOwner('q1', 'sess-b', true).thread.at(-1)?.delivery).toBe('pushed');
    expect(store.agentReply('q1', { text: 'On it' }).handedOver).toBeUndefined();
  });

  it('post records the owner; setOwner changes it without a thread message', () => {
    const store = makeStore();
    const [item] = store.postItems([question], 'sess-a');
    expect(item?.owner).toBe('sess-a');
    const moved = store.setOwner('q1', 'sess-b');
    expect(moved.owner).toBe('sess-b');
    expect(moved.thread).toHaveLength(1);
    expect(moved.version).toBe((item?.version ?? 0) + 1);
  });

  it('a re-post keeps humanTitle, humanPriority and pinned', () => {
    const store = makeStore();
    store.postItems([question]);
    store.renameItem('q1', 'Mine');
    store.setHumanPriority('q1', 1);
    store.setPinned('q1', true);
    const [again] = store.postItems([{ ...question, title: 'Re-posted' }]);
    expect(again).toMatchObject({ humanTitle: 'Mine', humanPriority: 1, pinned: true });
  });
});

describe('summarizing a card', () => {
  let store: SessionStore;

  /** q1 with a post and six alternating replies, every human one delivered. */
  function longCard() {
    store = makeStore();
    store.postItems([question]);
    for (let i = 0; i < 3; i++) {
      const { message } = store.humanReply('q1', { text: `answer ${i}` });
      store.setDelivery(new Set([message.id]), 'delivered');
      store.agentReply('q1', { text: `reply ${i}` });
    }
  }

  const request = (mode: 'fold' | 'delete' | 'keep_last' = 'fold', clientId?: string) =>
    store.requestSummary('q1', { mode, ...(clientId ? { clientId } : {}) });

  const deliver = (messageId: string) => store.setDelivery(new Set([messageId]), 'delivered');

  const errorText = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error('expected an error');
  };

  beforeEach(longCard);

  it('requestSummary appends a pending human summarize_request with the mode', () => {
    const { message, duplicate } = request('delete');
    expect(duplicate).toBe(false);
    expect(message).toMatchObject({
      author: 'human',
      event: 'summarize_request',
      summaryMode: 'delete',
      delivery: 'pending',
    });
  });

  it('requestSummary refuses a short card, a resolved card, and an undelivered earlier request', () => {
    const short = makeStore();
    short.postItems([question]);
    expect(errorText(() => short.requestSummary('q1', { mode: 'fold' }))).toBe(
      'This card is too short to summarize.',
    );

    request();
    expect(errorText(() => request())).toBe(
      "Claude hasn't received your last summarize request yet.",
    );

    longCard();
    store.resolve('q1', 'human', 'propose');
    store.resolve('q1', 'agent', 'accept');
    expect(errorText(() => request())).toBe('Reopen the card to summarize it.');
  });

  it('requestSummary after reopen is accepted', () => {
    store.resolve('q1', 'human', 'propose');
    store.resolve('q1', 'agent', 'accept');
    store.resolve('q1', 'human', 'reopen');
    expect(request().duplicate).toBe(false);
  });

  it('requestSummary is idempotent on clientId', () => {
    const first = request('fold', 'c-1');
    const again = request('fold', 'c-1');
    expect(again.duplicate).toBe(true);
    expect(again.message.id).toBe(first.message.id);
  });

  it('a request answered with reply instead of summarize: once delivered, a new request is accepted', () => {
    const { message } = request();
    deliver(message.id);
    store.agentReply('q1', { text: 'Not now.' });
    expect(request().duplicate).toBe(false);
  });

  it('agentSummary without a request is invalid_state naming the Summarize button', () => {
    expectDomainError(() => store.agentSummary('q1', { text: 'x' }), 'invalid_state');
    expect(errorText(() => store.agentSummary('q1', { text: 'x' }))).toContain('Summarize button');
  });

  it('agentSummary covers through the request and keeps work', () => {
    store.setWork('q1', { state: 'working' });
    const { message } = request('keep_last');
    const item = store.agentSummary('q1', { text: 'You chose 8080.' });
    expect(item.thread.at(-1)).toMatchObject({
      author: 'agent',
      event: 'summary',
      text: 'You chose 8080.',
      summaryMode: 'keep_last',
      throughSeq: message.seq,
    });
    expect(item.work?.state).toBe('working');
  });

  it('deleteSummarized removes folded messages and their unused blobs', () => {
    const ref = store.attachments.add('chart.png', PNG);
    store.agentReply('q1', { text: 'see chart', attachments: [ref] });
    const { message } = request('delete');
    deliver(message.id);
    store.agentSummary('q1', { text: 'Summary.' });
    const item = store.deleteSummarized('q1');
    expect(item.thread.map((m) => m.event)).toEqual(['post', 'summary']);
    expect(store.attachments.has(ref.id)).toBe(false);
  });

  it('deleteSummarized refuses an undelivered covered human message', () => {
    store.humanReply('q1', { text: 'not seen yet' });
    request('delete');
    store.agentSummary('q1', { text: 'Summary.' });
    expectDomainError(() => store.deleteSummarized('q1'), 'conflict');
    expect(errorText(() => store.deleteSummarized('q1'))).toBe(
      "Claude hasn't received every message yet. Try again once they show Delivered.",
    );
  });

  it('deleteSummarized twice is a no-op', () => {
    const { message } = request('delete');
    deliver(message.id);
    store.agentSummary('q1', { text: 'Summary.' });
    const first = store.deleteSummarized('q1');
    const second = store.deleteSummarized('q1');
    expect(second.version).toBe(first.version);
    expect(second.thread).toEqual(first.thread);
  });

  it('deleteSummarized on a fold summary is invalid_state', () => {
    request('fold');
    store.agentSummary('q1', { text: 'Summary.' });
    expectDomainError(() => store.deleteSummarized('q1'), 'invalid_state');
  });
});

describe('summarizing a card: final review fixes', () => {
  let store: SessionStore;
  beforeEach(() => {
    store = makeStore();
    store.postItems([question]);
    for (let i = 0; i < 3; i++) {
      const { message } = store.humanReply('q1', { text: `answer ${i}` });
      store.setDelivery(new Set([message.id]), 'delivered');
      store.agentReply('q1', { text: `reply ${i}` });
    }
  });
  const summarize = (mode: 'fold' | 'delete' = 'fold') => {
    const { message } = store.requestSummary('q1', { mode });
    store.setDelivery(new Set([message.id]), 'delivered');
    return store.agentSummary('q1', { text: 'Summary.' });
  };

  it('a summary does not move a card Claude owes an answer to Needs you', () => {
    store.humanReply('q1', { text: 'one more question' });
    expect(statusOf(summarize())).toBe('awaiting_agent');
  });

  it("a human's pending resolution proposal keeps the card with Claude after a summary", () => {
    store.resolve('q1', 'human', 'propose');
    expect(statusOf(summarize())).toBe('awaiting_agent');
  });

  it('a card waiting on the human stays in Needs you after a summary', () => {
    expect(statusOf(summarize())).toBe('awaiting_human');
  });

  it('agentSummary on a resolved card is refused', () => {
    store.requestSummary('q1', { mode: 'fold' });
    store.resolve('q1', 'human', 'propose');
    store.resolve('q1', 'agent', 'accept');
    expectDomainError(() => store.agentSummary('q1', { text: 'S' }), 'invalid_state');
  });

  it('a full thread can still get its summary', () => {
    const item = store.get('q1') as Item;
    for (let i = item.thread.length; i < 499; i++) store.agentReply('q1', { text: `u${i}` });
    store.requestSummary('q1', { mode: 'delete' });
    expect(() => store.agentSummary('q1', { text: 'S' })).not.toThrow();
  });

  it('deleteSummarized refuses a stale summary id', () => {
    const first = summarize('delete');
    const staleId = first.thread.at(-1)?.id as string;
    for (let i = 0; i < 3; i++) {
      const { message } = store.humanReply('q1', { text: `more ${i}` });
      store.setDelivery(new Set([message.id]), 'delivered');
      store.agentReply('q1', { text: `r ${i}` });
    }
    summarize('delete');
    expectDomainError(() => store.deleteSummarized('q1', staleId), 'conflict');
  });
});

describe('clearing resolved cards (the sidebar menu)', () => {
  const resolveIt = (store: SessionStore, id: string) => {
    store.resolve(id, 'agent', 'propose', {});
    store.resolve(id, 'human', 'accept', {});
  };

  it('removes resolved cards only, and says which', () => {
    const store = makeStore();
    store.postItems([question, choice, suggestion]);
    resolveIt(store, 'q1');
    resolveIt(store, 's1');
    const events: StoreEvent[] = [];
    store.subscribe((e) => events.push(e));
    expect(store.clearResolved().sort()).toEqual(['q1', 's1']);
    expect(store.list().map((i) => i.id)).toEqual([choice.id]);
    expect(events).toEqual([{ type: 'cleared', ids: ['q1', 's1'] }]);
    expect(store.clearResolved()).toEqual([]); // nothing more, and no event
    expect(events).toHaveLength(1);
  });

  it('frees only the images no remaining card uses', () => {
    const store = makeStore();
    const shared = store.attachments.add('shared.png', PNG);
    const own = store.attachments.add('own.png', PNG);
    store.postItems([
      { ...question, attachments: [shared, own] },
      { ...choice, attachments: [shared] },
    ]);
    resolveIt(store, 'q1');
    store.clearResolved();
    expect(store.attachments.has(shared.id)).toBe(true);
    expect(store.attachments.has(own.id)).toBe(false);
  });

  it('a remaining card blocked by a cleared one still restores', () => {
    const store = makeStore();
    store.postItems([question, choice]);
    store.setWork(choice.id, { state: 'blocked', blockedBy: 'q1', note: 'needs the port' });
    resolveIt(store, 'q1');
    store.clearResolved();
    const restored = new SessionStore({
      session: { id: 's', name: 'test', delivery: 'poll' },
      restore: store.snapshot(),
    });
    expect(restored.get(choice.id)?.work?.blockedBy).toBe('q1');
    expect(restored.list().map((i) => i.id)).toEqual([choice.id]);
  });
});

describe('messages from the page (the prompt bar)', () => {
  const SESSION = '7f3a9c21-aaaa-bbbb-cccc-000000000000';

  it('a first message makes a "prompt" card owned by the session, waiting on Claude', () => {
    const store = makeStore();
    const events: StoreEvent[] = [];
    store.subscribe((e) => events.push(e));
    const { item, message, duplicate } = store.postPrompt(SESSION, {
      text: 'Add CSV export',
      clientId: 'c1',
    });
    expect(duplicate).toBe(false);
    expect(item).toMatchObject({ kind: 'prompt', owner: SESSION, title: 'Messages from you' });
    expect(item.id).toMatch(/^you-7f3a9c21-1$/);
    expect(message).toMatchObject({ author: 'human', text: 'Add CSV export', delivery: 'pending' });
    expect(statusOf(item)).toBe('awaiting_agent');
    expect(events.at(-1)).toMatchObject({ type: 'item', message: { author: 'human' } });
  });

  it('later messages join the same card; a repeated clientId is not sent twice', () => {
    const store = makeStore();
    const first = store.postPrompt(SESSION, { text: 'one', clientId: 'c1' });
    store.agentReply(first.item.id, { text: 'On it.' });
    const second = store.postPrompt(SESSION, { text: 'two', clientId: 'c2' });
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.thread.map((m) => m.text)).toEqual(['one', 'On it.', 'two']);
    const again = store.postPrompt(SESSION, { text: 'two', clientId: 'c2' });
    expect(again.duplicate).toBe(true);
    expect(store.get(first.item.id)?.thread).toHaveLength(3);
  });

  it('each session has its own card; a resolved card is followed by a new one', () => {
    const store = makeStore();
    const a = store.postPrompt(SESSION, { text: 'a' });
    const b = store.postPrompt('0b0b0b0b-other', { text: 'b' });
    expect(b.item.id).not.toBe(a.item.id);
    store.resolve(a.item.id, 'human', 'propose', {});
    store.resolve(a.item.id, 'agent', 'accept', {});
    const next = store.postPrompt(SESSION, { text: 'again' });
    expect(next.item.id).toBe('you-7f3a9c21-2');
  });

  it('Claude cannot post a card of kind "prompt"', () => {
    const store = makeStore();
    expect(() =>
      store.postItems([{ ...question, id: 'x', kind: 'prompt' } as unknown as NewItemInput]),
    ).toThrow();
  });
});
