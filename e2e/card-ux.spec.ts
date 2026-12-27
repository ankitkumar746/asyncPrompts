/**
 * Card ergonomics: renaming, folding by a click on the top (full screen by a
 * double-click), wide content that wraps,
 * a long thread that scrolls inside its card, and the terminal reading style.
 */

import { DEMO_ITEMS, startDemo } from '../scripts/demo-agent.js';
import { expect, type Page, test } from './test.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
});
test.afterEach(async () => {
  await demo.close();
});

const [FIRST = 'guest-cart'] = DEMO_ITEMS.map((i) => i.id);
const byId = (page: Page, id: string) => page.locator(`[data-item="${id}"]`);

async function open(page: Page) {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
  // Let the cards finish rising in before aiming at them.
  await page.waitForTimeout(1200);
}

test('a renamed card keeps your name across reloads and Claude rewrites', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Cart merge rule');
  await page.keyboard.press('Enter');
  await expect(card.getByRole('heading', { name: 'Cart merge rule' })).toBeVisible();
  expect(demo.store.get(FIRST)?.humanTitle).toBe('Cart merge rule');

  demo.store.agentReply(FIRST, { text: 'Reworded.', update: { title: 'Guest cart on login?' } });
  await page.reload();
  await expect(card.getByRole('heading', { name: 'Cart merge rule' })).toBeVisible();

  // Esc cancels; "Use Claude's title" goes back to Claude's.
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.type('throwaway');
  await page.keyboard.press('Escape');
  await expect(card.getByRole('heading', { name: 'Cart merge rule' })).toBeVisible();
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await card.getByRole('button', { name: /Claude’s title/ }).click();
  await expect(card.getByRole('heading', { name: 'Guest cart on login?' })).toBeVisible();
  expect(demo.store.get(FIRST)?.humanTitle).toBeUndefined();
});

/** A point on the blank part of a card's top strip, between the badge and the meta. */
async function topStrip(page: Page, scope: ReturnType<Page['locator']>) {
  const box = await scope.locator('.card__top').first().boundingBox();
  if (!box) throw new Error('no top strip');
  return { x: box.x + box.width * 0.4, y: box.y + box.height / 2 };
}

test('clicking the top of a card folds it, and clicking the row opens it', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const at = await topStrip(page, card);
  await page.mouse.click(at.x, at.y);
  await expect(card).toHaveClass(/card--folded/);
  await page.waitForTimeout(700); // the fold animation

  const folded = await card.boundingBox();
  if (!folded) throw new Error('no card');
  await page.mouse.click(folded.x + folded.width * 0.5, folded.y + folded.height / 2);
  await expect(card).not.toHaveClass(/card--folded/);
  await page.waitForTimeout(700);
  await expect(card).not.toHaveClass(/card--folded/);

  // Clicking the title (to select a word) does not fold.
  await card.getByRole('heading').first().click();
  await card.getByRole('heading').first().dblclick();
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('double-clicking the top opens full screen, and double-clicking its top comes back', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  const dialog = page.getByRole('dialog');
  let at = await topStrip(page, card);
  await page.mouse.dblclick(at.x, at.y);
  await expect(dialog).toBeVisible();
  // Nothing got selected, and the first click did not fold the card.
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
  await page.waitForTimeout(500);
  await expect(dialog).toBeVisible();

  at = await topStrip(page, dialog);
  await page.mouse.dblclick(at.x, at.y);
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
  await expect(dialog).toHaveCount(0);

  // A single click on the sheet's top does nothing.
  await card.getByRole('button', { name: 'Full screen' }).click();
  at = await topStrip(page, dialog);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  await expect(dialog).toBeVisible();
});

test('a slow double-click on the top still opens full screen, unfolded', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const at = await topStrip(page, card);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await expect(card).toHaveClass(/card--folded/); // the first click's fold ran
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).not.toHaveClass(/card--folded/);
});

