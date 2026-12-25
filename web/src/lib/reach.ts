import type { SessionInfo } from '../api/types';

/**
 * Whether an answer sent now reaches Claude now. `busy` (from Claude Code
 * hooks): Claude is mid-task, so answers are held and pushed when it finishes,
 * because Claude Code treats a mid-turn push as "not from your user".
 * Only a live channel or a
 * blocking get_updates call can deliver it at once: an idle Claude without a
 * channel sees nothing until it next calls asyncPrompts.
 *
 * live: confirmed live channel · listening: Claude is blocked on get_updates ·
 * unconfirmed: pushed, but the channel may be off · away: polling, not listening
 */
export type Reach = 'live' | 'listening' | 'busy' | 'unconfirmed' | 'away';

export const reachOf = ({
  delivery,
  listening,
  activity,
}: Pick<SessionInfo, 'delivery' | 'listening' | 'activity'>): Reach =>
  listening
    ? 'listening'
    : activity === 'busy' && delivery !== 'poll'
      ? 'busy'
      : delivery === 'channel_live'
        ? 'live'
        : delivery === 'channel_unconfirmed'
          ? 'unconfirmed'
          : 'away';

/** Claude will not see an answer by itself: the human may need to nudge it. */
export const mayNeedNudge = (reach: Reach) => reach === 'unconfirmed' || reach === 'away';

/** An answer on a card whose asking session is gone: no session gets it until you or Claude act. */
export const OWNER_GONE = 'Waiting: the window that asked is closed';

export const NUDGE = 'If Claude has gone quiet, tell it in your terminal: “check asyncPrompts”.';

/** What the header's delivery pill and the sidebar's rows call each state. */
export const REACH_LABEL: Record<Reach, string> = {
  live: 'Live channel',
  listening: 'Claude is listening',
  busy: 'Claude is busy',
  unconfirmed: 'Live delivery unconfirmed',
  away: 'Claude isn’t checking',
};
