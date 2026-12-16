import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { ItemView, SummaryMode } from '../api/types';
import { useAction } from '../hooks/useAction';
import { markPressDismissed } from '../lib/dismiss';
import { summaryViewOf } from '../lib/summary';
import { SUMMARY_MODE_LABEL, useSummaryMode } from '../lib/summaryMode';
import { useSession } from '../session';
import { CheckIcon, SummarizeIcon } from './Icons';

const MODES: SummaryMode[] = ['fold', 'delete', 'keep_last'];

const UNAVAILABLE_TITLE = {
  short: 'Summarize needs a longer conversation',
  waiting: 'Waiting for Claude to get your request',
} as const;

/**
 * The header's setting: what happens to a card's older messages once Claude
 * has summarized it. A small menu, like the card's priority.
 */
export function SummarySetting() {
  const [mode, setMode] = useSummaryMode();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const box = menu.current;
    box?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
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
    const items = [
      ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []),
    ];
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
    <span className="prio-wrap summary-setting">
      <button
        ref={button}
        type="button"
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`What happens when a card is summarized: ${SUMMARY_MODE_LABEL[mode]}`}
        data-tip={`When a card is summarized, its older messages are: ${SUMMARY_MODE_LABEL[mode].toLowerCase()}. Click to change.`}
        onClick={() => setOpen((o) => !o)}
      >
        <SummarizeIcon />
      </button>
      {open && (
        <div ref={menu} className="prio-menu summary-menu">
          <p id={`${menuId}-head`} className="prio-menu__note">
            When a card is summarized, its older messages are:
          </p>
          <div id={menuId} role="menu" aria-labelledby={`${menuId}-head`} onKeyDown={onMenuKey}>
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={mode === m}
                className="prio-menu__item"
                onClick={() => {
                  setMode(m);
                  close(true);
                }}
              >
                <span className="prio-menu__what">{SUMMARY_MODE_LABEL[m]}</span>
                {mode === m && <CheckIcon size={12} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </span>
  );
}

/** Ask Claude to summarize this card's conversation, per the header's setting. */
export function SummarizeButton({ item }: { item: ItemView }) {
  const { client } = useSession();
  const [mode] = useSummaryMode();
  const action = useAction();
  const why = summaryViewOf(item).unavailable;
  if (why === 'resolved' || why === 'unsupported') return null;
  const disabled = action.busy || why !== undefined;
  return (
    <>
      <button
        type="button"
        className="summarize"
        aria-label="Summarize"
        aria-disabled={disabled || undefined}
        data-tip={
          action.error?.text ??
          (why ? UNAVAILABLE_TITLE[why] : 'Ask Claude to summarize this conversation')
        }
        onClick={() => {
          if (disabled) return;
          void action.run((clientId) => client.summarize(item.id, mode, clientId), {
            key: `summarize:${mode}`,
            serverText: true,
          });
        }}
      >
        <SummarizeIcon size={13} />
      </button>
      {action.error && (
        <span className="summarize__error" role="alert">
          {action.error.text}
        </span>
      )}
    </>
  );
}

/** After a "Deleted"-mode summary: delete what it covers, for good. */
export function DeleteEarlier({
  item,
  summaryId,
  count,
}: {
  item: ItemView;
  /** The summary the page showed: the server refuses if a newer one covers more. */
  summaryId: string | undefined;
  count: number;
}) {
  const { client } = useSession();
  const action = useAction();
  return (
    <li className="msg msg--event thread__delete">
      <button
        type="button"
        className="btn btn--quiet"
        data-tip="Deletes them for good, from this card and from disk"
        aria-disabled={action.busy || undefined}
        onClick={() => {
          if (action.busy) return;
          void action.run(() => client.deleteSummarized(item.id, summaryId ?? ''), {
            serverText: true,
          });
        }}
      >
        Delete {count} earlier messages
      </button>
      {action.error && (
        <p className="msg__note" role="alert">
          {action.error.text}
        </p>
      )}
    </li>
  );
}