test('a triple-click on the top opens full screen and presses nothing in it', async ({ page }) => {
  await open(page);
  const card = byId(page, 'payment-provider');
  const dialog = page.getByRole('dialog');
  const at = await topStrip(page, card);
  await page.mouse.click(at.x, at.y, { clickCount: 3 });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
  // And back: the third click doesn't land on the list behind.
  const sheetTop = await topStrip(page, dialog);
  await page.mouse.click(sheetTop.x, sheetTop.y, { clickCount: 3 });
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(demo.store.get('payment-provider')?.resolution.state).toBe('open');
});

test('a click that closes a menu or leaves a field does not fold the card', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const at = await topStrip(page, card);
  // Leaving the answer field.
  await card.getByRole('textbox').first().click();
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
  // Closing the priority menu.
  await card.locator('.prio').first().click();
  await expect(card.locator('.prio-menu')).toBeVisible();
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
  // A shift-click.
  await page.keyboard.down('Shift');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
});

test('with a field focused, a double-click on the top still opens full screen', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  const dialog = page.getByRole('dialog');
  await card.getByRole('textbox').first().fill('half an answer');
  const at = await topStrip(page, card);
  await page.mouse.dblclick(at.x, at.y);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').first().click();
  const sheetTop = await topStrip(page, dialog);
  await page.mouse.dblclick(sheetTop.x, sheetTop.y);
  await expect(dialog).toHaveCount(0);
  await expect(card).not.toHaveClass(/card--folded/);
});

test('a click on the top after picking an option folds the card', async ({ page }) => {
  await open(page);
  const card = byId(page, 'payment-provider');
  await card.getByText('Stripe', { exact: true }).click();
  const at = await topStrip(page, card);
  await page.mouse.click(at.x, at.y);
  await expect(card).toHaveClass(/card--folded/);
});

test('clicking into the card right after its top cancels the fold', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const at = await topStrip(page, card);
  await page.mouse.click(at.x, at.y);
  await card.getByRole('textbox').first().click();
  await page.waitForTimeout(500);
  await expect(card).not.toHaveClass(/card--folded/);
});

test('double-clicking the fold chevron folds and opens, without full screen', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('button', { name: 'Fold card to one line' }).dblclick();
  await page.waitForTimeout(700);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a click anywhere on a folded card opens it, its margin too', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('button', { name: 'Fold card to one line' }).click();
  await page.waitForTimeout(700);
  const box = await card.boundingBox();
  if (!box) throw new Error('no card');
  await page.mouse.click(box.x + box.width / 2, box.y + 6);
  await expect(card).not.toHaveClass(/card--folded/);
});

test('folding by a click does not take focus from the field you moved to', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const other = byId(page, 'payment-provider');
  const at = await topStrip(page, card);
  await page.mouse.click(at.x, at.y);
  await other.getByRole('textbox').first().click();
  await page.keyboard.type('hello');
  await expect(card).toHaveClass(/card--folded/);
  await page.keyboard.type(' there');
  await expect(other.getByRole('textbox').first()).toHaveValue('hello there');
});

