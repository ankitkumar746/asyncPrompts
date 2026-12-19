import { type Dispatch, type SetStateAction, useRef } from 'react';
import type { ItemView } from '../api/types';
import { useAction } from '../hooks/useAction';
import { plain } from '../lib/format';
import { useSession } from '../session';
import { AutoTextarea } from './AutoTextarea';
import { ActionAlert } from './Composer';
import { PencilIcon } from './Icons';
import { Inline } from './Prose';

/** A rename in progress. Owned by the card, so it survives a section move. */
export interface TitleEdit {
  text: string;
  /** Select all on the first focus only, not when the field comes back after a move. */
  select: boolean;
  /** The field has focus: only then does it take focus back after a section move. */
  focused: boolean;
}

// Whether a mouse button or finger is down: a blur from pressing elsewhere
// saves only once that press has become a click, so the title changing
// height can't move what was pressed out from under the pointer.
let pressing = false;
// A press ends with pointerup, or without one: cancelled, or a context menu
// that swallows the release.
const PRESS_ENDS = ['pointerup', 'pointercancel', 'contextmenu'] as const;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (pressing = true), true);
  for (const type of PRESS_ENDS) document.addEventListener(type, () => (pressing = false), true);
}
/** Runs `run` once the current press is over (after its click). Returns a cancel. */
const afterPress = (run: () => void): (() => void) => {
  if (!pressing) {
    run();
    return () => {};
  }
  let timer: number | undefined;
  const done = () => {
    stopListening();
    // After the click that follows pointerup.
    timer = window.setTimeout(run, 0);
  };
  const stopListening = () => {
    for (const type of PRESS_ENDS) document.removeEventListener(type, done, true);
  };
  for (const type of PRESS_ENDS) document.addEventListener(type, done, true);
  return () => {
    stopListening();
    window.clearTimeout(timer);
  };
};
export type TitleEditState = [TitleEdit | null, Dispatch<SetStateAction<TitleEdit | null>>];

/** The card's title as plain text: your name for it, else Claude's. */
export const titleText = (item: Pick<ItemView, 'title' | 'humanTitle'>): string =>
  item.humanTitle ?? plain(item.title);

/**
 * The title as shown: your own name for the card exactly as typed, or
 * Claude's title (Markdown, sanitized).
 */
export function ShownTitle({
  item,
  id,
  className,
}: {
  item: ItemView;
  id?: string | undefined;
  className?: string | undefined;
}) {
  if (item.humanTitle === undefined) {
    return <Inline as="h3" id={id} className={className} source={item.title} />;
  }
  return (
    <h3 id={id} className={className} data-tip={`Claude’s title: ${plain(item.title)}`}>
      {item.humanTitle}
    </h3>
  );
}

/**
 * The card's title, which the human may rename for themselves. Their name is
 * kept on the server, shown everywhere the card's title is, and survives
 * Claude rewriting the card; Claude's own title stays one click away.
 */
export function CardTitle({
  item,
  titleId,
  edit: [edit, setEdit],
}: {
  item: ItemView;
  titleId: string;
  edit: TitleEditState;
}) {
  const { client } = useSession();
  const action = useAction();
  const box = useRef<HTMLDivElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  // A blur-save waiting for a press to finish; back in the field cancels it.
  const pendingSave = useRef<(() => void) | null>(null);
  const renamed = item.humanTitle !== undefined;

  /** Ends editing. Focus goes back to the pencil only when keys ended it. */
  const stop = (refocus: boolean) => {
    setEdit(null);
    if (!refocus) return;
    requestAnimationFrame(() => {
      // Not if you have moved on to something else meanwhile.
      const active = document.activeElement;
      if (!active || active === document.body) pencil.current?.focus({ preventScroll: true });
    });
  };
  const save = async (title: string | null, refocus: boolean) => {
    const next = title?.trim() ? title.trim() : null;
    // Typing Claude's own title back clears the rename.
    const value = next === plain(item.title) ? null : next;
    if (value === (item.humanTitle ?? null)) return stop(refocus);
    if (await action.run(() => client.rename(item.id, value))) stop(refocus);
  };

  if (edit) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: focus leaving the field and its button (focusout) ends the edit
      <div
        className="title-edit"
        ref={box}
        onBlur={(e) => {
          // Focus moving between the field and "Use Claude's title" is still editing.
          if (box.current?.contains(e.relatedTarget as Node | null)) return;
          setEdit((current) => current && { ...current, focused: false });
          if (action.busy) return;
          const text = edit.text;
          pendingSave.current = afterPress(() => {
            pendingSave.current = null;
            void save(text, false);
          });
        }}
      >
        <AutoTextarea
          // biome-ignore lint/a11y/noAutofocus: opened by the rename button (or back after a section move); focus belongs here
          autoFocus={edit.focused}
          rows={1}
          className="title-edit__field"
          value={edit.text}
          maxLength={300}
          aria-label="Your name for this card"
          onFocus={(e) => {
            pendingSave.current?.();
            pendingSave.current = null;
            const field = e.currentTarget;
            if (!edit.focused) setEdit({ ...edit, focused: true });
            if (!edit.select) {
              // Back after a section move: carry on typing at the end.
              field.setSelectionRange(field.value.length, field.value.length);
              return;
            }
            field.select();
            setEdit({ ...edit, select: false, focused: true });
          }}
          onChange={(e) =>
            setEdit({ text: e.target.value.replace(/\n/g, ' '), select: false, focused: true })
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save(edit.text, true);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              stop(true);
            }
          }}
        />
        <p className="title-edit__hint">
          Enter to save, Esc to cancel. Only you see this name.
          {renamed && (
            <>
              {' '}
              <button
                type="button"
                className="linkish"
                // Keeps focus in the field where a click doesn't focus buttons (Safari, Firefox).
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void save(null, true)}
              >
                Use Claude’s title
              </button>
            </>
          )}
        </p>
        <ActionAlert action={action} />
      </div>
    );
  }

  return (
    <div className="card__titlebar">
      <ShownTitle item={item} id={titleId} className="card__title" />
      <button
        ref={pencil}
        type="button"
        className="rename"
        aria-label="Rename card"
        data-tip={renamed ? `Rename (Claude’s title: ${plain(item.title)})` : 'Rename'}
        onClick={() => setEdit({ text: titleText(item), select: true, focused: true })}
      >
        <PencilIcon size={13} />
      </button>
    </div>
  );
}
