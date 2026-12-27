/**
 * Domain types for asyncPrompts. Pure data — no I/O.
 * See docs/ARCHITECTURE.md §4 for the model and its invariants.
 */
import type { ActivityState } from './activity.js';

export const ITEM_KINDS = [
  'question',
  'single_choice',
  'multi_choice',
  'suggestion',
  'result',
  // The human's own messages from the page's prompt bar (one card per session).
  'prompt',
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** The kinds Claude can post with `ask` (not "prompt", which only the human starts). */
export const AGENT_KINDS = [
  'question',
  'single_choice',
  'multi_choice',
  'suggestion',
  'result',
] as const satisfies readonly ItemKind[];

export const CHOICE_KINDS: ReadonlySet<ItemKind> = new Set(['single_choice', 'multi_choice']);

export type Author = 'agent' | 'human';

export type Verdict = 'approve' | 'reject' | 'acknowledge';

/** Which verdicts make sense for which kind. */
export const VERDICTS_BY_KIND: Readonly<Record<ItemKind, readonly Verdict[]>> = {
  question: [],
  single_choice: [],
  multi_choice: [],
  suggestion: ['approve', 'reject'],
  result: ['acknowledge'],
  prompt: [],
};

export type MessageEvent =
  | 'post'
  | 'reply'
  | 'resolve_propose'
  | 'resolve_accept'
  | 'resolve_decline'
  | 'reopen'
  /** Human: asked Claude to summarize the card's conversation. */
  | 'summarize_request'
  /** Agent: the summary, covering every message up to the request. */
  | 'summary';

/** What happens to the messages a summary covers: the page's setting, sent with each request. */
export const SUMMARY_MODES = ['fold', 'delete', 'keep_last'] as const;
export type SummaryMode = (typeof SUMMARY_MODES)[number];

/** A card needs this many messages (after the post and after its current summary) to be summarized. */
export const SUMMARIZE_MIN_MESSAGES = 6;

/** How the page shows a card's summary; derived (src/core/summary.ts), never stored. */
export interface SummaryView {
  /** The current summary message, if the card has one. */
  summaryId?: string | undefined;
  mode?: SummaryMode | undefined;
  /** Messages the summary folds away (empty once deleted). */
  folded: string[];
  /** Why Summarize can't be pressed now; absent when it can. */
  unavailable?: 'resolved' | 'short' | 'waiting' | undefined;
}

/** Delivery state of a human message towards the agent (docs/ARCHITECTURE.md §3). */
export type Delivery = 'pending' | 'pushed' | 'delivered';

export interface Option {
  id: string;
  label: string;
  description?: string | undefined;
}

/** A human's choice, snapshotted with its label so history survives option edits. */
export interface ChoiceRef {
  id: string;
  label: string;
}

/** An image on a message; the bytes are served by /api/attachments/:id. */
export interface AttachmentRef {
  id: string;
  /** File name, for alt text and download. */
  name: string;
  mime: string;
  size: number;
}

/** 1 = P1 (blocks Claude's main work now), 2 = P2 (needed soon), 3 = P3 (can wait). */
export type PriorityLevel = 1 | 2 | 3;

/** Claude's priority for a card, with the reason it gave. */
export interface AgentPriority {
  level: PriorityLevel;
  reason: string;
  at: number;
}

export interface Message {
  id: string;
  /** Session-global monotonic sequence number. */
  seq: number;
  author: Author;
  event: MessageEvent;
  at: number;
  text?: string | undefined;
  choices?: ChoiceRef[] | undefined;
  other?: string | undefined;
  verdict?: Verdict | undefined;
  /** Item fields the agent changed alongside this message. */
  changes?: string[] | undefined;
  /** Human messages only. */
  delivery?: Delivery | undefined;
  /** Client-supplied idempotency key (human messages). */
  clientId?: string | undefined;
  /** Images posted with the card or reply, or pictures the human pasted. */
  attachments?: AttachmentRef[] | undefined;
  /** Agent replies only: the work state the reply set (a progress update). */
  work?: WorkState | undefined;
  /** Agent replies only: the priority this reply set, with its reason. */
  priority?: { level: PriorityLevel; reason: string } | undefined;
  /** Summarize requests and summaries: what happens to the covered messages. */
  summaryMode?: SummaryMode | undefined;
  /** Summaries only: the seq of the request it answers; it covers every message up to it. */
  throughSeq?: number | undefined;
}

/**
 * What the agent is doing about a card, set by the agent. While set, the card
 * waits on the agent (it is not in "Needs you"), even after an agent reply.
 */
export type WorkState = 'working' | 'on_hold' | 'blocked';

export interface Work {
  state: WorkState;
  /** Shown on the card, e.g. "Building demo16: merge + tests (~20 min)". */
  note?: string | undefined;
  /** blocked: the card this one waits on. */
  blockedBy?: string | undefined;
  at: number;
}

export type Resolution =
  | { state: 'open' }
  | { state: 'proposed'; by: Author; summary?: string | undefined; at: number }
  | { state: 'resolved'; summary?: string | undefined; at: number };

export interface Item {
  id: string;
  kind: ItemKind;
  title: string;
  /** The human's own name for the card, shown instead of `title`. Only the page sets it. */
  humanTitle?: string | undefined;
  /** Always shown under the title: what this is and what is true now. */
  background?: string | undefined;
  /** Always shown when present: the answer the agent would pick, and why. */
  recommendation?: string | undefined;
  /** Always shown when present: what the answer sets in motion. */
  impact?: string | undefined;
  /** Folded evidence: code, tables, diagrams (Markdown). */
  body?: string | undefined;
  /** Folded: related facts the agent judged not to change the answer. */
  otherFacts?: string[] | undefined;
  options?: Option[] | undefined;
  /** Bumped when options change, so a stale UI can't pick a relabelled option. */
  optionsVersion: number;
  allowOther?: boolean | undefined;
  group?: string | undefined;
  thread: Message[];
  resolution: Resolution;
  /** Set by the agent while it works on, pauses or blocks this card. */
  work?: Work | undefined;
  /** Claude's priority for the card. Shown unless the human set their own. */
  agentPriority?: AgentPriority | undefined;
  /** The human's own priority for the card; wins over Claude's. Only the page sets it. */
  humanPriority?: PriorityLevel | undefined;
  /** Pinned to the top of its section by the human. Only the page sets it; resolving clears it. */
  pinned?: true | undefined;
  /**
   * Put aside by the human: not shown or counted among the cards that wait until
   * they bring it back or act on it. Nothing Claude does changes it, but closing
   * the card clears it.
   */
  later?: true | undefined;
  /**
   * The human gave the card to a session that didn't ask it, and Claude hasn't
   * written on it since: its answers are sent with the whole card.
   */
  handedOver?: true | undefined;
  /** The session id that posted or adopted this card; answers are pushed only to it. */
  owner?: string | undefined;
  createdAt: number;
  /** When Claude last changed the card, once it has: by a message, new text or a status. */
  agentAt?: number | undefined;
  updatedAt: number;
  /** Bumped on every change; clients keep the highest version they have seen. */
  version: number;
}

/** What the hub writes to disk. `schema` is migrated forward, never dropped. */
export interface PersistedState {
  schema: 1;
  seq: number;
  items: Item[];
}

export type ItemStatus = 'awaiting_human' | 'awaiting_agent' | 'resolved';

export type DeliveryMode = 'auto' | 'channel' | 'poll';

/** What the UI shows about how answers reach the agent. */
export type DeliveryHealth = 'channel_live' | 'channel_unconfirmed' | 'poll';

export interface SessionInfo {
  id: string;
  name: string;
  /** Hub only: the project folder, as the page shows it (`~/…`). */
  path?: string | undefined;
  /** Hub only: the same folder, absolute, to copy. */
  fullPath?: string | undefined;
  startedAt: number;
  delivery: DeliveryHealth;
  /** Claude is blocked in get_updates right now, so an answer reaches it at once. */
  listening: boolean;
  /** busy/idle from Claude Code hooks; 'unknown' when no hooks are installed. */
  activity: ActivityState;
  /** Hub only: no Claude session is connected to this project (answers wait for the next). */
  ended?: boolean | undefined;
}

/** A Claude session connected to a project, for the prompt bar's "send to" choice. */
export interface LiveSession {
  id: string;
  /** When it attached, epoch ms. */
  startedAt: number;
  /** Its last tool call or hook report, epoch ms: the bar sends to the latest by default. */
  lastActiveAt: number;
  delivery: DeliveryHealth;
  activity: ActivityState;
}

/** One row of the page's project list. */
export interface ProjectSummary {
  key: string;
  name: string;
  /** As the page shows it (`~/…`). */
  path: string;
  session: Pick<SessionInfo, 'delivery' | 'listening' | 'activity' | 'ended'>;
  needs: number;
  working: number;
  resolved: number;
  unreadable: boolean;
  /** Pinned to the top of the project list. */
  pinned: boolean;
  /** Its connected Claude sessions, most recently active first. */
  sessions: LiveSession[];
  /** From Claude Code's status line, per live session that reported one. */
  usage?: ProjectUsage | undefined;
}

/** One rate-limit window of the human's plan (whole account). */
export interface LimitWindow {
  /** 0–100. */
  usedPct: number;
  /** Epoch ms. */
  resetsAt: number;
}

/** What one status line update says (see src/statusline.ts). */
export interface UsageReport {
  /** The session's model, as Claude Code names it ("Opus 5.5"). */
  model?: string | undefined;
  /** Client-side, list-price estimate for the session. */
  costUsd?: number | undefined;
  fiveHour?: LimitWindow | undefined;
  sevenDay?: LimitWindow | undefined;
  /** Only behind a Claude apps gateway. */
  spend?: (LimitWindow & { usedUsd: number; limitUsd: number; period: string }) | undefined;
}

/** A project row's usage: each live session's model and cost, and the cost summed. */
export interface ProjectUsage {
  /** One per live session that reported, in attach order. */
  sessions: { model?: string; costUsd?: number }[];
  costUsd: number;
  /** Epoch ms of the latest report. */
  at: number;
}

/** The human's plan usage, account-wide: the latest any session reported. */
export interface AccountUsage {
  fiveHour?: LimitWindow;
  sevenDay?: LimitWindow;
  spend?: UsageReport['spend'];
  /** Epoch ms of the report these came from. */
  at: number;
}

/** Claude wrote on an open card: the page may notify, naming the project. */
export interface Notice {
  project: string;
  projectName: string;
  itemId: string;
  title: string;
  what: 'new' | 'reply' | 'rewrote';
}
