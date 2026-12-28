import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentActivity } from '../core/activity.js';
import { DomainError } from '../core/errors.js';
import { SessionStore } from '../core/store.js';
import { tempDir } from '../test/temp.js';
import { createApp } from './app.js';
import { allowedHosts, generateToken, LaunchCodes, tokensEqual } from './security.js';
import { startWebServer, type WebServer } from './server.js';

const HOST = '127.0.0.1:4000';
const KEY = 'k1';

// biome-ignore lint/suspicious/noExplicitAny: test JSON bodies
const json = (res: Response): Promise<any> => res.json();

function setup(extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
  store.postItems([
    { id: 'q1', kind: 'question', title: 'Port?' },
    {
      id: 'db',
      kind: 'single_choice',
      title: 'DB?',
      options: [
        { id: 'pg', label: 'Postgres' },
        { id: 'lite', label: 'SQLite' },
      ],
    },
  ]);
  const token = generateToken();
  const launchCodes = new LaunchCodes();
  const activity = new AgentActivity({
    onChange: (state) => store.updateSession({ activity: state }),
  });
  const { app } = createApp({
    projects: (k) => (k === KEY ? { store, deliverNow: () => activity.idle('human') } : undefined),
    token,
    launchCodes,
    allowedHosts: () => allowedHosts(4000),
    ...extra,
  });
  const req = (path: string, init: RequestInit & { auth?: boolean } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has('host')) headers.set('host', HOST);
    if (init.auth !== false) headers.set('authorization', `Bearer ${token}`);
    if (init.body) headers.set('content-type', 'application/json');
    return app.request(path, { ...init, headers });
  };
  return { store, token, app, req, launchCodes, activity };
}