test('wide tables and long code lines wrap inside the card', async ({ page }) => {
  demo.store.agentReply(FIRST, {
    text: [
      '| Option | What it does | Path | Cost |',
      '|---|---|---|---:|',
      '| Keep | Keeps the old behaviour exactly as it is today, including the retry loop that sometimes double-charges customers | `src/checkout/payments/providers/legacy/retry-handler.ts` | 3 days |',
      '',
      '```ts',
      'export async function handlePaymentNotice(notice: PaymentNotice, store: OrderStore, logger: Logger, options: { retries: number; backoffMs: number }) {}',
      '```',
    ].join('\n'),
  });
  await open(page);
  const card = byId(page, FIRST);
  const table = card.locator('.table-wrap');
  const pre = card.locator('.prose pre');
  await expect(table).toBeVisible();
  for (const el of [table, pre]) {
    const { client, scroll } = await el.evaluate((n) => ({
      client: n.clientWidth,
      scroll: n.scrollWidth,
    }));
    expect(scroll).toBeLessThanOrEqual(client);
  }
  // Short cells keep their words on one line; headers too.
  const lines = (name: string) =>
    card.getByRole('cell', { name }).evaluate((n) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
  expect(await lines('3 days')).toBe(1);
  // The long cell did wrap.
  expect(await lines('Keeps the old behaviour')).toBeGreaterThan(1);
});

test('a long thread scrolls inside its card; the answer box stays put', async ({ page }) => {
  for (let i = 1; i <= 5; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, {
      text: `Answer ${i}.\n\nA paragraph long enough to make the thread tall.\n\n- one\n- two\n- three`,
    });
  }
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  const field = card.getByRole('textbox').first();
  const state = () =>
    conversation.evaluate((el) => ({
      top: el.scrollTop,
      max: el.scrollHeight - el.clientHeight,
    }));
  // It opens at the newest message, and the card fits the screen.
  const first = await state();
  expect(first.max).toBeGreaterThan(200);
  expect(first.top).toBeGreaterThan(first.max - 30);
  const cardBox = await card.boundingBox();
  expect(cardBox?.height).toBeLessThan(900 - 72);

  await card.scrollIntoViewIfNeeded();
  await field.click();
  const fieldTop = await field.evaluate((n) => n.getBoundingClientRect().top);
  const pageY = await page.evaluate(() => scrollY);
  const box = await conversation.boundingBox();
  if (!box) throw new Error('no conversation');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await state()).top).toBeLessThan(first.top - 100);
  // Reading back moved the thread, not the page or the answer box.
  expect(await page.evaluate(() => scrollY)).toBe(pageY);
  expect(await field.evaluate((n) => n.getBoundingClientRect().top)).toBeCloseTo(fieldTop, 0);
  await expect(field).toBeFocused();

  // A new message arrives while you read back: you stay where you are.
  const reading = (await state()).top;
  demo.store.agentReply(FIRST, { text: 'Another note.' });
  await expect(card.getByText('Another note.')).toBeAttached();
  expect((await state()).top).toBeCloseTo(reading, 0);
});

test('a card says when it was created, and once Claude changed it when that was', async ({
  page,
}) => {
  await open(page);
  const time = byId(page, FIRST).locator('.card__time');
  await expect(time).toHaveText(/^Created \S/);
  const created = (await time.textContent()) ?? '';
  await time.hover();
  await page.waitForTimeout(700);
  await expect(page.locator('.tooltip')).toBeHidden();
  demo.store.humanReply(FIRST, { text: 'Tell me more.' });
  await expect(byId(page, FIRST)).toContainText('Tell me more.');
  await expect(byId(page, FIRST).locator('.card__time')).toHaveText(created);
  demo.store.agentReply(FIRST, { text: 'Here is more.' });
  await expect(time).toHaveText(/^Updated \S/);
  await time.hover();
  await expect(page.locator('.tooltip')).toHaveText(created);
});

test('the buttons at the top of a card stay in it, however narrow the window is', async ({
  page,
}) => {
  // Of yesterday, which is the longest a time gets.
  const day = 24 * 60 * 60 * 1000;
  await page.clock.setFixedTime(Date.now() + day);
  demo.store.agentReply(FIRST, { text: 'Here is more.' });
  await open(page);
  const card = byId(page, FIRST);
  await expect(card.locator('.card__time')).toHaveText(/^Updated .+, /);
  for (const width of [360, 421, 480, 560, 641, 720]) {
    await page.setViewportSize({ width, height: 760 });
    await expect
      .poll(() =>
        card.evaluate((el) => {
          const parts = [...el.querySelectorAll('.card__top *')];
          const right = Math.max(...parts.map((part) => part.getBoundingClientRect().right));
          return right - el.getBoundingClientRect().right;
        }),
      )
      .toBeLessThan(0);
  }
});

