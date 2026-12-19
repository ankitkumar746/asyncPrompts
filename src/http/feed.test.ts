import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionStore } from '../core/store.js';
import type { HubEvent } from '../hub/hub.js';
import { hubFeed, projectFeed } from './feed.js';
import { TokenBucket } from './security.js';
import type { ProjectView } from './views.js';

const newStore = () => {
  const store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
  store.postItems([
    { id: 'q1', kind: 'question', title: 'Port?' },
    { id: 'q2', kind: 'question', title: 'Host?' },
  ]);
  return store;
};

const fakeHub = () => {
  const listeners = new Set<(event: HubEvent) => void>();
  const hub = {
    projects: () => [],
    onHubEvent: (listener: (event: HubEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    hub,
    emit: (event: HubEvent) => {
      for (const listener of listeners) listener(event);
    },
    listeners,
  };
};

describe('projectFeed', () => {
  it('sends a snapshot, then each changed card', () => {
    const store = newStore();
    const project: ProjectView = { store, deliverNow: () => {} };
    const write = vi.fn();
    projectFeed(project, write);

    expect(write).toHaveBeenCalledTimes(1);
    const [event, snap] = write.mock.calls[0] ?? [];
    expect(event).toBe('snapshot');
    expect(snap.items.map((i: { id: string }) => i.id)).toEqual(['q1', 'q2']);
    const before = snap.items[0].version;

    store.humanReply('q1', { text: 'yes', clientId: 'c1' });
    expect(write).toHaveBeenCalledTimes(2);
    const [event2, item] = write.mock.calls[1] ?? [];
    expect(event2).toBe('item');
    expect(item.id).toBe('q1');
    expect(item.version).toBeGreaterThan(before);
  });

  it('stops after unsubscribing', () => {
    const store = newStore();
    const live = new Set<() => void>();
    const project: ProjectView = {
      store,
      deliverNow: () => {},
      onLiveChange: (listener) => {
        live.add(listener);
        return () => live.delete(listener);
      },
    };
    const write = vi.fn();
    const stop = projectFeed(project, write);
    expect(live.size).toBe(1);
    write.mockClear();
    stop();
    expect(live.size).toBe(0);
    store.humanReply('q1', { text: 'yes', clientId: 'c1' });
    expect(write).not.toHaveBeenCalled();
  });
});

describe('hubFeed', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the project list and usage first, passes notices at once', () => {
    const { hub, emit } = fakeHub();
    const write = vi.fn();
    hubFeed(hub, write);
    expect(write.mock.calls.map((c) => c[0])).toEqual(['projects', 'usage']);
    expect(write.mock.calls[1]?.[1]).toBeNull();
    emit({ type: 'notice', notice: { text: 'hi' } as never });
    expect(write.mock.calls.at(-1)?.[0]).toBe('notice');
  });

  it('joins a burst into one projects event', () => {
    const { hub, emit } = fakeHub();
    const write = vi.fn();
    hubFeed(hub, write);
    write.mockClear();
    emit({ type: 'projects' });
    emit({ type: 'projects' });
    emit({ type: 'projects' });
    vi.advanceTimersByTime(99);
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(write.mock.calls.map((c) => c[0])).toEqual(['projects', 'usage']);
  });

  it('stops after unsubscribing, and drops a burst still waiting', () => {
    const { hub, emit, listeners } = fakeHub();
    const write = vi.fn();
    const stop = hubFeed(hub, write);
    write.mockClear();
    emit({ type: 'projects' });
    stop();
    vi.advanceTimersByTime(500);
    emit({ type: 'projects' });
    vi.advanceTimersByTime(500);
    expect(write).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});

describe('TokenBucket', () => {
  it('allows 60, then names the wait', () => {
    let now = 0;
    const bucket = new TokenBucket({ capacity: 60, refillPerSecond: 1, now: () => now });
    for (let i = 0; i < 60; i++) expect(bucket.take()).toBe(0);
    expect(bucket.take()).toBe(1);
    now += 1000;
    expect(bucket.take()).toBe(0);
  });
});
