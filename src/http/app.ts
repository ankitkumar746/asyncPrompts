/**
 * HTTP API + SSE for the web UI. Pure request handling — no listening socket
 * here (see ./server.ts), which keeps it testable with `app.request()`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import { getMimeType } from 'hono/utils/mime';
import { z } from 'zod';
import { ATTACHMENT_LIMITS } from '../core/attachments.js';
import { DomainError } from '../core/errors.js';
import {
  humanReplyRequestSchema,
  laterSchema,
  PROJECT_KEY,
  pictureNameSchema,
  pinSchema,
  prioritySetSchema,
  promptRequestSchema,
  renameSchema,
  resolutionRequestSchema,
  summarizeRequestSchema,
} from '../core/schema.js';
import { hubFeed, projectFeed, type Write } from './feed.js';
import {
  fetchMetadataGuard,
  hostGuard,
  type LaunchCodes,
  originGuard,
  rateLimit,
  securityHeaders,
  tokenGuard,
} from './security.js';
import { type HubView, type ProjectView, replyView, snapshot, viewOf } from './views.js';

export { type HubView, type ItemView, type ProjectView, toView } from './views.js';

export interface AppOptions {
  /** The project served under `/api/p/:key`, if any. */
  projects: (key: string) => ProjectView | undefined;
  /** The project list and its routes (`/api/projects`, `/api/events`); absent: 404. */
  hub?: HubView | undefined;
  token: string;
  /** Resolved lazily: the port is only known after listen(). */
  allowedHosts: () => ReadonlySet<string>;
  /** Directory with the built SPA (index.html + assets). */
  webRoot?: string | undefined;
  /** Exchanges single-use launch codes for the session token. */
  launchCodes: LaunchCodes;
  heartbeatMs?: number;
  /** Open SSE streams allowed per project. */
  maxStreams?: number;
  /** Max unflushed SSE writes before a slow client is dropped. */
  maxBacklog?: number;
  rateLimit?: { capacity: number; refillPerSecond: number };
}

type AppEnv = { Variables: { project: ProjectView } };

export interface AppHandle {
  app: Hono<AppEnv>;
  /** Browser tabs subscribed to events, of project `key` or of all projects. */
  connectedClients: (key?: string) => number;
  /** Close every open SSE stream (shutdown), or only project `key`'s. */
  closeStreams: (key?: string) => void;
}

/** The hub stream's key in `streams` (never a project key: those match PROJECT_KEY). */
const HUB_STREAM = '*';

/** Where the page posts a pasted picture. */
const PICTURES_PATH = /^\/api\/p\/[^/]+\/attachments$/;

/** Over the image limit, so one a little too large is told so in words. */
const PICTURE_BODY_BYTES = ATTACHMENT_LIMITS.fileBytes + 1024 * 1024;

const DOMAIN_STATUS = { not_found: 404, conflict: 409, invalid: 400, invalid_state: 409 } as const;

/**
 * The page as it was when this server started, keyed by URL path. A rebuild
 * replaces the files (new hashed asset names), but a hub that started before
 * it must keep serving the page that speaks its API: so it is read once.
 * Source maps are left on disk. Undefined when the page isn't built.
 */
function readPage(root: string): Map<string, Buffer> | undefined {
  if (!existsSync(join(root, 'index.html'))) return undefined;
  const page = new Map<string, Buffer>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const file = join(entry.parentPath, entry.name);
    page.set(`/${relative(root, file).split(sep).join('/')}`, readFileSync(file));
  }
  return page;
}

