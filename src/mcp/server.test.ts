import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentActivity } from '../core/activity.js';
import { DomainError } from '../core/errors.js';
import { Inbox } from '../core/inbox.js';
import { SessionStore } from '../core/store.js';
import type { DeliveryMode } from '../core/types.js';
import { FLUSH_DELAY_MS } from '../hub/session.js';
import { createMcpServer } from '../test/mcp-server.js';
import type { FileReader } from './files.js';
import { CHANNEL_METHOD } from './server.js';
import type { UiController } from './tools.js';

interface Notification {
  method: string;
  params?: { content?: string; meta?: Record<string, string> };
}

const PRIORITY_DEFAULT = { priority: 'P2', priority_reason: 'Test card.' };

async function setup(mode: DeliveryMode = 'auto', readAttachment?: FileReader, autoOpen = true) {
  const store = new SessionStore({ session: { id: 's', name: 't', delivery: 'poll' } });
  const inbox = new Inbox(store, {
    mode,
    sessionId: 's',
    isLive: () => true,
    onStatus: (st) => store.updateSession({ delivery: st.delivery, listening: st.listening }),
  });
  const activity = new AgentActivity({
    onChange: (state) => store.updateSession({ activity: state }),
  });
  const opens: boolean[] = [];
  const ui: UiController = {
    ready: async () => {},
    ensureOpen: async ({ openBrowser }) => {
      opens.push(openBrowser);
      return openBrowser && autoOpen
        ? { url: 'http://127.0.0.1:1234', state: 'opened' }
        : { url: 'http://127.0.0.1:1234', state: 'manual', link: 'http://127.0.0.1:1234/#code=x' };
    },
  };
  const server = createMcpServer({
    store,
    inbox,
    ui,
    version: '0.0.0-test',
    activity,
    ...(readAttachment ? { readAttachment } : {}),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const notifications: Notification[] = [];
  client.fallbackNotificationHandler = async (n) => {
    notifications.push(n as Notification);
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const first = result.content[0];
    return { text: first?.type === 'text' ? first.text : '', isError: result.isError ?? false };
  };
  // Every new card needs a priority; tests that aren't about it get P2.
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'ask' && Array.isArray(args.items)) {
      args = { ...args, items: args.items.map((i) => ({ ...PRIORITY_DEFAULT, ...i })) };
    }
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const first = result.content[0];
    return { text: first?.type === 'text' ? first.text : '', isError: result.isError ?? false };
  };
  const flush = () => new Promise((r) => setTimeout(r, 10));
  return { store, activity, inbox, client, server, notifications, opens, call, raw, flush, ui };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

const ITEMS = [
  { id: 'port', kind: 'question', title: 'Which port?', background: 'Need it for config' },
  {
    id: 'db',
    kind: 'single_choice',
    title: 'Database?',
    background: 'Context for a cold reader.',
    options: [
      { id: 'pg', label: 'Postgres' },
      { id: 'lite', label: 'SQLite' },
    ],
    allow_other: true,
  },
];

describe('MCP server', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(async () => {
    await ctx.client.close();
  });

  it('declares the claude/channel capability and instructions', () => {
    expect(ctx.client.getServerCapabilities()?.experimental).toHaveProperty('claude/channel');
    expect(ctx.client.getInstructions()).toContain('reply');
    // Earlier sessions' cards: their answers wait until this session takes the card or polls.
    expect(ctx.client.getInstructions()).toContain(
      'their answers are not pushed to you until you reply on the card (which takes it over) or call `get_updates`',
    );
  });

  it('lists the tools', async () => {
    const { tools } = await ctx.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'ask',
        'get_updates',
        'hook_activity',
        'list_items',
        'reply',
        'resolve',
        'set_status',
        'summarize',
        'ui_link',
        'view_images',
      ].sort(),
    );
  });

  it('ask posts items, maps allow_other, and opens the UI', async () => {
    const res = await ctx.call('ask', { items: ITEMS });
    expect(res.isError).toBe(false);
    expect(res.text).toContain('Posted 2 item(s)');
    expect(ctx.store.get('db')?.allowOther).toBe(true);
    expect(ctx.opens).toEqual([true]);
  });

  it('ask reports validation and conflict errors as tool errors', async () => {
    const bad = await ctx.call('ask', {
      items: [{ id: 'x', kind: 'single_choice', title: 'T', background: 'B.' }],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('requires options');
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: '8080' });
    const dup = await ctx.call('ask', { items: [ITEMS[0]] });
    expect(dup).toMatchObject({ isError: true });
    expect(dup.text).toContain('already exists');
  });

  it('pushes a channel notification for each human reply', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('db', { choices: ['pg'], text: 'managed only' });
    await ctx.flush();
    const channel = ctx.notifications.filter((n) => n.method === CHANNEL_METHOD);
    expect(channel).toHaveLength(1);
    expect(channel[0]?.params?.meta).toMatchObject({
      item_id: 'db',
      kind: 'single_choice',
      event: 'reply',
    });
    expect(channel[0]?.params?.meta?.ack).toMatch(/^[0-9a-f]{16}$/);
    expect(channel[0]?.params?.content).toContain('Human chose: Postgres (pg)');
    expect(ctx.store.get('db')?.thread.at(-1)?.delivery).toBe('pushed');
  });

  it('holds answers while hooks say Claude is busy, and pushes them when it goes idle', async () => {
    await ctx.client.close();
    ctx = await setup('channel'); // a trusted channel: a push starts a turn
    await ctx.call('ask', { items: ITEMS });
    const hook = (state: 'busy' | 'idle') => ctx.call('hook_activity', { state });
    expect((await hook('busy')).text).toBe('{}');
    ctx.store.humanReply('db', { choices: ['pg'] });
    await ctx.flush();
    const channel = () => ctx.notifications.filter((n) => n.method === CHANNEL_METHOD);
    expect(channel()).toHaveLength(0); // held: a mid-turn push would read as "not from your user"
    expect(ctx.store.session.activity).toBe('busy');
    // The hook's own result never carries answers (it goes to the hook, not to Claude).
    expect((await hook('busy')).text).toBe('{}');
    expect(ctx.store.get('db')?.thread.at(-1)?.delivery).toBe('pending');
    await hook('idle');
    await ctx.flush();
    expect(channel()).toHaveLength(0); // a beat after idle, so the Stop hook has returned
    await new Promise((r) => setTimeout(r, FLUSH_DELAY_MS + 20));
    expect(channel()).toHaveLength(1);
    expect(channel()[0]?.params?.meta).toMatchObject({ item_id: 'db' });
    expect(ctx.store.session.activity).toBe('busy'); // the push starts a turn
    // Answers held while busy still ride along on Claude's next asyncPrompts call.
    ctx.store.humanReply('port', { text: '8080' });
    await ctx.flush();
    expect(channel()).toHaveLength(1);
    const res = await ctx.call('list_items', {});
    expect(res.text).toContain('8080');
    await hook('idle');
    await new Promise((r) => setTimeout(r, FLUSH_DELAY_MS + 20));
    expect(channel()).toHaveLength(1); // already delivered by that tool result: not pushed again
  });

  it('a push over an unconfirmed channel does not hold later answers', async () => {
    await ctx.call('ask', { items: ITEMS });
    await ctx.call('hook_activity', { state: 'idle' });
    ctx.store.humanReply('db', { choices: ['pg'] });
    await ctx.flush();
    // Claude may be idle without the channel: marking it busy would queue the next answer for nothing.
    expect(ctx.store.session.activity).toBe('idle');
    ctx.store.humanReply('port', { text: '8080' });
    await ctx.flush();
    expect(ctx.notifications.filter((n) => n.method === CHANNEL_METHOD)).toHaveLength(2);
  });

  it('never pushes the same message twice while a push is in flight', async () => {
    await ctx.client.close();
    ctx = await setup('channel');
    await ctx.call('ask', { items: ITEMS });
    await ctx.call('hook_activity', { state: 'idle' });
    ctx.store.humanReply('db', { choices: ['pg'] });
    ctx.activity.idle('human'); // same tick: the push has not completed yet
    await new Promise((r) => setTimeout(r, FLUSH_DELAY_MS + 20));
    expect(ctx.notifications.filter((n) => n.method === CHANNEL_METHOD)).toHaveLength(1);
  });

  it('reply with status=working keeps the card off the human list; set_status moves it back', async () => {
    await ctx.call('ask', { items: ITEMS });
    const r = await ctx.call('reply', {
      item_id: 'port',
      text: 'Using 8080 for now; building.',
      status: 'working',
      status_note: 'Building the config',
    });
    expect(r.text).toContain('Status: awaiting_agent');
    expect((await ctx.call('list_items', { item_id: 'port' })).text).toContain(
      'work: working: Building the config',
    );
    const back = await ctx.call('set_status', { item_id: 'port', status: 'needs_human' });
    expect(back.text).toContain('Status: awaiting_human');
    const blocked = await ctx.call('set_status', {
      item_id: 'port',
      status: 'blocked',
      blocked_by: 'db',
    });
    expect(blocked.text).toContain('blocked');
    const bad = await ctx.call('set_status', {
      item_id: 'port',
      status: 'working',
      blocked_by: 'db',
    });
    expect(bad.isError).toBe(true);
  });

  it('tells the agent which cards a resolved card was blocking (review #4)', async () => {
    await ctx.call('ask', { items: ITEMS });
    await ctx.call('set_status', { item_id: 'port', status: 'blocked', blocked_by: 'db' });
    ctx.store.resolve('db', 'human', 'propose');
    const res = await ctx.call('resolve', { item_id: 'db', action: 'accept' });
    expect(res.text).toContain('"port" was blocked by this card');
  });

  it('set_status result says where the card is, consistently (review #8)', async () => {
    await ctx.call('ask', { items: ITEMS });
    await ctx.call('resolve', { item_id: 'port', action: 'propose' });
    const r = await ctx.call('set_status', { item_id: 'port', status: 'working' });
    expect(r.text).toContain('marked working');
    expect(r.text).toContain('"Needs you"'); // an agent proposal is still the human's move
    expect(r.text).toContain('Status: awaiting_human');
  });

  it('meta keys are identifiers only (hyphenated keys are dropped by Claude Code)', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: '8080' });
    await ctx.flush();
    for (const key of Object.keys(ctx.notifications[0]?.params?.meta ?? {})) {
      expect(key).toMatch(/^[A-Za-z0-9_]+$/);
    }
  });

  it('reply with channel_ack confirms the channel and avoids duplicates', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'I did not understand, explain?' });
    await ctx.flush();
    const ack = ctx.notifications[0]?.params?.meta?.ack;
    expect(ctx.notifications[0]?.params?.content).toContain(`channel_ack="${ack}"`);
    const res = await ctx.call('reply', {
      item_id: 'port',
      text: 'It is the HTTP port.',
      channel_ack: ack,
    });
    expect(res.text).toContain('Status: awaiting_human');
    expect(res.text).not.toContain('not seen yet');
    expect(res.text).not.toContain('Pending human updates');
    expect(ctx.inbox.channelConfirmed).toBe(true);
    expect(ctx.store.session.delivery).toBe('channel_live');
  });

  it('reply surfaces a newer human message the agent has not seen', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'first' });
    await ctx.flush();
    const ack = ctx.notifications[0]?.params?.meta?.ack;
    ctx.store.humanReply('port', { text: 'actually, also this' });
    const res = await ctx.call('reply', { item_id: 'port', text: 'ok', channel_ack: ack });
    expect(res.text).toContain('not seen yet');
    expect(res.text).toContain('actually, also this');
  });

  it('never leaks the channel ack into tool results', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'x' });
    ctx.store.humanReply('db', { choices: ['pg'] });
    await ctx.flush();
    const outputs = [
      (await ctx.call('list_items')).text,
      (await ctx.call('reply', { item_id: 'db', text: 'noted' })).text,
    ];
    ctx.store.humanReply('db', { text: 'more' });
    outputs.push((await ctx.call('get_updates')).text);
    for (const out of outputs) expect(out).not.toMatch(/channel_ack=/);
  });

  it('piggybacks undelivered updates on unrelated tool results until confirmed', async () => {
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: '8080' });
    await ctx.flush();
    const res = await ctx.call('list_items', { status: 'awaiting_human' });
    expect(res.text).toContain('Pending human updates (1)');
    expect(res.text).toContain('[port] Which port?');
    // delivered now — not repeated
    expect((await ctx.call('list_items')).text).not.toContain('Pending human updates');
  });

  it('reply can update card fields', async () => {
    await ctx.call('ask', { items: ITEMS });
    await ctx.call('reply', {
      item_id: 'db',
      text: 'Added MySQL',
      update: {
        options: [
          { id: 'pg', label: 'Postgres' },
          { id: 'my', label: 'MySQL' },
        ],
        allow_other: false,
      },
    });
    const item = ctx.store.get('db');
    expect(item?.options?.map((o) => o.id)).toEqual(['pg', 'my']);
    expect(item?.allowOther).toBe(false);
    expect(item?.thread.at(-1)?.changes).toEqual(['options', 'allowOther']);
  });

  it('resolve runs the two-party protocol', async () => {
    await ctx.call('ask', { items: ITEMS });
    const proposed = await ctx.call('resolve', {
      item_id: 'port',
      action: 'propose',
      summary: '8080',
    });
    expect(proposed.text).toContain('waiting for the human');
    ctx.store.resolve('port', 'human', 'accept');
    await ctx.flush();
    const last = ctx.notifications.at(-1);
    expect(last?.params?.content).toContain('now resolved');
    const invalid = await ctx.call('resolve', { item_id: 'port', action: 'accept' });
    expect(invalid.isError).toBe(true);
  });

  it('get_updates long-polls until a human answers', async () => {
    await ctx.call('ask', { items: ITEMS });
    const pending = ctx.call('get_updates', { wait_seconds: 5 });
    setTimeout(() => ctx.store.humanReply('port', { text: '9090' }), 20);
    const res = await pending;
    expect(res.text).toContain('Human wrote:\n> 9090');
    expect(ctx.store.get('port')?.thread.at(-1)?.delivery).toBe('delivered');
  });

  it('get_updates with nothing pending says so', async () => {
    await ctx.call('ask', { items: ITEMS });
    expect((await ctx.call('get_updates')).text).toContain('2 item(s) are waiting on the human');
  });
});