test('a long card offers to scroll to its end, a shorter one does not', async ({ page }) => {
  const [, SECOND = ''] = DEMO_ITEMS.map((i) => i.id);
  const body = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
  demo.store.agentReply(FIRST, { text: `${body}\n\nThe last words.` });
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  const toEnd = card.getByRole('button', { name: 'Scroll to end' });
  const left = () =>
    conversation.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  // At the end there is nowhere to go.
  await expect.poll(left).toBeLessThan(24);
  await expect(toEnd).toBeHidden();
  await expect(byId(page, SECOND).getByRole('button', { name: 'Scroll to end' })).toBeHidden();

  for (const isFull of [false, true]) {
    if (isFull) await card.getByRole('button', { name: 'Full screen' }).click();
    const shown = isFull ? page.getByRole('dialog') : card;
    const text = shown.locator('.conversation');
    const button = shown.getByRole('button', { name: 'Scroll to end' });
    // What scrolls while the card is being laid out isn't you, and is undone.
    await expect(async () => {
      await text.evaluate((el) => el.scrollTo(0, 0));
      await expect(button).toBeVisible({ timeout: 300 });
    }).toPass();
    // It lies over the text's lower edge, above the answer, and moves neither.
    const [over, room, answer] = [
      await button.boundingBox(),
      await text.boundingBox(),
      await shown.locator('.card__side').boundingBox(),
    ];
    if (!over || !room || !answer) throw new Error('missing parts');
    expect(over.y).toBeGreaterThan(room.y + room.height / 2);
    expect(over.y + over.height).toBeLessThanOrEqual(answer.y + 1);
    await button.click();
    await expect
      .poll(() => text.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(24);
    await expect(button).toBeHidden();
    expect((await text.boundingBox())?.height).toBeCloseTo(room.height, 0);
  }
});

test('the terminal reading style sets Claude’s words in monospace and stays on', async ({
  page,
}) => {
  await open(page);
  const background = byId(page, FIRST).locator('.card__background');
  const family = () => background.evaluate((n) => getComputedStyle(n).fontFamily);
  expect(await family()).toContain('Newsreader');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('group', { name: 'Claude’s text' })
    .getByText('Terminal', { exact: true })
    .click();
  expect(await family()).toContain('Plex Mono');
  await page.reload();
  expect(await family()).toContain('Plex Mono');
});

test('a rename ends quietly when you click elsewhere, and keeps what you type', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.type('Cart rule <b>2*3*4</b>');
  const answer = card.getByRole('textbox', { name: /answer|reply/i }).first();
  await answer.click();
  await page.keyboard.type('hello world');
  await expect(answer).toHaveValue('hello world');
  await expect(answer).toBeFocused();
  // Shown exactly as typed, not as Markdown or HTML.
  await expect(card.getByRole('heading', { name: 'Cart rule <b>2*3*4</b>' })).toBeVisible();
});

test('"Use Claude’s title" is reachable with Tab', async ({ page }) => {
  demo.store.renameItem(FIRST, 'Mine');
  await open(page);
  const card = byId(page, FIRST);
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button', { name: /Claude’s title/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('heading', { name: /guest/i })).toBeVisible();
  expect(demo.store.get(FIRST)?.humanTitle).toBeUndefined();
});

test('a rename in progress survives the card moving section', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.type('Half typed');
  demo.store.agentReply(FIRST, { text: 'On it.', work: { state: 'working' } });
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  const field = card.getByRole('textbox', { name: 'Your name for this card' });
  await expect(field).toHaveValue('Half typed');
  await expect(field).toBeFocused();
  await page.keyboard.type(' name');
  await page.keyboard.press('Enter');
  await expect(card.getByRole('heading', { name: 'Half typed name' })).toBeVisible();
});

test('double-clicking a folded card opens it full screen and presses nothing', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  const dialog = page.getByRole('dialog');
  await card.getByRole('button', { name: 'Fold card to one line' }).click();
  await expect(card).toHaveClass(/card--folded/);
  await page.waitForTimeout(700);
  const box = await card.boundingBox();
  if (!box) throw new Error('no card');
  // Across where "Mark resolved" and the fold chevron sit once it is open.
  for (const fx of [0.82, 0.88, 0.95]) {
    await page.mouse.dblclick(box.x + box.width * fx, box.y + box.height / 2);
    await expect(dialog).toBeVisible();
    expect(demo.store.get(FIRST)?.resolution.state).toBe('open');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card).not.toHaveClass(/card--folded/);
    await card.getByRole('button', { name: 'Fold card to one line' }).click();
    await page.waitForTimeout(700);
  }
});

