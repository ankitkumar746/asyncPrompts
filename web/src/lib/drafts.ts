/**
 * Unsent input per card, kept in localStorage so a refresh never loses it.
 * Keyed by project + item.
 */
import type { AttachmentRef } from '../api/types';
import { staleProjects } from './retention';

export interface Draft {
  text?: string;
  choices?: string[];
  other?: string;
  /** The item's optionsVersion when the choices were picked. */
  optionsVersion?: number | undefined;
  /** Pasted pictures: the hub holds them until they are sent. */
  pictures?: readonly AttachmentRef[];
}

export const isEmptyDraft = (d: Draft) =>
  !d.text && !d.other && !d.choices?.length && !d.pictures?.length;

const PREFIX = 'asyncPrompts.draft.';
const key = (sessionId: string, itemId: string) => `${PREFIX}${sessionId}.${itemId}`;

export function loadDraft(sessionId: string, itemId: string): Draft {
  try {
    return JSON.parse(localStorage.getItem(key(sessionId, itemId)) ?? '{}') as Draft;
  } catch {
    return {};
  }
}

export function saveDraft(sessionId: string, itemId: string, draft: Draft): void {
  if (isEmptyDraft(draft)) localStorage.removeItem(key(sessionId, itemId));
  else localStorage.setItem(key(sessionId, itemId), JSON.stringify(draft));
}

export const clearDraft = (sessionId: string, itemId: string) =>
  localStorage.removeItem(key(sessionId, itemId));

/**
 * Keep localStorage from growing forever: drop this project's drafts for cards
 * it no longer has, and other projects' drafts once those projects haven't
 * been opened here for 30 days.
 */
export function pruneDrafts(project: string, items: ReadonlySet<string>): void {
  const keys: { key: string; project: string; item: string }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(PREFIX)) continue;
    const rest = k.slice(PREFIX.length);
    const dot = rest.indexOf('.');
    if (dot > 0) keys.push({ key: k, project: rest.slice(0, dot), item: rest.slice(dot + 1) });
  }
  const stale = staleProjects(
    project,
    keys.map((k) => k.project),
  );
  for (const k of keys) {
    if (k.project === project ? !items.has(k.item) : stale.has(k.project)) {
      localStorage.removeItem(k.key);
    }
  }
}
