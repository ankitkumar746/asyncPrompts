/**
 * The events a client gets: one project's cards and session, and the project
 * list. The page's SSE streams (./app.ts) and any other client of the hub use
 * these same two functions, so they cannot drift apart.
 */
import type { Item } from '../core/types.js';
import { type HubView, type ProjectView, snapshot, viewOf } from './views.js';

/** Sends one event to the client. */
export type Write = (event: string, data: unknown) => void;

/** Coalesce a burst of project-list changes into one event. */
const PROJECTS_EVERY_MS = 100;

/**
 * One project's events on a stream: its snapshot first, then each card and
 * session change. Returns the unsubscribe.
 */
export function projectFeed(project: ProjectView, write: Write): () => void {
  const { store } = project;
  // Each card's ownerGone as this client last got it: when sessions come and
  // go, the cards whose flag flipped are sent again (same version).
  const gone = new Map<string, boolean>();
  const sendItem = (item: Item) => {
    const view = viewOf(project, item);
    gone.set(item.id, view.ownerGone);
    write('item', view);
  };
  const sendSnapshot = () => {
    const snap = snapshot(project);
    gone.clear();
    for (const view of snap.items) gone.set(view.id, view.ownerGone);
    write('snapshot', snap);
  };
  const unsubscribe = store.subscribe((e) => {
    if (e.type === 'item') sendItem(e.item);
    else if (e.type === 'session') write('session', e.session);
    // Cards removed for good: the client takes the whole list again.
    else if (e.type === 'cleared') sendSnapshot();
  });
  const unsubscribeLive =
    project.onLiveChange?.(() => {
      for (const item of store.list()) {
        if (viewOf(project, item).ownerGone !== gone.get(item.id)) sendItem(item);
      }
    }) ?? (() => {});
  sendSnapshot();
  return () => {
    unsubscribe();
    unsubscribeLive();
  };
}

/**
 * The project list, the plan's usage and notices from every project: the list
 * first, then each change (a burst of changes becomes one update). Returns the
 * unsubscribe.
 */
export function hubFeed(
  hub: Pick<HubView, 'projects' | 'onHubEvent' | 'account'>,
  write: Write,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sendProjects = () => {
    write('projects', hub.projects());
    write('usage', hub.account?.() ?? null);
  };
  const unsubscribe = hub.onHubEvent((e) => {
    if (e.type === 'notice') return write('notice', e.notice);
    timer ??= setTimeout(() => {
      timer = undefined;
      sendProjects();
    }, PROJECTS_EVERY_MS);
  });
  sendProjects();
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}
