/**
 * The hub's side of one desktop app (a "desk"), over the private socket: the
 * project list, the cards of the project it opened or of all of them, and what
 * its human does with them. It uses the page's feed, checks and limits (src/http), so an
 * answer from the app and one from the page are the same thing.
 *
 * A desk is not a session and not an open tab: it never keeps the hub alive.
 */
import { z } from 'zod';
import { DomainError, type DomainErrorCode, notFound } from '../core/errors.js';
import {
  attachmentRefSchema,
  humanReplyRequestSchema,
  laterSchema,
  pictureNameSchema,
  promptRequestSchema,
  resolutionRequestSchema,
  slugSchema,
} from '../core/schema.js';
import type { SessionStore } from '../core/store.js';
import type { SessionInfo } from '../core/types.js';
import { hubFeed, projectFeed, type Write } from '../http/feed.js';
import { TokenBucket } from '../http/security.js';
import { type ItemView, replyView, type snapshot, viewOf } from '../http/views.js';
import { log } from '../log.js';
import type { Hub, ProjectSummary } from './hub.js';
import { clip, type DeskRequest, MAX_WRITE_BUFFER_BYTES } from './protocol.js';

/** Bumped when the desk's messages change. Claude sessions don't see it (PROTOCOL_VERSION is theirs). */
export const DESK_VERSION = 1;

/** In place of a project's key in `ready`: every project's cards have been sent. */
export const ALL_PROJECTS = '*';

/** A card too long for one line keeps its first message and this many of its last. */
const CUT_TO_LAST = 20;

/**
 * While more than this is still unsent to a desk, open cards go brief too: a
 * run of many long cards must not pass MAX_WRITE_BUFFER_BYTES and cut off a
 * desk that does read. Half of it, so the card that passes it still fits, and
 * one the desk asked for.
 */
const WHOLE_CARDS_UNTIL = MAX_WRITE_BUFFER_BYTES / 2;

/** Cards and images one desk may be waiting for; asking for more is refused, not queued. */
const MAX_WAITING = 100;

const deskActionSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('reply'), item: slugSchema, input: humanReplyRequestSchema }),
  resolutionRequestSchema.omit({ summary: true }).extend({
    do: z.literal('resolve'),
    item: slugSchema,
    action: resolutionRequestSchema.shape.action.extract(['accept', 'decline']),
  }),
  laterSchema.extend({ do: z.literal('later'), item: slugSchema }),
  z.object({ do: z.literal('handOver'), item: slugSchema }),
  z.object({ do: z.literal('deliverNow') }),
  promptRequestSchema.safeExtend({ do: z.literal('prompt') }),
  z.object({ do: z.literal('addImage'), name: pictureNameSchema, base64: z.base64() }),
  z.object({ do: z.literal('removeImage'), attachment: attachmentRefSchema.shape.id }),
  z.object({ do: z.literal('card'), item: slugSchema }),
  z.object({ do: z.literal('image'), attachment: attachmentRefSchema.shape.id }),
  z.object({ do: z.literal('link') }),
]);
export type DeskAction = z.infer<typeof deskActionSchema>;

/** A whole card; `cut` when its thread had to be shortened to fit a line. */
export type DeskCard = ItemView & { cut?: true };

/**
 * What a resolved card is sent as, and an open one when too much is unsent:
 * `status` tells them apart. `card` asks for the whole one.
 */
export type BriefCard = { brief: true } & Pick<
  ItemView,
  | 'id'
  | 'kind'
  | 'title'
  | 'humanTitle'
  | 'status'
  | 'ownerGone'
  | 'agentPriority'
  | 'humanPriority'
  | 'later'
  | 'resolution'
  | 'updatedAt'
  | 'version'
>;

export type DeskErrorCode = DomainErrorCode | 'rate_limited' | 'version' | 'internal';

export type DeskEvent =
  | { event: 'projects'; data: ProjectSummary[] }
  | { event: 'session'; project: string; data: SessionInfo }
  /** Every card id, in order; then one `card` each, then `ready`. */
  | { event: 'cards'; project: string; data: string[] }
  | { event: 'card'; project: string; data: DeskCard | BriefCard }
  | { event: 'ready' | 'missing'; project: string };

export type DeskMessage =
  | { t: 'reply'; id: number; ok: true; result: unknown }
  | {
      t: 'reply';
      id: number;
      ok: false;
      /** With `version`: `desk` is the version the hub speaks. */
      error: { code: DeskErrorCode; message: string; desk?: number };
    }
  | ({ t: 'event' } & DeskEvent);

