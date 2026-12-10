import { useCallback, useSyncExternalStore } from 'react';
import type { SummaryMode } from '../api/types';

/**
 * What happens to a card's older messages once Claude has summarized it: the
 * header's setting, per browser, sent with each Summarize press.
 */
const KEY = 'asyncPrompts.summaryMode';
const MODES: readonly SummaryMode[] = ['fold', 'delete', 'keep_last'];
const listeners = new Set<() => void>();

const read = (): SummaryMode => {
  const v = localStorage.getItem(KEY);
  return MODES.includes(v as SummaryMode) ? (v as SummaryMode) : 'fold';
};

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

export function useSummaryMode(): [SummaryMode, (mode: SummaryMode) => void] {
  const mode = useSyncExternalStore(subscribe, read);
  const set = useCallback((next: SummaryMode) => {
    localStorage.setItem(KEY, next);
    for (const listener of [...listeners]) listener();
  }, []);
  return [mode, set];
}

export const SUMMARY_MODE_LABEL: Record<SummaryMode, string> = {
  fold: 'Folded away',
  delete: 'Deleted',
  keep_last: 'Kept: only the last exchange stays open',
};