test('the conversation follows the newest message while the answer box grows', async ({ page }) => {
  for (let i = 1; i <= 5; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, {
      text: `Answer ${i}.\n\nA paragraph long enough to make the thread tall.\n\n- one\n- two`,
    });
  }
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  const gap = () => conversation.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await card.scrollIntoViewIfNeeded();
  const field = card.getByRole('textbox').first();
  await field.click();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Enter');
  await expect.poll(gap).toBeLessThan(2);
  demo.store.agentReply(FIRST, { text: 'Newest.' });
  await expect(card.getByText('Newest.')).toBeAttached();
  await expect.poll(gap).toBeLessThan(2);
});

test('a long question with no replies opens at its start, scrolls inside, and keeps its answer in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  demo.store.postItems(
    [
      {
        id: 'long-q',
        kind: 'question',
        title: 'A long question?',
        background: 'Background sentence that goes on. '.repeat(40),
      },
    ],
    demo.sessionId,
  );
  await open(page);
  const card = byId(page, 'long-q');
  const conversation = card.locator('.conversation');
  expect(await conversation.evaluate((el) => el.scrollTop)).toBe(0);
  expect(await conversation.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(card.getByRole('button', { name: 'Send' })).toBeInViewport();
});

test('reading back survives the card moving section', async ({ page }) => {
  for (let i = 1; i <= 5; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, {
      text: `Answer ${i}.\n\nA paragraph long enough to make the thread tall.\n\n- one\n- two`,
    });
  }
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  await card.scrollIntoViewIfNeeded();
  const box = await conversation.boundingBox();
  if (!box) throw new Error('no conversation');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(400);
  const reading = card.getByText('Follow-up 4?');
  const offset = () =>
    reading.evaluate(
      (n) =>
        n.getBoundingClientRect().top -
        (n.closest('.conversation') as HTMLElement).getBoundingClientRect().top,
    );
  const before = await offset();
  demo.store.setWork(FIRST, { state: 'working' });
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  await page.waitForTimeout(800);
  expect(Math.abs((await offset()) - before)).toBeLessThan(12);
});

const diagram = (n: number) =>
  `Step ${n}:\n\n\`\`\`mermaid\nflowchart TD\n  A${n}[Start] --> B${n}[Middle]\n  B${n} --> C${n}[Next]\n  C${n} --> D${n}[End]\n\`\`\``;

test('late content (diagrams) does not lose the newest message', async ({ page }) => {
  for (let i = 1; i <= 3; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, { text: diagram(i) });
  }
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  await expect(card.locator('.diagram__canvas').last()).toBeAttached();
  const gap = () => conversation.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(gap).toBeLessThan(2);
  demo.store.agentReply(FIRST, { text: diagram(4) });
  await expect.poll(() => card.locator('.diagram__canvas').count()).toBe(4);
  await expect.poll(gap).toBeLessThan(2);
});

test('reading back with diagrams survives a section move', async ({ page }) => {
  for (let i = 1; i <= 4; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, { text: diagram(i) });
  }
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  await expect.poll(() => card.locator('.diagram__canvas').count()).toBe(4);
  await card.scrollIntoViewIfNeeded();
  const box = await conversation.boundingBox();
  if (!box) throw new Error('no conversation');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(400);
  const reading = card.getByText('Follow-up 3?');
  const offset = () =>
    reading.evaluate(
      (n) =>
        n.getBoundingClientRect().top -
        (n.closest('.conversation') as HTMLElement).getBoundingClientRect().top,
    );
  const before = await offset();
  demo.store.setWork(FIRST, { state: 'working' });
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  await expect.poll(() => card.locator('.diagram__canvas').count()).toBe(4);
  await page.waitForTimeout(800);
  expect(Math.abs((await offset()) - before)).toBeLessThan(12);
});

