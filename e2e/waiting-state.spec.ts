/**
 * The page must never claim Claude is working on an answer it hasn't seen.
 * Without a live channel, only a blocking get_updates call delivers at once;
 * an idle Claude sees nothing until it next calls asyncPrompts.
 */
import { expect, type Page, test } from '@playwright/test';
import { startDemo } from '../scripts/demo-agent.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
});
test.afterEach(async () => {
  demo.inbox.releaseAll();
  await demo.close();
});

const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
};
const answer = async (page: Page) => {
  const guest = page.getByRole('article', { name: /guest cart/ });
  await guest.getByRole('textbox').fill('Merge them.');
  await guest.getByRole('button', { name: 'Send answer' }).click();
  return guest;
};

test('idle Claude: the card says it has not been seen, and how to nudge', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: 'Live delivery unconfirmed' })).toBeVisible();
  const guest = await answer(page);
  await expect(guest.getByText('Sent. Claude hasn’t seen it yet')).toBeVisible();
  await expect(guest.getByText(/check asyncPrompts/)).toBeVisible();
  await expect(guest.getByText('Claude is working')).toHaveCount(0);

  // Claude checks in (e.g. the human told it to): now it is working on it.
  expect(demo.inbox.take()).toHaveLength(1);
  await expect(guest.getByText('Claude is working')).toBeVisible();
  await expect(guest.getByText(/check asyncPrompts/)).toHaveCount(0);
});

test('listening Claude: the badge says so and the answer is picked up at once', async ({
  page,
}) => {
  await open(page);
  const waiting = demo.inbox.waitAndTake(30_000);
  await expect(page.getByRole('button', { name: 'Claude is listening' })).toBeVisible();
  const guest = await answer(page);
  expect(await waiting).toHaveLength(1);
  await expect(guest.getByText('Claude is working')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Live delivery unconfirmed' })).toBeVisible();
});
