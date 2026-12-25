/**
 * The page on the hub: cards live on disk, the address names the project, and
 * a tab whose hub went away asks for a new link instead of hanging.
 */

import { startDemo } from '../scripts/demo-agent.js';
import { type BrowserContext, expect, type Page, test } from './test.js';

// As the page says it (web/src/lib/reach.ts).
const OWNER_GONE = 'Waiting: the window that asked is closed';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
});
test.afterEach(async () => {
  await demo.close();
});

const card = (page: Page, title: RegExp) => page.getByRole('article', { name: title });
const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
};
/** A fresh tab in the same browser profile (same localStorage, its own sessionStorage). */
const newTab = (context: BrowserContext) => context.newPage();

test('the address names the project, and the header shows its folder', async ({ page }) => {
  await open(page);
  expect(new URL(page.url()).hash).toBe(`#/p/${demo.projectKey}`);
  await expect(
    page.getByRole('banner').getByRole('button', { name: `Folder ${demo.folder}. Copy its path` }),
  ).toBeVisible();
});

test('cards and answers survive a hub restart', async ({ page, context }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  await guest.getByRole('textbox').first().fill('Merge them, keep the larger quantity.');
  await guest.getByRole('button', { name: 'Send answer' }).click();
  await expect(guest.getByText('Sent. Claude hasn’t seen it yet')).toBeVisible();

  await demo.restartHub();

  const tab = await newTab(context);
  await open(tab);
  const restored = card(tab, /guest cart/);
  await expect(restored.getByText('Merge them, keep the larger quantity.')).toBeVisible();
  await expect(card(tab, /payment provider/)).toBeVisible();
});

test('an open tab after a hub restart shows the gate asking for a new link', async ({ page }) => {
  test.setTimeout(45_000);
  await open(page);
  await demo.restartHub();

  await expect(page.getByRole('alert')).toContainText('new asyncPrompts link', {
    timeout: 30_000,
  });
  await expect(page.getByRole('article')).toHaveCount(0);
  // It stops there: no reconnect loop against the new hub.
  const calls: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) calls.push(r.url());
  });
  await page.waitForTimeout(4_000);
  expect(calls).toEqual([]);
});

test('theme choice persists across hub restarts (same origin and port)', async ({
  page,
  context,
}) => {
  const origin = demo.origin;
  await open(page);
  await page.getByRole('group', { name: 'Theme' }).hover();
  await page.locator('.theme label', { hasText: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await demo.restartHub();
  expect(demo.origin).toBe(origin);

  const tab = await newTab(context);
  await open(tab);
  await expect(tab.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('#/p/<unknown> says the project is gone and keeps the project list', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.history.replaceState(null, '', '#/p/nosuchproject'));
  await page.reload();
  await expect(
    page.getByRole('status').filter({ hasText: 'isn’t in asyncPrompts any more' }),
  ).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Projects' })
    .getByRole('link', { name: /shop-api/ })
    .click();
  await expect(card(page, /guest cart/)).toBeVisible();
});

test('the server names the project, not the link', async ({ page }) => {
  // A link whose p= was tampered with still opens the project its code was issued for.
  const link = demo.newLaunchUrl().replace(/&p=[^&]*/, '&p=someotherproject');
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
  expect(new URL(page.url()).hash).toBe(`#/p/${demo.projectKey}`);
});

test('a new link pasted into an open tab is used (the Gate asks for one)', async ({ page }) => {
  test.setTimeout(45_000);
  await open(page);
  await demo.restartHub();
  await expect(page.getByRole('alert')).toContainText('new asyncPrompts link', {
    timeout: 30_000,
  });
  // Only the #… differs: the page must load it, not ignore it.
  await open(page);
  await expect(card(page, /guest cart/)).toBeVisible();
  expect(page.url()).not.toContain('code=');
});

test('opening another project keeps this project’s drafts', async ({ page, context }) => {
  const other = await demo.addFolder('billing', [
    { id: 'invoice-format', kind: 'question', title: 'PDF or HTML invoices?' },
  ]);
  await open(page);
  await card(page, /guest cart/)
    .getByRole('textbox')
    .first()
    .fill('half-written thought');
  await page.waitForTimeout(600); // past the draft debounce

  const tab = await newTab(context);
  await tab.goto(other.newLaunchUrl());
  await expect(card(tab, /invoices/)).toBeVisible();

  await page.reload();
  await expect(
    card(page, /guest cart/)
      .getByRole('textbox')
      .first(),
  ).toHaveValue('half-written thought');
});

test('a tab that saw the hub stop moves to the gate when it is back and you return', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page);
  await demo.restartHub({
    whileDown: () =>
      expect(page.getByText('asyncPrompts stopped')).toBeVisible({ timeout: 30_000 }),
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toContainText('new asyncPrompts link');
  await expect(page.getByRole('article')).toHaveCount(0);
});

test('an answer on a card whose session has left waits, until you send it to the open one', async ({
  page,
}) => {
  const other = await demo.addSession([
    {
      id: 'cache-ttl',
      kind: 'question',
      title: 'How long should the price cache keep an entry?',
      background: 'Prices are cached per product; nothing expires them today.',
    },
    { id: 'cache-size', kind: 'question', title: 'How large may the price cache grow?' },
  ]);
  await open(page);
  const cache = card(page, /price cache keep/);
  const size = card(page, /price cache grow/);
  for (const [asked, answer] of [
    [cache, 'Five minutes.'],
    [size, '100 MB.'],
  ] as const) {
    if ((await asked.locator('.folded').count()) > 0) await asked.locator('.folded').click();
    await asked.getByRole('textbox').first().fill(answer);
    await asked.getByRole('button', { name: 'Send answer' }).click();
    await expect(asked.getByText(answer)).toBeVisible();
    await expect(asked.getByText(OWNER_GONE)).toHaveCount(0); // its session is still here
  }

  other.detach(); // that Claude session ends
  for (const asked of [cache, size]) {
    // On its working line and beside your answer.
    await expect(asked.getByText(OWNER_GONE, { exact: true })).toHaveCount(2);
    await expect(asked.getByText('Claude is working')).toHaveCount(0);
  }
  // The demo's own cards are untouched: their session is still here.
  await expect(page.getByText(OWNER_GONE)).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Send to open window' })).toHaveCount(2);

  await cache.getByRole('button', { name: 'Send to open window' }).click();
  await expect(cache.getByText(OWNER_GONE)).toHaveCount(0);
  await expect(cache.getByRole('button', { name: 'Send to open window' })).toHaveCount(0);
  await expect(size.getByText(OWNER_GONE)).toHaveCount(2); // only the one you sent

  // Or a session checks asyncPrompts (get_updates): it takes the card and the answer.
  expect([...demo.inbox.takeWithOrphans().adopted]).toEqual(['cache-size']);
  await expect(size.getByText(OWNER_GONE)).toHaveCount(0);
  // Claude has it now: nothing left for you there, so the card folds.
  await expect(size).toHaveClass(/card--folded/);
  await size.locator('.folded').click();
  await expect(size.getByText('Delivered')).toBeVisible();
});