/** The connection to one desk. */
export interface DeskTransport {
  /**
   * Write one message. Never throws; false when it is too long for a line
   * (nothing was written). `onFlushed` runs once it has left, or never will.
   */
  send(message: DeskMessage, onFlushed?: () => void): boolean;
  /** How much of what was written has not left yet, as MAX_WRITE_BUFFER_BYTES counts it. */
  unsent(): number;
}

/**
 * The limit on changes, as the page's: what a desk sends becomes turns of the
 * agent. One for all desks of a hub, so connecting again doesn't start it afresh.
 */
export const newDeskLimit = () => new TokenBucket({ capacity: 60, refillPerSecond: 1 });

export class DeskLink {
  readonly #hub: Hub;
  readonly #transport: DeskTransport;
  readonly #changes: TokenBucket;
  #agreed = false;
  #closed = false;
  #stopList: () => void = () => {};
  /** The projects whose cards it gets, by key. */
  readonly #followed = new Map<string, { store: SessionStore; stop: () => void }>();
  /** It asked for every project: also for those still to come. */
  #followsAll = false;
  #waiting = 0;
  /** Settles once the last card or image asked for has left. */
  #lastTurn: Promise<void> = Promise.resolve();

  constructor(hub: Hub, transport: DeskTransport, changes: TokenBucket) {
    this.#hub = hub;
    this.#transport = transport;
    this.#changes = changes;
  }

  async handle(message: DeskRequest): Promise<void> {
    if (this.#closed) return;
    const { id } = message;
    if (message.t === 'desk') this.#agreed = message.desk === DESK_VERSION;
    if (!this.#agreed) {
      this.#fail(id, 'version', `The hub speaks desk version ${DESK_VERSION}.`);
      return;
    }
    switch (message.t) {
      case 'desk':
        this.#reply(id, { desk: DESK_VERSION });
        this.#stopList(); // a second "desk" must not leave the first one listening
        this.#stopList = this.#unlessClosed(hubFeed(this.#hub.view(), this.#fromHub));
        break;
      case 'open':
        // An older hub knows no `all` and says {}.
        this.#reply(id, message.all ? { all: true } : {});
        this.#unfollow();
        if (message.all) this.#followAll();
        else if (message.project !== undefined) this.#follow(message.project);
        break;
      case 'do':
        try {
          await this.#do(id, message.project, deskActionSchema.parse(message.action));
        } catch (error) {
          this.#refuse(id, error);
        }
        break;
    }
  }

  /** The connection is gone: stop every feed. */
  close(): void {
    this.#closed = true;
    this.#stopList();
    this.#unfollow();
  }

  // ── what the desk is sent ──────────────────────────────────────────────

  /** Both feeds write before they return: if that closed the link, stop the feed at once. */
  #unlessClosed(stop: () => void): () => void {
    if (this.#closed) stop();
    return stop;
  }

  #follow(key: string): void {
    this.#leave(key);
    const project = this.#hub.projectView(key);
    if (!project) {
      this.#event({ event: 'missing', project: key });
      return;
    }
    const stop = this.#unlessClosed(projectFeed(project, this.#fromProject(key)));
    if (!this.#closed) this.#followed.set(key, { store: project.store, stop });
  }

  #followAll(): void {
    this.#followsAll = true;
    for (const { key } of this.#hub.projects()) this.#follow(key);
    this.#event({ event: 'ready', project: ALL_PROJECTS });
  }

  #leave(key: string): void {
    this.#followed.get(key)?.stop();
    this.#followed.delete(key);
  }

