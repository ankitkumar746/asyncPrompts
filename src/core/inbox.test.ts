import { beforeEach, describe, expect, it } from 'vitest';
import { Inbox } from './inbox.js';
import { SessionStore } from './store.js';
import type { DeliveryMode } from './types.js';

function setup(mode: DeliveryMode = 'auto') {
  const store = new SessionStore({ session: { id: 's', name: 't', delivery: 'poll' } });
  // Parity with the single-process caller: it mirrors the Inbox's status into the session.
  const inbox = new Inbox(store, {
    mode,
    sessionId: 's',
    isLive: () => true,
    onStatus: (st) => store.updateSession({ delivery: st.delivery, listening: st.listening }),
  });
  store.postItems(
    [
      { id: 'a', kind: 'question', title: 'A?' },
      { id: 'b', kind: 'question', title: 'B?' },
    ],
    's',
  );
  return { store, inbox };
}

const deliveryOf = (store: SessionStore, id: string) => store.get(id)?.thread.at(-1)?.delivery;

describe('Inbox', () => {
  let store: SessionStore;
  let inbox: Inbox;

  beforeEach(() => ({ store, inbox } = setup()));

  it('reports health from the mode', () => {
    expect(store.session.delivery).toBe('channel_unconfirmed');
    expect(setup('poll').store.session.delivery).toBe('poll');
  });

  it('take() returns undelivered messages oldest-first and delivers them', () => {
    store.humanReply('b', { text: '1' });
    store.humanReply('a', { text: '2' });
    expect(inbox.take().map((e) => e.message.text)).toEqual(['1', '2']);
    expect(inbox.undelivered()).toHaveLength(0);
    expect(deliveryOf(store, 'a')).toBe('delivered');
  });

  /** Simulate a successful channel push: issue an ack nonce, then mark pushed. */
  const push = (itemId: string, message: { id: string; seq: number }) => {
    const item = store.get(itemId)!;
    const msg = item.thread.find((m) => m.id === message.id)!;
    const ack = inbox.issueAck(itemId, msg);
    inbox.markPushed([message.id]);
    return ack;
  };

  describe('acknowledge', () => {
    it('with a valid ack: delivers up to it and confirms the channel', () => {
      const { message } = store.humanReply('a', { text: 'x' });
      const ack = push('a', message);
      expect(inbox.acknowledge('a', ack)).toEqual([]);
      expect(deliveryOf(store, 'a')).toBe('delivered');
      expect(inbox.channelConfirmed).toBe(true);
      expect(store.session.delivery).toBe('channel_live');
    });

    it('returns newer messages the agent has not seen instead of swallowing them', () => {
      const m1 = store.humanReply('a', { text: 'first' });
      const ack1 = push('a', m1.message);
      const m2 = store.humanReply('a', { text: 'second' });
      push('a', m2.message);
      const unseen = inbox.acknowledge('a', ack1);
      expect(unseen.map((e) => e.message.text)).toEqual(['second']);
      expect(inbox.undelivered()).toEqual([]);
    });

    it('without an ack: returns all undelivered and does not confirm', () => {
      const m1 = store.humanReply('a', { text: '1' });
      push('a', m1.message);
      expect(inbox.acknowledge('a').map((e) => e.message.text)).toEqual(['1']);
      expect(inbox.channelConfirmed).toBe(false);
    });

    it('a guessed or foreign ack proves nothing', () => {
      const m = store.humanReply('a', { text: '1' });
      const ackA = push('a', m.message);
      expect(inbox.acknowledge('a', 'guess')).toHaveLength(1);
      expect(inbox.channelConfirmed).toBe(false);
      const mb = store.humanReply('b', { text: '2' });
      push('b', mb.message);
      // ack for item a used on item b
      expect(inbox.acknowledge('b', ackA)).toHaveLength(1);
      expect(inbox.channelConfirmed).toBe(false);
    });

    it('a valid ack confirms even if a piggyback already delivered the message', () => {
      const m = store.humanReply('a', { text: '1' });
      const ack = push('a', m.message);
      expect(inbox.takePiggyback()).toHaveLength(1);
      inbox.acknowledge('a', ack);
      expect(inbox.channelConfirmed).toBe(true);
    });

    it('never confirms in poll mode', () => {
      ({ store, inbox } = setup('poll'));
      const m = store.humanReply('a', { text: '1' });
      const ack = push('a', m.message);
      inbox.acknowledge('a', ack);
      expect(inbox.channelConfirmed).toBe(false);
    });
  });

  describe('after confirmation', () => {
    it('confirming delivers everything already pushed, and later pushes count as delivered', () => {
      const m1 = store.humanReply('a', { text: '1' });
      const ack = push('a', m1.message);
      const mb = store.humanReply('b', { text: 'pushed earlier' });
      push('b', mb.message);
      inbox.acknowledge('a', ack); // confirms
      expect(deliveryOf(store, 'b')).toBe('delivered');
      const later = store.humanReply('b', { text: 'later' });
      push('b', later.message);
      expect(deliveryOf(store, 'b')).toBe('delivered');
      // never-pushed messages still flow through piggyback / get_updates
      store.humanReply('a', { text: 'unpushed' });
      expect(inbox.takePiggyback().map((e) => e.message.text)).toEqual(['unpushed']);
    });

    it('before confirmation, piggyback includes pushed messages (at-least-once)', () => {
      const { message } = store.humanReply('a', { text: 'x' });
      push('a', message);
      expect(inbox.takePiggyback()).toHaveLength(1);
    });

    it('explicit channel mode trusts pushes immediately', () => {
      ({ store, inbox } = setup('channel'));
      const { message } = store.humanReply('a', { text: 'x' });
      push('a', message);
      expect(deliveryOf(store, 'a')).toBe('delivered');
      expect(inbox.takePiggyback()).toHaveLength(0);
    });
  });

  describe('waitAndTake', () => {
    it('marks the session as listening only while blocked', async () => {
      expect(store.session.listening).toBe(false);
      const ac = new AbortController();
      const pending = inbox.waitAndTake(10_000, ac.signal);
      expect(store.session.listening).toBe(true);
      ac.abort();
      await pending;
      expect(store.session.listening).toBe(false);
      // A non-blocking check is not listening.
      await inbox.waitAndTake(0);
      expect(store.session.listening).toBe(false);
    });

    it('returns immediately when something is waiting', async () => {
      store.humanReply('a', { text: 'x' });
      expect(await inbox.waitAndTake(10_000)).toHaveLength(1);
    });

    it('wakes up when a human replies', async () => {
      const pending = inbox.waitAndTake(10_000);
      setTimeout(() => store.humanReply('a', { text: 'late' }), 5);
      const entries = await pending;
      expect(entries.map((e) => e.message.text)).toEqual(['late']);
    });

    it('times out with nothing', async () => {
      expect(await inbox.waitAndTake(5)).toEqual([]);
    });

    it('does not deliver into an already-cancelled request', async () => {
      store.humanReply('a', { text: 'x' });
      const ac = new AbortController();
      ac.abort();
      expect(await inbox.waitAndTake(1000, ac.signal)).toEqual([]);
      expect(inbox.undelivered()).toHaveLength(1);
    });

    it('a waiter that loses the race keeps waiting until its deadline', async () => {
      const a = inbox.waitAndTake(10_000);
      const b = inbox.waitAndTake(80);
      setTimeout(() => store.humanReply('a', { text: 'x' }), 5);
      const [ra, rb] = await Promise.all([a, b]);
      expect(ra.length + rb.length).toBe(1);
    });

    it('stops on abort and on releaseAll', async () => {
      const ac = new AbortController();
      const p1 = inbox.waitAndTake(10_000, ac.signal);
      ac.abort();
      expect(await p1).toEqual([]);
      const p2 = inbox.waitAndTake(10_000);
      inbox.releaseAll();
      expect(await p2).toEqual([]);
      // closed: never blocks again
      expect(await inbox.waitAndTake(10_000)).toEqual([]);
    });
  });

  describe('scoped to one session', () => {
    const scoped = (live: (owner?: string) => boolean) => {
      const store = new SessionStore({ session: { id: 's', name: 't', delivery: 'poll' } });
      const statuses: unknown[] = [];
      const inbox = new Inbox(store, {
        mode: 'channel',
        sessionId: 'me',
        isLive: live,
        onStatus: (st) => statuses.push(st),
      });
      store.postItems([{ id: 'mine', kind: 'question', title: 'M?' }], 'me');
      store.postItems([{ id: 'theirs', kind: 'question', title: 'T?' }], 'other');
      return { store, inbox, statuses };
    };

    it("another live session's answers are never taken or pushed", () => {
      const { store, inbox } = scoped((o) => o === 'other' || o === 'me');
      store.humanReply('theirs', { text: 'for them' });
      store.humanReply('mine', { text: 'for me' });
      expect(inbox.undelivered().map((e) => e.item.id)).toEqual(['mine']);
      expect(inbox.orphans()).toEqual([]);
      expect(inbox.takeWithOrphans().entries.map((e) => e.item.id)).toEqual(['mine']);
      expect(deliveryOf(store, 'theirs')).not.toBe('delivered');
      expect(store.get('theirs')?.owner).toBe('other');
    });

    it("an orphan's answer appears in takeWithOrphans, and is adopted and delivered", () => {
      const { store, inbox } = scoped((o) => o === 'me');
      store.humanReply('theirs', { text: 'left behind' });
      expect(inbox.undelivered()).toEqual([]);
      expect(inbox.orphans().map((e) => e.item.id)).toEqual(['theirs']);
      const took = inbox.takeWithOrphans();
      expect(took.entries.map((e) => e.message.text)).toEqual(['left behind']);
      expect([...took.adopted]).toEqual(['theirs']);
      expect(store.get('theirs')?.owner).toBe('me');
      expect(deliveryOf(store, 'theirs')).toBe('delivered');
      expect(inbox.orphans()).toEqual([]);
    });

    it('piggyback does not include orphans', () => {
      const { store, inbox } = scoped((o) => o === 'me');
      store.humanReply('theirs', { text: 'left behind' });
      expect(inbox.takePiggyback()).toEqual([]);
      expect(inbox.take()).toEqual([]);
      expect(deliveryOf(store, 'theirs')).not.toBe('delivered');
    });

    it('waitAndTakeWithOrphans wakes for an orphan answer and names it adopted', async () => {
      const { store, inbox } = scoped((o) => o === 'me');
      const pending = inbox.waitAndTakeWithOrphans(10_000);
      store.humanReply('theirs', { text: 'late' });
      const took = await pending;
      expect(took.entries.map((e) => e.message.text)).toEqual(['late']);
      expect([...took.adopted]).toEqual(['theirs']);
    });

    it('a card orphaned during the wait (answered before it) is named adopted', async () => {
      let otherLive = true;
      const { store, inbox } = scoped((o) => o === 'me' || (o === 'other' && otherLive));
      store.humanReply('theirs', { text: 'answered while they were here' });
      const pending = inbox.waitAndTakeWithOrphans(10_000);
      otherLive = false; // their session detaches; the hub wakes waiters
      inbox.wake();
      const took = await pending;
      expect(took.entries.map((e) => e.item.id)).toEqual(['theirs']);
      expect([...took.adopted]).toEqual(['theirs']);
    });

    it('onStatus reports listening during a blocking wait', async () => {
      const { inbox, statuses } = scoped(() => true);
      expect(statuses.at(-1)).toEqual({ delivery: 'channel_unconfirmed', listening: false });
      const ac = new AbortController();
      const pending = inbox.waitAndTake(10_000, ac.signal);
      expect(statuses.at(-1)).toEqual({ delivery: 'channel_unconfirmed', listening: true });
      ac.abort();
      await pending;
      expect(statuses.at(-1)).toEqual({ delivery: 'channel_unconfirmed', listening: false });
    });
  });
});
