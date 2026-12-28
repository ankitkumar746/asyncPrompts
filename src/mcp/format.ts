/**
 * Renders domain objects as compact, self-describing Markdown for the agent.
 * Every human event names its item and tells the agent how to respond, so it
 * stays actionable even when Claude Code batches several events into one turn.
 */
import type { InboxEntry } from '../core/inbox.js';
import { statusOf } from '../core/store.js';
import { agentThread } from '../core/summary.js';
import type { AttachmentRef, Item, Message } from '../core/types.js';

const quote = (text: string) =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The card's priority as the agent should read it: the human's choice wins. */
export function priorityText(item: Item): string | undefined {
  const mine = item.agentPriority;
  if (item.humanPriority === undefined) return mine && `P${mine.level}: ${mine.reason}`;
  const yours = mine ? `yours is P${mine.level}: ${mine.reason}` : 'you set none';
  return `P${item.humanPriority} (the human set it; ${yours})`;
}

/**
 * The card's priority, and what the human set on it for themselves (a name, a
 * pin), so every result shows Claude the human's overrides.
 */
export function cardMarks(item: Item): string[] {
  const priority = priorityText(item);
  return [
    priority ? `priority ${priority}` : '',
    item.humanTitle ? `the human renamed it: "${item.humanTitle}"` : '',
    item.pinned ? 'pinned by the human' : '',
    item.later ? 'put aside for later by the human' : '',
  ].filter(Boolean);
}

const header = (item: Item) => {
  const marks = cardMarks(item);
  return `[${item.id}] ${item.title}  (${item.kind})${marks.length ? `  (${marks.join('; ')})` : ''}`;
};

/** A picture's name in what Claude reads and calls: enough of its id to tell it apart. */
export const pictureId = (ref: Pick<AttachmentRef, 'id'>) => ref.id.slice(0, 8);

/** The call that shows pictures of a card. */
export const viewImages = (itemId: string, refs: readonly AttachmentRef[]) =>
  `view_images(item_id="${itemId}", images=[${refs.map((r) => `"${pictureId(r)}"`).join(', ')}])`;

/** What the human said or did, without the item header. */
export function describeHumanMessage(message: Message): string[] {
  const lines: string[] = [];
  switch (message.event) {
    case 'resolve_propose':
      lines.push('Human proposes marking this item resolved.');
      break;
    case 'resolve_accept':
      lines.push('Human agreed: the item is now resolved. No action needed.');
      break;
    case 'resolve_decline':
      lines.push('Human declined your resolution proposal.');
      break;
    case 'reopen':
      lines.push('Human reopened this item.');
      break;
    case 'summarize_request':
      lines.push("Human asked you to summarize this card's conversation into one summary.");
      break;
    default:
      break;
  }
  if (message.choices?.length) {
    lines.push(`Human chose: ${message.choices.map((c) => `${c.label} (${c.id})`).join(', ')}`);
  }
  if (message.other) lines.push(`Human answered "other": ${message.other}`);
  if (message.verdict) lines.push(`Human verdict: ${message.verdict}`);
  if (message.text) lines.push(`Human wrote:\n${quote(message.text)}`);
  if (message.attachments?.length) {
    const { length } = message.attachments;
    const ids = message.attachments.map(pictureId).join(', ');
    lines.push(`Human attached ${length} picture${length === 1 ? '' : 's'}: ${ids}`);
  }
  return lines;
}

/** Pictures don't come with the event: say how to get them. */
const lookFirst = (item: Item, message: Message): string =>
  message.attachments?.length
    ? `→ First look at what they attached: ${viewImages(item.id, message.attachments)}.`
    : '';

function nextStep(item: Item, message: Message, ack?: string): string {
  const ackArg = ack === undefined ? '' : `, channel_ack="${ack}"`;
  const id = `item_id="${item.id}"`;
  switch (message.event) {
    case 'resolve_accept':
      return '';
    case 'resolve_propose':
      return `→ Agree with resolve(${id}, action="accept"${ackArg}), or decline/reply if something is still open.`;
    case 'summarize_request':
      return `→ Write it with summarize(${id}${ackArg}, summary="…"). Keep every decision, open point and fact the human gave.`;
    default:
      if (message.verdict === 'acknowledge' && !message.text && !message.attachments) {
        return `→ No reply needed. Close it with resolve(${id}, action="propose"${ackArg}).`;
      }
      return `→ Respond in the card with reply(${id}${ackArg}, …), not in chat; or resolve(${id}, action="propose"${ackArg}) if this settles it.`;
  }
}

/**
 * `ack` is passed ONLY for channel payloads. It must never appear in a tool
 * result: echoing it back is the agent's proof that it saw the channel event.
 */
