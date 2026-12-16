import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

/** How long the pointer rests on an icon before its tooltip shows. */
export const TIP_DELAY_MS = 500;
const GAP = 8;
const EDGE = 8;

/**
 * The page's tooltips: any element with `data-tip` gets one, after the
 * pointer rests on it for TIP_DELAY_MS, or at once when reached with the
 * keyboard. One shared popover, so it also shows over a full-screen card
 * (a modal dialog: only the top layer is above it).
 */
export function TipLayer() {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<{ target: HTMLElement; text: string } | null>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    /** Where the icon was when its tooltip started: a scroll that moves it hides the tooltip. */
    let at: DOMRect | null = null;
    /** Pressed or dismissed: stays hidden until the pointer leaves it. */
    let quiet: HTMLElement | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      if (current?.getAttribute('aria-describedby') === id)
        current.removeAttribute('aria-describedby');
      current = null;
      setShown(null);
    };
    const show = (target: HTMLElement) => {
      const text = target.dataset.tip;
      if (!text || !target.isConnected) return;
      current = target;
      at = target.getBoundingClientRect();
      if (!target.hasAttribute('aria-describedby')) target.setAttribute('aria-describedby', id);
      setShown({ target, text });
    };
    const tipOf = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>('[data-tip]') : null;

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const target = tipOf(e.target);
      if (target === current || target === quiet) return;
      hide();
      quiet = null;
      if (!target) return;
      current = target;
      at = target.getBoundingClientRect();
      const { clientX: x, clientY: y } = e;
      // The page may redraw the icon while you rest on it: show the tooltip
      // of what is under the pointer then.
      timer = window.setTimeout(() => {
        const now = target.isConnected ? target : tipOf(document.elementFromPoint(x, y));
        if (now) show(now);
      }, TIP_DELAY_MS);
    };
    const onOut = (e: PointerEvent) => {
      const from = tipOf(e.target);
      if (from && from.contains(e.relatedTarget as Node | null)) return;
      if (from === quiet) quiet = null;
      if (from === current && document.activeElement !== from) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const target = tipOf(e.target);
      if (!target || target === quiet) return;
      if (!(e.target as Element).matches(':focus-visible')) return;
      hide();
      show(target);
    };
    const onBlur = (e: FocusEvent) => {
      if (tipOf(e.target) === current) hide();
    };
    const dismiss = () => {
      if (!current) return;
      quiet = current;
      hide();
    };
    // Only a scroll that moves the icon hides its tooltip: a card's
    // conversation scrolling elsewhere on the page does not.
    // A scroll event can also arrive late, from a scroll that ended before
    // the pointer got here: hide only if the icon is no longer where it was.
    const onScroll = (e: Event) => {
      const box = e.target;
      if (!current || !at) return;
      if (box !== document && !(box instanceof Node && box.contains(current))) return;
      const now = current.getBoundingClientRect();
      if (Math.abs(now.top - at.top) > 1 || Math.abs(now.left - at.left) > 1) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };

    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', hide);
    };
  }, [id]);

  // Place it under its icon (above, if there is no room), inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!shown) {
      if (el.matches(':popover-open')) el.hidePopover();
      return;
    }
    // Re-open so it lands on top of whatever opened since (a full-screen card).
    if (el.matches(':popover-open')) el.hidePopover();
    el.showPopover();
    const at = shown.target.getBoundingClientRect();
    const { width, height } = el.getBoundingClientRect();
    let top = at.bottom + GAP;
    if (top + height > window.innerHeight - EDGE) top = Math.max(EDGE, at.top - GAP - height);
    const centred = at.left + at.width / 2 - width / 2;
    const left = Math.min(Math.max(EDGE, centred), window.innerWidth - width - EDGE);
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
  }, [shown]);

  return (
    <div ref={ref} id={id} className="tooltip" role="tooltip" popover="manual">
      {shown?.text}
    </div>
  );
}
