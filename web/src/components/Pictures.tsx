import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { AttachmentRef } from '../api/types';
import { useAttachment } from '../hooks/useAttachment';
import type { PicturesHandle } from '../hooks/usePictures';
import { onShownPicture, shownPicture, showPicture } from '../lib/viewer';
import { CrossIcon } from './Icons';

/**
 * Pictures the human pasted, small, in a row: a click shows one large. With
 * `draft` they are not sent yet and can be taken out.
 */
export function Pictures({
  files,
  draft,
}: {
  files: readonly AttachmentRef[] | undefined;
  draft?: PicturesHandle;
}) {
  const adding = draft?.adding ?? 0;
  if (!files?.length && !adding) return null;
  return (
    <ul className="pics">
      {files?.map((file, i) => (
        <Picture key={file.id} file={file} n={i + 1} draft={draft} />
      ))}
      {Array.from({ length: adding }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders are all alike
        <li key={`adding-${i}`} className="pic pic--adding">
          <span className="sr">Adding picture</span>
        </li>
      ))}
    </ul>
  );
}

function Picture({
  file,
  n,
  draft,
}: {
  file: AttachmentRef;
  n: number;
  draft: PicturesHandle | undefined;
}) {
  const { url, blob, problem } = useAttachment(file.id);
  const lost = draft?.lost;
  useEffect(() => {
    if (problem === 'gone') lost?.(file.id);
  }, [problem, lost, file.id]);
  return (
    <li className="pic">
      <button
        type="button"
        className="pic__open"
        aria-label={`Picture ${n}: show large`}
        disabled={!blob}
        onClick={() => showPicture(blob)}
      >
        {url && <img src={url} alt="" />}
        {problem && <span className="pic__problem">Couldn’t load</span>}
      </button>
      {draft && (
        <button
          type="button"
          className="pic__remove"
          aria-label={`Remove picture ${n}`}
          data-tip="Remove"
          onClick={(e) => {
            e.currentTarget
              .closest('[data-pastes]')
              ?.querySelector<HTMLTextAreaElement>('textarea')
              ?.focus();
            draft.remove(file.id);
          }}
        >
          <CrossIcon size={10} />
        </button>
      )}
    </li>
  );
}

/** Why a pasted picture was not added. */
export function PictureAlert({ draft }: { draft: PicturesHandle }) {
  if (!draft.error) return null;
  return (
    <p className="alert alert--picture" role="alert">
      {draft.error}
    </p>
  );
}

/** A picture over the whole window; Esc or a click anywhere closes it. One for the page. */
export function PictureViewer() {
  const picture = useSyncExternalStore(onShownPicture, shownPicture);
  return picture && <Viewer picture={picture} />;
}

function Viewer({ picture }: { picture: Blob }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(picture);
    if (image.current) image.current.src = url;
    if (!dialog.current?.open) dialog.current?.showModal();
    return () => URL.revokeObjectURL(url);
  }, [picture]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a dialog by itself
    <dialog
      ref={dialog}
      className="viewer"
      aria-label="Picture"
      onClick={() => dialog.current?.close()}
      onClose={() => showPicture(null)}
    >
      <img ref={image} alt="" />
    </dialog>
  );
}
