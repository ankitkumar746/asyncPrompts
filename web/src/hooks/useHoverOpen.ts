import { type FocusEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { markPressDismissed } from '../lib/dismiss';

const OPEN_MS = 120;
const CLOSE_MS = 220;

/**
 * Something that opens while the pointer rests on it (or keyboard focus is in
 * it) and closes after. The short delays let the pointer pass over it, and
 * travel into what it opened. Esc closes it; so does a press outside, which is
 * how touch leaves.
 */
export function useHoverOpen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);

  const set = (next: boolean, after = 0) => {
    window.clearTimeout(timer.current);
    if (after) timer.current = window.setTimeout(() => setOpen(next), after);
    else setOpen(next);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onPress = (e: globalThis.PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      if (e.pointerType === 'touch') markPressDismissed();
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const props = {
    ref,
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== 'touch') set(true, OPEN_MS);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType !== 'touch') set(false, CLOSE_MS);
    },
    onFocus: (e: FocusEvent) => {
      if (e.target.matches(':focus-visible')) set(true);
    },
    onBlur: (e: FocusEvent) => {
      if (!ref.current?.contains(e.relatedTarget)) set(false);
    },
  };
  return { open, set, props };
}
