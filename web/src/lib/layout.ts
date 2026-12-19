import { useCallback, useSyncExternalStore } from 'react';

/**
 * How a card opened full screen lays out its answer: `stacked` (below the
 * conversation, as in the list: the default) or `side` (beside it, on wide
 * windows). One choice for every card, made with the switch in a full-screen card.
 */
export type FullLayout = 'stacked' | 'side';

const KEY = 'asyncPrompts.fullLayout';
const listeners = new Set<() => void>();

const readLayout = (): FullLayout => (localStorage.getItem(KEY) === 'side' ? 'side' : 'stacked');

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

/** The layout of full-screen cards, shared by every card and remembered. */
export function useFullLayout(): [FullLayout, (layout: FullLayout) => void] {
  const layout = useSyncExternalStore(subscribe, readLayout);
  const set = useCallback((next: FullLayout) => {
    localStorage.setItem(KEY, next);
    for (const listener of [...listeners]) listener();
  }, []);
  return [layout, set];
}