test('opening the evidence, then sending, shows what you sent', async ({ page }) => {
  await open(page);
  const card = byId(page, 'drop-coupons');
  await card.scrollIntoViewIfNeeded();
  await card.getByRole('button', { name: /^More/ }).click();
  await card.getByRole('textbox').first().fill('Go ahead.');
  await card.getByRole('button', { name: /^Send/ }).first().click();
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  const conversation = card.locator('.conversation');
  await expect
    .poll(() => conversation.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(2);
});

test('a slow double-click on a folded card opens it full screen, pressing nothing', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('button', { name: 'Fold card to one line' }).click();
  await page.waitForTimeout(700);
  const box = await card.boundingBox();
  if (!box) throw new Error('no card');
  await page.mouse.move(box.x + box.width * 0.88, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(700);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(demo.store.get(FIRST)?.resolution.state).toBe('open');
});

test('a rename that shortens the title does not swallow the click that ended it', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('textbox').first().fill('Merge them.');
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.type('Cart');
  await card.getByRole('button', { name: /^Send/ }).first().click();
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  await expect(card.getByRole('heading', { name: 'Cart' })).toBeVisible();
});

async function tallThread() {
  for (let i = 1; i <= 5; i++) {
    demo.store.humanReply(FIRST, { text: `Follow-up ${i}?` });
    demo.store.agentReply(FIRST, {
      text: `Answer ${i}.\n\nA paragraph long enough to make the thread tall.\n\n- one\n- two`,
    });
  }
}

test('folding and unfolding keeps your place, even when the last message is yours', async ({
  page,
}) => {
  await tallThread();
  demo.store.humanReply(FIRST, { text: 'My latest.' });
  await open(page);
  const card = byId(page, FIRST);
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  const conversation = card.locator('.conversation');
  await card.scrollIntoViewIfNeeded();
  const box = await conversation.boundingBox();
  if (!box) throw new Error('no conversation');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(400);
  const top = await conversation.evaluate((el) => el.scrollTop);
  await card.getByRole('button', { name: 'Fold card to one line' }).click();
  await expect(card).toHaveClass(/card--folded/);
  await card
    .getByRole('button', { name: /Follow-up|guest/i })
    .first()
    .click();
  await expect(card).not.toHaveClass(/card--folded/);
  await expect.poll(() => conversation.evaluate((el) => el.scrollTop)).toBeCloseTo(top, -1);
});

test('scrolling to something from outside the box (find, links) is not undone', async ({
  page,
}) => {
  await tallThread();
  await open(page);
  const card = byId(page, FIRST);
  const conversation = card.locator('.conversation');
  const target = card.getByText('Follow-up 2?');
  await target.evaluate((n) => n.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(500);
  const inView = await target.evaluate((n) => {
    const box = (n.closest('.conversation') as HTMLElement).getBoundingClientRect();
    const r = n.getBoundingClientRect();
    return r.top >= box.top && r.bottom <= box.bottom;
  });
  expect(inView).toBe(true);
  await expect.poll(() => conversation.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
});

test('a press that never releases (context menu) saves the rename and leaves no trap', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.hover();
  await card.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.type('My name');
  // Right-press elsewhere; the context menu swallows the release.
  await page.mouse.move(20, 400);
  await page.mouse.down({ button: 'right' });
  await page.evaluate(() =>
    document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })),
  );
  await expect(card.getByRole('heading', { name: 'My name' })).toBeVisible();
  await page.mouse.up({ button: 'right' });
  // Later presses and typing go where you put them.
  const answer = card.getByRole('textbox', { name: 'Your answer' });
  await answer.click();
  await page.keyboard.type('still here');
  await expect(answer).toHaveValue('still here');
  await expect(card.getByRole('heading', { name: 'My name' })).toBeVisible();
});

/** Claude has every message you sent on the first card. */
const delivered = () => {
  const ids = (demo.store.get(FIRST)?.thread ?? [])
    .filter((m) => m.author === 'human')
    .map((m) => m.id);
  demo.store.setDelivery(new Set(ids), 'delivered');
};

