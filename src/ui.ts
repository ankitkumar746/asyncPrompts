/**
 * How a session shows the human the page, over the hub's one web server. By
 * default it never opens a browser: it hands back a single-use link for the
 * human to open in the browser of their choice. With ASYNC_PROMPTS_OPEN=1 it
 * opens the default browser when no tab is connected.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import open from 'open';
import type { WebServer } from './http/server.js';
import { log } from './log.js';
import type { OpenResult, UiController } from './mcp/tools.js';

/**
 * Open `url` without putting it in any process's argv (visible to other local
 * users via `ps`): write a 0600 redirect page in a private 0700 temp dir and
 * open that file instead (the approach Jupyter uses).
 */
export async function openViaRedirectFile(
  url: string,
  launch: (target: string) => Promise<unknown> = (t) => open(t),
): Promise<string> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/#code=[\w-]+&p=[\w-]+$/.test(url)) {
    throw new Error('refusing to open an unexpected URL');
  }
  const dir = await mkdtemp(join(tmpdir(), 'async-prompts-'));
  const file = join(dir, 'open.html');
  await writeFile(
    file,
    `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url}"><title>asyncPrompts</title><p>Opening asyncPrompts…</p>`,
    { mode: 0o600 },
  );
  await launch(file);
  // The browser reads the file at once; clean up shortly after.
  setTimeout(() => void rm(dir, { recursive: true, force: true }), 90_000).unref();
  return file;
}

/** A freshly opened tab needs a moment to connect its SSE stream. */
const REOPEN_GRACE_MS = 15_000;

export interface LinkUiOptions {
  /** The running web server (started on first call). */
  server: () => Promise<WebServer>;
  /** Key of the project this session's links open. */
  projectKey: string;
  /** Open the default browser automatically (ASYNC_PROMPTS_OPEN=1; off by default). */
  allowOpen: boolean;
  openUrl?: ((url: string) => Promise<unknown>) | undefined;
  now?: (() => number) | undefined;
}

/**
 * One session's view of a web server: opens the page or hands back a link.
 * The hub gives each session its own, over the one shared server.
 */
export class LinkUi implements UiController {
  #lastOpenedAt = -Infinity;
  readonly #options: LinkUiOptions;

  constructor(options: LinkUiOptions) {
    this.#options = options;
  }

  async ready(): Promise<void> {
    await this.#options.server();
  }

  async ensureOpen({
    openBrowser,
    force = false,
  }: {
    openBrowser: boolean;
    force?: boolean;
  }): Promise<OpenResult> {
    const key = this.#options.projectKey;
    const server = await this.#options.server();
    const url = server.origin;
    // One page lists every project: any open tab shows this one too.
    const connected = server.connectedClients() > 0;
    const now = (this.#options.now ?? Date.now)();
    const recentlyOpened = now - this.#lastOpenedAt <= REOPEN_GRACE_MS;

    if (!force && connected) return { url, state: 'connected' };
    if (!force && recentlyOpened) return { url, state: 'opening' };
    if (!openBrowser || !this.#options.allowOpen) {
      return { url, state: 'manual', link: server.shareUrl(key) };
    }
    const openUrl = this.#options.openUrl ?? ((u: string) => openViaRedirectFile(u));
    try {
      await openUrl(server.launchUrl(key));
      this.#lastOpenedAt = now;
      return { url, state: 'opened' };
    } catch (error) {
      log.warn('could not open the browser:', error);
      return { url, state: 'manual', link: server.shareUrl(key) };
    }
  }
}
