import { useCallback, useEffect, useRef, useState } from 'react';
import type { Client } from '../api/client';
import type { AttachmentRef, HumanReply } from '../api/types';
import {
  clearDraft,
  type Draft,
  isEmptyDraft as isEmpty,
  loadDraft,
  saveDraft,
} from '../lib/drafts';
import { type PicturesHandle, usePictures } from './usePictures';

export type DraftStatus = 'idle' | 'saving' | 'saved';

const SAVE_DELAY_MS = 400;

export interface DraftHandle {
  value: Draft;
  status: DraftStatus;
  update: (patch: Draft) => void;
  /** Sent, or not wanted: empty the draft. */
  clear: () => void;
  /** Throw it away, its pictures too. */
  discard: () => void;
  pictures: PicturesHandle;
}

/** What it would send as words: a text or a picture. */
export const hasMessage = ({ text, pictures }: Draft): boolean =>
  Boolean(text?.trim() || pictures?.length);

/** Its text and pictures as a message to send, or null when it has neither. */
export function messageOf(draft: Draft): Pick<HumanReply, 'text' | 'attachments'> | null {
  if (!hasMessage(draft)) return null;
  const text = draft.text?.trim();
  const attachments = draft.pictures?.map((f) => f.id) ?? [];
  return { ...(text && { text }), ...(attachments.length && { attachments }) };
}

const NO_PICTURES: readonly AttachmentRef[] = [];

/**
 * One card's unsent input, mirrored to localStorage. Saves are debounced, and
 * flushed on unmount so nothing typed in the last few hundred ms is lost.
 */
export function useDraft(client: Client, sessionId: string, itemId: string): DraftHandle {
  const [value, setValue] = useState<Draft>(() => loadDraft(sessionId, itemId));
  const [status, setStatus] = useState<DraftStatus>(() => (isEmpty(value) ? 'idle' : 'saved'));
  const latest = useRef(value);
  const dirty = useRef(false);
  const mounted = useRef(true);

  const update = useCallback(
    (patch: Draft) => {
      latest.current = { ...latest.current, ...patch };
      // A picture can finish uploading after you left the project.
      if (!mounted.current) return saveDraft(sessionId, itemId, latest.current);
      dirty.current = true;
      setValue(latest.current);
    },
    [sessionId, itemId],
  );

  const change = useCallback(
    (edit: (files: readonly AttachmentRef[]) => readonly AttachmentRef[]) =>
      update({ pictures: edit(latest.current.pictures ?? NO_PICTURES) }),
    [update],
  );
  const pictures = usePictures(client, value.pictures ?? NO_PICTURES, change);
  const { remove, dismiss } = pictures;

  const clear = useCallback(() => {
    dirty.current = false;
    latest.current = {};
    setValue({});
    setStatus('idle');
    dismiss();
    clearDraft(sessionId, itemId);
  }, [sessionId, itemId, dismiss]);

  const discard = useCallback(() => {
    for (const { id } of latest.current.pictures ?? []) remove(id);
    clear();
  }, [remove, clear]);

  useEffect(() => {
    if (!dirty.current) return;
    if (isEmpty(value)) {
      saveDraft(sessionId, itemId, value);
      dirty.current = false;
      setStatus('idle');
      return;
    }
    setStatus('saving');
    const timer = window.setTimeout(() => {
      saveDraft(sessionId, itemId, value);
      dirty.current = false;
      setStatus('saved');
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [value, sessionId, itemId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (dirty.current) saveDraft(sessionId, itemId, latest.current);
    };
  }, [sessionId, itemId]);

  return { value, status, update, clear, discard, pictures };
}
