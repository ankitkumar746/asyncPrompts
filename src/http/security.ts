/**
 * The web UI can put text in front of the agent, which makes it a
 * prompt-injection surface. These middlewares make sure only the human's own
 * tab, opened from the URL we generated, can talk to the API.
 * See docs/ARCHITECTURE.md §6.
 *
 * Residual risk (out of scope): any process running as the same OS user can
 * read browser storage or this process's memory; a bearer token cannot defend
 * against that.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

export const generateToken = (): string => randomBytes(32).toString('base64url');

export function tokensEqual(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Hosts we answer to: blocks DNS-rebinding attacks from arbitrary web pages.
 * Only 127.0.0.1 — `localhost` could resolve to [::1], which another local
 * user could bind on the same port.
 */
export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`]);
}

export function hostGuard(getAllowed: () => ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header('host');
    if (!host || !getAllowed().has(host)) return c.text('Forbidden host', 403);
    await next();
  };
}

/** Browsers always send Origin on cross-site and same-site POSTs; it must be ours. */
export function originGuard(getAllowed: () => ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin !== undefined) {
        let host: string | undefined;
        try {
          const url = new URL(origin);
          host = url.protocol === 'http:' ? url.host : undefined;
        } catch {
          host = undefined;
        }
        if (!host || !getAllowed().has(host)) return c.text('Forbidden origin', 403);
      }
    }
    await next();
  };
}

/** Defence in depth: browsers label cross-site requests via Fetch Metadata. */
export const fetchMetadataGuard: MiddlewareHandler = async (c, next) => {
  const site = c.req.header('sec-fetch-site');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return c.text('Forbidden cross-site request', 403);
  }
  await next();
};

const SSE_PATH = /^\/api(\/p\/[^/]+)?\/events$/;

/**
 * Bearer token for fetch(); `?token=` only for EventSource, which cannot set
 * headers.
 */
export function tokenGuard(token: string): MiddlewareHandler {
  return async (c, next) => {
    const auth = c.req.header('authorization');
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    const given = bearer ?? (SSE_PATH.test(c.req.path) ? c.req.query('token') : undefined);
    if (!tokensEqual(token, given)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  };
}

/**
 * A token bucket: `capacity` writes at once, refilled `refillPerSecond`. A
 * stolen token must not be able to flood the agent's context (each human event
 * becomes an agent turn).
 */
export class TokenBucket {
  readonly #capacity: number;
  readonly #refillPerSecond: number;
  readonly #now: () => number;
  #tokens: number;
  #last: number;

  constructor(options: { capacity: number; refillPerSecond: number; now?: () => number }) {
    this.#capacity = options.capacity;
    this.#refillPerSecond = options.refillPerSecond;
    this.#now = options.now ?? Date.now;
    this.#tokens = options.capacity;
    this.#last = this.#now();
  }

  /** 0 when the write may go ahead (it uses one token); else the seconds to wait. */
  take(): number {
    const t = this.#now();
    this.#tokens = Math.min(
      this.#capacity,
      this.#tokens + ((t - this.#last) / 1000) * this.#refillPerSecond,
    );
    this.#last = t;
    if (this.#tokens < 1) return Math.ceil((1 - this.#tokens) / this.#refillPerSecond);
    this.#tokens -= 1;
    return 0;
  }
}

/** Rate limit for writes (reads pass), by a TokenBucket. */
export function rateLimit(options: {
  capacity: number;
  refillPerSecond: number;
  now?: () => number;
}): MiddlewareHandler {
  const bucket = new TokenBucket(options);
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const wait = bucket.take();
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      return c.json({ error: 'rate_limited', message: 'Too many requests; slow down.' }, 429);
    }
    await next();
  };
}

/** How long a launch link stays valid: long enough to click when you get to it. */
export const LAUNCH_CODE_TTL_MS = 2 * 60 * 60_000;

/**
 * Single-use, time-limited launch codes. The page is opened at `/#code=…`:
 * the fragment never reaches the server, a Referer, or a cache, and the code
 * is useless once exchanged for the session token (or after `ttlMs`), so a
 * copy left in terminal scrollback or history is harmless once used.
 */
export class LaunchCodes {
  readonly #codes = new Map<string, { expires: number; key: string }>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? LAUNCH_CODE_TTL_MS;
    this.#now = options.now ?? Date.now;
  }

  /** A fresh code that opens project `key`. */
  issue(key: string): string {
    this.#prune();
    const code = randomBytes(16).toString('base64url');
    this.#codes.set(code, { expires: this.#now() + this.#ttlMs, key });
    return code;
  }

  /**
   * The newest code of project `key` that is still unused and unexpired, else
   * a new one, so repeated "here's the link" messages show the same link.
   */
  current(key: string): string {
    this.#prune();
    let newest: string | undefined;
    for (const [code, entry] of this.#codes) if (entry.key === key) newest = code; // insertion order
    return newest ?? this.issue(key);
  }

  /** The code's project key once per valid, unexpired code; else undefined. */
  redeem(code: string): string | undefined {
    this.#prune();
    for (const [known, entry] of this.#codes) {
      if (tokensEqual(known, code)) {
        this.#codes.delete(known);
        return entry.key;
      }
    }
    return undefined;
  }

  /** Drop every unused code of project `key` (its last session detached). */
  revoke(key: string): void {
    for (const [code, entry] of this.#codes) if (entry.key === key) this.#codes.delete(code);
  }

  #prune(): void {
    const t = this.#now();
    for (const [code, entry] of this.#codes) if (entry.expires <= t) this.#codes.delete(code);
  }
}

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      // Animation libraries set style attributes at runtime; agent markdown
      // has style attributes stripped by DOMPurify.
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].join('; '),
  );
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  // Hashed /assets/* are immutable; everything else (API, index.html) must not be cached.
  if (!c.req.path.startsWith('/assets/')) c.header('Cache-Control', 'no-store');
};
