/**
 * Summarize a long card (docs/ARCHITECTURE.md §4): Claude
 * writes the summary, and the header setting decides what happens to the
 * older messages.
 */

import { startDemo } from '../scripts/demo-agent.js';
import { expect, type Page, test } from './test.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

const ID = 'long-thread';
const TITLE = /Which cache should we use/;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false, items: [] });
  demo.store.postItems(
    [
      {
        id: ID,
        kind: 'question',
        title: 'Which cache should we use?',
        background: 'For sessions.',
      },
    ],
    demo.sessionId,
  );
});
test.afterEach(async () => {
  await demo.close();
});

/** Six messages after the post: three answers Claude has seen, three replies. */
const converse = (rounds = 3, from = 0) => {
  for (let i = from; i < from + rounds; i++) {
    const { message } = demo.store.humanReply(ID, { text: `answer ${i}` });
    demo.store.setDelivery(new Set([message.id]), 'delivered');
    demo.store.agentReply(ID, { text: `reply ${i}` });
  }
};

/** What Claude's summarize call does: write the summary, confirm the request. */
const summarizeAsClaude = (text = 'You chose Redis, for sessions only.') => {
  demo.store.agentSummary(ID, { text });
  demo.inbox.acknowledge(ID);
};

const card = (page: Page) => page.getByRole('article', { name: TITLE });
const summarizeButton = (page: Page) => card(page).getByRole('button', { name: 'Summarize' });
const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(card(page)).toBeVisible();
};
const chooseMode = async (page: Page, label: string) => {
  await page.getByRole('button', { name: /What happens when a card is summarized/ }).click();
  await page.getByRole('menuitemradio', { name: label }).click();
};

