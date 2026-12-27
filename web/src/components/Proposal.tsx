import { AnimatePresence, motion } from 'motion/react';
import type { ItemView } from '../api/types';
import type { Action } from '../hooks/useAction';
import { type DraftHandle, hasMessage, messageOf } from '../hooks/useDraft';
import { useKept } from '../hooks/useKept';
import { COLLAPSE } from '../lib/motion';
import { useSession } from '../session';
import {
  ActionAlert,
  Field,
  type FocusCarry,
  onSendShortcut,
  SendHint,
  useCarriedFocus,
} from './Composer';
import { CheckIcon } from './Icons';
import { PictureAlert } from './Pictures';
import { Inline } from './Prose';

export interface ProposalProps {
  item: ItemView;
  draft: DraftHandle;
  action: Action;
  focusCarry: FocusCarry;
}

/** Claude proposed resolving: the human agrees, or says what is still open. */
export function Proposal({ item, draft, action, focusCarry }: ProposalProps) {
  const { client } = useSession();
  // Unsent text (an answer started before Claude proposed, or a reason from
  // before a refresh) opens the form: it is sent as a reply, which also
  // declines the proposal.
  // Kept (for this proposal) across the card opening or closing full screen.
  const [declining, setDeclining] = useKept(
    `declining.${item.resolution.state === 'proposed' ? item.resolution.at : 0}`,
    () => hasMessage(draft.value),
  );
  const summary = item.resolution.state === 'proposed' ? item.resolution.summary : undefined;

  const agree = () =>
    void action.run((clientId) => client.resolve(item.id, 'accept', undefined, clientId), {
      key: 'accept',
      onSuccess: draft.discard,
    });

  // With a reason, a plain reply: any reply cancels the proposal, and it keeps
  // the reply limits (a decline summary is much shorter). Without, a decline.
  const decline = () => {
    if (draft.pictures.adding) return;
    const reply = messageOf(draft.value);
    void action.run(
      (clientId) =>
        reply
          ? client.reply(item.id, reply, clientId)
          : client.resolve(item.id, 'decline', undefined, clientId),
      { key: JSON.stringify({ decline: reply }), onSuccess: draft.clear },
    );
  };

  return (
    <div className="proposal">
      <span className="proposal__seal" aria-hidden="true">
        <CheckIcon />
      </span>
      <div>
        <p className="proposal__lead">Claude thinks this is resolved</p>
        {summary && <Inline as="p" className="proposal__summary" source={summary} />}
      </div>
      <AnimatePresence initial={false} mode="wait">
        {declining ? (
          <motion.div key="decline" className="proposal__decline" {...COLLAPSE}>
            <DeclineForm
              draft={draft}
              busy={action.busy || draft.pictures.adding > 0}
              focusCarry={focusCarry}
              onSend={decline}
              onCancel={() => setDeclining(false)}
            />
          </motion.div>
        ) : (
          <motion.div
            key="actions"
            className="proposal__actions"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
          >
            <button
              type="button"
              className="btn btn--primary"
              disabled={action.busy}
              onClick={agree}
            >
              Agree &amp; resolve
            </button>
            <button
              type="button"
              className="btn btn--outline"
              disabled={action.busy}
              onClick={() => {
                focusCarry.current = true;
                setDeclining(true);
              }}
            >
              Not yet
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      {action.error && (
        <div className="proposal__decline">
          <ActionAlert action={action} />
        </div>
      )}
    </div>
  );
}

function DeclineForm({
  draft,
  busy,
  focusCarry,
  onSend,
  onCancel,
}: {
  draft: DraftHandle;
  busy: boolean;
  focusCarry: FocusCarry;
  onSend: () => void;
  onCancel: () => void;
}) {
  const ref = useCarriedFocus(focusCarry);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard shortcut for the field inside
    <div onKeyDown={onSendShortcut(onSend)} onPaste={draft.pictures.onPaste} data-pastes>
      <PictureAlert draft={draft.pictures} />
      <Field
        draft={draft}
        inputRef={ref}
        rows={2}
        placeholder="What is still open? (optional)"
        label="What is still open"
      />
      <div className="proposal__actions">
        <SendHint />
        <button type="button" className="btn btn--primary" disabled={busy} onClick={onSend}>
          Tell Claude it's not resolved
        </button>
        <button type="button" className="btn btn--quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
