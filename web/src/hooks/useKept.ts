import { createContext, useCallback, useContext, useState } from 'react';

/**
 * Small pieces of a card body's own state (a field left open, a warning
 * shown) that must survive the body remounting when the card opens or
 * closes full screen. The card provides one store per body (needs you,
 * working, folded) and starts a fresh one when the body changes, so a section
 * move still starts that body afresh, as before.
 */
export const KeptContext = createContext<Map<string, unknown> | null>(null);

export function useKept<T>(name: string, initial: () => T): [T, (next: T) => void] {
  const kept = useContext(KeptContext);
  const [value, setValue] = useState<T>(() =>
    kept?.has(name) ? (kept.get(name) as T) : initial(),
  );
  const set = useCallback(
    (next: T) => {
      kept?.set(name, next);
      setValue(next);
    },
    [kept, name],
  );
  return [value, set];
}
