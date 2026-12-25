/**
 * The prompt bar's height, for cards to fit above it. The bar (PromptBar)
 * reports it as it grows; open cards (Card.tsx) refit when it changes.
 */
let height = 0;
const listeners = new Set<() => void>();

export const barHeight = (): number => height;

export function setBarHeight(px: number): void {
  if (px === height) return;
  height = px;
  // What the browser scrolls into sight, such as the line you type, stays above the bar.
  document.documentElement.style.scrollPaddingBottom = px ? `${px + 8}px` : '';
  for (const listener of listeners) listener();
}

/** Told when the bar's height changes; returns unsubscribe. */
export function onBarHeight(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
