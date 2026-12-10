import { cancelFrame, frame } from 'motion/react';
import { useLayoutEffect, useRef } from 'react';

/**
 * Keeps what you are typing in, or else the card at the top of the screen,
 * where it is on screen when other cards change section, arrive or grow.
 * Without this, a card coming back to "Needs you" above you pushes what you
 * are reading down the page mid-sentence. Browser scroll anchoring doesn't
 * catch it: the cards' layout animations move them with transforms.
 *
 * It holds the anchor's on-screen position, not its layout position: after
 * each frame motion renders, and before the browser paints, the page scrolls
 * by however far the anchor drifted. That covers cards travelling (motion's
 * layout animations run in page coordinates, so scrolling doesn't disturb
 * them), threads unfolding above a field, and several changes in a row.
 *
 * Cards are found by `data-item` and `data-status`, the status they were last
 * drawn with. A card that itself changes section, or is pinned or unpinned
 * (`data-pinned`), is never the anchor: the page stays with the cards that
 * stayed put, not with the one you just sent to the top.
 */
export function useScrollAnchor(
  epoch: string,
  statusOf: (id: string) => string | undefined,
  pinnedOf: (id: string) => boolean = () => false,
) {
  const last = useRef(epoch);
  // undefined: no new epoch this commit; null: a new epoch with nothing to hold.
  const pending = useRef<Anchor | null | undefined>(undefined);
  const holding = useRef<{ anchor: Anchor; release: () => void } | null>(null);
  // Cards that changed section lately: mid-flight, their rects are transformed.
  const moved = useRef(new Map<string, number>());

  // Measured during render, before React touches the DOM for the new epoch.
  // While a hold is still settling, positions on screen are mid-correction:
  // keep holding the same target unless its card is the one moving now.
  if (last.current !== epoch && typeof document !== 'undefined') {
    last.current = epoch;
    const now = performance.now();
    for (const el of document.querySelectorAll<HTMLElement>('[data-item]')) {
      const id = el.dataset.item;
      const pinned = el.dataset.pinned === 'true';
      if (id && (statusOf(id) !== el.dataset.status || pinnedOf(id) !== pinned))
        moved.current.set(id, now);
    }
    for (const [id, at] of moved.current) if (now - at > HOLD_MS) moved.current.delete(id);
    const held = holding.current?.anchor;
    pending.current =
      held && statusOf(held.id) === held.status && !moved.current.has(held.id)
        ? held
        : pickAnchor(statusOf, (id) => moved.current.has(id));
  }

  // Every commit; only one after a new epoch does anything.
  useLayoutEffect(() => {
    const anchor = pending.current;
    if (anchor === undefined) return;
    pending.current = undefined;
    holding.current?.release();
    if (!anchor) return;
    // The field, while it exists; else its card, held where the card was.
    const target = (): { node: HTMLElement; top: number } | null => {
      if (anchor.field?.isConnected) return { node: anchor.field, top: anchor.top };
      const card = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(anchor.id)}"]`);
      return card && { node: card, top: anchor.cardTop };
    };

    let written: number | undefined;
    let started: number | undefined;
    const hold = () => {
      const now = performance.now();
      started ??= now;
      const t = target();
      // Scrolling by hand (wheel, touch, keys, scrollbar) takes over.
      const byHand = written !== undefined && Math.abs(window.scrollY - written) > 2;
      if (!t || byHand) return release();
      const drift = t.node.getBoundingClientRect().top - t.top;
      if (Math.abs(drift) >= 0.5)
        window.scrollTo({ top: window.scrollY + drift, behavior: 'instant' });
      written = window.scrollY;
      // Counted from the first frame, so a paused tab still gets its corrections.
      if (now - started > HOLD_MS) release();
    };
    const me = { anchor, release: () => {} };
    me.release = () => {
      cancelFrame(hold);
      if (holding.current === me) holding.current = null;
    };
    const release = me.release;
    holding.current = me;
    // Motion applies this commit's starting transforms in a microtask queued
    // by the cards' own layout effects (which run before this one). Correct
    // right after it, before the first paint, then after each frame motion
    // renders, before the browser paints.
    queueMicrotask(() => {
      if (holding.current !== me) return;
      hold();
      if (holding.current === me) frame.postRender(hold, true);
    });
  });
}

/** Long enough for travel (0.52s) and unfolding to settle. */
const HOLD_MS = 900;

interface Anchor {
  id: string;
  /** The field being typed in, if any: it is what must not move. */
  field?: HTMLElement | undefined;
  /** On-screen top when the change arrived: the field's, or the card's. */
  top: number;
  /** The card's on-screen top then, for when the field goes away. */
  cardTop: number;
  /** The card's status then: if it changes, this anchor is stale. */
  status: string;
}

function pickAnchor(
  statusOf: (id: string) => string | undefined,
  inFlight: (id: string) => boolean,
): Anchor | null {
  const cards = [...document.querySelectorAll<HTMLElement>('[data-item]')].filter(
    (el) =>
      el.dataset.item &&
      statusOf(el.dataset.item) === el.dataset.status &&
      !inFlight(el.dataset.item),
  );
  // Focus on a control inside a card you can see. A card keeps focus itself
  // after you send from it, wherever it went; that doesn't count.
  const active = document.activeElement;
  const focused = cards.find((el) => el !== active && el.contains(active) && onScreen(el));
  // Near the top of the page with nothing focused, new cards should show up in
  // view, not above it.
  const chosen =
    focused ??
    (window.scrollY > 8
      ? cards.find((el) => el.getBoundingClientRect().bottom > HEADER_PX)
      : undefined);
  if (!chosen?.dataset.item) return null;
  // A control inside a card's scrolling conversation moves with that scroll,
  // not with the page: hold the card instead.
  const field =
    focused && active instanceof HTMLElement && !active.closest('.conversation')
      ? active
      : undefined;
  const cardTop = chosen.getBoundingClientRect().top;
  return {
    id: chosen.dataset.item,
    field,
    top: field ? field.getBoundingClientRect().top : cardTop,
    cardTop,
    status: chosen.dataset.status ?? '',
  };
}

/** The sticky header covers the top of the viewport. */
const HEADER_PX = 72;

function onScreen(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > HEADER_PX && r.top < window.innerHeight;
}
