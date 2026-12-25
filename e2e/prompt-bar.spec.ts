/**
 * The prompt bar: a message to Claude that belongs to no card, its replies in
 * the panel above the bar, and which session gets it.
 */

import { startDemo } from '../scripts/demo-agent.js';
import { expect, type Page, test } from './test.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.afterEach(async () => {
  await demo.close();
});

const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
};
const input = (page: Page) => page.getByRole('textbox', { name: /^Message Claude in / });
const panel = (page: Page) => page.getByRole('region', { name: /^Your messages/ });

test('a message goes to Claude, and its reply shows in the panel, not among the cards', async ({
  page,
}) => {
  demo = await startDemo({ port: 0, open: false, delayMs: 50 });
  await open(page);
  const cardsBefore = await page.getByRole('article').count();
  await input(page).fill('Add CSV export to the orders report');
  await input(page).press('ControlOrMeta+Enter');

  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toContainText('Add CSV export to the orders report');
  await expect(panel(page)).toContainText('On it: "Add CSV export');
  await expect(input(page)).toHaveValue('');
  // The message is on a "prompt" card owned by the demo session, not in the lists.
  const prompt = demo.store.list().find((i) => i.kind === 'prompt');
  expect(prompt?.owner).toBe(demo.sessionId);
  await expect(page.getByRole('article')).toHaveCount(cardsBefore);

  // Collapsed, a reply that arrives later marks the bar with a dot.
  await panel(page).getByRole('button', { name: 'Collapse' }).click();
  await expect(panel(page)).toHaveCount(0);
  demo.store.agentReply(prompt?.id ?? '', { text: 'Done: CSV export added.' });
  const expand = page.getByRole('button', { name: 'Show your messages (new reply)' });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(panel(page)).toContainText('Done: CSV export added.');
  await panel(page).getByRole('button', { name: 'Collapse' }).click();
  await expect(page.getByRole('button', { name: 'Show your messages', exact: true })).toBeVisible();
});

test('the panel opens full screen, and its height is dragged and remembered', async ({ page }) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  await open(page);
  await input(page).fill('hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel(page)).toContainText('hello');

  const grip = panel(page).getByRole('separator');
  const before = (await panel(page).boundingBox())?.height ?? 0;
  await grip.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await panel(page).boundingBox())?.height).toBeGreaterThan(before);
  const taller = (await panel(page).boundingBox())?.height ?? 0;
  await page.reload();
  await expect(panel(page)).toBeVisible();
  await expect.poll(async () => (await panel(page).boundingBox())?.height).toBe(taller);

  await panel(page).getByRole('button', { name: 'Full screen' }).click();
  const sheet = page.getByRole('dialog', { name: /^Your messages/ });
  await expect(sheet).toContainText('hello');
  await expect(sheet.getByRole('textbox', { name: /^Message Claude in / })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
});

test('two sessions: the latest active is the default, the other can be picked', async ({
  page,
}) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  const other = await demo.addSession();
  await open(page);
  const chip = page.getByRole('button', { name: /^→ Session \d · latest/ });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.getByText('Send to which Claude session?')).toBeVisible();
  const choices = page.locator('.pbar__picker li button');
  await expect(choices).toHaveCount(2);
  await choices.nth(1).click();
  await expect(page.getByRole('button', { name: /^→ Session \d/ })).not.toContainText('latest');
  await input(page).fill('run the flaky e2e again');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel(page)).toContainText('run the flaky e2e again');
  const owners = demo.store
    .list()
    .filter((i) => i.kind === 'prompt')
    .map((i) => i.owner);
  expect(owners).toHaveLength(1);
  expect([demo.sessionId, other.sessionId]).toContain(owners[0]);
});

test('with no Claude session open, the bar says why it can’t send', async ({ page }) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  const notes = await demo.addFolder('notes', [{ id: 'n1', kind: 'question', title: 'Keep?' }]);
  await page.goto(notes.newLaunchUrl());
  await expect(input(page)).toBeVisible();
  await notes.detach();
  await expect(page.getByText('No Claude session is open in this folder.')).toBeVisible();
  await input(page).fill('anything');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
});

test('the bar hides while a card is open full screen', async ({ page }) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  await open(page);
  await expect(input(page)).toBeVisible();
  await page.getByRole('article').first().getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.pbar')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(input(page)).toBeVisible();
});

test('the bar grows a line at a time up to five lines, then scrolls; it is wider than the cards', async ({
  page,
}) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const box = input(page);
  const height = async () => (await box.boundingBox())?.height ?? 0;
  const one = await height();
  await box.fill('one\ntwo\nthree');
  const three = await height();
  expect(three).toBeGreaterThan(one * 2);
  await box.fill('1\n2\n3\n4\n5');
  const five = await height();
  expect(five).toBeGreaterThan(three);
  await box.fill('1\n2\n3\n4\n5\n6\n7\n8');
  expect(await height()).toBeCloseTo(five, 0);
  expect(await box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  const bar = (await page.locator('.pbar__bar').boundingBox())?.width ?? 0;
  const card = (await page.getByRole('article').first().boundingBox())?.width ?? 0;
  expect(bar).toBeGreaterThan(card + 100);
});

test('the line you type on a card stays above the bar', async ({ page }) => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  await page.setViewportSize({ width: 1280, height: 780 });
  await open(page);
  const box = page.getByRole('article').getByRole('textbox').first();
  await box.click();
  for (let i = 1; i <= 24; i++) {
    await page.keyboard.type(`line ${i}`);
    if (i < 24) await page.keyboard.press('Enter');
  }
  // The last line ends where the padding (12 px) and the border begin.
  const bar = (await page.locator('.pbar__bar').boundingBox())?.y ?? 0;
  await expect
    .poll(() => box.evaluate((el) => el.getBoundingClientRect().bottom - 13))
    .toBeLessThanOrEqual(bar);
});
