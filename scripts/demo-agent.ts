/**
 * A scripted stand-in for Claude, attached as one session to a real hub
 * running in-process (with a temp data dir). Used by `npm run demo`, the
 * Playwright e2e suite, and README media capture. It reacts to the answers
 * the hub pushes to it the way the instructions ask a real agent to: reply
 * in the card, then propose resolution when settled.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import type { NewItemInput } from '../src/core/schema.js';
import type { Item, Message, UsageReport } from '../src/core/types.js';
import { type Hello, Hub } from '../src/hub/hub.js';
import { PROTOCOL_VERSION } from '../src/hub/protocol.js';
import type { SessionTransport } from '../src/hub/session.js';
import type { ToolName } from '../src/mcp/tools.js';
import { openViaRedirectFile } from '../src/ui.js';

export const DEMO_ITEMS: NewItemInput[] = [
  {
    id: 'guest-cart',
    kind: 'question',
    title: 'When a guest logs in, what should happen to the guest cart they built?',
    background:
      'A visitor can fill a cart before logging in, and may already have a saved cart on their account. The code has two half-written ways of combining the two, and the tests expect different results.',
    recommendation: 'Merge them: keep every item, and the larger quantity when both have it.',
    impact: 'I delete the other code path and its tests.',
    otherFacts: [
      'Saved carts: about 4% of accounts have one.',
      'Ruled out: asking the shopper each time; there is no UI for it.',
      'Not checked: what the mobile app does today.',
    ],
  },
  {
    id: 'payment-provider',
    kind: 'single_choice',
    title: 'Which payment provider should checkout use first?',
    background:
      'Checkout cannot take payments yet, and I can build one provider now. Each provider reports payments in its own format, so adding a second later costs about the same work again.',
    options: [
      {
        id: 'stripe',
        label: 'Stripe',
        description:
          'Cards worldwide. Fastest to build: the code that checks incoming payment notices already exists.',
      },
      {
        id: 'adyen',
        label: 'Adyen',
        description:
          'Cards worldwide. The README says you already have an EU card-processing contract with Adyen. Nothing is built yet.',
      },
      {
        id: 'mollie',
        label: 'Mollie',
        description:
          'Strongest for Dutch and Belgian bank payments (iDEAL, Bancontact). Nothing is built yet.',
      },
    ],
    allowOther: true,
    impact: 'I start the build when you pick. Switching later means redoing the payment notices.',
    otherFacts: [
      'Not checked: fees. I have no pricing for any of the three.',
      'Ruled out: PayPal, because the README lists it as "later".',
    ],
  },
  {
    id: 'rate-limits',
    kind: 'multi_choice',
    title: 'Which of these 4 endpoints should get a request limit before launch?',
    background:
      'No endpoint limits requests today, so one client can flood login or checkout. I have built one limiter and can switch it on per endpoint. Anything you leave unticked stays unlimited.',
    options: [
      {
        id: 'login',
        label: 'POST /auth/login, 5 per minute per IP',
        description: 'Slows password guessing. People behind one office IP share the 5.',
      },
      {
        id: 'checkout',
        label: 'POST /checkout, 20 per minute per account',
        description: 'Stops scripted checkouts. A normal shopper never reaches 20.',
      },
      {
        id: 'search',
        label: 'GET /search, 60 per minute per IP',
        description: 'Protects the slowest query. A heavy but honest user can be slowed down.',
      },
      {
        id: 'webhooks',
        label: 'POST /webhooks/*, 100 per minute',
        description:
          'The payment provider already signs these, so a limit adds little and could drop real payment notices in a spike.',
      },
    ],
    recommendation: 'Login and checkout. Leave webhooks unlimited.',
    otherFacts: [
      'The limiter counts requests in Redis. If Redis is down, requests are let through.',
      'Not checked: real traffic peaks. The numbers are my defaults.',
    ],
  },
  {
    id: 'keyset-pagination',
    kind: 'suggestion',
    title: 'Switch `/orders` from offset to keyset pagination',
    background:
      'Deep pages of the order list are slow: page 400 of `/orders` takes 1.9 s, because the database reads and throws away every row before it. Keyset pagination jumps straight to the right row using the last one the client saw.',
    impact:
      'Clients send a `cursor` instead of a page number, so the web app and the mobile app both need a small update. Easy to undo.',
    body: '```sql\nSELECT id, total_cents, created_at\nFROM orders\nWHERE (created_at, id) < ($1, $2)\nORDER BY created_at DESC, id DESC\nLIMIT 50;\n```\n\nClients send `cursor` instead of `page`:\n\n```mermaid\nsequenceDiagram\n  Client->>API: GET /orders?cursor=c1\n  API->>Postgres: keyset query (index scan)\n  Postgres-->>API: 50 rows\n  API-->>Client: rows + next cursor\n```',
    otherFacts: [
      'Lost: jumping straight to "page 37". Nobody uses it in the last 30 days of logs.',
    ],
  },
  {
    id: 'bench-orders',
    kind: 'result',
    title:
      '`/orders` is about 8 times faster for slow requests with the new index (p95 310 ms → 39 ms)',
    background:
      'Listing orders was slow on deep pages. I added an index on (created_at, id) and load-tested before and after: 200 simultaneous clients, three 60-second runs.',
    body: '| Measure | Before | After |\n|---|---:|---:|\n| p50 | 48 ms | 11 ms |\n| p95 | 310 ms | 39 ms |\n| p99 | 1,240 ms | 96 ms |\n| Throughput | 410 req/s | 1,870 req/s |',
    otherFacts: [
      'Not checked: insert speed on `orders`. An extra index makes writes slightly slower.',
    ],
  },
  {
    id: 'drop-coupons',
    kind: 'question',
    title: 'Can I drop the legacy `coupons_v1` table?',
    background:
      '`coupons_v1` is the coupon table from before the 2023 promotions rewrite. No code in `src/` reads or writes it, but its link to `orders` blocks the promotions migration.',
    recommendation: 'Yes. I will keep a dump in `backups/` first.',
    impact: 'Cannot be undone except from that dump.',
    otherFacts: [
      'Query log: one SELECT per night from host 10.0.4.7, which I could not identify.',
      'Not checked: reports or scripts outside this repo.',
    ],
  },
];

const CLARIFY = /understand|explain|what do you mean|more detail|why\b|\?$/i;

function agentResponse(
  item: Item,
  m: Message,
): { text?: string; propose?: string | undefined; accept?: boolean } {
  switch (m.event) {
    case 'resolve_propose':
      return { accept: true };
    case 'resolve_decline':
      return { text: 'Understood: what is still open for you on this one?' };
    case 'resolve_accept':
    case 'reopen':
      return m.event === 'reopen' ? { text: 'Reopened. What changed?' } : {};
    default:
      break;
  }
  // A message from the prompt bar: a new request, answered on its card.
  if (item.kind === 'prompt') {
    return { text: `On it: "${(m.text ?? '').slice(0, 80)}". I will report back here.` };
  }
  if (m.text && CLARIFY.test(m.text) && !m.choices && !m.verdict) {
    if (item.id === 'drop-coupons') {
      return {
        text: "Sure, here's more detail. The query comes from host `10.0.4.7` once a night. It only reads, and nothing in this repo runs there, so my guess is an old report.\n\nIf that report matters to someone, it stops working after the drop. The dump in `backups/` can bring the table back.",
      };
    }
    return {
      text: `Sure, here's more detail on **${item.title.replace(/`/g, '')}**.\n\nRight now both strategies exist and neither is wired in. Whatever you pick becomes the single code path, and I'll delete the other with its tests. Nothing ships until you confirm.`,
    };
  }
  if (m.verdict === 'reject')
    return { text: 'Okay, I will leave it as is. Anything you would change instead?' };
  if (m.verdict === 'approve')
    return {
      text: 'Applying it now. I will post the diff here when it is done.',
      propose: 'Approved and applied.',
    };
  if (m.verdict === 'acknowledge') return { propose: 'Results acknowledged.' };
  if (m.choices?.length || m.other) {
    const picked = [...(m.choices?.map((c) => c.label) ?? []), ...(m.other ? [m.other] : [])].join(
      ', ',
    );
    return { text: `Got it: going with **${picked}**.`, propose: `Chosen: ${picked}` };
  }
  return {
    text: 'Thanks, that settles it. I will make the change.',
    propose: m.text?.slice(0, 120),
  };
}

export interface DemoOptions {
  /** Preferred port (0: a random one); a hub restart keeps the port it got. */
  port?: number;
  open?: boolean;
  /** Agent "thinking" delay in ms. */
  delayMs?: number;
  items?: NewItemInput[];
  /** The project folder's name (the folder itself is made in a temp dir). */
  folderName?: string;
  /** false: no scripted replies; drive the agent side by hand (tests). */
  scripted?: boolean;
  /**
   * Screenshots: project folders go in `git/` under the demo's temp dir, and
   * HOME points there, so the page shows `~/git/shop-api`, not a temp path.
   * Changes this process's HOME: only for a process that's just the demo.
   */
  fakeHome?: boolean;
}