export function createApp(options: AppOptions): AppHandle {
  const { token } = options;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const maxStreams = options.maxStreams ?? 8;
  const maxBacklog = options.maxBacklog ?? 64;
  const streams = new Map<() => void, string>();
  const closeStreams = (key?: string) => {
    for (const [close, k] of [...streams]) if (key === undefined || k === key) close();
  };
  const app = new Hono<AppEnv>();

  app.use('*', securityHeaders, hostGuard(options.allowedHosts), originGuard(options.allowedHosts));
  const smallBody = bodyLimit({ maxSize: 64 * 1024 });
  app.use('/api/*', fetchMetadataGuard, (c, next) =>
    // A picture is larger: its own limit is on its route, after the token.
    c.req.method === 'POST' && PICTURES_PATH.test(c.req.path) ? next() : smallBody(c, next),
  );

  // Launch-code exchange: the only unauthenticated API route. Deliberately
  // not rate-limited: 128-bit single-use codes can't be brute-forced, and a
  // shared bucket would let any local process lock the real browser out.
  app.post('/api/session', async (c) => {
    // Browsers always send Fetch Metadata; fail closed if it is missing.
    if (c.req.header('sec-fetch-site') !== 'same-origin') {
      return c.json({ error: 'forbidden', message: 'Open this page from Claude.' }, 403);
    }
    const { code } = z.object({ code: z.string().min(1).max(100) }).parse(await readJson(c));
    const key = options.launchCodes.redeem(code);
    if (key === undefined) {
      return c.json(
        {
          error: 'invalid_code',
          message:
            'This link has expired or was already used. Ask Claude for a new asyncPrompts link.',
        },
        401,
      );
    }
    return c.json({ token, project: key });
  });

  // Write budget applies only after authentication, so unauthenticated noise
  // from other local processes can't lock the human out.
  app.use(
    '/api/*',
    tokenGuard(token),
    rateLimit(options.rateLimit ?? { capacity: 60, refillPerSecond: 1 }),
  );

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof DomainError) {
      return c.json({ error: error.code, message: error.message }, DOMAIN_STATUS[error.code]);
    }
    if (error instanceof z.ZodError) {
      return c.json({ error: 'invalid', message: z.prettifyError(error) }, 400);
    }
    console.error('[asyncPrompts] http error:', error);
    return c.json({ error: 'internal', message: 'Internal error' }, 500);
  });

  const streamsOf = (key: string) => [...streams.values()].filter((k) => k === key).length;

  /**
   * One SSE stream: writes are dropped once closed, and a client that stops
   * reading is cut off rather than buffered without bound. `setup` subscribes
   * and returns its cleanup; `close` ends the stream.
   */
  const openStream = (c: Context, key: string, setup: (write: Write) => () => void) =>
    streamSSE(c, async (stream) => {
      let closed = false;
      let backlog = 0;
      let cleanup: () => void = () => {};
      let release: () => void = () => {};
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        cleanup();
        streams.delete(close);
        release();
      };
      const write = (event: string, data: unknown) => {
        if (closed) return;
        if (++backlog > maxBacklog) {
          close();
          void stream.abort();
          return;
        }
        stream.writeSSE({ event, data: JSON.stringify(data) }).then(() => {
          backlog--;
        }, close);
      };
      const heartbeat = setInterval(() => write('ping', Date.now()), heartbeatMs);
      streams.set(close, key);
      stream.onAbort(close);
      cleanup = setup(write);
      await done;
    });

  // The project list: the page's sidebar, across every project.
  const hubView = (c: Context): HubView => {
    if (!options.hub) throw new HTTPException(404, { res: c.json({ error: 'not_found' }, 404) });
    return options.hub;
  };
  const projectKeyOf = (c: Context): string => {
    const key = c.req.param('key') ?? '';
    if (!PROJECT_KEY.test(key)) {
      throw new HTTPException(404, { res: c.json({ error: 'not_found' }, 404) });
    }
    return key;
  };

  app.get('/api/projects', (c) => c.json({ projects: hubView(c).projects() }));

  app.post('/api/projects/:key/clear', (c) =>
    c.json({ removed: hubView(c).clearResolved(projectKeyOf(c)) }),
  );

  app.patch('/api/projects/:key', async (c) => {
    const key = projectKeyOf(c);
    const body = z
      .object({ name: z.string().max(200).optional(), pinned: z.boolean().optional() })
      .refine((b) => b.name !== undefined || b.pinned !== undefined, {
        message: 'Nothing to change.',
      })
      .parse(await readJson(c));
    const hub = hubView(c);
    if (body.name !== undefined) hub.renameProject(key, body.name);
    if (body.pinned !== undefined) hub.pinProject(key, body.pinned);
    return c.json({ ok: true });
  });

  /** The human's new order for one group of the project list (pinned, or the others). */
  app.put('/api/projects/order', async (c) => {
    const { keys } = z
      .object({ keys: z.array(z.string().regex(PROJECT_KEY)).min(1).max(500) })
      .parse(await readJson(c));
    hubView(c).orderProjects(keys);
    return c.json({ ok: true });
  });

  app.delete('/api/projects/:key', (c) => {
    const key = projectKeyOf(c);
    hubView(c).removeProject(key);
    closeStreams(key); // its open tabs see it gone (404), not a frozen page
    return c.json({ ok: true });
  });

  /**
   * The page's one stream (a browser allows only ~6 connections per host, so
   * one per tab): the project list and notices from every project, plus, with
   * `?project=<key>`, that project's snapshot, cards and session. An unknown
   * (or removed) project gets `missing`; the list keeps coming.
   */
  app.get('/api/events', (c) => {
    const hub = hubView(c);
    if (c.req.method !== 'GET') return c.body(null, 405);
    const key = c.req.query('project');
    const project = key && PROJECT_KEY.test(key) ? options.projects(key) : undefined;
    // Counted under its project, so a tab on it counts as that project's page.
    const streamKey = project && key ? key : HUB_STREAM;
    if (streamsOf(streamKey) >= maxStreams) return c.json({ error: 'too_many_streams' }, 429);
    return openStream(c, streamKey, (write) => {
      const stopHub = hubFeed(hub, write);
      const stopFeed = project ? projectFeed(project, write) : () => {};
      if (key !== undefined && !project) write('missing', { project: key });
      return () => {
        stopHub();
        stopFeed();
      };
    });
  });

  // Everything project-specific lives under /api/p/:key.
  app.use('/api/p/:key/*', async (c, next) => {
    const key = c.req.param('key') ?? '';
    const project = PROJECT_KEY.test(key) ? options.projects(key) : undefined;
    if (!project) return c.json({ error: 'not_found' }, 404);
    c.set('project', project);
    await next();
  });

  app.get('/api/p/:key/state', (c) => c.json(snapshot(c.get('project'))));

  // A picture the human pasted: the bytes themselves. Its answer names it by the id.
  app.post('/api/p/:key/attachments', bodyLimit({ maxSize: PICTURE_BODY_BYTES }), async (c) => {
    const name = pictureNameSchema.parse(c.req.query('name'));
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    return c.json({ attachment: c.get('project').store.addPicture(name, bytes) }, 201);
  });

  // The human took it back before sending it.
  app.delete('/api/p/:key/attachments/:id', (c) => {
    c.get('project').store.removePicture(c.req.param('id'));
    return c.json({ ok: true });
  });

  // Images on the cards and pictures the human pasted. Authenticated like every /api route (the page
  // fetches them and shows blob: URLs); served only as the sniffed image type.
  app.get('/api/p/:key/attachments/:id', async (c) => {
    const file = c.get('project').store.attachments.get(c.req.param('id'));
    if (!file) return c.json({ error: 'not_found', message: 'No such attachment.' }, 404);
    const bytes = await file.read();
    return c.body(bytes.slice().buffer as ArrayBuffer, 200, {
      'content-type': file.ref.mime,
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
    });
  });

  app.post('/api/p/:key/items/:id/messages', async (c) => {
    // Over HTTP a clientId is mandatory, so browser retries can never double-post.
    const input = humanReplyRequestSchema.parse(await readJson(c));
    const project = c.get('project');
    const result = project.store.humanReply(c.req.param('id'), input);
    return c.json(replyView(project, result), result.duplicate ? 200 : 201);
  });

  // A message from the prompt bar: a new request to a Claude session, on its "prompt" card.
  app.post('/api/p/:key/prompt', async (c) => {
    const { session, clientId, ...input } = promptRequestSchema.parse(await readJson(c));
    const project = c.get('project');
    if (!project.prompt) throw new HTTPException(404, { res: c.json({ error: 'not_found' }, 404) });
    const result = project.prompt(input, session, clientId);
    return c.json(replyView(project, result), result.duplicate ? 200 : 201);
  });

  // The human asks Claude to summarize a card; delivered like an answer.
  app.post('/api/p/:key/items/:id/summarize', async (c) => {
    const input = summarizeRequestSchema.parse(await readJson(c));
    const project = c.get('project');
    const result = project.store.requestSummary(c.req.param('id'), input);
    return c.json(replyView(project, result), result.duplicate ? 200 : 201);
  });

  // The human deletes what a `delete` summary covers, for good.
  app.post('/api/p/:key/items/:id/summary/delete', async (c) => {
    // The summary the page showed: a newer one may cover messages it never saw.
    const { summaryId } = z
      .object({ summaryId: z.string().min(1).max(32) })
      .parse(await readJson(c));
    const project = c.get('project');
    const item = project.store.deleteSummarized(c.req.param('id'), summaryId);
    return c.json({ item: viewOf(project, item) });
  });

  app.put('/api/p/:key/items/:id/title', async (c) => {
    const { title } = renameSchema.parse(await readJson(c));
    const item = c.get('project').store.renameItem(c.req.param('id'), title ?? undefined);
    return c.json({ item: viewOf(c.get('project'), item) });
  });

  app.put('/api/p/:key/items/:id/priority', async (c) => {
    const { level } = prioritySetSchema.parse(await readJson(c));
    const item = c.get('project').store.setHumanPriority(c.req.param('id'), level ?? undefined);
    return c.json({ item: viewOf(c.get('project'), item) });
  });

  app.put('/api/p/:key/items/:id/pin', async (c) => {
    const { pinned } = pinSchema.parse(await readJson(c));
    const item = c.get('project').store.setPinned(c.req.param('id'), pinned);
    return c.json({ item: viewOf(c.get('project'), item) });
  });

  app.put('/api/p/:key/items/:id/later', async (c) => {
    const { later } = laterSchema.parse(await readJson(c));
    const item = c.get('project').store.setLater(c.req.param('id'), later);
    return c.json({ item: viewOf(c.get('project'), item) });
  });

  // The human's "Send to open window", for a card whose session is gone.
  app.post('/api/p/:key/items/:id/hand-over', (c) => {
    const project = c.get('project');
    if (!project.handOver) throw new DomainError('not_found', 'It has no other sessions.');
    return c.json({ item: viewOf(project, project.handOver(c.req.param('id'))) });
  });

  // The human's override when Claude looks stuck busy (e.g. after Esc, when
  // no Stop hook fires): push held answers now.
  app.post('/api/p/:key/deliver-now', (c) => {
    c.get('project').deliverNow();
    return c.json({ ok: true });
  });

  app.post('/api/p/:key/items/:id/resolution', async (c) => {
    const { action, summary, clientId } = resolutionRequestSchema.parse(await readJson(c));
    const item = c
      .get('project')
      .store.resolve(c.req.param('id'), 'human', action, { summary, clientId });
    return c.json({ item: viewOf(c.get('project'), item) });
  });

  app.get('/api/p/:key/events', (c) => {
    const project = c.get('project');
    // Hono routes HEAD to GET handlers but discards the body, so onAbort
    // would never fire: a HEAD here would leak a subscriber forever.
    if (c.req.method !== 'GET') return c.body(null, 405);
    // Per project, so tabs on one project can't lock another out.
    const key = c.req.param('key') ?? '';
    if (streamsOf(key) >= maxStreams) return c.json({ error: 'too_many_streams' }, 429);
    return openStream(c, key, (write) => projectFeed(project, write));
  });

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  const webRoot = options.webRoot;
  const page = webRoot ? readPage(webRoot) : undefined;
  if (webRoot && page) {
    const send = (c: Context, path: string) => {
      const body = page.get(path);
      if (!body) return undefined;
      return c.body(new Uint8Array(body), 200, {
        'content-type': getMimeType(path) ?? 'application/octet-stream',
      });
    };
    // Source maps aren't held in memory (most of the build's size): from disk.
    app.use('/assets/*.map', serveStatic({ root: webRoot }));
    // A missing hashed asset is a 404, not the SPA shell (which would be
    // mis-parsed as JS/CSS).
    app.get('/assets/*', (c) => send(c, c.req.path) ?? c.text('Not found', 404));
    app.all('/assets/*', (c) => c.text('Not found', 404));
    app.get('/favicon.svg', (c) => send(c, '/favicon.svg') ?? c.notFound());
    // SPA: every other GET gets index.html.
    app.get('*', (c) => send(c, '/index.html') ?? c.notFound());
  } else {
    app.get('/', (c) =>
      c.text(
        'asyncPrompts web UI is not built. Run `npm run build` in the asyncPrompts repo.',
        503,
      ),
    );
  }

  return {
    app,
    connectedClients: (key) => (key === undefined ? streams.size : streamsOf(key)),
    closeStreams,
  };
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new DomainError('invalid', 'Request body must be JSON.');
  }
}
