/**
 * Cards changing section, arriving or growing must not move what the human is
 * reading or typing in.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DEMO_ITEMS, startDemo } from '../scripts/demo-agent.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
});
test.afterEach(async () => {
  await demo.close();
});

const [FIRST = 'guest-cart', SECOND = 'payment-provider'] = DEMO_ITEMS.map((i) => i.id);
const byId = (page: Page, id: string) => page.locator(`[data-item="${id}"]`);

async function open(page: Page) {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
}

/** Sends a free-text answer, so the card moves to "Claude is working". */
async function sendAway(page: Page, id: string) {
  const card = byId(page, id);
  await card.getByRole('textbox').first().fill('my answer');
  await card.getByRole('button', { name: /^Send/ }).first().click();
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  // The card keeps keyboard focus after a send.
  await expect(card).toBeFocused();
}

/** Starts typing in the last card of "Needs you". */
async function typeInTarget(page: Page): Promise<Locator> {
  const target = page.getByRole('article', { name: /coupons_v1/ });
  await target.scrollIntoViewIfNeeded();
  const field = target.getByRole('textbox').first();
  await field.click();
  await page.keyboard.type('half-written');
  return field;
}

/** The largest distance the element moves on screen over ~0.8s after `change`. */
async function drift(page: Page, el: Locator, change: () => void): Promise<number> {
  const top = () => el.evaluate((node) => node.getBoundingClientRect().top);
  const before = await top();
  change();
  let worst = 0;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(40);
    worst = Math.max(worst, Math.abs((await top()) - before));
  }
  return worst;
}

test('the field you type in stays put when a card returns above it', async ({ page }) => {
  await open(page);
  await sendAway(page, FIRST);
  const field = await typeInTarget(page);
  const scrolled = page.evaluate(() => scrollY);

  const moved = await drift(page, field, () =>
    demo.store.agentReply(FIRST, { text: 'A follow-up question for you?' }),
  );
  expect(moved).toBeLessThan(40);
  await expect(byId(page, FIRST)).toHaveAttribute('data-status', 'awaiting_human');
  // The page did move: the card really came back above.
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan((await scrolled) + 200);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('half-written');
});

test('two cards returning at once still keep the field in place', async ({ page }) => {
  await open(page);
  await sendAway(page, FIRST);
  await sendAway(page, SECOND);
  const field = await typeInTarget(page);

  const moved = await drift(page, field, () => {
    demo.store.agentReply(FIRST, { text: 'One question?' });
    demo.store.agentReply(SECOND, { text: 'And another?' });
  });
  expect(moved).toBeLessThan(40);
  await expect(byId(page, SECOND)).toHaveAttribute('data-status', 'awaiting_human');
});

test('Claude replying in the card you type in keeps the field in place', async ({ page }) => {
  await open(page);
  const field = await typeInTarget(page);
  const moved = await drift(page, field, () =>
    demo.store.agentReply('drop-coupons', {
      text: 'Before you answer: the dump would be about 2 GB.\n\nIs that fine?',
    }),
  );
  expect(moved).toBeLessThan(40);
  await expect(field).toHaveValue('half-written');
});

test('when the field you type in goes away, its card stays put', async ({ page }) => {
  await open(page);
  const card = byId(page, 'drop-coupons');
  await card.scrollIntoViewIfNeeded();
  // Focused but empty: with a draft, the proposal would keep the box open.
  await card.getByRole('textbox').first().click();
  // Claude proposes resolving: the answer box gives way to the proposal.
  const moved = await drift(page, card, () =>
    demo.store.resolve('drop-coupons', 'agent', 'propose', { summary: 'Dropping it.' }),
  );
  expect(moved).toBeLessThan(40);
  await expect(card.getByRole('button', { name: /Agree & resolve/ })).toBeVisible();
});

test('sending right after an update does not drag the page after the sent card', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, FIRST);
  await card.getByRole('textbox').first().click();
  await page.keyboard.type('my answer');
  // An update starts a hold on this card; sending (⌘↵) lands while it runs.
  demo.store.agentReply('drop-coupons', { text: 'Unrelated news, further down.' });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => scrollY)).toBeLessThan(40);
});

test('at the top of the page, a card you sent from does not pull the page down', async ({
  page,
}) => {
  await open(page);
  await sendAway(page, FIRST);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  demo.store.agentReply(FIRST, { text: 'Working on it.', work: { state: 'working' } });
  demo.store.postItems(
    [{ id: 'late-card', kind: 'question', title: 'A late question?' }],
    demo.sessionId,
  );
  await expect(byId(page, 'late-card')).toBeVisible();
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('with reduced motion, the field lands in place too', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await sendAway(page, FIRST);
  const field = await typeInTarget(page);
  const before = await field.evaluate((node) => node.getBoundingClientRect().top);
  demo.store.agentReply(FIRST, { text: 'A follow-up question for you?' });
  await expect(byId(page, FIRST)).toHaveAttribute('data-status', 'awaiting_human');
  await page.waitForTimeout(300);
  const after = await field.evaluate((node) => node.getBoundingClientRect().top);
  expect(Math.abs(after - before)).toBeLessThan(40);
});