  #unfollow(): void {
    this.#followsAll = false;
    for (const key of [...this.#followed.keys()]) this.#leave(key);
  }

  readonly #fromHub: Write = (event, data) => {
    if (event !== 'projects') return;
    this.#event({ event, data: data as ProjectSummary[] });
    // Nothing tells a project's feed that the project was removed, but the list
    // changes. Compared by store: it may have been started again since.
    for (const [key, { store }] of [...this.#followed]) {
      const now = this.#hub.projectView(key)?.store;
      if (now === store) continue;
      // With every project, the list itself says that one is gone.
      if (!now && this.#followsAll) this.#leave(key);
      else this.#follow(key);
    }
    if (!this.#followsAll) return;
    for (const { key } of data as ProjectSummary[]) {
      if (!this.#followed.has(key)) this.#follow(key);
    }
  };

  #fromProject(project: string): Write {
    return (event, data) => {
      if (event === 'item') this.#card(project, data as ItemView);
      else if (event === 'session') this.#event({ event, project, data: data as SessionInfo });
      else if (event === 'snapshot') {
        const { session, items } = data as ReturnType<typeof snapshot>;
        this.#event({ event: 'session', project, data: session });
        this.#event({ event: 'cards', project, data: items.map((i) => i.id) });
        for (const item of items) this.#card(project, item);
        this.#event({ event: 'ready', project });
      }
    };
  }

  #card(project: string, item: ItemView): void {
    if (item.status === 'resolved' || this.#overBudget()) {
      this.#event({ event: 'card', project, data: brief(item) });
    } else if (!this.#sendCard(item, (data) => ({ t: 'event', event: 'card', project, data }))) {
      log.warn('desk: a card is too long to send, even cut');
    }
  }

  #event(event: DeskEvent): void {
    if (!this.#send({ t: 'event', ...event })) {
      log.warn(`desk: a "${event.event}" event is too long to send`);
    }
  }

  // ── what the desk asks for ─────────────────────────────────────────────

  async #do(id: number, key: string, action: DeskAction): Promise<void> {
    // A link counts as a change: each one is a new login code the hub keeps.
    const reads = action.do === 'card' || action.do === 'image';
    if (!reads && this.#changes.take() > 0) {
      this.#fail(id, 'rate_limited', 'Too many requests; slow down.');
      return;
    }
    const project = this.#hub.projectView(key);
    if (!project) throw new DomainError('not_found', 'No such project.');
    const { store } = project;
    switch (action.do) {
      case 'reply': {
        const { item, duplicate } = replyView(project, store.humanReply(action.item, action.input));
        this.#replyCard(id, item, (card) => ({ item: card, duplicate }));
        break;
      }
      case 'prompt': {
        if (!project.prompt) throw new DomainError('not_found', 'It takes no messages.');
        const { text, attachments, session, clientId } = action;
        const { item, duplicate } = replyView(
          project,
          project.prompt({ text, attachments }, session, clientId),
        );
        this.#replyCard(id, item, (card) => ({ item: card, duplicate }));
        break;
      }
      case 'resolve': {
        const { clientId } = action;
        const item = store.resolve(action.item, 'human', action.action, { clientId });
        this.#replyCard(id, viewOf(project, item), (card) => ({ item: card }));
        break;
      }
      case 'later': {
        const item = store.setLater(action.item, action.later);
        this.#replyCard(id, viewOf(project, item), (card) => ({ item: card }));
        break;
      }
      case 'handOver': {
        if (!project.handOver) throw new DomainError('not_found', 'It has no other sessions.');
        const item = project.handOver(action.item);
        this.#replyCard(id, viewOf(project, item), (card) => ({ item: card }));
        break;
      }
      case 'addImage': {
        const bytes = new Uint8Array(Buffer.from(action.base64, 'base64'));
        this.#reply(id, { attachment: store.addPicture(action.name, bytes) });
        break;
      }
      case 'removeImage':
        store.removePicture(action.attachment);
        this.#reply(id, {});
        break;
      case 'deliverNow':
        project.deliverNow();
        this.#reply(id, {});
        break;
      case 'card':
        await this.#inTurn(id, () => this.#wholeCard(id, key, action.item));
        break;
      case 'image':
        this.#findImage(key, action.attachment); // refused at once when there is none
        await this.#inTurn(id, () => this.#image(id, key, action.attachment));
        break;
      case 'link':
        this.#reply(id, { url: this.#hub.launchUrl(key) });
        break;
    }
  }

