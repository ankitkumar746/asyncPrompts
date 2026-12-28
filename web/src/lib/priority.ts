import { useRef, useState } from 'react';
import type { ItemView, PriorityLevel } from '../api/types';
import { staleProjects } from './retention';

/** What the card shows: the human's own priority wins over Claude's. */
export const shownPriority = (
  item: Pick<ItemView, 'humanPriority' | 'agentPriority'>,
): PriorityLevel | undefined => item.humanPriority ?? item.agentPriority?.level;

export const PRIORITY_LEVELS: readonly PriorityLevel[] = [1, 2, 3];

export const PRIORITY_MEANING: Record<PriorityLevel, string> = {
  1: 'Blocks Claude’s main work now',
  2: 'Needed soon, or blocks part of the work',
  3: 'Can wait',
};

/** The human put it aside, and it is still open. */
export const isPutAside = (item: Pick<ItemView, 'later' | 'status'>): boolean =>
  item.later === true && item.status !== 'resolved';

/** Claude proposed to close it, and waits for the human to agree. */
export const isToReview = (item: Pick<ItemView, 'resolution' | 'later' | 'status'>): boolean =>
  item.status !== 'resolved' &&
  item.resolution.state === 'proposed' &&
  item.resolution.by === 'agent' &&
  !isPutAside(item);

/** A filter chip: a priority level, the cards put aside, or those Claude wants to close. */
export type FilterKey = '1' | '2' | '3' | 'later' | 'review';
export const FILTER_KEYS: readonly FilterKey[] = ['1', '2', '3', 'later', 'review'];

/**
 * A card without a priority goes with P3, so a filter can always reach it.
 * Claude can't post one, but cards saved before that rule may lack it.
 */
const keyOf = (item: ItemView) => String(shownPriority(item) ?? 3) as FilterKey;

/**
 * Nothing selected shows everything but the cards put aside: those show only
 * with "Later". The filter only hides, never reorders.
 */
export const matchesFilter = (item: ItemView, selected: ReadonlySet<FilterKey>) =>
  isPutAside(item)
    ? selected.has('later')
    : selected.size === 0 ||
      selected.has(keyOf(item)) ||
      (selected.has('review') && isToReview(item));

/** Pinned cards first, each group in its existing (creation) order. */
export const pinnedFirst = (items: readonly ItemView[]): ItemView[] => [
  ...items.filter((i) => i.pinned),
  ...items.filter((i) => !i.pinned),
];

const PREFIX = 'asyncPrompts.filter.';
const storageKey = (sessionId: string) => `${PREFIX}${sessionId}`;

/** Drop the filters of projects not opened here for 30 days (like pruneDrafts). */
export function pruneFilters(project: string): void {
  try {
    const found: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) found.push(k.slice(PREFIX.length));
    }
    for (const id of staleProjects(project, found)) localStorage.removeItem(storageKey(id));
  } catch {
    // Storage unavailable: nothing to prune.
  }
}

/** Cards that must not vanish when the chips change: focus inside, or a rename open. */
function inUse(): Set<string> {
  const ids = new Set<string>();
  if (typeof document === 'undefined') return ids;
  const active = document.activeElement?.closest<HTMLElement>('[data-item]')?.dataset.item;
  if (active) ids.add(active);
  for (const edit of document.querySelectorAll('[data-item] .title-edit')) {
    const id = edit.closest<HTMLElement>('[data-item]')?.dataset.item;
    if (id) ids.add(id);
  }
  // A card open full screen (its sheet lives outside the list).
  for (const sheet of document.querySelectorAll<HTMLElement>('[data-full-item]')) {
    if (sheet.dataset.fullItem) ids.add(sheet.dataset.fullItem);
  }
  return ids;
}

/**
 * Which cards the filter shows, latched one way so a card never vanishes on
 * its own: any card that matches the filter is shown, and a shown card is
 * hidden only when the human changes the chips (and not even then while it is
 * in use). So a card Claude raises into the filter appears; one whose priority
 * drops stays, with its new label, until the next chip change. Only a card the
 * human puts aside, or brings back while only "Later" is shown, goes at once.
 */
export function useFilterLatch(
  all: readonly ItemView[],
  selected: ReadonlySet<FilterKey>,
  /** A card always shown (and then latched): the one open full screen. */
  keep?: string | null,
): (item: ItemView) => boolean {
  const latch = useRef<{ key: string; shown: Set<string> } | null>(null);
  const key = [...selected].sort().join(',');
  if (!latch.current || latch.current.key !== key) {
    latch.current = { key, shown: inUse() };
  }
  const shown = latch.current.shown;
  if (keep) shown.add(keep);
  for (const item of all) if (matchesFilter(item, selected)) shown.add(item.id);
  const onlyLater = selected.size === 1 && selected.has('later');
  return (item) =>
    item.id === keep ||
    matchesFilter(item, selected) ||
    (!isPutAside(item) && !onlyLater && shown.has(item.id));
}

function stored(sessionId: string | undefined): ReadonlySet<FilterKey> {
  if (!sessionId) return new Set();
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(sessionId)) ?? '[]');
    return new Set(
      Array.isArray(raw) ? raw.filter((k): k is FilterKey => FILTER_KEYS.includes(k)) : [],
    );
  } catch {
    return new Set();
  }
}

export interface PriorityFilter {
  selected: ReadonlySet<FilterKey>;
  toggle: (key: FilterKey) => void;
  clear: () => void;
}

/** The priority filter, remembered per session in this browser. */
export function usePriorityFilter(sessionId: string | undefined): PriorityFilter {
  const [state, setState] = useState(() => ({ id: sessionId, selected: stored(sessionId) }));
  // The session arrives after the first render: load its filter then.
  let current = state;
  if (state.id !== sessionId) {
    current = { id: sessionId, selected: stored(sessionId) };
    setState(current);
  }
  const save = (next: ReadonlySet<FilterKey>) => {
    try {
      if (sessionId) localStorage.setItem(storageKey(sessionId), JSON.stringify([...next]));
    } catch {
      // Storage full or blocked: the filter still applies for this page.
    }
    setState({ id: sessionId, selected: next });
  };
  return {
    selected: current.selected,
    toggle: (key) => {
      const next = new Set(current.selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      save(next);
    },
    clear: () => save(new Set()),
  };
}
