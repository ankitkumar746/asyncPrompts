import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { projectHash } from '../api/client';
import { announce } from '../lib/announce';
import type { FullLayout } from '../lib/layout';
import { ColumnsIcon, ExpandIcon, ShrinkIcon } from './Icons';

const PREFIX = '#card=';
const MARK = 'asyncPromptsCard';
const hashOf = (itemId: string) => `${PREFIX}${encodeURIComponent(itemId)}`;
/** The address without a card: the project's page (`#/p/<key>`). */
const pageAddress = () => window.location.pathname + window.location.search + projectHash();

/** The card named in the address (`#card=<id>`), if any. */
const cardInHash = () => {
  const { hash } = window.location;
  if (!hash.startsWith(PREFIX)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length));
  } catch {
    return null;
  }
};

// pushState and replaceState fire no event of their own; this one tells
// useCardInHash the address changed.
const CHANGED = 'asyncprompts:card';
const changed = () => window.dispatchEvent(new Event(CHANGED));
const subscribeHash = (listener: () => void) => {
  window.addEventListener('popstate', listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(CHANGED, listener);
  };
};
/** The card the address opens full screen, if any. */
export const useCardInHash = () => useSyncExternalStore(subscribeHash, cardInHash);

/**
 * Open a card full screen from outside its page (a notification from another
 * project): the same history entry the card's own button adds.
 */
export function openCardInAddress(itemId: string): void {
  const state = (window.history.state as Record<string, unknown> | null) ?? {};
  window.history.pushState({ ...state, [MARK]: itemId }, '', hashOf(itemId));
  changed();
}

/**
 * Takes `#card=…` out of the address. If this tab added the entry (marked in
 * history.state), go back over it, so Back isn't left with a dead step;
 * otherwise (a link pasted or reloaded) clean the address in place.
 */
function leaveCardEntry() {
  if (!window.location.hash.startsWith(PREFIX)) return;
  const state = window.history.state as Record<string, unknown> | null;
  if (state && MARK in state) {
    window.history.back();
    return;
  }
  window.history.replaceState(state, '', pageAddress());
  changed();
}

/**
 * A card opened to fill the window. Opening adds `#card=<id>` to the address
 * (a history entry of its own), so the browser's Back closes it, Forward
 * opens it again, and a reload keeps it open.
 */
export function useFullScreen(itemId: string) {
  const [full, setFull] = useState(() => cardInHash() === itemId);
  const fullRef = useRef(full);
  fullRef.current = full;

  useEffect(() => {
    const onPop = () => setFull(cardInHash() === itemId);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [itemId]);

  // The card left the page while open (it resolved): leave a clean address,
  // and say why the sheet went away. Checked a moment later, so a remount
  // (React's development double-mount) isn't taken for the card leaving.
  useEffect(
    () => () => {
      if (!fullRef.current) return;
      window.setTimeout(() => {
        if (document.querySelector(`[data-full-item="${CSS.escape(itemId)}"]`)) return;
        if (cardInHash() === itemId) leaveCardEntry();
        announce('The card you had open full screen was resolved, so it closed.');
      }, 0);
    },
    [itemId],
  );

  const open = () => {
    if (full) return;
    const state = (window.history.state as Record<string, unknown> | null) ?? {};
    window.history.pushState({ ...state, [MARK]: itemId }, '', hashOf(itemId));
    changed();
    setFull(true);
  };
  const close = () => {
    if (!full) return;
    setFull(false);
    if (cardInHash() === itemId) leaveCardEntry();
  };
  return { full, open, close, toggle: () => (full ? close() : open()) };
}

/**
 * Once the cards are known, and again on every Back/Forward, drops a
 * `#card=…` that names no open card (an old link, a resolved card), so a card
 * posted or reopened later under that id doesn't open by itself.
 */
export function useStaleCardHash(ready: boolean, isOpenCard: (id: string) => boolean) {
  const checked = useRef(false);
  const isOpen = useRef(isOpenCard);
  isOpen.current = isOpenCard;
  useEffect(() => {
    if (!ready) return;
    const stale = () => {
      const id = cardInHash();
      return id !== null && !isOpen.current(id);
    };
    if (!checked.current) {
      checked.current = true;
      if (stale()) leaveCardEntry();
    }
    // Back/Forward onto a dead entry: strip it in place. Going back from a
    // popstate would bounce the reader off the entry they just moved to.
    const onPop = () => {
      if (!stale()) return;
      const { [MARK]: _mark, ...rest } = (window.history.state ?? {}) as Record<string, unknown>;
      window.history.replaceState(rest, '', pageAddress());
      changed();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [ready]);
}

// While a sheet is open everything outside it is inert, so the page's live
// announcements and connection banners render inside it instead.
let statusSlot: HTMLElement | null = null;
const slotListeners = new Set<() => void>();
const setStatusSlot = (el: HTMLElement | null) => {
  statusSlot = el;
  for (const listener of slotListeners) listener();
};
const subscribeSlot = (listener: () => void) => {
  slotListeners.add(listener);
  return () => slotListeners.delete(listener);
};
/** Renders the page's announcements and banners in place, or inside the open sheet. */
export function PageStatus({ children }: { children: ReactNode }) {
  const slot = useSyncExternalStore(subscribeSlot, () => statusSlot);
  return slot ? createPortal(children, slot) : children;
}

/**
 * The full-screen sheet: a modal dialog in the browser's top layer, so the
 * page behind is inert, Tab stays inside, and no transform on the page can
 * pull it out of place. Esc closes it, unless something inside used the key
 * first (the rename field cancelling its edit).
 */
export function FullScreenPanel({
  className,
  labelledBy,
  itemId,
  panelRef,
  onClose,
  children,
}: {
  className: string;
  labelledBy: string;
  itemId: string;
  panelRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.focus();
    // The page behind keeps its place but doesn't scroll under the sheet.
    const root = document.documentElement;
    root.classList.add('has-full');
    return () => root.classList.remove('has-full');
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="fullscreen"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div ref={setStatusSlot} className="fullscreen__status" />
      <div ref={panelRef} className={className} data-full-item={itemId} tabIndex={-1}>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

export function FullScreenButton({ full, onClick }: { full: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="expand"
      aria-label={full ? 'Exit full screen' : 'Full screen'}
      data-tip={
        full
          ? 'Back to the list (Esc, or double-click the top)'
          : 'Open full screen (or double-click the top of the card)'
      }
      onClick={onClick}
    >
      {full ? <ShrinkIcon /> : <ExpandIcon />}
    </button>
  );
}

/**
 * Full screen only: put the answer below the conversation (as in the list) or
 * beside it. Shown on wide windows, where side by side is possible. The choice
 * is kept for every card.
 */
export function LayoutButton({
  layout,
  onChange,
}: {
  layout: FullLayout;
  onChange: (layout: FullLayout) => void;
}) {
  const side = layout === 'side';
  return (
    <button
      type="button"
      className="expand layout-btn"
      aria-pressed={side}
      aria-label="Answer beside the conversation"
      data-tip={
        side
          ? 'Put the answer below the conversation (for every full-screen card)'
          : 'Put the answer beside the conversation (for every full-screen card)'
      }
      onClick={() => onChange(side ? 'stacked' : 'side')}
    >
      <ColumnsIcon />
    </button>
  );
}
