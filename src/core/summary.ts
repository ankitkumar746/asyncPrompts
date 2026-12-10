/**
 * Summarizing a card: which messages a summary folds away, and whether the
 * human can ask for one now. Pure and derived from the thread, so the store,
 * Claude's view (src/mcp/format.ts) and the page all agree.
 */
import { type Item, type Message, SUMMARIZE_MIN_MESSAGES, type SummaryView } from './types.js';

const isRequest = (m: Message) => m.event === 'summarize_request';

/** The card's current summary: the last one in its thread. */
const currentSummary = (item: Pick<Item, 'thread'>): Message | undefined =>
  item.thread.findLast((m) => m.event === 'summary');

/** The latest summarize request with no summary after it. */
export function pendingRequest(item: Pick<Item, 'thread'>): Message | undefined {
  for (let i = item.thread.length - 1; i >= 0; i--) {
    const m = item.thread[i] as Message;
    if (m.event === 'summary') return undefined;
    if (isRequest(m)) return m;
  }
  return undefined;
}

/**
 * Ids the current summary folds away, among the messages it covers. Never the
 * post (thread[0]), and never an answer Claude hasn't replied to yet: Claude
 * still owes it, so it stays open on the page and in list_items. In
 * `keep_last`, the last human reply and Claude's first reply after it stay
 * open. Requests and earlier summaries always fold.
 */
function foldedIds(item: Pick<Item, 'thread'>, summary: Message | undefined): string[] {
  const through = summary?.throughSeq;
  if (!summary || through === undefined) return [];
  const covered = item.thread.slice(1).filter((m) => m.seq <= through);
  const isClaudes = (m: Message) => m.author === 'agent' && m.event !== 'summary';
  const lastClaude = covered.findLast(isClaudes)?.seq ?? 0;
  const owed = (m: Message) => m.author === 'human' && !isRequest(m) && m.seq > lastClaude;
  const kept = new Set<string>();
  if (summary.summaryMode === 'keep_last') {
    const at = covered.findLastIndex((m) => m.author === 'human' && m.event === 'reply');
    const last = covered[at];
    if (last) {
      kept.add(last.id);
      const reply = covered.slice(at + 1).find(isClaudes);
      if (reply) kept.add(reply.id);
    }
  }
  return covered.filter((m) => !owed(m) && !kept.has(m.id)).map((m) => m.id);
}

/**
 * The message that decides whose move it is (store.statusOf): the last one
 * that isn't a summary or a request a summary has answered. A summary only
 * tidies the card; it never makes it the human's move.
 */
export function decidingMessage(thread: readonly Message[]): Message | undefined {
  let through = 0;
  for (const m of thread) if (m.event === 'summary') through = Math.max(through, m.throughSeq ?? 0);
  return thread.findLast((m) => m.event !== 'summary' && !(isRequest(m) && m.seq <= through));
}

function unavailable(item: Item, summary: Message | undefined): SummaryView['unavailable'] {
  if (item.resolution.state === 'resolved') return 'resolved';
  const request = pendingRequest(item);
  if (request && request.delivery !== 'delivered') return 'waiting';
  const since = item.thread
    .slice(1)
    .filter((m) => !isRequest(m) && (!summary || m.seq > summary.seq));
  return since.length < SUMMARIZE_MIN_MESSAGES ? 'short' : undefined;
}

export function summaryView(item: Item): SummaryView {
  const summary = currentSummary(item);
  const why = unavailable(item, summary);
  return {
    ...(summary ? { summaryId: summary.id, mode: summary.summaryMode } : {}),
    folded: foldedIds(item, summary),
    ...(why ? { unavailable: why } : {}),
  };
}

/** The thread as Claude reads it back: folded messages left out. */
export function agentThread(item: Pick<Item, 'thread'>): Message[] {
  const folded = new Set(foldedIds(item, currentSummary(item)));
  return item.thread.filter((m) => !folded.has(m.id));
}