test('a card moving to "Claude is working" folds; opened, it stays open; when Claude asks again it opens', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('textbox').first().fill('Merge them.');
  await card.getByRole('button', { name: 'Send answer' }).click();
  // Until Claude has it, the card stays open: it says how to nudge Claude.
  await expect(card).toContainText('Claude hasn’t seen it yet');
  await expect(card).not.toHaveClass(/card--folded/);
  delivered();
  await expect(card).toHaveClass(/card--folded/);

  // Opened by you, it stays open while Claude works on it.
  await card
    .getByRole('button', { name: /Merge|guest cart/i })
    .first()
    .click();
  await expect(card).not.toHaveClass(/card--folded/);
  demo.store.agentReply(FIRST, { text: 'On it.', work: { state: 'working', note: 'merging' } });
  await page.waitForTimeout(400);
  await expect(card).not.toHaveClass(/card--folded/);
  await page.reload();
  await expect(card).not.toHaveClass(/card--folded/);

  // Claude asks again: back in "Needs you", open.
  demo.store.agentReply(FIRST, { text: 'Which wins on conflict?' });
  await expect(card).toHaveAttribute('data-status', 'awaiting_human');
  await expect(card).not.toHaveClass(/card--folded/);

  // Answered again: it folds again.
  await card.getByRole('textbox').first().fill('Server wins.');
  await card.getByRole('button', { name: 'Send reply' }).click();
  delivered();
  await expect(card).toHaveClass(/card--folded/);
});

test('a working card with a half-written message stays open', async ({ page }) => {
  await open(page);
  const card = byId(page, FIRST);
  demo.store.humanReply(FIRST, { text: 'Merge them.' });
  delivered();
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  await expect(card).toHaveClass(/card--folded/); // on load too
  await card.locator('.folded').click();
  await expect(card).not.toHaveClass(/card--folded/);
  await page.waitForTimeout(700); // not the second half of a double-click (full screen)
  await card.getByRole('button', { name: 'Add a message' }).click();
  await card.getByRole('textbox').first().fill('Also keep the coupons');
  await page.waitForTimeout(600); // past the draft debounce
  await page.reload();
  await expect(card).not.toHaveClass(/card--folded/);
});

test('copy one message, or the whole conversation, from a card', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  demo.store.humanReply(FIRST, { text: 'Merge them.' });
  demo.store.agentReply(FIRST, { text: 'Merging, **larger** quantity wins.' });
  await open(page);
  const card = byId(page, FIRST);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  const reply = card.locator('.msg--agent').last();
  await reply.hover();
  await reply.getByRole('button', { name: 'Copy message' }).click();
  expect(await clipboard()).toBe('Merging, **larger** quantity wins.');
  await expect(reply.getByRole('button', { name: 'Copied' })).toBeVisible();

  const mine = card.locator('.msg--human').last();
  await mine.hover();
  await mine.getByRole('button', { name: 'Copy message' }).click();
  expect(await clipboard()).toBe('Merge them.');

  await card.getByRole('button', { name: 'Copy conversation' }).click();
  const all = await clipboard();
  expect(all).toMatch(/^# When a guest logs in/);
  expect(all).toContain('**You:**\nMerge them.');
  expect(all).toContain('**Claude:**\nMerging, **larger** quantity wins.');
});

test('an open card fits between the header and the prompt bar, even before any reply', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(demo.newLaunchUrl());
  const card = page.getByRole('article', { name: /keyset pagination/ });
  await card.getByRole('button', { name: /^More/ }).first().click();
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, -100);
  // The middle scrolls; the answer stays above the bar.
  const conversation = card.locator('.conversation');
  await expect
    .poll(() => conversation.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
  // (Polled: the scroll and the evidence's diagram settle first.)
  await expect
    .poll(async () => {
      const box = await card.boundingBox();
      const bar = await page.locator('.pbar__bar').boundingBox();
      return (box?.y ?? 0) + (box?.height ?? 0) - (bar?.y ?? 0);
    })
    .toBeLessThanOrEqual(1);
  await expect(card.getByRole('button', { name: 'Approve' })).toBeInViewport();
});
