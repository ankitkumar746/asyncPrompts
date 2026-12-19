import type { ItemView } from '../api/types';
import { useAction } from '../hooks/useAction';
import { summaryViewOf } from '../lib/summary';
import { useSummaryMode } from '../lib/summaryMode';
import { useSession } from '../session';
import { SummarizeIcon } from './Icons';

const UNAVAILABLE_TITLE = {
  short: 'Summarize needs a longer conversation',
  waiting: 'Waiting for Claude to get your request',
} as const;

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
