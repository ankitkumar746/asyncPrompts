/**
 * Whether the agent is in the middle of a turn.
 *
 * Claude Code labels a channel event that arrives mid-turn as "not from your
 * user", so an approval sent then can't be acted on. With hooks installed
 * (UserPromptSubmit → busy; SessionStart, Stop, StopFailure → idle; see
 * docs/ARCHITECTURE.md §3.1), answers are held while the agent is busy and pushed
 * when it goes idle, which starts a fresh turn. Without hooks, `canPush` is
 * always true: the old behaviour.
 *
 * Safety valves: busy expires `ttlMs` after the last busy signal (a missed
 * Stop, e.g. after Esc, must not hold answers forever), and the human can
 * force delivery from the page.
 */
export type ActivityState = 'unknown' | 'busy' | 'idle';
export type BusySource = 'hook' | 'tool' | 'push';
/** What ended the busy state. Only a hook turns hold mode on. */
export type IdleSource = 'hook' | 'human' | 'timeout';

export interface ActivityOptions {
  ttlMs?: number;
  now?: () => number;
  onChange?: (state: ActivityState) => void;
}

export const DEFAULT_BUSY_TTL_MS = 15 * 60_000;

export class AgentActivity {
  #state: ActivityState = 'unknown';
  #hooked = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** When a busy state expires (see ttlMs). */
  #busyUntil = 0;
  readonly #idleListeners = new Set<() => void>();
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #onChange: (state: ActivityState) => void;

  constructor(options: ActivityOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_BUSY_TTL_MS;
    this.#now = options.now ?? Date.now;
    this.#onChange = options.onChange ?? (() => {});
  }

  /** Hooks have reported at least once, so busy/idle is known. */
  get hooked(): boolean {
    return this.#hooked;
  }

  get state(): ActivityState {
    return this.#state;
  }

  /** Whether a human answer may be pushed over the channel right now. */
  get canPush(): boolean {
    return !this.#hooked || this.#state !== 'busy';
  }

  /** Something showed the agent is working: a hook, one of our tool calls, or our own push. */
  busy(source: BusySource): void {
    if (source === 'hook') this.#hooked = true;
    if (!this.#hooked) return;
    this.#busyFor(this.#ttlMs);
  }

  #busyFor(ms: number): void {
    clearTimeout(this.#timer);
    this.#busyUntil = this.#now() + ms;
    this.#timer = setTimeout(() => this.idle('timeout'), ms);
    this.#timer.unref?.();
    this.#set('busy');
  }

  /**
   * Carry on from `previous`, the same Claude session's tracker on an older
   * connection: whether hooks report, busy or idle, and the time left before
   * a busy state expires. Fires no idle listeners.
   */
  continueFrom(previous: AgentActivity): void {
    if (!previous.#hooked) return;
    this.#hooked = true;
    if (previous.#state === 'busy') {
      this.#busyFor(Math.max(0, previous.#busyUntil - this.#now()));
    } else {
      this.#set(previous.#state);
    }
  }

  /**
   * The turn ended (Stop hook), the session was cleared or resumed, busy timed
   * out, or the human forced delivery. Only a hook turns hold mode on: a
   * forced delivery without hooks must not start holding answers.
   */
  idle(source: IdleSource): void {
    if (source === 'hook') this.#hooked = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#set('idle');
    for (const listener of [...this.#idleListeners]) listener();
  }

  /** Called on every transition to idle (and on each forced delivery). */
  onIdle(listener: () => void): () => void {
    this.#idleListeners.add(listener);
    return () => this.#idleListeners.delete(listener);
  }

  dispose(): void {
    clearTimeout(this.#timer);
  }

  #set(state: ActivityState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#onChange(state);
  }
}
