// Wire types shared with the server (type-only import: nothing is bundled).
export type {
  AccountUsage,
  AttachmentRef,
  Author,
  ChoiceRef,
  Delivery,
  DeliveryHealth,
  ItemKind,
  ItemStatus,
  LimitWindow,
  LiveSession,
  Message,
  Notice,
  Option,
  PriorityLevel,
  ProjectSummary,
  ProjectUsage,
  Resolution,
  SessionInfo,
  SummaryMode,
  SummaryView,
  Verdict,
} from '../../../src/core/types';

import type { Item, ItemStatus, SessionInfo, SummaryView } from '../../../src/core/types';

/** Item as served by the HTTP API: the domain item plus its derived status. */
export interface ItemView extends Item {
  status: ItemStatus;
  /** The session that asked is gone: its answers wait until Claude checks asyncPrompts. */
  ownerGone?: boolean | undefined;
  /** The card's summary and whether Summarize can be pressed now. */
  summaryView: SummaryView;
}

export interface Snapshot {
  session: SessionInfo;
  items: ItemView[];
}

export interface HumanReply {
  text?: string;
  choices?: string[];
  other?: string;
  verdict?: 'approve' | 'reject' | 'acknowledge';
  /** Ids of pictures pasted for this message (`addPicture`). */
  attachments?: string[];
  optionsVersion?: number;
  /** thread[0].id of the card as shown: refused if Claude has rewritten it since. */
  revision?: string | undefined;
  /** `seq` of the last message on the card as read: a pick or verdict is refused if its text changed since. */
  readUpTo?: number | undefined;
}

export type ResolutionAction = 'propose' | 'accept' | 'decline' | 'reopen';
