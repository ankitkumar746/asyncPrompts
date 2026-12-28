/**
 * What serving a client needs of a project and of the hub, and the card shapes
 * the client gets. Shared by the page's server (./app.ts) and any other client
 * of the hub, so every client gets the same views.
 */
import type { PromptInput } from '../core/schema.js';
import { type HumanReplyResult, type SessionStore, statusOf } from '../core/store.js';
import { summaryView } from '../core/summary.js';
import type { AccountUsage, Item, ItemStatus, SummaryView } from '../core/types.js';
import type { HubEvent, ProjectSummary } from '../hub/hub.js';

export interface ItemView extends Item {
  status: ItemStatus;
  /**
   * The session that asked (the card's owner) is no longer connected: its
   * answers wait until a session takes the card over or calls get_updates.
   */
  ownerGone: boolean;
  /** The card's summary and whether Summarize can be pressed (src/core/summary.ts). */
  summaryView: SummaryView;
}

/** `isLive`: whether a card's owner is connected (absent: one process, always). */
export const toView = (item: Item, isLive?: (owner?: string) => boolean): ItemView => ({
  ...item,
  // A card saved before `agentAt` was: its messages say when.
  agentAt: item.agentAt ?? item.thread.slice(1).findLast((m) => m.author === 'agent')?.at,
  status: statusOf(item),
  ownerGone: isLive ? !isLive(item.owner) : false,
  summaryView: summaryView(item),
});

/** What serving a client needs of one project. */
export interface ProjectView {
  store: SessionStore;
  /** The human's override when Claude looks stuck busy: push held answers now. */
  deliverNow(): void;
  /**
   * Give a card whose session is gone to the open one (Project.handOver).
   * Absent: there are no other sessions to give it to (404).
   */
  handOver?(itemId: string): Item;
  /** Whether a card's owner is connected now (default: always). */
  isLive?: ((owner?: string) => boolean) | undefined;
  /** Told when a session attaches or leaves (cards' `ownerGone` may change); returns unsubscribe. */
  onLiveChange?(listener: () => void): () => void;
  /**
   * A message from the page's prompt bar to a connected session (default: the
   * most recently active). Absent: the bar is not available (404).
   */
  prompt?(input: PromptInput, session: string | undefined, clientId: string): HumanReplyResult;
}

export const viewOf = (project: ProjectView, item: Item): ItemView => toView(item, project.isLive);

/** What a client gets back for a message it sent: the card, and whether it was sent before. */
export const replyView = (project: ProjectView, result: HumanReplyResult) => ({
  item: viewOf(project, result.item),
  duplicate: result.duplicate,
});

/** What serving a client needs of the hub as a whole: the project list and its changes. */
export interface HubView {
  projects(): ProjectSummary[];
  onHubEvent(listener: (event: HubEvent) => void): () => void;
  /** Throws DomainError not_found for an unknown key. */
  clearResolved(key: string): number;
  /** Throws DomainError not_found, or invalid_state while a session is connected. */
  removeProject(key: string): void;
  /** Throws DomainError not_found, or invalid for a name over 80 characters; blank resets. */
  renameProject(key: string, name: string): void;
  /** Throws DomainError not_found. Pinned: to the end of the pinned group; unpinned: top of the others. */
  pinProject(key: string, pinned: boolean): void;
  /** One group's new order. Throws not_found, or invalid when pinned and others are mixed. */
  orderProjects(keys: readonly string[]): void;
  /** The plan's limits, account-wide, from Claude Code's status line; undefined when unknown. */
  account?(): AccountUsage | undefined;
}

/** A project's session and every card, as a client first gets them. */
export const snapshot = (project: ProjectView) => ({
  session: project.store.session,
  items: project.store.list().map((item) => viewOf(project, item)),
});
