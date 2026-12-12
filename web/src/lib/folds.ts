import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Folding many cards at once. New cards in "Needs you" start folded unless
 * the header's setting says open (kept in this browser). Each open card in a
 * section registers how to fold or unfold itself, so a section's "Fold all"
 * acts through the same choice the card's own fold button saves.
 */
export type NewCards = 'folded' | 'open';
export type FoldSection = 'needs' | 'working';

const KEY = 'asyncPrompts.newCards';
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of [...listeners]) listener();
};

const readNewCards = (): NewCards => (localStorage.getItem(KEY) === 'open' ? 'open' : 'folded');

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

/** Whether a new card in "Needs you" starts folded (the default) or open. */
export function useNewCards(): [NewCards, (next: NewCards) => void] {
  const value = useSyncExternalStore(subscribe, readNewCards);
  const set = useCallback((next: NewCards) => {
    localStorage.setItem(KEY, next);
    notify();
  }, []);
  return [value, set];
}

interface Entry {
  section: FoldSection;
  folded: boolean;
  setFolded: (folded: boolean) => void;
}
const cards = new Map<string, Entry>();
let version = 0;
const changed = () => {
  version += 1;
  notify();
};

/** A card on screen says where it is and whether it is folded. */
export function useFoldEntry(
  itemId: string,
  section: FoldSection,
  folded: boolean,
  setFolded: (folded: boolean) => void,
): void {
  useEffect(() => {
    cards.set(itemId, { section, folded, setFolded });
    changed();
  }, [itemId, section, folded, setFolded]);
  useEffect(
    () => () => {
      cards.delete(itemId);
      changed();
    },
    [itemId],
  );
}

const entriesOf = (section: FoldSection) =>
  [...cards.values()].filter((e) => e.section === section);

/** How many cards of a section are on screen, and how many of them are open. */
export function useSectionFolds(section: FoldSection): { shown: number; open: number } {
  useSyncExternalStore(subscribe, () => version);
  const entries = entriesOf(section);
  return { shown: entries.length, open: entries.filter((e) => !e.folded).length };
}

/** Fold (or unfold) every card of a section that is on screen. */
export function foldSection(section: FoldSection, folded: boolean): void {
  for (const entry of entriesOf(section)) if (entry.folded !== folded) entry.setFolded(folded);
}
