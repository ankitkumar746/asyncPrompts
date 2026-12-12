import { describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../api/types';
import { createProjectsStore, totalLine } from './projects';

const row = (key: string, needs: number): ProjectSummary => ({
  key,
  name: key,
  path: `~/${key}`,
  session: { delivery: 'poll', listening: false, activity: 'unknown', ended: false },
  needs,
  working: 0,
  resolved: 0,
  unreadable: false,
  pinned: false,
  sessions: [],
});

describe('projects store', () => {
  it('a new list replaces the old; totals sum the needs', () => {
    const store = createProjectsStore();
    expect(store.getState()).toMatchObject({ projects: [], needs: 0 });
    store.setProjects([row('a', 2), row('b', 0), row('c', 1)]);
    expect(store.getState().needs).toBe(3);
    store.setProjects([row('b', 1)]);
    expect(store.getState().projects.map((p) => p.key)).toEqual(['b']);
    expect(store.getState().needs).toBe(1);
  });
});

describe('totalLine', () => {
  it('counts cards and the projects they are in', () => {
    expect(totalLine([row('a', 0)])).toBe('Nothing needs you');
    expect(totalLine([row('a', 1)])).toBe('1 card needs you across 1 project');
    expect(totalLine([row('a', 5), row('b', 2), row('c', 0), row('d', 1)])).toBe(
      '8 cards need you across 3 projects',
    );
  });
});
