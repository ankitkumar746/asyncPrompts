/**
 * Feedback #2: an approved card must not jump back to "Needs you" while
 * Claude works on it; and a card can be folded to one line.
 */

import { startDemo } from '../scripts/demo-agent.js';
import { expect, type Page, test } from './test.js';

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
const ID = 'keyset-pagination';
const TITLE = /keyset pagination/;

test('an approved card stays under "Claude is working" while Claude reports progress', async ({
  page,
}) => {
  await open(page);
  await card(page, TITLE)
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect(card(page, TITLE).getByText(/Claude is working|hasn’t seen it/)).toBeVisible();
  demo.store.agentReply(ID, {
    text: 'Approved, building now; I will post the result here.',
    work: { state: 'working', note: 'Migrating /orders: merge + tests (~20 min)' },
  });
  const c = card(page, TITLE);
  await expect(
    c.getByText('Claude is working: Migrating /orders: merge + tests (~20 min)'),
  ).toBeVisible();
  await expect(c.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  // When Claude asks something, it comes back with your answer in place of the buttons.
  demo.store.agentReply(ID, { text: 'Should the old offset links keep working?' });
  await expect(c.getByText('You approved this')).toBeVisible();
  await expect(c.getByRole('button', { name: /^(Approve|Reject)/ })).toHaveCount(0);
  await c.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(c.getByRole('button', { name: /^Approve/ })).toBeVisible();
  await expect(c.getByRole('button', { name: 'Reject' })).toBeVisible();
});

for (const when of ['while the answer is on its way', 'right before the click'] as const) {
  test(`an approval does not count when Claude changes the text ${when}`, async ({ page }) => {
    await open(page);
    const c = card(page, TITLE);
    const change = () =>
      demo.store.agentReply(ID, {
        text: 'One more thing.',
        update: { impact: 'Drops the links.' },
      });
    if (when === 'right before the click') {
      // Clicks the moment the new text is on the page, faster than a hand could.
      await c.evaluate((element) => {
        const watch = new MutationObserver(() => {
          if (!element.textContent?.includes('Drops the links.')) return;
          watch.disconnect();
          [...element.querySelectorAll('button')]
            .find((b) => b.textContent?.startsWith('Approve'))
            ?.click();
        });
        watch.observe(element, { childList: true, subtree: true, characterData: true });
      });
      change();
    } else {
      await page.route(
        (url) => url.pathname.endsWith(`/items/${ID}/messages`),
        (route) => {
          change();
          return route.continue();
        },
        { times: 1 },
      );
      await c.getByRole('button', { name: /^Approve/ }).click();
    }
    await expect(
      c.getByText('Claude changed this card. Review it and answer again.'),
    ).toBeVisible();
    await expect(c.getByText('Drops the links.')).toBeVisible();
    const verdicts = () => demo.store.get(ID)!.thread.flatMap((m) => m.verdict ?? []);
    expect(verdicts()).toEqual([]);
    await page.waitForTimeout(500); // long enough to have read it
    await c.getByRole('button', { name: /^Approve/ }).click();
    await expect.poll(verdicts).toEqual(['approve']);
  });
}

test('an approval does not count when the card comes back with another text right before the click', async ({
  page,
}) => {
  demo.store.humanReply(ID, { text: 'Why?' });
  await open(page);
  const c = card(page, TITLE);
  await expect(c.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await c.evaluate((element) => {
    const watch = new MutationObserver(() => {
      const approve = [...element.querySelectorAll('button')].find((b) =>
        b.textContent?.startsWith('Approve'),
      );
      if (!approve) return;
      watch.disconnect();
      approve.click();
    });
    watch.observe(element, { childList: true, subtree: true });
  });
  demo.store.agentReply(ID, { text: 'Changed it.', update: { impact: 'Drops the links.' } });
  await expect(c.getByText('Claude changed this card. Review it and answer again.')).toBeVisible();
  expect(demo.store.get(ID)!.thread.flatMap((m) => m.verdict ?? [])).toEqual([]);
});

test('a card folds to one line, and stays folded when Claude posts in it', async ({ page }) => {
  await open(page);
  const c = card(page, TITLE);
  await c.getByRole('button', { name: 'Fold card to one line' }).click();
  await expect(c.getByRole('button', { expanded: false })).toContainText('Needs you');
  await expect(c.getByRole('textbox')).toHaveCount(0);
  await page.reload();
  await expect(card(page, TITLE).getByRole('button', { expanded: false })).toBeVisible();
  demo.store.agentReply(ID, { text: 'One more detail: the cursor is opaque.' });
  const row = card(page, TITLE).getByRole('button', { expanded: false });
  await expect(row).toContainText('New from Claude · Needs you');
  await expect(card(page, TITLE).getByRole('textbox')).toHaveCount(0);
  // Only you open it.
  await row.click();
  await expect(card(page, TITLE).getByText('the cursor is opaque')).toBeVisible();
});

test('set_status after the human answered shows its note (review #1)', async ({ page }) => {
  await open(page);
  await card(page, TITLE)
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect(card(page, TITLE).getByText(/Claude is working|hasn’t seen it/)).toBeVisible();
  for (const m of demo.store.get(ID)?.thread ?? []) {
    if (m.author === 'human') demo.store.setDelivery(new Set([m.id]), 'delivered');
  }
  demo.store.setWork(ID, { state: 'on_hold', note: 'waiting for the load test' });
  await expect(card(page, TITLE).getByText('On hold: waiting for the load test')).toBeVisible();
});

test('a folded card never claims more than the open one, and keeps keyboard focus (review #2, #3)', async ({
  page,
}) => {
  await open(page);
  await card(page, TITLE)
    .getByRole('button', { name: /^Approve/ })
    .click();
  const c = card(page, TITLE);
  await expect(c.getByText('Sent. Claude hasn’t seen it yet')).toBeVisible();
  await c.getByRole('button', { name: 'Fold card to one line' }).focus();
  await page.keyboard.press('Enter');
  const row = c.getByRole('button', { expanded: false });
  await expect(row).toContainText('Sent. Claude hasn’t seen it yet');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(c.getByRole('button', { name: 'Fold card to one line' })).toBeFocused();
});

test('a folded card stays folded when it comes back to Needs you', async ({ page }) => {
  await open(page);
  const c = card(page, TITLE);
  await c.getByRole('button', { name: 'Fold card to one line' }).click();
  await expect(c.getByRole('button', { expanded: false })).toBeVisible();
  await page.mouse.move(0, 0);
  demo.store.setWork(ID, { state: 'working' });
  await expect(c).toHaveAttribute('data-status', 'awaiting_agent');
  demo.store.setWork(ID, null);
  await expect(c.getByRole('button', { expanded: false })).toContainText('Needs you');
  await expect(c.getByRole('button', { name: 'Fold card to one line' })).toHaveCount(0);
});
