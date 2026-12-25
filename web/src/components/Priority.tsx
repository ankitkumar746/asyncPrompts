import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ItemView, PriorityLevel } from '../api/types';
import { useAction } from '../hooks/useAction';
import { markPressDismissed } from '../lib/dismiss';
import { cx } from '../lib/format';
import { isPutAside, PRIORITY_LEVELS, PRIORITY_MEANING, shownPriority } from '../lib/priority';
import { useSession } from '../session';
import { CheckIcon, PinIcon } from './Icons';

/** What the label says: the priority, and whether the card is put aside. */
function priorityLabel(item: ItemView): string {
  const level = shownPriority(item);
  const name = level ? `P${level}` : undefined;
  if (isPutAside(item)) return name ? `${name} · Later` : 'Later';
  return name ?? 'P–';
}

/** Who set the shown priority and why, in one line (tooltips, screen readers). */
export function priorityNote(item: ItemView): string {
  return isPutAside(item) ? `${levelNote(item)} · put aside for later` : levelNote(item);
}

function levelNote(item: ItemView): string {
  const level = shownPriority(item);
  if (!level) return 'No priority';
  const claude = item.agentPriority;
  if (item.humanPriority === undefined) return `P${level} · Claude: ${claude?.reason ?? ''}`;
  return claude
    ? `P${level} · set by you (Claude: P${claude.level}, ${claude.reason})`
    : `P${level} · set by you`;
}

/** The priority as a quiet label, for places that can't hold a button (the folded row). */
export function PriorityTag({ item, empty = true }: { item: ItemView; empty?: boolean }) {
  const level = shownPriority(item);
  if (!level && !empty && !isPutAside(item)) return null;
  return (
    <span
      className={cx('prio', level === undefined && 'prio--empty')}
      data-level={level}
      data-tip={priorityNote(item)}
    >
      {priorityLabel(item)}
    </span>
  );
}

/**
 * The card's priority: a small label that opens a menu. Claude sets it; your
 * choice wins and stays until you go back to Claude's. The list is never
 * reordered by it.
 */
export function PriorityControl({ item }: { item: ItemView }) {
  const { client } = useSession();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const level = shownPriority(item);
  const claude = item.agentPriority;

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const choose = async (next: PriorityLevel | null) => {
    if (action.busy) return;
    if (next === (item.humanPriority ?? null)) return close(true);
    if (await action.run(() => client.setPriority(item.id, next))) close(true);
  };
  const aside = isPutAside(item);
  const move = async () => {
    if (action.busy) return;
    if (!(await action.run(() => client.setLater(item.id, !aside)))) return;
    close(true);
    // The card usually leaves the list: go on from the chip that shows it.
    requestAnimationFrame(() => {
      if (button.current?.isConnected) return;
      document
        .querySelector<HTMLElement>('.pfilter [data-key="later"]')
        ?.focus({ preventScroll: true });
    });
  };

  // Keep the menu on screen, focus the current choice; a press anywhere else
  // closes the menu.
  useEffect(() => {
    if (!open) return;
    const box = menu.current;
    if (box) {
      const r = box.getBoundingClientRect();
      const over = r.right - (document.documentElement.clientWidth - 8);
      if (over > 0) box.style.left = `${-Math.min(over, Math.max(0, r.left - 8))}px`;
    }
    const first =
      box?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      box?.querySelector<HTMLElement>('[role^="menuitem"]');
    first?.focus();
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!box?.contains(target) && !button.current?.contains(target)) {
        markPressDismissed();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  const onMenuKey = (e: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      (e.key === 'Home' ? items[0] : items.at(-1))?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <span className="prio-wrap">
      <button
        ref={button}
        type="button"
        className={cx('prio', level === undefined && 'prio--empty')}
        data-level={level}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Priority: ${priorityNote(item)}. Change`}
        data-tip={level ? `${priorityNote(item)}. Click to change.` : 'Set a priority'}
        onClick={() => setOpen((o) => !o)}
      >
        {priorityLabel(item)}
      </button>
      {open && (
        <div ref={menu} id={menuId} className="prio-menu" role="menu" onKeyDown={onMenuKey}>
          {PRIORITY_LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={level === l}
              className="prio-menu__item"
              aria-disabled={action.busy || undefined}
              onClick={() => void choose(l)}
            >
              <span className="prio" data-level={l}>
                P{l}
              </span>
              <span className="prio-menu__what">{PRIORITY_MEANING[l]}</span>
              {level === l && <CheckIcon size={12} />}
            </button>
          ))}
          {item.humanPriority !== undefined && (
            <button
              type="button"
              role="menuitem"
              className="prio-menu__item prio-menu__back"
              aria-disabled={action.busy || undefined}
              onClick={() => void choose(null)}
            >
              {claude ? `Use Claude’s (P${claude.level})` : 'No priority'}
            </button>
          )}
          {(aside || item.status === 'awaiting_human') && (
            <button
              type="button"
              role="menuitem"
              className="prio-menu__item prio-menu__back"
              aria-disabled={action.busy || undefined}
              onClick={() => void move()}
            >
              {aside ? 'Bring back' : 'Later: put this card aside'}
            </button>
          )}
          {claude && (
            <p className="prio-menu__note">
              Claude: P{claude.level}, {claude.reason}
            </p>
          )}
          {action.error && (
            <p className="prio-menu__note" role="alert">
              {action.error.text}
            </p>
          )}
        </div>
      )}
    </span>
  );
}

/**
 * Pin the card to the top of its section (Needs you, or Claude is working).
 * The card moves, so focus is put back on this button after the move (moving a
 * focused node drops focus to the page), without scrolling to follow it.
 */
export function PinButton({ item }: { item: ItemView }) {
  const { client } = useSession();
  const action = useAction();
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const pinned = Boolean(item.pinned);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the pin lands, after the move
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    if (document.activeElement !== button.current) button.current?.focus({ preventScroll: true });
  }, [pinned]);
  return (
    <button
      ref={button}
      type="button"
      className="pin"
      aria-pressed={pinned}
      aria-label={pinned ? 'Unpin card' : 'Pin card to the top of its section'}
      data-tip={
        action.error?.text ?? (pinned ? 'Pinned to the top. Click to unpin.' : 'Pin to the top')
      }
      aria-disabled={action.busy || undefined}
      onClick={() => {
        if (action.busy) return;
        refocus.current = document.activeElement === button.current;
        void action
          .run(() => client.pin(item.id, !pinned))
          .then((ok) => {
            if (!ok) refocus.current = false;
          });
      }}
    >
      <PinIcon size={13} />
    </button>
  );
}