test('the setting defaults to Folded away and persists across reload', async ({ page }) => {
  await open(page);
  const setting = page.getByRole('button', { name: /What happens when a card is summarized/ });
  await setting.click();
  await expect(page.getByText('When a card is summarized, its older messages are:')).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Folded away' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('menuitemradio', { name: 'Deleted' }).click();
  await page.reload();
  await setting.click();
  await expect(page.getByRole('menuitemradio', { name: 'Deleted' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('Summarize is disabled on a short card with its reason', async ({ page }) => {
  converse(1);
  await open(page);
  await expect(summarizeButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(summarizeButton(page)).toHaveAttribute(
    'data-tip',
    'Summarize needs a longer conversation',
  );
  // The reason shows on hover, though the button is disabled. (Hover again
  // if the card was still moving as the page loaded.)
  await expect(async () => {
    await page.mouse.move(0, 0);
    await summarizeButton(page).hover();
    await expect(page.getByRole('tooltip')).toHaveText('Summarize needs a longer conversation', {
      timeout: 1500,
    });
  }).toPass();
});

test('the button is disabled while the request waits, then the summary shows', async ({ page }) => {
  converse();
  await open(page);
  await summarizeButton(page).click();
  await expect(card(page).getByText('Asked Claude to summarize this card')).toBeVisible();
  await expect(summarizeButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(summarizeButton(page)).toHaveAttribute(
    'data-tip',
    'Waiting for Claude to get your request',
  );
  summarizeAsClaude();
  await expect(card(page).getByText('Summary (by Claude)')).toBeVisible();
  await expect(card(page).getByText('You chose Redis, for sessions only.')).toBeVisible();
});

test('fold: after Claude’s summary, 7 earlier messages are behind "Show 7 earlier messages"', async ({
  page,
}) => {
  converse();
  await open(page);
  await summarizeButton(page).click();
  summarizeAsClaude();
  const toggle = card(page).getByRole('button', { name: 'Show 7 earlier messages' });
  await expect(toggle).toBeVisible();
  await expect(card(page).getByText('answer 0')).toBeHidden();
  await toggle.click();
  await expect(card(page).getByText('answer 0')).toBeVisible();
  await card(page).getByRole('button', { name: 'Hide earlier messages' }).click();
  await expect(card(page).getByText('answer 0')).toBeHidden();
});

test('delete: the summary arrives with "Delete 7 earlier messages"; pressing it leaves only the summary, also after reload', async ({
  page,
}) => {
  converse();
  await open(page);
  await chooseMode(page, 'Deleted');
  await summarizeButton(page).click();
  summarizeAsClaude();
  const remove = card(page).getByRole('button', { name: 'Delete 7 earlier messages' });
  await expect(remove).toBeVisible();
  // Until the press they are only folded.
  await expect(card(page).getByRole('button', { name: 'Show 7 earlier messages' })).toBeVisible();
  await remove.click();
  await expect(remove).toBeHidden();
  await expect(card(page).getByRole('button', { name: /earlier messages/ })).toHaveCount(0);
  await page.reload();
  await expect(card(page).getByText('You chose Redis, for sessions only.')).toBeVisible();
  await expect(card(page).getByText('answer 0')).toHaveCount(0);
});

test('keep_last: the last answer and Claude’s reply stay open; older ones are folded', async ({
  page,
}) => {
  converse();
  await open(page);
  await chooseMode(page, 'Kept: only the last exchange stays open');
  await summarizeButton(page).click();
  summarizeAsClaude();
  await expect(card(page).getByText('answer 2')).toBeVisible();
  await expect(card(page).getByText('reply 2')).toBeVisible();
  await expect(card(page).getByText('answer 1')).toBeHidden();
  await expect(card(page).getByRole('button', { name: 'Show 5 earlier messages' })).toBeVisible();
});

test('an answer sent while the request waits stays visible after the summary', async ({ page }) => {
  converse();
  await open(page);
  await summarizeButton(page).click();
  await expect(card(page).getByText('Asked Claude to summarize this card')).toBeVisible();
  demo.store.humanReply(ID, { text: 'one more thing: keep TTLs short' });
  summarizeAsClaude();
  // Claude hasn't got the new answer yet, so the card stays open.
  await expect(card(page).getByText('Summary (by Claude)')).toBeVisible();
  await expect(card(page).getByText('one more thing: keep TTLs short')).toBeVisible();
});

test('a working card keeps Claude’s work line after its summary', async ({ page }) => {
  converse();
  demo.store.agentReply(ID, {
    text: 'Building the cache layer now.',
    work: { state: 'working', note: 'Wiring Redis sessions' },
  });
  await open(page);
  // Claude has every answer, so the working card loads folded: open it.
  await card(page).locator('.folded').click();
  await page.waitForTimeout(700); // not the start of a double-click
  await summarizeButton(page).click();
  summarizeAsClaude();
  await expect(card(page).getByText('Summary (by Claude)')).toBeVisible();
  await expect(card(page).getByText('Claude is working: Wiring Redis sessions')).toBeVisible();
});

test('keep_last shows the summary before the kept exchange', async ({ page }) => {
  converse();
  await open(page);
  await chooseMode(page, 'Kept: only the last exchange stays open');
  await summarizeButton(page).click();
  summarizeAsClaude();
  await expect(card(page).getByText('Summary (by Claude)')).toBeVisible();
  const order = await card(page)
    .locator('.thread__list > li')
    .evaluateAll((lis) => lis.map((li) => li.textContent ?? ''));
  const summaryAt = order.findIndex((t) => t.includes('Summary (by Claude)'));
  const keptAt = order.findIndex((t) => t.includes('answer 2'));
  expect(summaryAt).toBeGreaterThanOrEqual(0);
  expect(summaryAt).toBeLessThan(keptAt);
});

test('a failed Summarize press says why', async ({ page }) => {
  converse();
  await open(page);
  await page.route('**/summarize', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'invalid_state',
        message: 'This card is too short to summarize.',
      }),
    }),
  );
  await summarizeButton(page).click();
  await expect(card(page).getByRole('alert')).toHaveText('This card is too short to summarize.');
});

test('the setting menu holds only its choices, and Home/End move between them', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('button', { name: /What happens when a card is summarized/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu.locator(':scope > :not([role="menuitemradio"])')).toHaveCount(0);
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio', { name: /^Kept/ })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByRole('menuitemradio', { name: 'Folded away' })).toBeFocused();
});
