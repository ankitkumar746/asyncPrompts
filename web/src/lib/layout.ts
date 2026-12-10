import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/**
 * How a card opened full screen lays out its answer: `stacked` (below the
 * conversation, as in the list: the default) or `side` (beside it, on wide
 * windows). The default is a setting; each card can differ for this tab.
 */
export type FullLayout = 'stacked' | 'side';

const KEY = 'asyncPrompts.fullLayout';
const listeners = new Set<() => void>();

const readDefault = (): FullLayout => (localStorage.getItem(KEY) === 'side' ? 'side' : 'stacked');

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the setting.
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The default layout (the header's setting), shared by every card. */
export function useFullLayoutDefault(): [FullLayout, (layout: FullLayout) => void] {
  const layout = useSyncExternalStore(subscribe, readDefault);
  const set = useCallback((next: FullLayout) => {
    localStorage.setItem(KEY, next);
    for (const listener of [...listeners]) listener();
  }, []);
  return [layout, set];
}

const cardKey = (sessionId: string, itemId: string) =>
  `asyncPrompts.fullLayout.${sessionId}.${itemId}`;

/**
 * One card's layout: its own choice for this tab if it has one, else the
 * default. Once the card's layout and the default agree again (either side
 * moved), its own choice is dropped and later changes of the default apply.
 */
export function useCardLayout(
  sessionId: string,
  itemId: string,
): [FullLayout, (layout: FullLayout) => void] {
  const [fallback] = useFullLayoutDefault();
  const key = cardKey(sessionId, itemId);
  const [own, setOwn] = useState<FullLayout | null>(() => {
    const v = sessionStorage.getItem(key);
    return v === 'side' || v === 'stacked' ? v : null;
  });
  const set = useCallback(
    (next: FullLayout) => {
      if (next === readDefault()) {
        sessionStorage.removeItem(key);
        setOwn(null);
      } else {
        sessionStorage.setItem(key, next);
        setOwn(next);
      }
    },
    [key],
  );
  // The default moved onto the card's own choice: the card follows it from now on.
  useEffect(() => {
    if (own !== null && own === fallback) {
      sessionStorage.removeItem(key);
      setOwn(null);
    }
  }, [own, fallback, key]);
  return [own ?? fallback, set];
}
