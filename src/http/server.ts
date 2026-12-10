/**
 * Binds the HTTP app to 127.0.0.1. Loopback only: the UI is a path into the
 * agent's context and must never be reachable from the network.
 */
import type { AddressInfo } from 'node:net';
import { type ServerType, serve } from '@hono/node-server';
import { log } from '../log.js';
import { createApp, type HubView, type ProjectView } from './app.js';
import { allowedHosts, LaunchCodes } from './security.js';

export interface WebServerOptions {
  projects: (key: string) => ProjectView | undefined;
  hub?: HubView | undefined;
  token: string;
  /** Preferred port; if it is taken, a random free one is used. */
  port: number;
  webRoot?: string | undefined;
}

export interface WebServer {
  port: number;
  /** True when the preferred port was taken and a random one is used instead. */
  fellBack: boolean;
  /** Base URL without the token. */
  origin: string;
  /** A fresh single-use URL to open project `key` in the browser (`/#code=…&p=…`). */
  launchUrl: (key: string) => string;
  /** The current unused single-use URL (reused until it is used or expires). */
  shareUrl: (key: string) => string;
  /** Drop project `key`'s unused launch codes (its last session detached). */
  revokeCodes: (key: string) => void;
  connectedClients: (key?: string) => number;
  close: () => Promise<void>;
}

export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  let hosts: ReadonlySet<string> = new Set();
  const launchCodes = new LaunchCodes();
  const handle = createApp({
    launchCodes,
    projects: options.projects,
    hub: options.hub,
    token: options.token,
    allowedHosts: () => hosts,
    webRoot: options.webRoot,
  });

  const listen = (port: number): Promise<ServerType> =>
    new Promise((resolve, reject) => {
      const s = serve({ fetch: handle.app.fetch, port, hostname: '127.0.0.1' }, () => resolve(s));
      s.once('error', reject);
    });
  let fellBack = false;
  const server = await listen(options.port).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || options.port === 0) throw error;
    log.warn(`port ${options.port} is in use; using a random port`);
    fellBack = true;
    return listen(0);
  });

  // Bound the damage a local process can do by opening connections.
  if ('maxConnections' in server) server.maxConnections = 64;
  if ('headersTimeout' in server) server.headersTimeout = 10_000;

  const { port } = server.address() as AddressInfo;
  hosts = allowedHosts(port);
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    fellBack,
    origin,
    launchUrl: (key) => `${origin}/#code=${launchCodes.issue(key)}&p=${encodeURIComponent(key)}`,
    shareUrl: (key) => `${origin}/#code=${launchCodes.current(key)}&p=${encodeURIComponent(key)}`,
    revokeCodes: (key) => launchCodes.revoke(key),
    connectedClients: handle.connectedClients,
    close: () =>
      new Promise<void>((resolve) => {
        handle.closeStreams();
        server.close(() => resolve());
        // SSE keeps sockets alive; don't let shutdown hang on them.
        if ('closeAllConnections' in server) server.closeAllConnections();
      }),
  };
}
