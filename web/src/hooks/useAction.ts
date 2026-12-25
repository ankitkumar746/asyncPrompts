import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ApiError } from '../api/client';
import type { ItemView } from '../api/types';
import { useSession } from '../session';

export interface ActionError {
  tone: 'conflict' | 'error';
  /** Always rendered as text, never as HTML. */
  text: string;
}

export interface RunOptions {
  /**
   * Identifies the request. After a network failure, only a retry with the
   * same key reuses the clientId (so the server can deduplicate it); anything
   * else is a new request.
   */
  key?: string;
  /** Runs before the returned item is applied, e.g. to clear the draft first. */
  onSuccess?: () => void;
  /** Show the server's own text for a conflict (the default text is about a changed card). */
  serverText?: boolean;
}

export interface Action {
  busy: boolean;
  error: ActionError | null;
  /** Resolves true on success. Ignores calls while one is in flight. */
  run: (
    call: (clientId: string) => Promise<{ item: ItemView }>,
    options?: RunOptions,
  ) => Promise<boolean>;
  dismiss: () => void;
}

/**
 * Runs one API write for a card: applies the returned item, keeps the error as
 * text, and reuses the same clientId when the same request is retried after a
 * network failure so the server can deduplicate it.
 */
export function useAction(): Action {
  const { upsert } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const inFlight = useRef(false);
  const retry = useRef<{ key: string; clientId: string } | null>(null);

  const run = useCallback<Action['run']>(
    async (call, { key, onSuccess, serverText } = {}) => {
      if (inFlight.current) return false;
      inFlight.current = true;
      setBusy(true);
      setError(null);
      const clientId =
        key !== undefined && retry.current?.key === key
          ? retry.current.clientId
          : crypto.randomUUID();
      retry.current = null;
      try {
        const { item } = await call(clientId);
        // Commit it first: the store update renders synchronously, and a card
        // must not move to its next section still holding what was just sent.
        if (onSuccess) flushSync(onSuccess);
        upsert(item);
        return true;
      } catch (cause) {
        if (cause instanceof ApiError) {
          // The server answered: retrying the same request would not help.
          setError(
            cause.status === 409 && cause.code === 'conflict' && !serverText
              ? { tone: 'conflict', text: 'Claude changed this card. Review it and answer again.' }
              : { tone: 'error', text: cause.message },
          );
        } else {
          // It may have landed anyway: a retry of this exact request reuses the id.
          if (key !== undefined) retry.current = { key, clientId };
          setError({
            tone: 'error',
            text: 'Could not reach asyncPrompts. Your draft is safe; try again.',
          });
        }
        return false;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [upsert],
  );

  const dismiss = useCallback(() => setError(null), []);
  return { busy, error, run, dismiss };
}
