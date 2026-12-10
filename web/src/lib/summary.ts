import type { ItemView, Message, SummaryView } from '../api/types';

/** The page's view of a card's summary; `unsupported`: an older hub that can't summarize. */
export type PageSummaryView = Omit<SummaryView, 'unavailable'> & {
  unavailable?: SummaryView['unavailable'] | 'unsupported';
};

/** A hub from before summarizing sends no summaryView: nothing folded, no button. */
export const summaryViewOf = (item: ItemView): PageSummaryView =>
  item.summaryView ?? { folded: [], unavailable: 'unsupported' };

/**
 * The message that decides whose move it is and since when (as the server's
 * statusOf): the last one that isn't a summary or a request a summary answered.
 */
export function decidingMessage(thread: readonly Message[]): Message | undefined {
  let through = 0;
  for (const m of thread) if (m.event === 'summary') through = Math.max(through, m.throughSeq ?? 0);
  return thread.findLast(
    (m) => m.event !== 'summary' && !(m.event === 'summarize_request' && m.seq <= through),
  );
}

/**
 * What Claude set about the card, if still current: set after your last
 * message (one you sent since means Claude hasn't answered it yet). Claude's
 * own reply may be stamped just after the status it carries: that's fine.
 */
export function currentWork(item: ItemView): ItemView['work'] {
  const yours = item.thread.findLast(
    (m) => m.author === 'human' && m.event !== 'summarize_request',
  );
  return item.work && (!yours || item.work.at >= yours.at) ? item.work : undefined;
}