describe('security', () => {
  it('deliver-now needs the token and releases held answers', async () => {
    const { req, store, activity } = setup();
    activity.busy('hook');
    expect(
      (await req('/api/p/k1/deliver-now', { method: 'POST', body: '{}', auth: false })).status,
    ).toBe(401);
    expect(store.session.activity).toBe('busy');
    expect((await req('/api/p/k1/deliver-now', { method: 'POST', body: '{}' })).status).toBe(200);
    expect(store.session.activity).toBe('idle');
  });

  it('tokensEqual is strict', () => {
    expect(tokensEqual('abc', 'abc')).toBe(true);
    expect(tokensEqual('abc', 'abd')).toBe(false);
    expect(tokensEqual('abc', 'ab')).toBe(false);
    expect(tokensEqual('abc', undefined)).toBe(false);
  });

  it('rejects API calls without a valid token', async () => {
    const { req } = setup();
    expect((await req('/api/p/k1/state', { auth: false })).status).toBe(401);
    expect(
      (await req('/api/p/k1/state', { auth: false, headers: { authorization: 'Bearer nope' } }))
        .status,
    ).toBe(401);
  });

  it('only accepts ?token= on the SSE endpoint', async () => {
    const { req, token } = setup();
    expect((await req(`/api/p/k1/state?token=${token}`, { auth: false })).status).toBe(401);
  });

  it('rejects foreign Host headers (DNS rebinding)', async () => {
    const { req } = setup();
    const res = await req('/api/p/k1/state', { headers: { host: 'evil.example:4000' } });
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin POSTs', async () => {
    const { req } = setup();
    const res = await req('/api/p/k1/items/q1/messages', {
      method: 'POST',
      body: JSON.stringify({ text: 'hi' }),
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
  });

  it('sets a strict CSP and no-referrer', async () => {
    const { req } = setup();
    const res = await req('/api/p/k1/state');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('enforces the body size limit', async () => {
    const { req } = setup();
    const res = await req('/api/p/k1/items/q1/messages', {
      method: 'POST',
      body: JSON.stringify({ text: 'x'.repeat(70 * 1024), clientId: 'big' }),
    });
    expect(res.status).toBe(413);
  });
});

describe('security review hardening', () => {
  it('exchanges a launch code for the token exactly once', async () => {
    const { req, launchCodes, token } = setup();
    const code = launchCodes.issue(KEY);
    const exchange = () =>
      req('/api/session', {
        method: 'POST',
        auth: false,
        headers: { 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ code }),
      });
    const first = await exchange();
    expect(first.status).toBe(200);
    expect((await json(first)).token).toBe(token);
    expect((await exchange()).status).toBe(401);
  });

  it('refuses the code exchange without same-origin Fetch Metadata', async () => {
    const { req, launchCodes } = setup();
    const code = launchCodes.issue(KEY);
    const res = await req('/api/session', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ code }),
    });
    expect(res.status).toBe(403);
    expect(launchCodes.redeem(code)).toBe(KEY); // not consumed by the refused attempt
  });

  it('unauthenticated requests do not drain the write budget', async () => {
    const { req } = setup({ rateLimit: { capacity: 2, refillPerSecond: 0.001 } });
    for (let i = 0; i < 5; i++) {
      const res = await req('/api/p/k1/items/q1/messages', {
        method: 'POST',
        auth: false,
        body: JSON.stringify({ text: 'x', clientId: `u${i}` }),
      });
      expect(res.status).toBe(401);
    }
    const ok = await req('/api/p/k1/items/q1/messages', {
      method: 'POST',
      body: JSON.stringify({ text: 'x', clientId: 'real' }),
    });
    expect(ok.status).toBe(201);
  });

  it('code exchange cannot be locked out by spamming it', async () => {
    const { req, launchCodes } = setup();
    for (let i = 0; i < 50; i++) {
      await req('/api/session', {
        method: 'POST',
        auth: false,
        headers: { 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ code: `guess-${i}` }),
      });
    }
    const res = await req('/api/session', {
      method: 'POST',
      auth: false,
      headers: { 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ code: launchCodes.issue(KEY) }),
    });
    expect(res.status).toBe(200);
  });

  it('expires launch codes', () => {
    let t = 0;
    const codes = new LaunchCodes({ ttlMs: 1000, now: () => t });
    const code = codes.issue(KEY);
    t = 2000;
    expect(codes.redeem(code)).toBeUndefined();
  });

  it('keeps launch links valid for 2 hours by default', () => {
    let t = 0;
    const codes = new LaunchCodes({ now: () => t });
    const code = codes.issue(KEY);
    t = 119 * 60_000;
    expect(codes.redeem(code)).toBe(KEY);
    const late = codes.issue(KEY);
    t += 121 * 60_000;
    expect(codes.redeem(late)).toBeUndefined();
  });

  it('reuses the current link until it is used or expires', () => {
    let t = 0;
    const codes = new LaunchCodes({ ttlMs: 1000, now: () => t });
    const first = codes.current(KEY);
    expect(codes.current(KEY)).toBe(first);
    expect(codes.redeem(first)).toBe(KEY);
    const second = codes.current(KEY);
    expect(second).not.toBe(first);
    t = 2000;
    const third = codes.current(KEY);
    expect(third).not.toBe(second);
    expect(codes.redeem(third)).toBe(KEY);
  });

  it('rejects HEAD on the SSE endpoint (would leak a subscriber)', async () => {
    const { req } = setup();
    expect((await req('/api/p/k1/events', { method: 'HEAD' })).status).toBe(405);
  });

  it('rate-limits writes', async () => {
    const { req } = setup({ rateLimit: { capacity: 2, refillPerSecond: 0.001 } });
    const post = () =>
      req('/api/p/k1/items/q1/messages', {
        method: 'POST',
        body: JSON.stringify({ text: 'x', clientId: crypto.randomUUID() }),
      });
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(201);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect((await req('/api/p/k1/state')).status).toBe(200);
  });

  it('renames a card and clears the name', async () => {
    const { req } = setup();
    const put = (title: string | null) =>
      req('/api/p/k1/items/q1/title', { method: 'PUT', body: JSON.stringify({ title }) });
    expect((await json(await put('My name'))).item.humanTitle).toBe('My name');
    expect((await json(await put(null))).item.humanTitle).toBeUndefined();
    expect((await put('x'.repeat(301))).status).toBe(400);
  });

  it("sets and clears the human's priority, and pins a card", async () => {
    const { req, store } = setup();
    const put = (path: string, body: unknown) =>
      req(`/api/p/k1/items/q1/${path}`, { method: 'PUT', body: JSON.stringify(body) });
    expect((await json(await put('priority', { level: 1 }))).item.humanPriority).toBe(1);
    expect((await json(await put('priority', { level: null }))).item.humanPriority).toBeUndefined();
    expect((await put('priority', { level: 4 })).status).toBe(400);
    expect((await put('priority', {})).status).toBe(400);
    expect((await json(await put('pin', { pinned: true }))).item.pinned).toBe(true);
    expect((await json(await put('pin', { pinned: false }))).item.pinned).toBeUndefined();
    expect((await put('pin', { pinned: 'yes' })).status).toBe(400);
    expect((await json(await put('later', { later: true }))).item.later).toBe(true);
    expect((await json(await put('later', { later: false }))).item.later).toBeUndefined();
    expect((await put('later', { later: 'yes' })).status).toBe(400);
    store.resolve('q1', 'agent', 'propose');
    store.resolve('q1', 'human', 'accept');
    expect((await put('pin', { pinned: true })).status).toBe(409);
    expect((await put('later', { later: true })).status).toBe(409);
  });

  it('hands a card of a closed session to another only where there are others', async () => {
    const { req, store } = setup();
    const path = '/api/p/k1/items/q1/hand-over';
    expect((await req(path, { method: 'POST', body: '{}' })).status).toBe(404);
    const handOver = (id: string) => store.setOwner(id, 'b', true);
    const hub = setup({ projects: () => ({ store, deliverNow: () => {}, handOver }) });
    const res = await hub.req(path, { method: 'POST', body: '{}' });
    expect((await json(res)).item).toMatchObject({ id: 'q1', owner: 'b' });
    expect((await hub.req(path, { method: 'POST', body: '{}', auth: false })).status).toBe(401);
  });

  it('requires clientId on HTTP writes', async () => {
    const { req } = setup();
    const res = await req('/api/p/k1/items/q1/messages', {
      method: 'POST',
      body: JSON.stringify({ text: 'x' }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects cross-site Fetch Metadata and a localhost Host', async () => {
    const { req } = setup();
    const crossSite = await req('/api/p/k1/state', { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    expect((await req('/api/p/k1/state', { headers: { host: 'localhost:4000' } })).status).toBe(
      403,
    );
  });

  it('marks API responses no-store', async () => {
    const { req } = setup();
    expect((await req('/api/p/k1/state')).headers.get('cache-control')).toBe('no-store');
  });

  it('caps the per-item thread', () => {
    const { store } = setup();
    for (let i = 0; i < 499; i++) store.agentReply('q1', { text: `m${i}` });
    expect(() => store.humanReply('q1', { text: 'overflow' })).toThrow(/full/);
    // a rejected patch leaves no partial state
    expect(() => store.agentReply('q1', { text: 'x', update: { title: 'changed' } })).toThrow(
      /full/,
    );
    expect(store.get('q1')?.title).toBe('Port?');
    // resolution still works on a full thread
    store.resolve('q1', 'agent', 'propose');
    expect(store.resolve('q1', 'human', 'accept').resolution.state).toBe('resolved');
  });
});

describe('API', () => {
  it('GET /api/p/k1/state returns session and item views with status', async () => {
    const { req } = setup();
    const body = await json(await req('/api/p/k1/state'));
    expect(body.session.name).toBe('demo');
    expect(body.items.map((i: { status: string }) => i.status)).toEqual([
      'awaiting_human',
      'awaiting_human',
    ]);
  });

  it('POST messages appends a human reply (201) and is idempotent (200)', async () => {
    const { req, store } = setup();
    const send = () =>
      req('/api/p/k1/items/db/messages', {
        method: 'POST',
        headers: { origin: `http://${HOST}` },
        body: JSON.stringify({ choices: ['pg'], text: 'managed only', clientId: 'c1' }),
      });
    const first = await send();
    expect(first.status).toBe(201);
    expect((await json(first)).item.status).toBe('awaiting_agent');
    expect((await send()).status).toBe(200);
    expect(store.get('db')?.thread).toHaveLength(2);
  });

  it('maps domain and validation errors to 4xx', async () => {
    const { req } = setup();
    const post = (path: string, body: unknown) =>
      req(path, {
        method: 'POST',
        body: JSON.stringify({ clientId: crypto.randomUUID(), ...(body as object) }),
      });
    expect((await post('/api/p/k1/items/nope/messages', { text: 'x' })).status).toBe(404);
    expect((await post('/api/p/k1/items/db/messages', { choices: ['mysql'] })).status).toBe(400);
    expect((await post('/api/p/k1/items/q1/messages', {})).status).toBe(400);
    expect((await post('/api/p/k1/items/q1/resolution', { action: 'accept' })).status).toBe(409);
    const bad = await req('/api/p/k1/items/q1/messages', { method: 'POST', body: '{not json' });
    expect(bad.status).toBe(400);
  });

  it('POST resolution runs the protocol as the human', async () => {
    const { req, store } = setup();
    store.resolve('q1', 'agent', 'propose', { summary: 'Port 8080' });
    const res = await req('/api/p/k1/items/q1/resolution', {
      method: 'POST',
      body: JSON.stringify({ action: 'accept', clientId: 'r1' }),
    });
    expect((await json(res)).item.status).toBe('resolved');
  });

  it('returns 409 when choosing from stale options', async () => {
    const { req, store } = setup();
    store.agentReply('db', {
      text: 'changed',
      update: {
        options: [
          { id: 'pg', label: 'MySQL' },
          { id: 'lite', label: 'SQLite' },
        ],
      },
    });
    const res = await req('/api/p/k1/items/db/messages', {
      method: 'POST',
      body: JSON.stringify({ choices: ['pg'], optionsVersion: 1, clientId: 'c2' }),
    });
    expect(res.status).toBe(409);
  });

  it('serves a helpful 503 when the UI is not built', async () => {
    const { req } = setup();
    expect((await req('/', { auth: false })).status).toBe(503);
  });
});

describe('SSE over a real socket', () => {
  let server: WebServer;
  let store: SessionStore;
  let other: SessionStore;
  const token = generateToken();

  beforeEach(async () => {
    store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
    other = new SessionStore({ session: { id: 'o', name: 'other', delivery: 'poll' } });
    const views = {
      [KEY]: { store, deliverNow: () => {} },
      k2: { store: other, deliverNow: () => {} },
    };
    server = await startWebServer({
      projects: (k) => views[k as keyof typeof views],
      token,
      port: 0,
    });
  });
  afterEach(() => server.close());

  it('binds to loopback, streams a snapshot, then item updates', async () => {
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const ac = new AbortController();
    const res = await fetch(`${server.origin}/api/p/k1/events?token=${token}`, {
      signal: ac.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const nextEvent = async (name: string) => {
      while (!buffer.includes(`event: ${name}`)) {
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += decoder.decode(value);
      }
      const start = buffer.indexOf(`event: ${name}`);
      const end = buffer.indexOf('\n\n', start);
      const chunk = buffer.slice(start, end);
      buffer = buffer.slice(end + 2);
      return JSON.parse(chunk.split('\ndata: ')[1] ?? 'null');
    };

    const snap = await nextEvent('snapshot');
    expect(snap.items).toEqual([]);
    expect(server.connectedClients()).toBe(1);

    store.postItems([{ id: 'q1', kind: 'question', title: 'Port?' }]);
    const item = await nextEvent('item');
    expect(item).toMatchObject({ id: 'q1', status: 'awaiting_human' });

    ac.abort();
    await new Promise((r) => setTimeout(r, 50));
    expect(server.connectedClients()).toBe(0);
  });
});

describe('ownerGone', () => {
  it('flags cards whose owner left, in the snapshot, responses and when sessions change', async () => {
    const store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
    store.postItems([{ id: 'mine', kind: 'question', title: 'M?' }], 'a');
    store.postItems([{ id: 'theirs', kind: 'question', title: 'T?' }], 'b');
    const live = new Set(['a', 'b']);
    const listeners = new Set<() => void>();
    const token = generateToken();
    const server = await startWebServer({
      projects: (k) =>
        k === KEY
          ? {
              store,
              deliverNow: () => {},
              isLive: (owner) => owner !== undefined && live.has(owner),
              onLiveChange: (fn) => {
                listeners.add(fn);
                return () => listeners.delete(fn);
              },
            }
          : undefined,
      token,
      port: 0,
    });
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/p/k1/events?token=${token}`, {
        signal: ac.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const nextEvent = async (name: string) => {
        while (!buffer.includes(`event: ${name}`)) {
          const { value, done } = await reader.read();
          if (done) throw new Error('stream ended');
          buffer += decoder.decode(value);
        }
        const start = buffer.indexOf(`event: ${name}`);
        const end = buffer.indexOf('\n\n', start);
        const chunk = buffer.slice(start, end);
        buffer = buffer.slice(end + 2);
        return JSON.parse(chunk.split('\ndata: ')[1] ?? 'null');
      };
      const snap = await nextEvent('snapshot');
      expect(snap.items.map((i: { ownerGone: boolean }) => i.ownerGone)).toEqual([false, false]);

      // B leaves: only its card is sent again, now flagged (same version).
      live.delete('b');
      for (const fn of listeners) fn();
      const flipped = await nextEvent('item');
      expect(flipped).toMatchObject({ id: 'theirs', ownerGone: true });
      expect(flipped.version).toBe(store.get('theirs')?.version);
      // Nothing else changed: no more item events for this change.
      for (const fn of listeners) fn();
      store.renameItem('mine', 'Mine');
      expect(await nextEvent('item')).toMatchObject({ id: 'mine', ownerGone: false });

      // HTTP responses carry it too.
      const reply = await fetch(`${server.origin}/api/p/k1/items/theirs/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
          origin: server.origin,
        },
        body: JSON.stringify({ text: 'ok', clientId: 'c1' }),
      });
      expect(reply.status).toBe(201);
      expect((await reply.json()).item).toMatchObject({ id: 'theirs', ownerGone: true });
    } finally {
      ac.abort();
      await server.close();
    }
  });
});

describe('SSE per project', () => {
  it('caps open streams per project, not across projects', async () => {
    const store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
    const token = generateToken();
    const handle = createApp({
      projects: (k) => (k === 'k1' || k === 'k2' ? { store, deliverNow: () => {} } : undefined),
      token,
      launchCodes: new LaunchCodes(),
      allowedHosts: () => allowedHosts(4000),
      maxStreams: 1,
    });
    const open = (key: string) =>
      handle.app.request(`/api/p/${key}/events`, {
        headers: { host: HOST, authorization: `Bearer ${token}` },
      });
    try {
      expect((await open('k1')).status).toBe(200);
      expect((await open('k1')).status).toBe(429);
      expect((await open('k2')).status).toBe(200);
    } finally {
      handle.closeStreams();
    }
  });

  it("SSE on one project doesn't receive another's items", async () => {
    const a = new SessionStore({ session: { id: 'a', name: 'a', delivery: 'poll' } });
    const b = new SessionStore({ session: { id: 'b', name: 'b', delivery: 'poll' } });
    const views: Record<string, { store: SessionStore; deliverNow(): void }> = {
      ka: { store: a, deliverNow: () => {} },
      kb: { store: b, deliverNow: () => {} },
    };
    const token = generateToken();
    const server = await startWebServer({ projects: (k) => views[k], token, port: 0 });
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/p/ka/events?token=${token}`, {
        signal: ac.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const until = async (text: string) => {
        while (!buffer.includes(text)) {
          const { value, done } = await reader.read();
          if (done) throw new Error('stream ended');
          buffer += decoder.decode(value);
        }
      };
      await until('event: snapshot');
      expect(server.connectedClients('ka')).toBe(1);
      expect(server.connectedClients('kb')).toBe(0);
      b.postItems([{ id: 'only-b', kind: 'question', title: 'B?' }]);
      a.postItems([{ id: 'only-a', kind: 'question', title: 'A?' }]);
      await until('only-a');
      expect(buffer).not.toContain('only-b');
    } finally {
      ac.abort();
      await server.close();
    }
  });
});

describe('projects', () => {
  it('an unknown project is 404', async () => {
    const { req } = setup();
    for (const path of ['state', 'events', 'items/q1/pin', 'attachments/x']) {
      const res = await req(`/api/p/nope/${path}`);
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: 'not_found' });
    }
    expect((await req('/api/p/nope/deliver-now', { method: 'POST', body: '{}' })).status).toBe(404);
    expect((await req('/api/p/nope/state', { auth: false })).status).toBe(401);
  });

  it('a malformed project key is 404 without a lookup', async () => {
    const looked: string[] = [];
    const { req } = setup({
      projects: (k) => {
        looked.push(k);
        return undefined;
      },
    });
    expect((await req('/api/p/..%2Fk1/state')).status).toBe(404);
    expect((await req(`/api/p/${'a'.repeat(65)}/state`)).status).toBe(404);
    expect(looked).toEqual([]);
    expect((await req('/api/p/k1/state')).status).toBe(404);
    expect(looked).toEqual(['k1']);
  });

  it('codes for a project are dead after its last session detaches', async () => {
    const { req, launchCodes } = setup();
    const mine = launchCodes.issue(KEY);
    const theirs = launchCodes.issue('k2');
    launchCodes.revoke(KEY);
    const exchange = (code: string) =>
      req('/api/session', {
        method: 'POST',
        auth: false,
        headers: { 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ code }),
      });
    expect((await exchange(mine)).status).toBe(401);
    const ok = await exchange(theirs);
    expect(ok.status).toBe(200);
    expect((await json(ok)).project).toBe('k2');
  });

  it('keeps one project current link apart from another', () => {
    const codes = new LaunchCodes();
    expect(codes.current('k1')).not.toBe(codes.current('k2'));
  });

  it('launch and share URLs carry the project key', async () => {
    const store = new SessionStore({ session: { id: 's', name: 'd', delivery: 'poll' } });
    const server = await startWebServer({
      projects: () => ({ store, deliverNow: () => {} }),
      token: generateToken(),
      port: 0,
    });
    try {
      expect(server.launchUrl('abc')).toMatch(/\/#code=[\w-]+&p=abc$/);
      expect(server.shareUrl('abc')).toMatch(/\/#code=[\w-]+&p=abc$/);
      expect(server.launchUrl('a b')).toMatch(/&p=a%20b$/);
    } finally {
      await server.close();
    }
  });

  it('the port in use falls back to a random port', async () => {
    const store = new SessionStore({ session: { id: 's', name: 'd', delivery: 'poll' } });
    const opts = { projects: () => ({ store, deliverNow: () => {} }), token: 't' };
    const first = await startWebServer({ ...opts, port: 0 });
    try {
      const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
      const second = await startWebServer({ ...opts, port: first.port });
      expect(warn.mock.calls.flat().join(' ')).toContain(`port ${first.port} is in use`);
      warn.mockRestore();
      expect(second.port).not.toBe(first.port);
      expect(second.origin).toContain(`:${second.port}`);
      expect(second.fellBack).toBe(true);
      expect(first.fellBack).toBe(false);
      expect((await fetch(`${second.origin}/`)).status).toBeGreaterThan(0);
      await second.close();
    } finally {
      await first.close();
    }
  });
});

describe('static UI', () => {
  it('serves assets with their type, and a missing asset is a 404 (not the SPA shell)', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = tempDir('ap-web-');
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>x</title>');
    writeFileSync(join(root, 'assets', 'app.js'), 'export {}');
    const { req } = setup({ webRoot: root });
    const js = await req('/assets/app.js', { auth: false });
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
    expect((await req('/assets/missing.js', { auth: false })).status).toBe(404);
    const shell = await req('/some/route', { auth: false });
    expect(shell.headers.get('content-type')).toContain('text/html');
  });

  it('serves the page it started with, even after a new build replaces the files', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = tempDir('ap-web-');
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>old</title>');
    writeFileSync(join(root, 'assets', 'old-1.js'), 'export const v = 1');
    const { req } = setup({ webRoot: root });
    // A build replaces the page and its hashed assets.
    rmSync(join(root, 'assets', 'old-1.js'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>new</title>');
    writeFileSync(join(root, 'assets', 'new-2.js'), 'export const v = 2');
    expect(await (await req('/', { auth: false })).text()).toContain('<title>old</title>');
    expect(await (await req('/#/p/x', { auth: false })).text()).toContain('old');
    const js = await req('/assets/old-1.js', { auth: false });
    expect(js.status).toBe(200);
    expect(await js.text()).toBe('export const v = 1');
    expect((await req('/assets/new-2.js', { auth: false })).status).toBe(404);
    // Source maps stay on disk (most of a build's size).
    writeFileSync(join(root, 'assets', 'new-2.js.map'), '{"version":3}');
    const map = await req('/assets/new-2.js.map', { auth: false });
    expect(map.status).toBe(200);
    expect(await map.text()).toBe('{"version":3}');
  });
});

describe('attachments route', () => {
  it('serves an attached image to the authenticated page only, as its sniffed type', async () => {
    const { req, store } = setup();
    const ref = store.attachments.add(
      'shot.png',
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]),
    );
    expect((await req(`/api/p/k1/attachments/${ref.id}`, { auth: false })).status).toBe(401);
    const res = await req(`/api/p/k1/attachments/${ref.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer()).byteLength).toBe(10);
    expect((await req(`/api/p/k1/attachments/${'0'.repeat(32)}`)).status).toBe(404);
  });
});

