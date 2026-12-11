/**
 * Client-side mirror of the session, fed by SSE. The server sends the full
 * item on every change, so the reducer is just "keep the highest version".
 *
 * `ownerGone` (the session that asked is gone) is the one field that changes
 * without a new version, when sessions come and go. Only the event stream
 * sets it: an action's response may have been computed before a change the
 * stream has already brought, so it never overrides the stored flag.
 */
import { useSyncExternalStore } from 'react';
import type {
  AccountUsage,
  ItemView,
  Notice,
  ProjectSummary,
  SessionInfo,
  Snapshot,
} from '../api/types';

/**
 * crowded: the server refused this tab's stream (too many open).
 * ended: nothing answers any more (the hub stopped).
 * revoked: the server doesn't know this tab's token (a new hub since it opened).
 * missing: the server has no such project.
 */
export type Connection =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'crowded'
  | 'ended'
  | 'revoked'
  | 'missing';

export interface AppState {
  session: SessionInfo | null;
  items: ReadonlyMap<string, ItemView>;
  /** Creation order, stable across updates. */
  order: readonly string[];
  connection: Connection;
}

const initial: AppState = { session: null, items: new Map(), order: [], connection: 'connecting' };

export function createAppStore() {
  let state = initial;
  const listeners = new Set<() => void>();
  const set = (next: AppState) => {
    state = next;
    for (const l of listeners) l();
  };

  const put = (item: ItemView, prev: ItemView | undefined) => {
    const items = new Map(state.items);
    items.set(item.id, item);
    const order = prev ? state.order : [...state.order, item.id];
    set({ ...state, items, order });
  };

  /** An item from the event stream: the truth, ownerGone included. */
  const applyEvent = (item: ItemView) => {
    const prev = state.items.get(item.id);
    if (prev && prev.version > item.version) return;
    // Same version: taken only for a new ownerGone (the asking session came or went).
    if (prev && prev.version === item.version && prev.ownerGone === item.ownerGone) return;
    put(item, prev);
  };

  /**
   * An item an API call returned (applied before the stream's echo): newer
   * content only, and never its ownerGone, unless the page doesn't have the
   * card yet.
   */
  const upsert = (item: ItemView) => {
    const prev = state.items.get(item.id);
    if (prev && prev.version >= item.version) return;
    put(prev ? { ...item, ownerGone: prev.ownerGone } : item, prev);
  };

  return {
    getState: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    applySnapshot: (snap: Snapshot) => {
      const sorted = [...snap.items].sort((a, b) => a.createdAt - b.createdAt);
      set({
        ...state,
        session: snap.session,
        items: new Map(sorted.map((i) => [i.id, i])),
        order: sorted.map((i) => i.id),
      });
    },
    upsert,
    applyEvent,
    setSession: (session: SessionInfo) => set({ ...state, session }),
    setConnection: (connection: Connection) => {
      if (state.connection !== connection) set({ ...state, connection });
    },
  };
}

export type AppStore = ReturnType<typeof createAppStore>;

const PROBE_AFTER_FAILURES = 3;

/**
 * Subscribe to SSE. EventSource retries by itself, forever, even when the
 * server is gone. So once it gives up, or keeps failing, ask the API directly
 * and stop for good: nothing listening means the hub has stopped; 401 means a
 * new hub that doesn't know this tab's token; 404, no such project. Once
 * ended, coming back to the tab asks again (see recheck).
 */
export function connect(
  store: AppStore,
  eventsUrl: string,
  probe: () => Promise<number>,
  /** The page's stream also carries the project list and other projects' notices. */
  hub?: {
    onProjects: (projects: ProjectSummary[]) => void;
    onNotice: (notice: Notice) => void;
    onUsage?: (usage: AccountUsage | null) => void;
  },
): () => void {
  const es = new EventSource(eventsUrl);
  let failures = 0;
  let disposed = false;
  es.addEventListener('open', () => {
    failures = 0;
    if (store.getState().connection !== 'missing') store.setConnection('live');
  });
  es.addEventListener('snapshot', (e) => store.applySnapshot(JSON.parse(e.data) as Snapshot));
  es.addEventListener('item', (e) => store.applyEvent(JSON.parse(e.data) as ItemView));
  es.addEventListener('session', (e) => store.setSession(JSON.parse(e.data) as SessionInfo));
  es.addEventListener('projects', (e) => hub?.onProjects(JSON.parse(e.data) as ProjectSummary[]));
  es.addEventListener('notice', (e) => hub?.onNotice(JSON.parse(e.data) as Notice));
  es.addEventListener('usage', (e) => hub?.onUsage?.(JSON.parse(e.data) as AccountUsage | null));
  // No such project (removed, or never known): the list keeps coming.
  es.addEventListener('missing', () => store.setConnection('missing'));
  es.addEventListener('error', () => {
    failures++;
    const gaveUp = es.readyState === EventSource.CLOSED;
    store.setConnection('reconnecting');
    if (!gaveUp && failures < PROBE_AFTER_FAILURES) return;
    void probe().then((status) => {
      if (disposed) return;
      if (status === 429) return store.setConnection('crowded');
      const end: Connection | undefined =
        status === 401
          ? 'revoked'
          : status === 404
            ? 'missing'
            : gaveUp || status === 0
              ? 'ended'
              : undefined;
      if (!end) return;
      es.close();
      store.setConnection(end);
      if (end === 'ended') recheckOnReturn();
    });
  });
  // Ended (nothing answered): when the human comes back to the tab, ask once
  // more. A hub that has started again doesn't know this tab's token (401),
  // so the page moves on to the Gate instead of a stale banner.
  const recheck = () => {
    if (document.visibilityState !== 'visible') return;
    void probe().then((status) => {
      if (disposed || store.getState().connection !== 'ended') return;
      if (status === 401) store.setConnection('revoked');
      else if (status === 404) store.setConnection('missing');
    });
  };
  const recheckOnReturn = () => {
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
  };
  return () => {
    disposed = true;
    es.close();
    window.removeEventListener('focus', recheck);
    document.removeEventListener('visibilitychange', recheck);
  };
}

export function useAppState<T>(store: AppStore, select: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
