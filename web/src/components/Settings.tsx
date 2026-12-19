import { useEffect, useId, useRef, useState } from 'react';
import type { SummaryMode } from '../api/types';
import { markPressDismissed } from '../lib/dismiss';
import { type NewCards, useNewCards } from '../lib/folds';
import { useNotifications } from '../lib/notify';
import { type ReadingStyle, useReading } from '../lib/reading';
import { useSummaryMode } from '../lib/summaryMode';
import { GearIcon } from './Icons';

/** One choice of a few, all visible: radios drawn as a segmented control. */
function Choice<T extends string>({
  legend,
  hint,
  options,
  value,
  onChange,
}: {
  legend: string;
  hint?: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <fieldset className="setting" aria-labelledby={`${id}-l`}>
      <span className="setting__what">
        <span id={`${id}-l`}>{legend}</span>
        {hint && <small>{hint}</small>}
      </span>
      <span className="seg">
        {options.map(([option, label]) => (
          <label key={option} className="seg__opt">
            <input
              type="radio"
              name={id}
              checked={value === option}
              onChange={() => onChange(option)}
            />
            <span>{label}</span>
          </label>
        ))}
      </span>
    </fieldset>
  );
}

const READING: readonly (readonly [ReadingStyle, string])[] = [
  ['book', 'Book'],
  ['terminal', 'Terminal'],
];
const NEW_CARDS: readonly (readonly [NewCards, string])[] = [
  ['open', 'Open'],
  ['folded', 'Folded'],
];
const SUMMARY: readonly (readonly [SummaryMode, string])[] = [
  ['fold', 'Folded'],
  ['delete', 'Deleted'],
  ['keep_last', 'Kept'],
];
const SUMMARY_HINT: Record<SummaryMode, string> = {
  fold: 'Folded away under the summary',
  delete: 'You confirm it on the card after each summary',
  keep_last: 'Only the last exchange stays open',
};

/** The gear in the top bar, and the settings behind it (all per browser). */
export function Settings() {
  const notifications = useNotifications();
  const [reading, setReading] = useReading();
  const [newCards, setNewCards] = useNewCards();
  const [summary, setSummary] = useSummaryMode();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    // Tabbing past the last setting leaves it.
    const onFocus = (e: FocusEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onPress = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      markPressDismissed();
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  return (
    <div className="settings" ref={root}>
      <button
        ref={button}
        type="button"
        className="icon-btn"
        aria-label="Settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip="Settings: notifications, text style, new cards, summaries"
        onClick={() => setOpen((o) => !o)}
      >
        <GearIcon />
      </button>
      {open && (
        <div className="settings__panel" role="dialog" aria-labelledby={`${id}-h`}>
          <h2 id={`${id}-h`}>Settings</h2>
          {notifications.supported && (
            <div className="setting">
              <span className="setting__what">
                <span id={`${id}-n`}>Notifications</span>
                <small id={`${id}-nh`}>
                  {notifications.blocked
                    ? 'Blocked for this page in your browser settings'
                    : 'When Claude replies and this tab is in the background'}
                </small>
              </span>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-checked={notifications.enabled}
                aria-labelledby={`${id}-n`}
                aria-describedby={`${id}-nh`}
                onClick={() => void notifications.toggle()}
              />
            </div>
          )}
          <Choice
            legend="Claude’s text"
            hint="Terminal looks like Claude Code"
            options={READING}
            value={reading}
            onChange={setReading}
          />
          <Choice
            legend="New cards start"
            options={NEW_CARDS}
            value={newCards}
            onChange={setNewCards}
          />
          <Choice
            legend="After a summary, older messages are"
            hint={SUMMARY_HINT[summary]}
            options={SUMMARY}
            value={summary}
            onChange={setSummary}
          />
        </div>
      )}
    </div>
  );
}