export async function startDemo(options: DemoOptions = {}) {
  const config = loadConfig();
  // Everything lives in temp dirs: the demo never touches ~/.asyncPrompts.
  const root = mkdtempSync(join(tmpdir(), 'ap-demo-'));
  const home = join(root, 'home');
  const base = options.fakeHome ? join(realpathSync(root), 'git') : realpathSync(root);
  if (options.fakeHome) process.env.HOME = realpathSync(root);
  const folder = join(base, options.folderName ?? 'shop-api');
  mkdirSync(folder, { recursive: true });
  const delay = options.delayMs ?? 1800;
  const scripted = options.scripted !== false;
  let closed = false;

  const hello: Hello = {
    protocol: PROTOCOL_VERSION,
    // One id for the demo's whole life, as a thin server has: after a hub
    // restart the demo is the same session, owning its cards.
    sessionId: randomUUID(),
    pid: process.pid,
    parentPid: process.ppid,
    cwd: folder,
    roots: [folder],
    delivery: 'auto',
    sessionName: options.folderName ?? 'shop-api',
    allowOpen: false,
  };
  // What Claude would see as a <channel> event: the scripted agent answers it.
  const transport: SessionTransport = {
    async push(_content, meta) {
      if (!scripted) return;
      const id = sessionId;
      setTimeout(() => {
        if (closed || id !== sessionId) return;
        respond(meta).catch((error: unknown) => console.error('[demo] agent failed:', error));
      }, delay);
    },
  };
  /** Serve on `port`, and attach the demo as one Claude session. */
  const boot = async (port: number) => {
    const hub = new Hub({ home, port, webRoot: config.webRoot });
    const { origin } = await hub.start();
    const session = await hub.attach(hello, transport);
    return { hub, origin, ...session };
  };

  let { hub, origin, sessionId, projectKey } = await boot(options.port ?? 4545);

  const project = () => {
    const p = hub.project(projectKey);
    if (!p) throw new Error('the demo project is not loaded');
    return p;
  };
  /** The demo's own session (its Inbox, busy/idle state) in the current hub. */
  const link = () => {
    for (const l of project().sessions) if (l.id === sessionId) return l;
    throw new Error('the demo session is not attached');
  };
  const call = (name: ToolName, args: Record<string, unknown>) =>
    hub.call(sessionId, name, args, new AbortController().signal, [folder]);

  /** Answer a pushed event as a real agent would: through the tools, echoing its ack. */
  const respond = async (meta: Record<string, string>) => {
    const item = project().store.get(meta.item_id ?? '');
    const message = item?.thread.findLast((m) => m.author === 'human');
    if (!item || !message) return;
    const ack = meta.ack;
    if (message.event === 'summarize_request') {
      const said = item.thread.filter((m) => m.event === 'reply').length;
      const last = item.thread.findLast((m) => m.author === 'human' && m.text)?.text;
      const summary = `So far on "${item.title}": ${said} messages back and forth.${last ? ` Your latest point: ${last}` : ''}`;
      await call('summarize', { item_id: item.id, summary, channel_ack: ack });
      return;
    }
    const r = agentResponse(item, message);
    const steps: [ToolName, Record<string, unknown>][] = [];
    if (r.accept) steps.push(['resolve', { item_id: item.id, action: 'accept' }]);
    if (r.text) steps.push(['reply', { item_id: item.id, text: r.text }]);
    if (r.propose !== undefined) {
      steps.push(['resolve', { item_id: item.id, action: 'propose', summary: r.propose }]);
    }
    // Nothing to say: still confirm the event was seen.
    if (steps.length === 0) link().inbox.acknowledge(item.id, ack);
    for (const [name, args] of steps) {
      // An error result is fine: the human may have moved on (e.g. resolved it).
      await call(name, { ...args, channel_ack: ack });
    }
  };

  project().store.postItems(options.items ?? DEMO_ITEMS, sessionId);
  if (options.open ?? true) await openViaRedirectFile(hub.launchUrl(projectKey));

  return {
    /** The project's cards (the hub's store for the demo folder). */
    get store() {
      return project().store;
    },
    /** The demo session's Inbox: what get_updates would take. */
    get inbox() {
      return link().inbox;
    },
    /** The demo session's busy/idle state (what hooks would report). */
    get activity() {
      return link().activity;
    },
    /** The demo session: the owner of the cards it posts. */
    get sessionId() {
      return sessionId;
    },
    projectKey,
    /** The project folder (realpath). */
    folder,
    get origin() {
      return origin;
    },
    /** What Claude Code's status line would report for the session in `cwd` (default: the demo's). */
    usage: (report: UsageReport, cwd = folder) => hub.usage({ cwd }, report),
    /** Mint another single-use launch URL (each browser tab needs its own). */
    newLaunchUrl: () => hub.launchUrl(projectKey),
    /**
     * Another project: a second folder, with a quiet session of its own and
     * `items` posted by it. `detach()` is that session ending. After a hub
     * restart the project is still listed, ended (only the demo reattaches).
     */
    async addFolder(name: string, items: NewItemInput[] = []) {
      const path = join(base, name);
      mkdirSync(path);
      const quiet: SessionTransport = { push: async () => {} };
      const attached = await hub.attach(
        { ...hello, sessionId: randomUUID(), cwd: path, roots: [path], sessionName: name },
        quiet,
      );
      hub.project(attached.projectKey)?.store.postItems(items, attached.sessionId);
      const owner = hub;
      return {
        projectKey: attached.projectKey,
        newLaunchUrl: () => owner.launchUrl(attached.projectKey),
        detach: () => owner.detach(attached.sessionId),
        /** Its cards (on the hub that was running when it was added). */
        store: () => owner.project(attached.projectKey)?.store,
      };
    },
    /**
     * Another Claude session in the demo folder, quiet (it never answers):
     * `items` are posted as its cards. `detach()` is that session ending.
     */
    async addSession(items: NewItemInput[] = []) {
      const id = randomUUID();
      const owner = hub;
      const attached = await owner.attach(
        { ...hello, sessionId: id, parentPid: hello.parentPid + 1 },
        { push: async () => {} },
      );
      project().store.postItems(items, attached.sessionId);
      return { sessionId: attached.sessionId, detach: () => owner.detach(attached.sessionId) };
    },
    /**
     * Stop the hub (saving every card) and start a new one on the same port
     * and data dir, with the demo attached again (as the same session).
     * `whileDown` runs after the old hub has stopped, before the new one starts.
     */
    async restartHub({ whileDown }: { whileDown?: () => Promise<void> } = {}) {
      const before = origin;
      await hub.close();
      await whileDown?.();
      ({ hub, origin, sessionId, projectKey } = await boot(Number(new URL(before).port)));
      if (origin !== before) throw new Error(`the hub came back on ${origin}, not ${before}`);
    },
    async close() {
      if (closed) return;
      closed = true;
      await hub.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