describe('pictures the human pastes', () => {
  const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const paste = (
    req: ReturnType<typeof setup>['req'],
    body: Uint8Array,
    init: { auth?: boolean } = {},
  ) =>
    req('/api/p/k1/attachments?name=image.png', {
      method: 'POST',
      body: body as unknown as BodyInit,
      ...init,
    });

  it('POST keeps one and says what it is; an answer sends it; the page can show it', async () => {
    const { req, store } = setup();
    const res = await paste(req, PICTURE);
    expect(res.status).toBe(201);
    const { attachment } = await json(res);
    expect(attachment).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      name: 'image.png',
      mime: 'image/png',
      size: 10,
    });
    expect((await req(`/api/p/k1/attachments/${attachment.id}`)).status).toBe(200);
    const sent = await req('/api/p/k1/items/q1/messages', {
      method: 'POST',
      body: JSON.stringify({ attachments: [attachment.id], clientId: 'c1' }),
    });
    expect(sent.status).toBe(201);
    expect(store.get('q1')?.thread.at(-1)?.attachments).toEqual([attachment]);
  });

  it('takes one of 5 MB, not a byte more, and nothing that is no picture', async () => {
    const { req } = setup();
    const big = new Uint8Array(5 * 1024 * 1024);
    big.set(PICTURE);
    expect((await paste(req, big)).status).toBe(201);
    const over = new Uint8Array(big.length + 1);
    over.set(PICTURE);
    const refused = await paste(req, over);
    expect(refused.status).toBe(400);
    expect((await json(refused)).message).toMatch(/larger than 5 MB/);
    expect((await paste(req, new TextEncoder().encode('<svg/>'))).status).toBe(400);
    const huge = await paste(req, new Uint8Array(7 * 1024 * 1024));
    expect(huge.status).toBe(413);
  });

  it('needs the token; every other route still takes 64 KB at most', async () => {
    const { req } = setup();
    expect((await paste(req, PICTURE, { auth: false })).status).toBe(401);
    const long = JSON.stringify({ text: 'x'.repeat(70 * 1024), clientId: 'c' });
    const res = await req('/api/p/k1/items/q1/messages', { method: 'POST', body: long });
    expect(res.status).toBe(413);
  });

  it('DELETE takes back one that was not sent', async () => {
    const { req, store } = setup();
    const { attachment } = await json(await paste(req, PICTURE));
    const path = `/api/p/k1/attachments/${attachment.id}`;
    expect((await req(path, { method: 'DELETE' })).status).toBe(200);
    expect(store.attachments.has(attachment.id)).toBe(false);
    expect((await req(path, { method: 'DELETE' })).status).toBe(200);
  });
});

