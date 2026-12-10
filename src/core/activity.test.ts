import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentActivity } from './activity.js';

describe('AgentActivity', () => {
  afterEach(() => vi.useRealTimers());

  it('always allows pushing until a hook has reported', () => {
    const a = new AgentActivity();
    a.busy('tool');
    a.busy('push');
    expect(a.hooked).toBe(false);
    expect(a.canPush).toBe(true);
    expect(a.state).toBe('unknown');
  });

  it('holds while hooks say busy, and releases on idle', () => {
    const changes: string[] = [];
    const a = new AgentActivity({ onChange: (s) => changes.push(s) });
    let idles = 0;
    a.onIdle(() => idles++);
    a.busy('hook');
    expect(a.canPush).toBe(false);
    a.busy('tool'); // heartbeat
    a.idle('hook');
    expect(a.canPush).toBe(true);
    expect(idles).toBe(1);
    expect(changes).toEqual(['busy', 'idle']);
    a.dispose();
  });

  it('treats a busy that outlives the timeout as idle (a missed Stop must not hold forever)', () => {
    vi.useFakeTimers();
    const a = new AgentActivity({ ttlMs: 1000 });
    let idles = 0;
    a.onIdle(() => idles++);
    a.busy('hook');
    vi.advanceTimersByTime(900);
    a.busy('tool'); // activity extends it
    vi.advanceTimersByTime(900);
    expect(a.state).toBe('busy');
    vi.advanceTimersByTime(200);
    expect(a.state).toBe('idle');
    expect(idles).toBe(1);
  });

  it('a forced delivery without hooks does not turn on holding', () => {
    const a = new AgentActivity();
    a.idle('human');
    a.busy('tool');
    expect(a.hooked).toBe(false);
    expect(a.canPush).toBe(true);
  });

  it('continueFrom carries hooks, idle, and what is left of a busy timeout', () => {
    vi.useFakeTimers();
    // Idle with hooks: still hooked, so a tool call holds again.
    const idleOld = new AgentActivity({ ttlMs: 1000 });
    idleOld.idle('hook');
    const idleNew = new AgentActivity({ ttlMs: 1000 });
    let idles = 0;
    idleNew.onIdle(() => idles++);
    idleNew.continueFrom(idleOld);
    expect(idleNew.hooked).toBe(true);
    expect(idleNew.state).toBe('idle');
    expect(idles).toBe(0); // carrying over is not a new idle
    idleNew.busy('tool');
    expect(idleNew.canPush).toBe(false);

    // Busy 600ms into a 1000ms timeout: 400ms are left, not a fresh 1000.
    const busyOld = new AgentActivity({ ttlMs: 1000 });
    busyOld.busy('hook');
    vi.advanceTimersByTime(600);
    const busyNew = new AgentActivity({ ttlMs: 1000 });
    busyNew.continueFrom(busyOld);
    busyOld.dispose();
    expect(busyNew.state).toBe('busy');
    vi.advanceTimersByTime(399);
    expect(busyNew.state).toBe('busy');
    vi.advanceTimersByTime(2);
    expect(busyNew.state).toBe('idle');

    // Never hooked: nothing to carry.
    const plain = new AgentActivity();
    plain.continueFrom(new AgentActivity());
    expect(plain.hooked).toBe(false);
    expect(plain.state).toBe('unknown');
    idleNew.dispose();
  });
});
