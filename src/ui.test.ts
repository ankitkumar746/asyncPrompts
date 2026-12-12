import { readFile, stat } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStore } from './core/store.js';
import { startWebServer, type WebServer } from './http/server.js';
import { log } from './log.js';
import { LinkUi, openViaRedirectFile } from './ui.js';

describe('LinkUi', () => {
  const servers: WebServer[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  async function serve(port = 0): Promise<WebServer> {
    const store = new SessionStore({ session: { id: 's', name: 't', delivery: 'poll' } });
    const server = await startWebServer({
      projects: (k) => (k === 'k1' ? { store, deliverNow: () => {} } : undefined),
      token: 'tok',
      port,
    });
    servers.push(server);
    return server;
  }

  async function make(allowOpen = true, openUrl?: (url: string) => Promise<unknown>) {
    let t = 0;
    const server = await serve();
    const ui = new LinkUi({
      server: async () => server,
      projectKey: 'k1',
      allowOpen,
      openUrl: openUrl ?? (async () => {}),
      now: () => t,
    });
    return { ui, advance: (ms: number) => (t += ms) };
  }

  it('opens once, then reports opening within the grace period', async () => {
    const opened: string[] = [];
    const { ui, advance } = await make(true, async (url) => opened.push(url));
    const first = await ui.ensureOpen({ openBrowser: true });
    expect(first.state).toBe('opened');
    expect(first.url).not.toContain('code');
    expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#code=[\w-]+&p=k1$/);
    expect(opened[0]).not.toContain('tok');
    expect((await ui.ensureOpen({ openBrowser: true })).state).toBe('opening');
    advance(20_000);
    expect((await ui.ensureOpen({ openBrowser: true })).state).toBe('opened');
    expect((await ui.ensureOpen({ openBrowser: true, force: true })).state).toBe('opened');
  });

  it('a tab open on another project counts: the page lists every project', async () => {
    const store = new SessionStore({ session: { id: 's', name: 't', delivery: 'poll' } });
    const server = await startWebServer({
      projects: (k) => (k === 'k1' || k === 'k2' ? { store, deliverNow: () => {} } : undefined),
      hub: {
        projects: () => [],
        onHubEvent: () => () => {},
        clearResolved: () => 0,
        removeProject: () => {},
        renameProject: () => {},
        pinProject: () => {},
        orderProjects: () => {},
      },
      token: 'tok',
      port: 0,
    });
    servers.push(server);
    const ac = new AbortController();
    const res = await fetch(`${server.origin}/api/events?project=k2&token=tok`, {
      signal: ac.signal,
    });
    await res.body?.getReader().read();
    const ui = new LinkUi({ server: async () => server, projectKey: 'k1', allowOpen: true });
    try {
      expect((await ui.ensureOpen({ openBrowser: true })).state).toBe('connected');
    } finally {
      ac.abort();
    }
  });

  it('hands back a single-use link when it may not or cannot open a browser', async () => {
    const a = await make();
    const manual = await a.ui.ensureOpen({ openBrowser: false });
    expect(manual.state).toBe('manual');
    expect(manual.link).toMatch(/#code=[\w-]+&p=k1$/);
    // the same link until it is used, so repeated messages don't multiply links
    expect((await a.ui.ensureOpen({ openBrowser: false })).link).toBe(manual.link);
    const opened: string[] = [];
    const b = await make(false, async (url) => opened.push(url));
    expect((await b.ui.ensureOpen({ openBrowser: true, force: true })).state).toBe('manual');
    expect(opened).toEqual([]);
  });

  it('falls back to a link when opening the browser fails', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { ui } = await make(true, async () => {
      throw new Error('no browser');
    });
    const r = await ui.ensureOpen({ openBrowser: true });
    expect(r.state).toBe('manual');
    expect(r.link).toMatch(/#code=/);
  });

  it('ready() fails when the web server cannot start', async () => {
    const ui = new LinkUi({
      server: () => Promise.reject(new Error('cannot listen')),
      projectKey: 'k1',
      allowOpen: false,
    });
    await expect(ui.ready()).rejects.toThrow('cannot listen');
  });

  it('the web server falls back to another port when the preferred one is taken', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const blocker = await serve();
    const server = await serve(blocker.port);
    expect(server.port).not.toBe(blocker.port);
    expect(server.fellBack).toBe(true);
  });

  it('opens via a private 0600 redirect file, never putting the URL in argv', async () => {
    const launched: string[] = [];
    const url = 'http://127.0.0.1:4545/#code=abc_DEF-123&p=0a1b2c';
    const file = await openViaRedirectFile(url, async (t) => launched.push(t));
    expect(launched).toEqual([file]);
    expect(launched[0]).not.toContain('code=');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, 'utf8')).toContain(`content="0;url=${url}"`);
  });

  it('refuses to write a redirect to an unexpected URL', async () => {
    await expect(
      openViaRedirectFile('https://evil.example/"><script>', async () => {}),
    ).rejects.toThrow();
  });
});
