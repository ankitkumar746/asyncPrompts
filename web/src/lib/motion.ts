/** JS mirrors of the motion tokens in styles/tokens.css (--dur-move, --ease-move, --ease-out). */
export const EASE_MOVE = [0.3, 0.1, 0.15, 1] as const;
export const EASE_OUT = [0.2, 0.7, 0.2, 1] as const;

/** Cards travelling between sections, sections expanding. */
export const TRAVEL = { type: 'tween', duration: 0.52, ease: EASE_MOVE } as const;

/** New text arriving on a sheet that is still resizing: wait, then fade. */
export const ARRIVE = { duration: 0.32, delay: 0.16, ease: 'easeOut' } as const;

/** Height reveal used by threads, follow-ups and the Resolved list. */
export const COLLAPSE = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1 },
  exit: { height: 0, opacity: 0 },
} as const;
