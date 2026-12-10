import { useCallback, useState } from 'react';

/**
 * How Claude's words are set: `book` (serif, the default) or `terminal`
 * (monospace, one blank line between blocks, as Claude Code shows them).
 */
export type ReadingStyle = 'book' | 'terminal';
const KEY = 'asyncPrompts.reading';

const stored = (): ReadingStyle => (localStorage.getItem(KEY) === 'terminal' ? 'terminal' : 'book');

function apply(style: ReadingStyle) {
  document.documentElement.dataset.reading = style;
}

/** Apply before React renders, so text doesn't reflow on load. */
export function initReading(): void {
  apply(stored());
}

export function useReading(): [ReadingStyle, (style: ReadingStyle) => void] {
  const [style, setStyle] = useState<ReadingStyle>(stored);
  const set = useCallback((next: ReadingStyle) => {
    localStorage.setItem(KEY, next);
    apply(next);
    setStyle(next);
  }, []);
  return [style, set];
}