describe('review fixes', () => {
  it('a cancelled call never swallows piggybacked updates', async () => {
    const ctx = await setup();
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'answer' });
    const ac = new AbortController();
    const pending = ctx.client
      .callTool({ name: 'get_updates', arguments: { wait_seconds: 0 } }, undefined, {
        signal: ac.signal,
      })
      .catch(() => null);
    ac.abort();
    await pending;
    await ctx.flush();
    expect((await ctx.call('get_updates')).text).toContain('answer');
    await ctx.client.close();
  });

  it('ask does not half-post when the web server cannot start', async () => {
    const ctx = await setup();
    let fail = true;
    ctx.ui.ready = async () => {
      if (fail) throw new Error('EADDRINUSE');
    };
    expect((await ctx.call('ask', { items: ITEMS })).isError).toBe(true);
    expect(ctx.store.list()).toHaveLength(0);
    fail = false;
    expect((await ctx.call('ask', { items: ITEMS })).isError).toBe(false);
    await ctx.client.close();
  });

  it('hands the agent the link to show the human when no browser is opened', async () => {
    const ctx = await setup('auto', undefined, false);
    const res = await ctx.call('ask', { items: ITEMS });
    expect(res.text).toContain('Show the human this link exactly as written');
    expect(res.text).toMatch(/^http:\/\/127\.0\.0\.1:1234\/#code=x$/m); // on its own line
    const link = await ctx.call('ui_link', {});
    expect(link.text).toContain('#code=x');
    await ctx.client.close();
  });

  it('rejects unknown keys instead of silently ignoring them', async () => {
    const ctx = await setup();
    await ctx.call('ask', { items: ITEMS });
    const res = await ctx.call('reply', {
      item_id: 'db',
      text: 'x',
      update: { allowOther: false },
    });
    expect(res.isError).toBe(true);
    await ctx.client.close();
  });

  it('requires a background, with a message that says what to write', async () => {
    const ctx = await setup();
    const res = await ctx.call('ask', { items: [{ id: 'x', kind: 'question', title: 'Port?' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('background is required');
    const blank = await ctx.call('ask', {
      items: [{ id: 'x', kind: 'question', title: 'Port?', background: '  ' }],
    });
    expect(blank.text).toContain('background is required');
    await ctx.client.close();
  });

  it('posts thin cards anyway, with notes, and lets the agent re-post them', async () => {
    const ctx = await setup();
    const thin = await ctx.call('ask', {
      items: [{ id: 'q', kind: 'question', title: 'Use option B?', background: 'As discussed.' }],
    });
    expect(thin.isError).toBe(false);
    expect(thin.text).toContain('Notes for a reader who has not seen this conversation');
    expect(thin.text).toMatch(/- q: says "(option B|As discussed)"/);
    expect(thin.text).toContain('call ask again with the same id');
    const fixed = await ctx.call('ask', {
      items: [
        {
          id: 'q',
          kind: 'question',
          title: 'Should the export job retry failed uploads?',
          background:
            'The nightly export uploads files to the archive bucket. Today a failed upload is skipped and never retried.',
          other_facts: ['Not checked: how often uploads fail.'],
        },
      ],
    });
    expect(fixed.text).toContain('(replaced the earlier version)');
    expect(fixed.text).not.toContain('Notes for a reader');
    expect(ctx.store.get('q')?.otherFacts).toEqual(['Not checked: how often uploads fail.']);
    expect((await ctx.call('list_items')).text).toContain('other_facts:');
    await ctx.client.close();
  });

  it('reply can update the shown and folded text', async () => {
    const ctx = await setup();
    await ctx.call('ask', { items: ITEMS });
    const res = await ctx.call('reply', {
      item_id: 'port',
      text: 'Added what I found.',
      update: { recommendation: 'Use 8080.', other_facts: ['Port 80 needs root.'] },
    });
    expect(res.text).toContain('updated recommendation, other_facts');
    expect(ctx.store.get('port')?.otherFacts).toEqual(['Port 80 needs root.']);
    const blank = await ctx.call('reply', {
      item_id: 'port',
      text: 'x',
      update: { background: ' ' },
    });
    expect(blank.isError).toBe(true); // required on post, so it can't be removed
    const cleared = await ctx.call('reply', {
      item_id: 'port',
      text: 'Dropped my suggestion.',
      update: { recommendation: '', impact: '' }, // impact was never set: not a change
    });
    expect(cleared.text).toContain('(updated recommendation)');
    expect(ctx.store.get('port')?.recommendation).toBeUndefined();
    await ctx.client.close();
  });

  it("keeps the ask description and server instructions inside Claude Code's 4,096-character cut", async () => {
    const ctx = await setup();
    const { tools } = await ctx.client.listTools();
    const ask = tools.find((t) => t.name === 'ask');
    expect(ask?.description?.length).toBeLessThan(4096);
    expect(ctx.client.getInstructions()?.length).toBeLessThan(4096);
    await ctx.client.close();
  });

  it('ask and reply take a priority with its reason; the agent sees the human override and pin', async () => {
    const ctx = await setup();
    const posted = await ctx.call('ask', {
      items: [{ ...ITEMS[0], priority: 'P2', priority_reason: 'Needed for the config' }],
    });
    expect(posted.isError).toBe(false);
    expect(posted.text).toContain(
      'port (question): Which port? (priority P2: Needed for the config)',
    );
    expect(ctx.store.get('port')?.agentPriority).toMatchObject({
      level: 2,
      reason: 'Needed for the config',
    });

    const replied = await ctx.call('reply', {
      item_id: 'port',
      text: 'It blocks the deploy now.',
      update: { priority: 'P1', priority_reason: 'Blocks the deploy' },
    });
    expect(replied.text).toContain('updated priority');
    expect(replied.text).toContain('Card: priority P1: Blocks the deploy.');
    expect(ctx.store.get('port')?.agentPriority?.level).toBe(1);

    ctx.store.setHumanPriority('port', 3);
    ctx.store.setPinned('port', true);
    const override = 'priority P3 (the human set it; yours is P1: Blocks the deploy)';
    const listed = await ctx.call('list_items', { item_id: 'port' });
    expect(listed.text).toContain(
      `### [port] Which port?  (question)  (${override}; pinned by the human)`,
    );
    expect(listed.text).toContain('You replied (updated priority → P1: Blocks the deploy)');

    // Every result shows the human's override, not only list_items.
    const again = await ctx.call('reply', { item_id: 'port', text: 'Still waiting.' });
    expect(again.text).toContain(`Card: ${override}; pinned by the human.`);

    ctx.store.setLater('port', true);
    const aside = await ctx.call('list_items', { item_id: 'port' });
    expect(aside.text).toContain('pinned by the human; put aside for later by the human)');
    await ctx.client.close();
  });

  it('a re-post shows the human override and pin that it kept', async () => {
    const ctx = await setup();
    await ctx.call('ask', { items: [ITEMS[0]] });
    ctx.store.setHumanPriority('port', 3);
    ctx.store.setPinned('port', true);
    const reposted = await ctx.call('ask', {
      items: [{ ...ITEMS[0], priority: 'P1', priority_reason: 'Blocks the deploy' }],
    });
    expect(reposted.text).toContain(
      '- port (question): Which port? (priority P3 (the human set it; yours is P1: Blocks the deploy); pinned by the human) (replaced the earlier version)',
    );
    await ctx.client.close();
  });

  it('a human event names the card with its priority and pin', async () => {
    const ctx = await setup();
    await ctx.call('ask', {
      items: [{ ...ITEMS[0], priority: 'P1', priority_reason: 'Blocks the deploy' }],
    });
    ctx.store.setHumanPriority('port', 2);
    ctx.store.setPinned('port', true);
    ctx.store.humanReply('port', { text: '8080' });
    await ctx.flush();
    const pushed = ctx.notifications.filter((n) => n.method === CHANNEL_METHOD);
    expect(pushed[0]?.params?.content).toContain(
      '[port] Which port?  (question)  (priority P2 (the human set it; yours is P1: Blocks the deploy); pinned by the human)',
    );
    await ctx.client.close();
  });

  it('declares priority in the ask and reply schemas', async () => {
    const ctx = await setup();
    const { tools } = await ctx.client.listTools();
    const ask = tools.find((t) => t.name === 'ask');
    const reply = tools.find((t) => t.name === 'reply');
    type Prop = { enum?: string[]; description?: string };
    const schemaOf = (t: typeof ask) =>
      (t?.inputSchema.properties ?? {}) as Record<string, unknown>;
    const item = (schemaOf(ask).items as { items: { properties: Record<string, Prop> } }).items
      .properties;
    expect(item.priority?.enum).toEqual(['P1', 'P2', 'P3']);
    expect(item.priority?.description).toContain('P1');
    expect(item.priority_reason?.description).toBeTruthy();
    const update = (schemaOf(reply).update as { properties: Record<string, Prop> }).properties;
    expect(update.priority?.enum).toEqual(['P1', 'P2', 'P3']);
    expect(update.priority_reason).toBeDefined();
    expect(ctx.client.getInstructions()).toContain('priority');
    await ctx.client.close();
  });

  it('priority and priority_reason go together', async () => {
    const ctx = await setup();
    const noReason = await ctx.raw('ask', { items: [{ ...ITEMS[0], priority: 'P1' }] });
    expect(noReason.isError).toBe(true);
    expect(noReason.text).toContain('priority_reason');
    const noLevel = await ctx.raw('ask', { items: [{ ...ITEMS[0], priority_reason: 'Why' }] });
    expect(noLevel.isError).toBe(true);
    // A new card always needs one: the human sees P1-P3 on every card.
    const none = await ctx.raw('ask', { items: [ITEMS[0]] });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('priority is required');
    expect(none.text.match(/priority is required/g)).toHaveLength(1);
    const wrong = await ctx.raw('ask', {
      items: [{ ...ITEMS[0], priority: 'high', priority_reason: 'Why' }],
    });
    expect(wrong.text).toContain('priority must be "P1", "P2" or "P3"');
    const long = await ctx.raw('ask', {
      items: [{ ...ITEMS[0], priority: 'P1', priority_reason: 'x'.repeat(500) }],
    });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('one short line (at most');
    expect(long.text).not.toContain('priority is required');
    expect(ctx.store.get('port')).toBeUndefined();
    await ctx.call('ask', { items: [ITEMS[0]] });
    expect(ctx.store.get('port')?.agentPriority?.level).toBe(2);
    const replyNoReason = await ctx.call('reply', {
      item_id: 'port',
      text: 'Raising it.',
      update: { priority: 'P1' },
    });
    expect(replyNoReason.isError).toBe(true);
    expect(replyNoReason.text).toContain('priority_reason');
    expect(ctx.store.get('port')?.agentPriority?.level).toBe(2);
    await ctx.client.close();
  });

  it('speaks snake_case in validation errors', async () => {
    const ctx = await setup();
    const res = await ctx.call('ask', {
      items: [
        {
          id: 'x',
          kind: 'question',
          title: 'T',
          background: 'Context for a cold reader.',
          allow_other: true,
        },
      ],
    });
    expect(res.text).toContain('allow_other');
    expect(res.text).not.toContain('allowOther');
    await ctx.client.close();
  });

  it('pending updates come first in a tool result', async () => {
    const ctx = await setup('poll');
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'first!' });
    const res = await ctx.call('list_items');
    expect(res.text.startsWith('Pending human updates (1)')).toBe(true);
    await ctx.client.close();
  });

  it('instructions and capabilities follow the delivery mode', async () => {
    const poll = await setup('poll');
    expect(poll.client.getServerCapabilities()?.experimental).toBeUndefined();
    expect(poll.client.getInstructions()).toContain('do NOT arrive on their own');
    // A partial answer to a choice card: narrow what's left, don't re-offer it all.
    expect(poll.client.getInstructions()).toContain('narrow its options to what is still open');
    const res = await poll.call('ask', { items: ITEMS });
    expect(res.text).toContain('get_updates(wait_seconds=300)');
    await poll.client.close();
  });
});

describe('attachments', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  const reader: FileReader = async (path) => {
    if (path === 'missing.png')
      throw new DomainError('invalid', 'Attachment not found: missing.png');
    return { name: path, bytes: PNG };
  };

  it('ask and reply attach images; results mention them', async () => {
    const ctx = await setup('poll', reader);
    const res = await ctx.call('ask', {
      items: [
        {
          id: 'bench',
          kind: 'result',
          title: 'Bench',
          background: 'Context for a cold reader.',
          attachments: ['chart.png'],
        },
      ],
    });
    expect(res.text).toContain('[1 image(s)]');
    expect(ctx.store.get('bench')?.thread[0]?.attachments?.[0]?.mime).toBe('image/png');
    await ctx.call('reply', { item_id: 'bench', text: 'Zoomed in.', attachments: ['zoom.png'] });
    expect((await ctx.call('list_items')).text).toContain('[images: zoom.png]');
    await ctx.client.close();
  });

  it('failed posts give their images back (no budget leak)', async () => {
    const big = new Uint8Array(4 * 1024 * 1024);
    big.set(PNG);
    const bigReader: FileReader = async (path) => {
      if (path === 'not-image.png') return { name: path, bytes: new Uint8Array([1, 2, 3]) };
      return { name: path, bytes: big };
    };
    const ctx = await setup('poll', bigReader);
    await ctx.call('ask', { items: [{ id: 'dup', kind: 'result', title: 'D', background: 'B.' }] });
    ctx.store.humanReply('dup', { verdict: 'acknowledge' });
    for (let i = 0; i < 15; i++) {
      const res = await ctx.call('ask', {
        items: [
          {
            id: 'dup',
            kind: 'result',
            title: 'D',
            background: 'Context for a cold reader.',
            attachments: ['a.png'],
          },
        ],
      });
      expect(res.text).toContain('already exists');
    }
    // an image that fails the check stores nothing, even after a good one
    const mixed = await ctx.call('ask', {
      items: [
        {
          id: 'm',
          kind: 'result',
          title: 'M',
          background: 'Context for a cold reader.',
          attachments: ['ok.png', 'not-image.png'],
        },
      ],
    });
    expect(mixed.text).toContain('not a PNG');
    const ok = await ctx.call('ask', {
      items: [
        {
          id: 'fresh',
          kind: 'result',
          title: 'F',
          background: 'Context for a cold reader.',
          attachments: ['a.png'],
        },
      ],
    });
    expect(ok.isError).toBe(false);
    await ctx.client.close();
  });

  it('caps images per call', async () => {
    const ctx = await setup('poll', reader);
    const items = [0, 1, 2].map((n) => ({
      id: `i${n}`,
      kind: 'result',
      title: 'T',
      background: 'B.',
      attachments: ['1.png', '2.png', '3.png', '4.png', '5.png'],
    }));
    const res = await ctx.call('ask', { items });
    expect(res.text).toContain('At most 12 images per call');
    expect(ctx.store.list()).toHaveLength(0);
    await ctx.client.close();
  });

  it('a bad path fails the whole call and posts nothing', async () => {
    const ctx = await setup('poll', reader);
    const res = await ctx.call('ask', {
      items: [
        {
          id: 'a',
          kind: 'result',
          title: 'A',
          background: 'Context for a cold reader.',
          attachments: ['chart.png'],
        },
        {
          id: 'b',
          kind: 'result',
          title: 'B',
          background: 'Context for a cold reader.',
          attachments: ['missing.png'],
        },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('missing.png');
    expect(ctx.store.list()).toHaveLength(0);
    await ctx.client.close();
  });
});

describe('poll mode', () => {
  it('a timed-out wait tells the agent how to avoid going silent', async () => {
    const ctx = await setup('poll');
    await ctx.call('ask', { items: ITEMS });
    const res = await ctx.call('get_updates', { wait_seconds: 0 });
    expect(res.text).toContain('get_updates(wait_seconds=300) again');
    expect(res.text).toContain('when they next message you');
    await ctx.client.close();
  });

  it('never pushes channel notifications', async () => {
    const ctx = await setup('poll');
    await ctx.call('ask', { items: ITEMS });
    ctx.store.humanReply('port', { text: 'x' });
    await ctx.flush();
    expect(ctx.notifications.filter((n) => n.method === CHANNEL_METHOD)).toHaveLength(0);
    expect(ctx.store.session.delivery).toBe('poll');
    await ctx.client.close();
  });
});
