/**
 * Which project the tab shows lives in the address, `#/p/<key>`, so a reload
 * or a bookmark keeps it. Switching projects changes the address without a
 * reload: the page's shell follows it (Back and Forward included).
 */
import { useEffect, useState } from 'react';

/** sessionStorage: the tab's selected project (also read by bootstrap and full screen). */
export const PROJECT_STORAGE_KEY = 'asyncPrompts.project';

export type Route =
  | { kind: 'project'; key: string }
  /** A card open full screen (`#card=<id>`): the selection stays as it is. */
  | { kind: 'card' }
  /** A launch link (`#code=…`): only a reload exchanges it. */
  | { kind: 'code' }
  | { kind: 'none' };

const PROJECT = /^#\/p\/([^/?#&]+)$/;

export function parseRoute(hash: string): Route {
  if (hash.startsWith('#card=')) return { kind: 'card' };
  if (new URLSearchParams(hash.slice(1)).has('code')) return { kind: 'code' };
  const match = PROJECT.exec(hash);
  if (!match?.[1]) return { kind: 'none' };
  try {
    return { kind: 'project', key: decodeURIComponent(match[1]) };
  } catch {
    return { kind: 'none' };
  }
}

export const projectHashOf = (key: string) => `#/p/${encodeURIComponent(key)}`;

const SELECTED = 'asyncprompts:project';

/** Show project `key`: remember it for this tab and put it in the address. Never reloads. */
export function selectProject(key: string, mode: 'push' | 'replace' = 'push'): void {
  sessionStorage.setItem(PROJECT_STORAGE_KEY, key);
  const address = window.location.pathname + window.location.search + projectHashOf(key);
  if (mode === 'push') window.history.pushState(null, '', address);
  else window.history.replaceState(window.history.state, '', address);
  window.dispatchEvent(new Event(SELECTED));
}

/** The project the address names, following clicks, Back and Forward. */
export function useSelectedProject(initial: string): string {
  const [selected, setSelected] = useState(initial);
  useEffect(() => {
    const follow = () => {
      const route = parseRoute(window.location.hash);
      if (route.kind !== 'project') return;
      sessionStorage.setItem(PROJECT_STORAGE_KEY, route.key);
      setSelected(route.key);
    };
    window.addEventListener('popstate', follow);
    window.addEventListener('hashchange', follow);
    window.addEventListener(SELECTED, follow);
    return () => {
      window.removeEventListener('popstate', follow);
      window.removeEventListener('hashchange', follow);
      window.removeEventListener(SELECTED, follow);
    };
  }, []);
  return selected;
}
