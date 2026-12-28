import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { HumanReply, ItemView } from '../api/types';
import type { Action } from '../hooks/useAction';
import { type DraftHandle, hasMessage, messageOf } from '../hooks/useDraft';
import { useKept } from '../hooks/useKept';
import { cx, isMac, SEND_HINT } from '../lib/format';
import { settledAnswer } from '../lib/settled';
import { useSession } from '../session';
import { AutoTextarea } from './AutoTextarea';
import { CheckIcon, ChevronIcon, PencilIcon } from './Icons';
import { PictureAlert, Pictures } from './Pictures';

/** Marks "Other" as selected inside a draft's choices. Never a valid option id (ids can't start with "_"). */
export const OTHER = '__other';

/**
 * Carries keyboard focus across a card changing section: the old composer
 * notes that it had focus as it unmounts, the new one takes it back.
 */
export interface FocusCarry {
  current: boolean;
  /** Set while the card's own request is in flight: sending is not a reason to keep focus. */
  muted: boolean;
}

export function useCarriedFocus(carry: FocusCarry) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    // Never take focus from something the human is using elsewhere. (The
    // card is the list's article, or the full-screen sheet.)
    const active = document.activeElement;
    const free = !active || active === document.body || el?.closest('.card')?.contains(active);
    if (carry.current && el && free) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
    carry.current = false;
    return () => {
      carry.current = !carry.muted && el !== null && document.activeElement === el;
    };
  }, [carry]);
  return ref;
}

export const onSendShortcut = (send: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    send();
  }
};

export function SendHint() {
  return (
    <kbd className="hint" data-tip={`Send with ${isMac ? 'Command' : 'Control'} + Enter`}>
      {SEND_HINT}
    </kbd>
  );
}

export function DraftBadge({ draft }: { draft: DraftHandle }) {
  return (
    <span className="draft" data-state={draft.status}>
      <CheckIcon size={12} />
      <span>{draft.status === 'saving' ? 'Saving draft' : 'Draft saved'}</span>
    </span>
  );
}

export function ActionAlert({ action }: { action: Action }) {
  if (!action.error) return null;
  return (
    <p className="alert" role="alert" data-tone={action.error.tone}>
      {action.error.text}
    </p>
  );
}

interface FieldProps extends NoteProps {
  rows: number;
}

/** A framed text box, with the pasted pictures above the words. */
export function Field({ draft, placeholder, label, inputRef, rows }: FieldProps) {
  return (
    <div className="field">
      <Pictures files={draft.pictures.files} draft={draft.pictures} />
      <AutoTextarea
        ref={inputRef}
        rows={rows}
        value={draft.value.text ?? ''}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => draft.update({ text: e.target.value })}
      />
    </div>
  );
}

interface NoteProps {
  draft: DraftHandle;
  placeholder: string;
  label: string;
  inputRef?: Ref<HTMLTextAreaElement> | undefined;
}

/** A text box of one line that grows, with the pasted pictures above the words. */
export function Note({ draft, placeholder, label, inputRef }: NoteProps) {
  return (
    <div className="note">
      <Pictures files={draft.pictures.files} draft={draft.pictures} />
      <PencilIcon />
      <AutoTextarea
        ref={inputRef}
        rows={1}
        value={draft.value.text ?? ''}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => draft.update({ text: e.target.value })}
      />
    </div>
  );
}

const hiddenKey = (sessionId: string, itemId: string) =>
  `asyncPrompts.optionsHidden.${sessionId}.${itemId}`;

/**
 * A long option list folded to one line, so the conversation above gets the
 * room. Remembered per card for this tab, for the options as they were when
 * hidden: when Claude changes them, they show again, so nothing new is hidden.
 */
function useHiddenOptions(sessionId: string, itemId: string, version: number) {
  const key = hiddenKey(sessionId, itemId);
  const [hiddenAt, setHiddenAt] = useState(() => Number(sessionStorage.getItem(key)) || null);
  const hidden = hiddenAt === version;
  const setHidden = (next: boolean) => {
    if (next) sessionStorage.setItem(key, String(version));
    else sessionStorage.removeItem(key);
    setHiddenAt(next ? version : null);
  };
  return [hidden, setHidden] as const;
}

export interface ComposerProps {
  item: ItemView;
  draft: DraftHandle;
  action: Action;
  focusCarry: FocusCarry;
  /** The last message (`seq`) the human can have read. */
  readUpTo: number | undefined;
}

