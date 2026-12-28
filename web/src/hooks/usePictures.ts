import { type ClipboardEvent, useCallback, useRef, useState } from 'react';
import type { Client } from '../api/client';
import type { AttachmentRef } from '../api/types';
import { announce } from '../lib/announce';
import { MAX_PICTURES, PictureError, pastedPictures, preparePicture } from '../lib/pictures';

type Files = readonly AttachmentRef[];

/** The pictures pasted beside an unsent text. */
export interface PicturesHandle {
  files: Files;
  /** How many are still on their way to the hub: sending waits for them. */
  adding: number;
  /** Why one was not added, or null. */
  error: string | null;
  onPaste: (e: ClipboardEvent) => void;
  remove: (id: string) => void;
  /** The hub no longer has it. */
  lost: (id: string) => void;
  dismiss: () => void;
}

/**
 * A pasted picture goes to the hub at once and is kept there; the draft holds
 * only the reference, so it survives a reload. `change` edits the draft's list.
 */
export function usePictures(
  client: Client,
  files: Files,
  change: (edit: (files: Files) => Files) => void,
): PicturesHandle {
  const [adding, setAdding] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const count = useRef(0);
  const pending = useRef(0);
  count.current = files.length;

  const add = useCallback(
    async (pasted: File[]) => {
      const room = MAX_PICTURES - count.current - pending.current;
      const taken = pasted.slice(0, Math.max(0, room));
      setError(
        taken.length < pasted.length
          ? `One message can have up to ${MAX_PICTURES} pictures. The rest were left out.`
          : null,
      );
      const waiting = (by: number) => {
        pending.current += by;
        setAdding(pending.current);
      };
      waiting(taken.length);
      for (const file of taken) {
        try {
          const { attachment } = await client.addPicture(file.name, await preparePicture(file));
          change((now) => [...now, attachment]);
          announce('Picture added');
        } catch (cause) {
          setError(
            cause instanceof PictureError || (cause instanceof Error && 'status' in cause)
              ? cause.message
              : 'Could not reach asyncPrompts, so the picture was not added. Paste it again.',
          );
        } finally {
          waiting(-1);
        }
      }
    },
    [client, change],
  );

  const onPaste = useCallback(
    (e: ClipboardEvent) => {
      const pasted = pastedPictures(e.clipboardData);
      if (pasted.length === 0) return;
      e.preventDefault();
      void add(pasted);
    },
    [add],
  );

  const drop = useCallback(
    (id: string) => change((now) => now.filter((f) => f.id !== id)),
    [change],
  );
  const remove = useCallback(
    (id: string) => {
      setError(null);
      drop(id);
      // Not reached: the hub drops what was never sent after a week.
      client.removePicture(id).catch(() => {});
    },
    [client, drop],
  );
  const lost = useCallback(
    (id: string) => {
      drop(id);
      setError('A picture you pasted is no longer saved. Paste it again.');
    },
    [drop],
  );
  const dismiss = useCallback(() => setError(null), []);

  return { files, adding, error, onPaste, remove, lost, dismiss };
}
