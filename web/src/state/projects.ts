/**
 * The page's project list (the sidebar), fed by the tab's stream
 * (`/api/events`, see state/store.ts connect).
 */
import { useSyncExternalStore } from 'react';
import type { AccountUsage, ProjectSummary } from '../api/types';

export interface ProjectsState {
  projects: readonly ProjectSummary[];
  /** Cards needing you, across every project. */
  needs: number;
  /** The plan's limits, account-wide (null: none reported). */
  account: AccountUsage | null;
}

export function createProjectsStore() {
  let state: ProjectsState = { projects: [], needs: 0, account: null };
  const listeners = new Set<() => void>();
  const set = (next: ProjectsState) => {
    state = next;
    for (const l of listeners) l();
  };
  return {
    getState: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setProjects: (projects: readonly ProjectSummary[]) =>
      set({ ...state, projects, needs: projects.reduce((n, p) => n + p.needs, 0) }),
    setAccount: (account: AccountUsage | null) => set({ ...state, account }),
  };
}

export type ProjectsStore = ReturnType<typeof createProjectsStore>;

/** The sidebar's total: "8 cards need you across 3 projects". */
export function totalLine(projects: readonly ProjectSummary[]): string {
  const needs = projects.reduce((n, p) => n + p.needs, 0);
  if (needs === 0) return 'Nothing needs you';
  const where = projects.filter((p) => p.needs > 0).length;
  return `${needs} ${needs === 1 ? 'card needs' : 'cards need'} you across ${where} ${where === 1 ? 'project' : 'projects'}`;
}

export function useProjects<T>(store: ProjectsStore, select: (s: ProjectsState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