  /**
   * Whole cards and images go one at a time: each is looked up and sent once
   * the one before has left, so a desk can ask for many at once, and for one
   * that doesn't read them only one is held.
   */
  async #inTurn(id: number, send: () => Promise<void>): Promise<void> {
    if (this.#waiting >= MAX_WAITING) {
      this.#fail(id, 'rate_limited', 'Too many cards and images at once; wait for some to arrive.');
      return;
    }
    this.#waiting++;
    const before = this.#lastTurn;
    let done = () => {};
    this.#lastTurn = new Promise((resolve) => {
      done = resolve;
    });
    try {
      await before;
      if (!this.#closed) await send();
    } finally {
      this.#waiting--;
      done();
    }
  }

  async #wholeCard(id: number, key: string, itemId: string): Promise<void> {
    const project = this.#hub.projectView(key);
    const item = project?.store.get(itemId);
    if (!project || !item) throw notFound(itemId);
    const card = viewOf(project, item);
    const sent =
      (await this.#sendAndWait({ t: 'reply', id, ok: true, result: card })) ||
      (await this.#sendAndWait({ t: 'reply', id, ok: true, result: cutThread(card) }));
    if (!sent) this.#fail(id, 'internal', 'The card is too long to send.');
  }

  async #image(id: number, key: string, attachment: string): Promise<void> {
    const file = this.#findImage(key, attachment); // again: it may be gone by now
    const base64 = Buffer.from(await file.read()).toString('base64');
    const result = { mime: file.ref.mime, base64 };
    if (!(await this.#sendAndWait({ t: 'reply', id, ok: true, result }))) {
      this.#fail(id, 'internal', 'The image is too large to send.');
    }
  }

  #findImage(key: string, attachment: string) {
    const file = this.#hub.projectView(key)?.store.attachments.get(attachment);
    if (!file) throw new DomainError('not_found', 'No such image.');
    return file;
  }

  // ── sending ────────────────────────────────────────────────────────────

  /** The one way out: everything a desk gets is repaired here. */
  #send(message: DeskMessage, onFlushed?: () => void): boolean {
    if (!this.#closed) return this.#transport.send(wellFormed(message), onFlushed);
    onFlushed?.();
    return true;
  }

  /** Send, and wait until it has left. False when it is too long for a line. */
  async #sendAndWait(message: DeskMessage): Promise<boolean> {
    let written = true;
    await new Promise<void>((left) => {
      written = this.#send(message, left);
    });
    return written;
  }

  /** So much is unsent that cards go brief. */
  #overBudget(): boolean {
    return this.#transport.unsent() > WHOLE_CARDS_UNTIL;
  }

  /** Send a message that holds a card, with the card's thread cut if it doesn't fit a line. */
  #sendCard(card: ItemView, message: (card: DeskCard) => DeskMessage): boolean {
    return this.#send(message(card)) || this.#send(message(cutThread(card)));
  }

  /** Answer a change with the card it changed. */
  #replyCard(id: number, card: ItemView, result: (card: DeskCard | BriefCard) => unknown): void {
    if (this.#overBudget()) {
      this.#reply(id, result(brief(card)));
    } else if (!this.#sendCard(card, (c) => ({ t: 'reply', id, ok: true, result: result(c) }))) {
      this.#fail(id, 'internal', 'The card is too long to send.');
    }
  }

  #reply(id: number, result: unknown): void {
    if (!this.#send({ t: 'reply', id, ok: true, result })) {
      this.#fail(id, 'internal', 'The result is too long to send.');
    }
  }

  #fail(id: number, code: DeskErrorCode, message: string): void {
    const error = { code, message, ...(code === 'version' && { desk: DESK_VERSION }) };
    this.#send({ t: 'reply', id, ok: false, error });
  }

  /** Say why a request failed. What the desk sent is never repeated at length. */
  #refuse(id: number, error: unknown): void {
    if (error instanceof DomainError) {
      this.#fail(id, error.code, error.message);
    } else if (error instanceof z.ZodError) {
      this.#fail(id, 'invalid', clip(z.prettifyError(error), 300));
    } else {
      log.error('desk: a request failed:', error);
      this.#fail(id, 'internal', 'The hub could not do that (see hub.log).');
    }
  }
}

/**
 * A copy with every half of a cut emoji (a lone surrogate) replaced by U+FFFD.
 * JavaScript reads such a half, but Swift refuses the whole line that holds one.
 * For plain JSON values only: anything else, such as a Date or a Map, would be lost.
 */
function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return value.toWellFormed() as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wellFormed(v)])) as T;
}

const brief = (item: ItemView): BriefCard => ({
  brief: true,
  id: item.id,
  kind: item.kind,
  title: item.title,
  humanTitle: item.humanTitle,
  status: item.status,
  ownerGone: item.ownerGone,
  agentPriority: item.agentPriority,
  humanPriority: item.humanPriority,
  later: item.later,
  resolution: item.resolution,
  updatedAt: item.updatedAt,
  version: item.version,
});

const cutThread = (card: ItemView): DeskCard => ({
  ...card,
  thread: [...card.thread.slice(0, 1), ...card.thread.slice(1).slice(-CUT_TO_LAST)],
  cut: true,
});