/** The input that fits the card's kind. Every kind can also send plain text. */
export function Composer({ item, draft, action, focusCarry, readUpTo }: ComposerProps) {
  const { client, sessionId } = useSession();
  const textRef = useCarriedFocus(focusCarry);
  const otherRef = useRef<HTMLInputElement>(null);
  const firstChoiceRef = useRef<HTMLInputElement>(null);
  const [nudged, setNudged] = useState(false);
  const optionsId = useId();
  const [optionsHidden, setOptionsHidden] = useHiddenOptions(
    sessionId,
    item.id,
    item.optionsVersion,
  );
  // Something to focus once hidden options are shown again.
  const revealFocus = useRef<(() => HTMLElement | null) | null>(null);
  useEffect(() => {
    if (!revealFocus.current) return;
    const target = revealFocus.current();
    if (!target) return;
    target.focus();
    revealFocus.current = null;
  });

  const { pictures } = draft;
  const says = hasMessage(draft.value);
  // A picture still on its way would be left behind.
  const busy = action.busy || pictures.adding > 0;
  const options = item.options ?? [];
  const isChoice = item.kind === 'single_choice' || item.kind === 'multi_choice';
  const multi = item.kind === 'multi_choice';
  const started = item.thread.length > 1;
  const revision = item.thread[0]?.id;

  // Picks are only valid for the options they were made against. If Claude
  // changed the options since (even while this tab was closed), drop them and
  // say so, rather than sending a pick whose label may now mean something else.
  const pickedAt = draft.value.optionsVersion;
  const stale =
    (draft.value.choices?.length ?? 0) > 0 &&
    pickedAt !== undefined &&
    pickedAt !== item.optionsVersion;
  // Kept across the card opening or closing full screen.
  const [optionsChanged, setOptionsChanged] = useKept('optionsChanged', () => false);
  const conflict = action.error?.tone === 'conflict';
  const { update } = draft;
  useEffect(() => {
    if (stale) setOptionsChanged(true);
    if (stale || conflict) update({ choices: [], optionsVersion: undefined });
  }, [stale, conflict, update, setOptionsChanged]);

  // A draft can outlive an option the agent has since removed.
  const known = new Set(options.map((o) => o.id));
  const picked = (stale ? [] : (draft.value.choices ?? [])).filter((id) =>
    id === OTHER ? Boolean(item.allowOther) : known.has(id),
  );
  // Options you picked in an earlier answer: still pickable, shown as answered,
  // so the ones left to decide stand out (Claude may also narrow the list).
  const answered = new Set(
    item.thread.flatMap((m) => (m.author === 'human' ? (m.choices ?? []).map((c) => c.id) : [])),
  );
  const otherOn = picked.includes(OTHER);
  const other = otherOn ? (draft.value.other ?? '').trim() : '';
  const choiceIds = picked.filter((id) => id !== OTHER);
  const hasPick = choiceIds.length > 0 || other.length > 0;

  // Options you have answered are put away; what is picked and not sent never is.
  const [changing, setChanging] = useKept('changingAnswer', () => false);
  const settled = settledAnswer(item);
  const putAway = settled !== null && !changing && picked.length === 0;
  const answerRow = (
    <p className="settled">
      <span>{settled}</span>
      <button
        type="button"
        className="linkish"
        onClick={() => {
          if (isChoice) revealFocus.current = () => firstChoiceRef.current;
          setOptionsHidden(false);
          setChanging(true);
        }}
      >
        Change
      </button>
    </p>
  );

  const nudge = (focus?: HTMLElement | null) => {
    setNudged(true);
    focus?.focus();
  };
  // Points at an option: shows the list first if you had hidden it.
  const nudgeOption = (target: () => HTMLElement | null) => {
    if (!optionsHidden) return nudge(target());
    setNudged(true);
    revealFocus.current = target;
    setOptionsHidden(false);
  };

  // The answer names the version of the card it was written against: if
  // Claude rewrote the card meanwhile, the server refuses it (409). The same
  // for a pick or a verdict sent just as Claude changed the text.
  const submit = async (words: HumanReply) => {
    if (busy) return;
    const reply = { ...words, ...messageOf(draft.value) };
    await action.run(
      (clientId) => client.reply(item.id, { ...reply, revision, readUpTo }, clientId),
      {
        key: JSON.stringify(reply),
        onSuccess: draft.clear,
      },
    );
  };

  const sendText = () => {
    if (!says) return nudge(textRef.current);
    void submit({});
  };

  const sendChoice = () => {
    if (otherOn && !other && choiceIds.length === 0) return nudgeOption(() => otherRef.current);
    if (!hasPick) return says ? void submit({}) : nudgeOption(() => firstChoiceRef.current);
    const reply: HumanReply = {};
    if (choiceIds.length) {
      reply.choices = choiceIds;
      reply.optionsVersion = pickedAt ?? item.optionsVersion;
    }
    if (other) reply.other = other;
    void submit(reply);
  };

  const sendVerdict = (verdict: NonNullable<HumanReply['verdict']>) => void submit({ verdict });

  const toggle = (id: string, on: boolean) => {
    if (action.error) action.dismiss();
    setOptionsChanged(false);
    const optionsVersion = item.optionsVersion;
    if (multi) {
      draft.update({
        choices: on ? [...picked, id] : picked.filter((c) => c !== id),
        optionsVersion,
      });
    } else if (on) {
      draft.update({ choices: [id], optionsVersion });
    }
  };
  // A radio can't be unchecked by the browser: clicking the picked option
  // again (or Space on it, which fires no click once checked) clears it. A click that picks a new one (mouse or
  // arrow keys) sees the pick from before it, so it never clears.
  const unpick = (id: string) => {
    if (multi || !picked.includes(id)) return;
    if (action.error) action.dismiss();
    setChanging(true); // the list must not fold away under the pointer
    draft.update({ choices: [], optionsVersion: undefined });
  };

  let fields: ReactNode;
  let actions: ReactNode;
  let primary: () => void;

  if (item.kind === 'question') {
    primary = sendText;
    fields = (
      <Field
        draft={draft}
        inputRef={textRef}
        rows={3}
        placeholder={started ? 'Reply to Claude' : 'Write your answer'}
        label={started ? 'Reply to Claude' : 'Your answer'}
      />
    );
    actions = (
      <>
        <SendHint />
        <button type="button" className="btn btn--primary" disabled={busy} onClick={primary}>
          {started ? 'Send reply' : 'Send answer'}
        </button>
      </>
    );
  } else if (putAway) {
    primary = sendText;
    fields = (
      <>
        {answerRow}
        <Note
          draft={draft}
          inputRef={textRef}
          label="Reply to Claude"
          placeholder="Reply to Claude"
        />
      </>
    );
    actions = (
      <>
        <SendHint />
        <button type="button" className="btn btn--primary" disabled={busy} onClick={primary}>
          Send reply
        </button>
      </>
    );
  } else if (isChoice) {
    primary = sendChoice;
    const type = multi ? 'checkbox' : 'radio';
    const optClass = cx('opt', multi && 'opt--check');
    const count = options.length;
    const pickedText = [
      ...options.filter((o) => choiceIds.includes(o.id)).map((o) => o.label),
      ...(otherOn ? [other ? `Other: “${other}”` : 'Other'] : []),
    ].join(', ');
    fields = (
      <>
        <button
          type="button"
          className="opts__toggle"
          aria-expanded={!optionsHidden}
          aria-controls={optionsHidden ? undefined : optionsId}
          onClick={() => setOptionsHidden(!optionsHidden)}
        >
          <ChevronIcon />
          {optionsHidden ? (
            <>
              <span className="opts__count">{count} options</span>{' '}
              <span className="opts__picked">
                · {pickedText ? `Picked: ${pickedText}` : 'Nothing picked'}
              </span>
            </>
          ) : (
            'Hide options'
          )}
        </button>
        {!optionsHidden && (
          <fieldset className="opts" id={optionsId}>
            <legend className="sr">{multi ? 'Pick any that apply' : 'Pick one'}</legend>
            {options.map((option, index) => (
              <label
                className={cx(optClass, answered.has(option.id) && 'opt--answered')}
                key={option.id}
              >
                <input
                  ref={index === 0 ? firstChoiceRef : undefined}
                  className="opt__input"
                  type={type}
                  name={`choice-${item.id}`}
                  checked={picked.includes(option.id)}
                  onChange={(e) => toggle(option.id, e.target.checked)}
                  onClick={() => unpick(option.id)}
                  onKeyDown={(e) => {
                    if (e.key === ' ' && !multi && picked.includes(option.id)) {
                      e.preventDefault();
                      unpick(option.id);
                    }
                  }}
                />
                <span className="opt__mark" aria-hidden="true" />
                <span className="opt__text">
                  <span className="opt__label">
                    {option.label}
                    {answered.has(option.id) && <span className="opt__answered"> ✓ answered</span>}
                  </span>
                  {option.description && <span className="opt__hint">{option.description}</span>}
                </span>
              </label>
            ))}
            {item.allowOther && (
              <div className={cx(optClass, 'opt--other')}>
                <input
                  className="opt__input"
                  id={`other-${item.id}`}
                  type={type}
                  name={`choice-${item.id}`}
                  checked={otherOn}
                  onChange={(e) => {
                    toggle(OTHER, e.target.checked);
                    if (e.target.checked) otherRef.current?.focus();
                  }}
                  onClick={() => unpick(OTHER)}
                  onKeyDown={(e) => {
                    if (e.key === ' ' && !multi && picked.includes(OTHER)) {
                      e.preventDefault();
                      unpick(OTHER);
                    }
                  }}
                />
                <span className="opt__mark" aria-hidden="true" />
                <span className="opt__text">
                  <label className="opt__label" htmlFor={`other-${item.id}`}>
                    Other
                  </label>
                  <input
                    ref={otherRef}
                    className="opt__other"
                    type="text"
                    value={draft.value.other ?? ''}
                    placeholder="Something else"
                    aria-label="Other answer"
                    // Selecting "Other" on focus would trap Tab: tabbing past it
                    // to Send would silently replace the human's pick.
                    onClick={() => {
                      if (!otherOn) toggle(OTHER, true);
                    }}
                    onChange={(e) => {
                      draft.update({ other: e.target.value });
                      if (e.target.value.trim() && !otherOn) toggle(OTHER, true);
                    }}
                  />
                </span>
              </div>
            )}
          </fieldset>
        )}
        <Note
          draft={draft}
          inputRef={textRef}
          label="Note for Claude"
          placeholder="Add a note for Claude (optional)"
        />
      </>
    );
    actions = (
      <>
        <SendHint />
        <button type="button" className="btn btn--primary" disabled={busy} onClick={primary}>
          {!hasPick && says ? 'Send reply' : multi ? 'Send choices' : 'Send choice'}
        </button>
      </>
    );
  } else if (item.kind === 'suggestion') {
    // ⌘↵ never approves: "No, don't do this" + ⌘↵ must not mean yes.
    primary = sendText;
    fields = (
      <Note
        draft={draft}
        inputRef={textRef}
        label="Comment for Claude"
        placeholder="Add a comment (optional)"
      />
    );
    actions = (
      <>
        <SendHint />
        <button type="button" className="btn btn--quiet" disabled={busy} onClick={sendText}>
          Send comment only
        </button>
        <button
          type="button"
          className="btn btn--outline btn--danger"
          disabled={busy}
          onClick={() => sendVerdict('reject')}
        >
          Reject
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy}
          onClick={() => sendVerdict('approve')}
        >
          Approve
        </button>
      </>
    );
  } else {
    primary = () => sendVerdict('acknowledge');
    fields = (
      <Note
        draft={draft}
        inputRef={textRef}
        label="Comment for Claude"
        placeholder="Add a comment (optional)"
      />
    );
    actions = (
      <>
        <button type="button" className="btn btn--quiet" disabled={busy} onClick={sendText}>
          Send comment
        </button>
        <SendHint />
        <button type="button" className="btn btn--primary" disabled={busy} onClick={primary}>
          Acknowledge
        </button>
      </>
    );
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard shortcut for the fields inside
    <div
      className={cx('answer', nudged && 'is-nudge')}
      onAnimationEnd={() => setNudged(false)}
      onKeyDown={onSendShortcut(primary)}
      onPaste={pictures.onPaste}
      data-pastes
    >
      <PictureAlert draft={pictures} />
      {fields}
      {optionsChanged && isChoice && !action.error && (
        <p className="alert" role="alert" data-tone="conflict">
          Claude changed the options since you picked. Review them and choose again.
        </p>
      )}
      <ActionAlert action={action} />
      <div className="answer__foot">
        <DraftBadge draft={draft} />
        <span className="answer__actions">{actions}</span>
      </div>
    </div>
  );
}