export function formatHumanEvent(
  item: Item,
  message: Message,
  ack?: string,
  waitingOn: WaitingOn = () => [],
): string {
  if (item.kind === 'prompt') return formatPrompt(item, message, ack);
  return [
    header(item),
    // It may come much later than the hand-over, so it says so itself.
    ...(item.handedOver
      ? [
          'An earlier session asked this; the human handed this card to you. Read it first:',
          quote(formatItem(item)),
        ]
      : []),
    ...describeHumanMessage(message),
    lookFirst(item, message),
    nextStep(item, message, ack),
    message.event === 'resolve_accept' ? unblocked(waitingOn(item.id)) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * A message the human typed in the page's prompt bar: a new request, not an
 * answer to any card. Claude answers it on the same card.
 */
function formatPrompt(item: Item, message: Message, ack?: string): string {
  const ackArg = ack === undefined ? '' : `, channel_ack="${ack}"`;
  const id = `item_id="${item.id}"`;
  return [
    `[${item.id}] Message from the human  (prompt)`,
    'The human typed this in the asyncPrompts page, not about any card. Treat it as a new request, as if typed in your terminal.',
    ...describeHumanMessage(message),
    ...[lookFirst(item, message)].filter(Boolean),
    `→ Do what it asks. Answer on this card with reply(${id}${ackArg}, …) (status="working" while you work, none when you need them); ask questions as new cards with ask.`,
  ].join('\n');
}

/** Open cards the agent marked as blocked by an item (store.blockedBy). */
export type WaitingOn = (itemId: string) => string[];

/** Cards that were waiting on a now-resolved one: they sit off the human's list until the agent moves. */
export function unblocked(ids: string[]): string {
  if (ids.length === 0) return '';
  const list = ids.map((id) => `"${id}"`).join(', ');
  return `→ ${list} ${ids.length === 1 ? 'was' : 'were'} blocked by this card. Carry on there: reply(…, status="working") or set_status.`;
}

/** Channel meta: identifier keys only (hyphenated keys are silently dropped). */
export function channelMeta(item: Item, message: Message, ack: string): Record<string, string> {
  return { item_id: item.id, kind: item.kind, event: message.event, ack };
}

export function formatEntries(entries: InboxEntry[], waitingOn?: WaitingOn): string {
  return entries.map((e) => formatHumanEvent(e.item, e.message, undefined, waitingOn)).join('\n\n');
}

/**
 * Pending human updates go FIRST, so a client that truncates a long result
 * never cuts off an answer we have just marked as delivered.
 */
export function withPiggyback(text: string, entries: InboxEntry[], waitingOn?: WaitingOn): string {
  if (entries.length === 0) return text;
  return `Pending human updates (${entries.length}):\n\n${formatEntries(entries, waitingOn)}\n\n---\n${text}`;
}

const THREAD_TAIL = 20;

function formatThreadMessage(m: Message): string {
  if (m.author === 'human') return `- ${describeHumanMessage(m).join(' / ').replace(/\n/g, ' ')}`;
  if (m.event === 'summary') return `- Your summary: ${clip(m.text ?? '', 2000)}`;
  const label =
    m.event === 'post'
      ? 'You posted'
      : m.event === 'reply'
        ? `You replied${m.changes ? ` (updated ${m.changes.map((c) => (c === 'priority' && m.priority ? `priority → P${m.priority.level}: ${m.priority.reason}` : c.replace(/[A-Z]/g, (x) => `_${x.toLowerCase()}`))).join(', ')})` : ''}`
        : `You: ${m.event.replace('_', ' ')}`;
  const images = m.attachments?.length
    ? ` [images: ${m.attachments.map((a) => a.name).join(', ')}]`
    : '';
  return `- ${label}${m.text ? `: ${clip(m.text, 280)}` : ''}${images}`;
}

/** Card dump for list_items (context recovery after compaction). */
export function formatItem(item: Item): string {
  const lines = [`### ${header(item)}`, `status: ${statusOf(item)}`];
  if (item.work) {
    const { state, note, blockedBy } = item.work;
    lines.push(
      `work: ${state}${blockedBy ? ` (blocked by ${blockedBy})` : ''}${note ? `: ${note}` : ''}`,
    );
  }
  if (item.resolution.state === 'proposed') {
    lines.push(`resolution: proposed by ${item.resolution.by}`);
  }
  if (item.resolution.state === 'resolved' && item.resolution.summary) {
    lines.push(`resolved: ${item.resolution.summary}`);
  }
  if (item.background) lines.push(`background: ${item.background}`);
  if (item.recommendation) lines.push(`recommendation: ${item.recommendation}`);
  if (item.impact) lines.push(`impact: ${item.impact}`);
  if (item.body) lines.push(`body: ${clip(item.body, 500)}`);
  if (item.otherFacts?.length) {
    lines.push('other_facts:', ...item.otherFacts.map((f) => `  - ${clip(f, 160)}`));
  }
  if (item.options) {
    lines.push('options:');
    for (const o of item.options) {
      lines.push(`  - ${o.id}: ${o.label}${o.description ? ` (${clip(o.description, 120)})` : ''}`);
    }
    if (item.allowOther) lines.push('  - (free-text "other" allowed)');
  }
  const thread = agentThread(item);
  const summarized = item.thread.length - thread.length;
  const omitted = thread.length - THREAD_TAIL;
  lines.push('thread:');
  if (summarized > 0) lines.push(`- (${summarized} earlier messages summarized)`);
  if (omitted > 0) lines.push(`- (${omitted} earlier messages omitted)`);
  lines.push(...thread.slice(-THREAD_TAIL).map(formatThreadMessage));
  return lines.join('\n');
}
