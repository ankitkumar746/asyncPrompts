import { describe, expect, it } from 'vitest';
import type { ItemView, Message } from '../api/types';
import { currentWork, decidingMessage, summaryViewOf } from './summary';

const m = (seq: number, fields: Partial<Message> & Pick<Message, 'author' | 'event'>): Message => ({
  id: `m${seq}`,
  seq,
  at: seq,
  ...fields,
});

describe('summaryViewOf', () => {
  it('a card from an older hub (no summaryView) has nothing folded and no Summarize', () => {
    const item = { thread: [] } as unknown as ItemView;
    expect(summaryViewOf(item)).toEqual({ folded: [], unavailable: 'unsupported' });
  });
});

describe('decidingMessage', () => {
  it('skips summaries and the requests they answered', () => {
    const work = m(2, { author: 'agent', event: 'reply' });
    const thread = [
      m(1, { author: 'agent', event: 'post' }),
      work,
      m(3, { author: 'human', event: 'summarize_request' }),
      m(4, { author: 'agent', event: 'summary', throughSeq: 3 }),
    ];
    expect(decidingMessage(thread)?.id).toBe(work.id);
  });

  it('a request still waiting for its summary decides', () => {
    const req = m(3, { author: 'human', event: 'summarize_request' });
    expect(decidingMessage([m(1, { author: 'agent', event: 'post' }), req])?.id).toBe(req.id);
  });
});

describe('currentWork', () => {
  const work = (at: number) => ({ state: 'working' as const, note: 'Migrating', at });
  it("Claude's status counts when set a moment before its own reply", () => {
    // The hub stamps the status, then the reply, a millisecond later.
    const item = {
      work: work(10),
      thread: [
        m(1, { author: 'agent', event: 'post', at: 1 }),
        m(2, { author: 'human', event: 'reply', at: 5 }),
        m(3, { author: 'agent', event: 'reply', at: 11 }),
      ],
    } as unknown as ItemView;
    expect(currentWork(item)?.note).toBe('Migrating');
  });

  it('an answer you sent since the status means Claude has not answered it yet', () => {
    const item = {
      work: work(10),
      thread: [
        m(1, { author: 'agent', event: 'post', at: 1 }),
        m(2, { author: 'human', event: 'reply', at: 12 }),
      ],
    } as unknown as ItemView;
    expect(currentWork(item)).toBeUndefined();
  });
});
