import { type ReactNode, useId } from 'react';
import type { DeliveryHealth, SessionInfo } from '../api/types';
import {
  FILTER_KEYS,
  type FilterKey,
  PRIORITY_MEANING,
  type PriorityFilter,
} from '../lib/priority';
import { REACH_LABEL, type Reach, reachOf } from '../lib/reach';
import { FolderChip } from './FolderChip';
import { Settings } from './Settings';
import { ThemePicker } from './ThemePicker';

const NUDGE_TIP =
  'If it has gone quiet, tell it in your terminal to “check asyncPrompts”. For instant delivery, start Claude Code with live delivery (see the README).';

const REACH: Record<Reach, { label: string; tip: string; mode: DeliveryHealth }> = {
  live: {
    label: REACH_LABEL.live,
    tip: 'Your replies reach Claude the moment you send them.',
    mode: 'channel_live',
  },
  listening: {
    label: REACH_LABEL.listening,
    tip: 'Claude is waiting for your answers right now: each one reaches it as you send it.',
    mode: 'channel_live',
  },
  busy: {
    label: REACH_LABEL.busy,
    tip: 'Claude is in the middle of a task. Your answers wait and reach it the moment it finishes, so Claude Code treats them as coming from you. Nothing is lost.',
    mode: 'channel_live',
  },
  unconfirmed: {
    label: REACH_LABEL.unconfirmed,
    tip: `If Claude Code was started with live delivery, your answers reach Claude right away. If not, Claude sees them only when it next calls asyncPrompts. Nothing is lost either way. ${NUDGE_TIP}`,
    mode: 'channel_unconfirmed',
  },
  away: {
    label: REACH_LABEL.away,
    tip: `Claude sees your answers only when it next calls asyncPrompts. Nothing is lost. ${NUDGE_TIP}`,
    mode: 'poll',
  },
};

const jumpTo = (id: string) => document.getElementById(id)?.scrollIntoView({ block: 'start' });

export interface HeaderProps {
  /** Absent until the first snapshot arrives. */
  session: Pick<
    SessionInfo,
    'name' | 'path' | 'fullPath' | 'delivery' | 'listening' | 'activity'
  > | null;
  needs: number;
  working: number;
  /** Cards Claude wants to close. */
  toReview: number;
  /** Cards put aside for later. */
  aside: number;
  resolved: number;
  filter: PriorityFilter;
  /** Once there is any card, or a filter is on. */
  showFilter: boolean;
  /** The project tabs shown under the bar on narrow windows. */
  projectTabs?: ReactNode;
}

const CHIP: Record<FilterKey, { label: string; tip: string }> = {
  '1': { label: 'P1', tip: `P1: ${PRIORITY_MEANING[1]}` },
  '2': { label: 'P2', tip: `P2: ${PRIORITY_MEANING[2]}` },
  '3': { label: 'P3', tip: `P3: ${PRIORITY_MEANING[3]}` },
  later: { label: 'Later', tip: 'Cards you put aside for later' },
  review: { label: 'Review', tip: 'Cards Claude wants to close, if you agree' },
};

export function Header({
  session,
  needs,
  working,
  toReview,
  aside,
  resolved,
  filter,
  showFilter,
  projectTabs,
}: HeaderProps) {
  const tipId = useId();
  const state = session && REACH[reachOf(session)];

  return (
    <header className="topbar">
      <div className="topbar__in">
        <button type="button" className="brand" onClick={() => window.scrollTo({ top: 0 })}>
          asyncPrompts
        </button>
        {session && <FolderChip session={session} />}
        <span className="topbar__gap" />

        {session && state && (
          <>
            <span className="delivery">
              <button
                type="button"
                className="delivery-badge"
                data-mode={state.mode}
                aria-describedby={tipId}
              >
                <i aria-hidden="true" />
                <span aria-live="polite">{state.label}</span>
              </button>
              <span className="tip" role="tooltip" id={tipId}>
                {state.tip}
              </span>
            </span>

            <nav className="counts" aria-label="Jump to section">
              <button type="button" onClick={() => jumpTo('sec-needs')}>
                <b>{needs}</b>
                {needs === 1 ? 'needs you' : 'need you'}
              </button>
              <button type="button" onClick={() => jumpTo('sec-working')}>
                <b>{working}</b>working
              </button>
              <button type="button" onClick={() => jumpTo('sec-resolved')}>
                <b>{resolved}</b>resolved
              </button>
            </nav>
          </>
        )}

        {session && showFilter && (
          <fieldset className="pfilter">
            <legend className="sr">Show only these cards (hides cards, never reorders)</legend>
            {FILTER_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                className="pfilter__chip"
                data-key={key}
                aria-pressed={filter.selected.has(key)}
                data-tip={`${CHIP[key].tip}. ${filter.selected.has(key) ? 'Shown' : 'Show only these'}`}
                // Keep focus where it is: a card you're in stays shown.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => filter.toggle(key)}
              >
                {CHIP[key].label}
                {key === 'later' && aside > 0 && ` ${aside}`}
                {key === 'review' && toReview > 0 && ` ${toReview}`}
              </button>
            ))}
          </fieldset>
        )}

        <Settings />
        <ThemePicker />
      </div>
      {projectTabs}
    </header>
  );
}
