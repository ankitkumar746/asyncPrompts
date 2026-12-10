import { describe, expect, it } from 'vitest';
import { agentThread, pendingRequest, summaryView } from './summary.js';
import type { Item, Message, SummaryMode } from './types.js';

let seq = 0;
const msg = (fields: Partial<Message> & Pick<Message, 'author' | 'event'>): Message => {
  seq += 1;
  return { id: `m${seq}`, seq, at: seq, ...fields };
};
const post = () => msg({ author: 'agent', event: 'post' });
const human = (text = 'h') => msg({ author: 'human', event: 'reply', text, delivery: 'delivered' });
const agent = (text = 'a') => msg({ author: 'agent', event: 'reply', text });
const request = (mode: SummaryMode = 'fold', delivery: Message['delivery'] = 'delivered') =>
  msg({ author: 'human', event: 'summarize_request', summaryMode: mode, delivery });
const summary = (req: Message, text = 'the summary') =>
  msg({
    author: 'agent',
    event: 'summary',
    text,
    summaryMode: req.summaryMode,
    throughSeq: req.seq,
  });

const card = (thread: Message[], resolved = false): Item => ({
  id: 'c1',
  kind: 'question',
  title: 'Card',
  optionsVersion: 1,
  thread,
  resolution: resolved ? { state: 'resolved', at: 1 } : { state: 'open' },
  createdAt: 1,
  updatedAt: 1,
  version: 1,
});

/** A post and six alternating replies: the shortest card that can be summarized. */
const sixReplies = () => [
  post(),
  human('h1'),
  agent('a1'),
  human('h2'),
  agent('a2'),
  human('h3'),
  agent('a3'),
];

describe('summaryView', () => {
  it('fold: everything after the post up to the request is folded', () => {
    const thread = sixReplies();
    const req = request('fold');
    const sum = summary(req);
    const view = summaryView(card([...thread, req, sum]));
    expect(view.summaryId).toBe(sum.id);
    expect(view.mode).toBe('fold');
    expect(view.folded).toEqual([...thread.slice(1), req].map((m) => m.id));
  });

  it('keep_last keeps the last human reply and what follows it up to the request', () => {
    const thread = sixReplies();
    const req = request('keep_last');
    const view = summaryView(card([...thread, req, summary(req)]));
    // h3 and a3 stay open; the request itself is always folded.
    expect(view.folded).toEqual([...thread.slice(1, 5), req].map((m) => m.id));
  });

  it('the post is never folded', () => {
    const thread = sixReplies();
    const req = request('delete');
    const view = summaryView(card([...thread, req, summary(req)]));
    expect(view.folded).not.toContain(thread[0]?.id);
  });

  it('a message after the request stays visible', () => {
    const thread = sixReplies();
    const req = request();
    const late = human('sent while Claude wrote the summary');
    const view = summaryView(card([...thread, req, late, summary(req)]));
    expect(view.folded).not.toContain(late.id);
  });

  it('resummarizing folds the earlier summary', () => {
    const first = request();
    const firstSummary = summary(first);
    const more = [human(), agent(), human(), agent(), human(), agent()];
    const second = request();
    const view = summaryView(
      card([...sixReplies(), first, firstSummary, ...more, second, summary(second, 'newer')]),
    );
    expect(view.folded).toContain(firstSummary.id);
  });

  it('unavailable: resolved > waiting > short', () => {
    const waiting = request('fold', 'pending');
    expect(summaryView(card([post(), human(), waiting], true)).unavailable).toBe('resolved');
    expect(summaryView(card([post(), human(), waiting])).unavailable).toBe('waiting');
    expect(summaryView(card([post(), human(), agent()])).unavailable).toBe('short');
    expect(summaryView(card(sixReplies())).unavailable).toBeUndefined();
  });

  it('counts only messages after the current summary towards the minimum', () => {
    const req = request();
    const thread = [...sixReplies(), req, summary(req), human()];
    expect(summaryView(card(thread)).unavailable).toBe('short');
  });
});

describe('pendingRequest and agentThread', () => {
  it('a request is pending until a summary follows it', () => {
    const req = request();
    expect(pendingRequest(card([...sixReplies(), req]))?.id).toBe(req.id);
    expect(pendingRequest(card([...sixReplies(), req, summary(req)]))).toBeUndefined();
  });

  it('agentThread leaves folded messages out', () => {
    const thread = sixReplies();
    const req = request();
    const sum = summary(req);
    expect(agentThread(card([...thread, req, sum])).map((m) => m.id)).toEqual([
      thread[0]?.id,
      sum.id,
    ]);
  });
});

describe('final review fixes', () => {
  it('an answer Claude has not replied to stays open, for the page and for Claude', () => {
    const thread = sixReplies();
    const owed = human('answered just before Summarize');
    const req = request();
    const view = summaryView(card([...thread, owed, req, summary(req)]));
    expect(view.folded).not.toContain(owed.id);
    expect(agentThread(card([...thread, owed, req, summary(req)])).map((m) => m.id)).toContain(
      owed.id,
    );
  });

  it("keep_last keeps the last human reply and Claude's first reply after it", () => {
    const thread = [post(), human('h1'), agent('a1'), human('h2'), agent('a2')];
    const progress = [agent('p1'), agent('p2'), agent('p3'), agent('p4')];
    const req = request('keep_last');
    const view = summaryView(card([...thread, ...progress, req, summary(req)]));
    // h2 and a2 stay; the progress updates after them fold.
    expect(view.folded).toEqual(
      [thread[1], thread[2], ...progress, req].map((m) => (m as Message).id),
    );
  });

  it('keep_last always folds an earlier summary', () => {
    const before = sixReplies();
    const first = request('keep_last');
    const s1 = summary(first);
    const updates = [agent(), agent(), agent(), agent(), agent(), agent()];
    const second = request('keep_last');
    const view = summaryView(card([...before, first, s1, ...updates, second, summary(second)]));
    expect(view.folded).toContain(s1.id);
  });
});
