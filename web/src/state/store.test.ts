import { describe, expect, it } from 'vitest';
import type { ItemView } from '../api/types';
import { createAppStore } from './store';

const item = (over: Partial<ItemView> = {}): ItemView => ({
  id: 'db',
  kind: 'question',
  title: 'Which database?',
  optionsVersion: 1,
  thread: [],
  resolution: { state: 'open' },
  createdAt: 1,
  updatedAt: 1,
  version: 3,
  status: 'awaiting_agent',
  summaryView: { folded: [], unavailable: 'short' },
  ownerGone: false,
  ...over,
});

const stored = (store: ReturnType<typeof createAppStore>) => store.getState().items.get('db');

describe('app store: ownerGone comes only from the event stream', () => {
  it('a stale action response (same version) does not undo the stream flipping it', () => {
    const store = createAppStore();
    store.applyEvent(item());
    store.applyEvent(item({ ownerGone: true })); // the asking session left
    expect(stored(store)?.ownerGone).toBe(true);
    store.upsert(item({ ownerGone: false })); // a POST response computed before that
    expect(stored(store)?.ownerGone).toBe(true);
  });

  it('a newer action response brings its content but keeps the stream’s flag', () => {
    const store = createAppStore();
    store.applyEvent(item({ ownerGone: true }));
    store.upsert(item({ version: 4, title: 'Which database, really?', ownerGone: false }));
    expect(stored(store)).toMatchObject({ version: 4, title: 'Which database, really?' });
    expect(stored(store)?.ownerGone).toBe(true);
    // The stream's echo of that version sets the flag as it is now.
    store.applyEvent(item({ version: 4, title: 'Which database, really?', ownerGone: false }));
    expect(stored(store)?.ownerGone).toBe(false);
  });

  it("an action response is taken whole for a card the page doesn't have yet", () => {
    const store = createAppStore();
    store.upsert(item({ ownerGone: true }));
    expect(stored(store)?.ownerGone).toBe(true);
  });

  it('the stream ignores older versions and same-version repeats', () => {
    const store = createAppStore();
    store.applyEvent(item({ version: 5 }));
    const before = stored(store);
    store.applyEvent(item({ version: 4, ownerGone: true }));
    store.applyEvent(item({ version: 5 }));
    expect(stored(store)).toBe(before);
  });
});
