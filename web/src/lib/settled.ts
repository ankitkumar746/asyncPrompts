import type { ItemView } from '../api/types';

/**
 * Your answer to the card's options, while they are still the ones you chose
 * from. What Claude writes after that is about something else, so they needn't
 * show again. The Mac app has the same rule: `Item.settled` in CardWords.swift.
 */
export function settledAnswer({ kind, thread }: Pick<ItemView, 'kind' | 'thread'>): string | null {
  const isChoice = kind === 'single_choice' || kind === 'multi_choice';
  if (!isChoice && kind !== 'suggestion') return null;
  const answer = thread.findLast(
    (m) => m.author === 'human' && Boolean(m.verdict || m.choices?.length || m.other),
  );
  if (!answer) return null;
  // Whatever a suggestion says is what you approved.
  const asksAgain = (change: string) =>
    isChoice ? change === 'options' || change === 'allowOther' : change !== 'priority';
  const isChanged = thread.some(
    (m) => m.seq > answer.seq && m.author === 'agent' && m.changes?.some(asksAgain),
  );
  if (isChanged) return null;
  if (answer.verdict === 'approve') return 'You approved this';
  if (answer.verdict === 'reject') return 'You rejected this';
  const picked = [...(answer.choices ?? []).map((c) => c.label), answer.other].filter(Boolean);
  return `You picked: ${picked.join(', ')}`;
}