describe('summarizing a card', () => {
  /** q1 with six alternating replies, every human one delivered. */
  function longCard() {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      const { message } = t.store.humanReply('q1', { text: `answer ${i}` });
      t.store.setDelivery(new Set([message.id]), 'delivered');
      t.store.agentReply('q1', { text: `reply ${i}` });
    }
    return t;
  }
  const summarize = (t: ReturnType<typeof setup>, body: object, auth = true) =>
    t.req('/api/p/k1/items/q1/summarize', { method: 'POST', body: JSON.stringify(body), auth });
  const deleteEarlier = (t: ReturnType<typeof setup>) =>
    t.req('/api/p/k1/items/q1/summary/delete', {
      method: 'POST',
      body: JSON.stringify({
        summaryId: t.store.get('q1')?.thread.findLast((m) => m.event === 'summary')?.id ?? 'none',
      }),
    });

  it('POST summarize returns 201 with summaryView.unavailable "waiting"', async () => {
    const t = longCard();
    const res = await summarize(t, { mode: 'fold', clientId: 'c1' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { item: { summaryView: { unavailable?: string } } };
    expect(body.item.summaryView.unavailable).toBe('waiting');
  });

  it('a repeated clientId returns 200 duplicate', async () => {
    const t = longCard();
    await summarize(t, { mode: 'fold', clientId: 'c1' });
    const res = await summarize(t, { mode: 'fold', clientId: 'c1' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { duplicate: boolean }).duplicate).toBe(true);
  });

  it('a bad mode is 400', async () => {
    const t = longCard();
    expect((await summarize(t, { mode: 'shred', clientId: 'c1' })).status).toBe(400);
  });

  it('summary/delete removes the folded messages', async () => {
    const t = longCard();
    const { message } = t.store.requestSummary('q1', { mode: 'delete' });
    t.store.setDelivery(new Set([message.id]), 'delivered');
    t.store.agentSummary('q1', { text: 'Summary.' });
    const res = await deleteEarlier(t);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { item: { thread: { event: string }[] } };
    expect(body.item.thread.map((m) => m.event)).toEqual(['post', 'summary']);
  });

  it('summary/delete with an undelivered covered message is 409', async () => {
    const t = longCard();
    t.store.humanReply('q1', { text: 'not seen yet' });
    t.store.requestSummary('q1', { mode: 'delete' });
    t.store.agentSummary('q1', { text: 'Summary.' });
    expect((await deleteEarlier(t)).status).toBe(409);
  });

  it('summary/delete without the summary id the page showed is 400', async () => {
    const t = longCard();
    const res = await t.req('/api/p/k1/items/q1/summary/delete', { method: 'POST', body: '{}' });
    expect(res.status).toBe(400);
  });

  it('the summarize routes need the token', async () => {
    const t = longCard();
    expect((await summarize(t, { mode: 'fold', clientId: 'c1' }, false)).status).toBe(401);
    expect(
      (
        await t.req('/api/p/k1/items/q1/summary/delete', {
          method: 'POST',
          body: '{}',
          auth: false,
        })
      ).status,
    ).toBe(401);
  });
});

describe('hub routes (the sidebar)', () => {
  const summary = (key: string, needs = 0) => ({
    key,
    name: key,
    path: `~/${key}`,
    session: {
      delivery: 'poll' as const,
      listening: false,
      activity: 'unknown' as const,
      ended: true,
    },
    needs,
    working: 0,
    resolved: 1,
    unreadable: false,
    pinned: false,
    sessions: [],
  });

  function hubSetup(maxStreams?: number) {
    const stores = new Map<string, SessionStore>([
      ['k1', new SessionStore({ session: { id: 'k1', name: 'one', delivery: 'poll' } })],
      ['k2', new SessionStore({ session: { id: 'k2', name: 'two', delivery: 'poll' } })],
    ]);
    const listeners = new Set<(e: import('../hub/hub.js').HubEvent) => void>();
    const connected = new Set<string>(['k1']);
    const hub = {
      projects: () => [...stores.keys()].map((k) => summary(k, 1)),
      onHubEvent: (l: (e: import('../hub/hub.js').HubEvent) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      clearResolved: (key: string) => {
        const store = stores.get(key);
        if (!store) throw new DomainError('not_found', 'No such project.');
        return store.clearResolved().length;
      },
      removeProject: (key: string) => {
        if (!stores.has(key)) throw new DomainError('not_found', 'No such project.');
        if (connected.has(key))
          throw new DomainError('invalid_state', 'Close its Claude sessions first.');
        stores.delete(key);
      },
      renamed: new Map<string, string>(),
      accountUsage: undefined as import('../core/types.js').AccountUsage | undefined,
      account() {
        return this.accountUsage;
      },
      renameProject(key: string, name: string) {
        if (!stores.has(key)) throw new DomainError('not_found', 'No such project.');
        if (name.length > 80) throw new DomainError('invalid', 'Too long.');
        this.renamed.set(key, name);
      },
      pinned: new Map<string, boolean>(),
      pinProject(key: string, pinned: boolean) {
        if (!stores.has(key)) throw new DomainError('not_found', 'No such project.');
        this.pinned.set(key, pinned);
      },
      ordered: [] as string[][],
      orderProjects(keys: readonly string[]) {
        for (const k of keys)
          if (!stores.has(k)) throw new DomainError('not_found', 'No such project.');
        this.ordered.push([...keys]);
      },
    };
    const emit = (e: import('../hub/hub.js').HubEvent) => {
      for (const l of listeners) l(e);
    };
    return { stores, hub, emit, connected, maxStreams };
  }

  async function serve(setup: ReturnType<typeof hubSetup>) {
    const token = generateToken();
    const server = await startWebServer({
      projects: (k) => {
        const store = setup.stores.get(k);
        return store && { store, deliverNow: () => {} };
      },
      hub: setup.hub,
      token,
      port: 0,
    });
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`${server.origin}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });
    return { server, token, api };
  }

  /** Read SSE events from a stream, in order; `seen` names every event read so far. */
  function events(res: Response) {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const queue: { name: string; data: unknown }[] = [];
    const seen: string[] = [];
    const pull = async () => {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += decoder.decode(value);
      }
      const end = buffer.indexOf('\n\n');
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const name = /^event: (.*)$/m.exec(chunk)?.[1] ?? 'message';
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      seen.push(name);
      queue.push({ name, data: data === undefined ? null : JSON.parse(data) });
    };
    return {
      seen,
      // biome-ignore lint/suspicious/noExplicitAny: test JSON bodies
      async next(name: string): Promise<any> {
        for (;;) {
          const at = queue.findIndex((e) => e.name === name);
          if (at !== -1) {
            const [event] = queue.splice(0, at + 1).slice(-1);
            return event?.data;
          }
          await pull();
        }
      },
      async untilEnd() {
        for (;;) {
          const { done } = await reader.read();
          if (done) return;
        }
      },
    };
  }

  it('GET /api/projects needs the token and lists the projects', async () => {
    const { server, api, token } = await serve(hubSetup());
    try {
      expect((await fetch(`${server.origin}/api/projects`)).status).toBe(401);
      expect((await fetch(`${server.origin}/api/projects?token=${token}`)).status).toBe(401);
      const res = await api('/api/projects');
      expect(res.status).toBe(200);
      expect((await json(res)).projects.map((p: { key: string }) => p.key)).toEqual(['k1', 'k2']);
    } finally {
      await server.close();
    }
  });

  it('GET /api/events sends the projects first, then on change (coalesced), and notices', async () => {
    const setup = hubSetup();
    const { server, token } = await serve(setup);
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/events?token=${token}`, { signal: ac.signal });
      expect(res.status).toBe(200);
      const stream = events(res);
      expect((await stream.next('projects')).map((p: { key: string }) => p.key)).toEqual([
        'k1',
        'k2',
      ]);
      expect(server.connectedClients()).toBe(1); // a tab on the hub stream holds off idle exit
      const notice = {
        project: 'k2',
        projectName: 'two',
        itemId: 'q',
        title: 'Q?',
        what: 'new' as const,
      };
      setup.emit({ type: 'notice', notice });
      expect(await stream.next('notice')).toEqual(notice);
      for (let i = 0; i < 5; i++) setup.emit({ type: 'projects' });
      await new Promise((r) => setTimeout(r, 250));
      setup.emit({ type: 'notice', notice: { ...notice, itemId: 'marker' } });
      expect((await stream.next('notice')).itemId).toBe('marker');
      // The burst of five changes arrived as one list.
      const sinceNotice = stream.seen.slice(stream.seen.indexOf('notice') + 1, -1);
      expect(sinceNotice.filter((n) => n === 'projects')).toHaveLength(1);
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it('one stream per tab: /api/events?project= carries the list, notices and that project', async () => {
    const setup = hubSetup();
    const { server, token } = await serve(setup);
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/events?project=k1&token=${token}`, {
        signal: ac.signal,
      });
      const stream = events(res);
      expect((await stream.next('projects')).length).toBe(2);
      expect((await stream.next('snapshot')).session.name).toBe('one');
      expect(server.connectedClients('k1')).toBe(1);
      setup.stores.get('k1')?.postItems([{ id: 'q', kind: 'question', title: 'Q?' }]);
      expect((await stream.next('item')).id).toBe('q');
      setup.stores.get('k2')?.postItems([{ id: 'other', kind: 'question', title: 'O?' }]);
      setup.emit({
        type: 'notice',
        notice: { project: 'k2', projectName: 'two', itemId: 'other', title: 'O?', what: 'new' },
      });
      expect((await stream.next('notice')).itemId).toBe('other');
      expect(stream.seen.filter((n) => n === 'item')).toHaveLength(1); // only k1's items
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it('an unknown or removed project on the tab stream says missing, and the list keeps coming', async () => {
    const setup = hubSetup();
    const { server, token, api } = await serve(setup);
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/events?project=zz&token=${token}`, {
        signal: ac.signal,
      });
      expect(res.status).toBe(200);
      const stream = events(res);
      await stream.next('projects');
      await stream.next('missing');
      setup.emit({ type: 'projects' });
      await stream.next('projects');

      const tab = await fetch(`${server.origin}/api/events?project=k2&token=${token}`);
      const k2 = events(tab);
      await k2.next('snapshot');
      expect((await api('/api/projects/k2', { method: 'DELETE' })).status).toBe(200);
      await k2.untilEnd(); // the page reconnects and is told it is missing
      const again = await fetch(`${server.origin}/api/events?project=k2&token=${token}`);
      await events(again).next('missing');
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it('the hub stream sends the plan usage with the project list, and again on changes', async () => {
    const setup = hubSetup();
    const { server, token } = await serve(setup);
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/events?token=${token}`, { signal: ac.signal });
      const stream = events(res);
      expect(await stream.next('usage')).toBeNull();
      setup.hub.accountUsage = { fiveHour: { usedPct: 82, resetsAt: 9e12 }, at: 1 };
      setup.emit({ type: 'projects' });
      expect(await stream.next('usage')).toEqual(setup.hub.accountUsage);
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it('the hub stream is capped like a project stream', async () => {
    const setup = hubSetup();
    const token = generateToken();
    const handle = createApp({
      projects: () => undefined,
      hub: setup.hub,
      token,
      launchCodes: new LaunchCodes(),
      allowedHosts: () => allowedHosts(4000),
      maxStreams: 1,
    });
    const open = () =>
      handle.app.request('/api/events', {
        headers: { host: HOST, authorization: `Bearer ${token}` },
      });
    try {
      expect((await open()).status).toBe(200);
      expect((await open()).status).toBe(429);
      expect(handle.connectedClients()).toBe(1);
    } finally {
      handle.closeStreams();
    }
  });

  it('clear removes resolved cards and resends the project snapshot', async () => {
    const setup = hubSetup();
    const store = setup.stores.get('k1')!;
    store.postItems([
      { id: 'done', kind: 'question', title: 'Done?' },
      { id: 'open', kind: 'question', title: 'Open?' },
    ]);
    store.resolve('done', 'agent', 'propose', {});
    store.resolve('done', 'human', 'accept', {});
    const { server, token, api } = await serve(setup);
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.origin}/api/p/k1/events?token=${token}`, {
        signal: ac.signal,
      });
      const stream = events(res);
      expect((await stream.next('snapshot')).items).toHaveLength(2);
      const cleared = await api('/api/projects/k1/clear', { method: 'POST', body: '{}' });
      expect(cleared.status).toBe(200);
      expect(await json(cleared)).toEqual({ removed: 1 });
      const again = await stream.next('snapshot');
      expect(again.items.map((i: { id: string }) => i.id)).toEqual(['open']);
      expect((await api('/api/projects/zz/clear', { method: 'POST', body: '{}' })).status).toBe(
        404,
      );
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it('PATCH renames a project; a bad body is 400 and an unknown key 404', async () => {
    const setup = hubSetup();
    const { server, api } = await serve(setup);
    try {
      const rename = (key: string, body: unknown) =>
        api(`/api/projects/${key}`, { method: 'PATCH', body: JSON.stringify(body) });
      const ok = await rename('k1', { name: 'Shop API' });
      expect(ok.status).toBe(200);
      expect(await json(ok)).toEqual({ ok: true });
      expect(setup.hub.renamed.get('k1')).toBe('Shop API');
      expect((await rename('k1', { name: 42 })).status).toBe(400);
      expect((await rename('k1', { name: 'x'.repeat(81) })).status).toBe(400);
      expect((await rename('zz', { name: 'x' })).status).toBe(404);
      expect((await rename('0000000000000000', { name: 'x' })).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('PATCH pins a project, also with a name; PUT order reorders a group', async () => {
    const setup = hubSetup();
    const { server, api } = await serve(setup);
    try {
      const patch = (key: string, body: unknown) =>
        api(`/api/projects/${key}`, { method: 'PATCH', body: JSON.stringify(body) });
      expect((await patch('k1', { pinned: true })).status).toBe(200);
      expect(setup.hub.pinned.get('k1')).toBe(true);
      expect(setup.hub.renamed.has('k1')).toBe(false);
      expect((await patch('k1', { pinned: false, name: 'Shop' })).status).toBe(200);
      expect(setup.hub.pinned.get('k1')).toBe(false);
      expect(setup.hub.renamed.get('k1')).toBe('Shop');
      expect((await patch('k1', {})).status).toBe(400);
      expect((await patch('k1', { pinned: 'yes' })).status).toBe(400);
      expect((await patch('zz', { pinned: true })).status).toBe(404);

      const order = (body: unknown) =>
        api('/api/projects/order', { method: 'PUT', body: JSON.stringify(body) });
      expect((await order({ keys: ['k2', 'k1'] })).status).toBe(200);
      expect(setup.hub.ordered).toEqual([['k2', 'k1']]);
      expect((await order({ keys: [] })).status).toBe(400);
      expect((await order({ keys: ['../x'] })).status).toBe(400);
      expect((await order({ keys: ['k1', 'nope'] })).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('DELETE refuses while attached; a removed project closes its streams and is 404', async () => {
    const setup = hubSetup();
    const { server, token, api } = await serve(setup);
    try {
      const refused = await api('/api/projects/k1', { method: 'DELETE' });
      expect(refused.status).toBe(409);
      expect((await json(refused)).message).toBe('Close its Claude sessions first.');

      const res = await fetch(`${server.origin}/api/p/k2/events?token=${token}`);
      const stream = events(res);
      await stream.next('snapshot');
      expect(server.connectedClients('k2')).toBe(1);
      const removed = await api('/api/projects/k2', { method: 'DELETE' });
      expect(removed.status).toBe(200);
      await stream.untilEnd();
      expect(server.connectedClients('k2')).toBe(0);
      expect((await api('/api/p/k2/state')).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('a malformed project key is 404 on the hub routes', async () => {
    const { server, api } = await serve(hubSetup());
    try {
      expect(
        (await api('/api/projects/bad.key/clear', { method: 'POST', body: '{}' })).status,
      ).toBe(404);
      expect((await api('/api/projects/bad.key', { method: 'DELETE' })).status).toBe(404);
    } finally {
      await server.close();
    }
  });
});

describe('prompt bar route', () => {
  it('POST /prompt sends to the project; idempotent on clientId; 404 without a prompt hook', async () => {
    const calls: [string, string | undefined, string][] = [];
    const store = new SessionStore({ session: { id: 's', name: 'demo', delivery: 'poll' } });
    const { req } = setup({
      projects: (k) =>
        k === KEY
          ? {
              store,
              deliverNow: () => {},
              prompt: (input, session, clientId) => {
                calls.push([input.text ?? '', session, clientId]);
                return store.postPrompt(session ?? 'sess-1', { ...input, clientId });
              },
            }
          : undefined,
    });
    const send = (body: object) =>
      req('/api/p/k1/prompt', {
        method: 'POST',
        headers: { origin: `http://${HOST}` },
        body: JSON.stringify(body),
      });
    const first = await send({ text: '  Add CSV export ', clientId: 'c1' });
    expect(first.status).toBe(201);
    expect((await json(first)).item).toMatchObject({ kind: 'prompt', status: 'awaiting_agent' });
    expect(calls[0]).toEqual(['Add CSV export', undefined, 'c1']);
    expect((await send({ text: 'Add CSV export', clientId: 'c1' })).status).toBe(200);
    expect((await send({ text: '   ', clientId: 'c2' })).status).toBe(400);
    expect((await send({ text: 'x', session: 'bad id!', clientId: 'c3' })).status).toBe(400);

    const plain = setup();
    const res = await plain.req('/api/p/k1/prompt', {
      method: 'POST',
      headers: { origin: `http://${HOST}` },
      body: JSON.stringify({ text: 'x', clientId: 'c1' }),
    });
    expect(res.status).toBe(404);
  });

  it('maps "no session" to 409', async () => {
    const { req } = setup({
      projects: () => ({
        store: new SessionStore({ session: { id: 's', name: 'd', delivery: 'poll' } }),
        deliverNow: () => {},
        prompt: () => {
          throw new DomainError('invalid_state', 'No Claude session is open in this folder.');
        },
      }),
    });
    const res = await req('/api/p/k1/prompt', {
      method: 'POST',
      headers: { origin: `http://${HOST}` },
      body: JSON.stringify({ text: 'x', clientId: 'c1' }),
    });
    expect(res.status).toBe(409);
  });
});
