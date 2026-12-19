/**
 * Hover help: icon buttons say what they do in the page's own tooltip, after
 * a short rest of the pointer, or at once when reached with the keyboard.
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

const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
};
const tip = (page: Page) => page.getByRole('tooltip');
const terminal = (page: Page) =>
  page.getByRole('button', { name: 'Set Claude’s words as in Claude Code' });

test('resting the pointer on an icon shows what it does after about half a second', async ({
  page,
}) => {
  await open(page);
  await terminal(page).hover();
  await page.waitForTimeout(200);
  await expect(tip(page)).toBeHidden();
  await expect(tip(page)).toBeVisible({ timeout: 1000 });
  await expect(tip(page)).toContainText('monospace');
  // The browser's own tooltip would show too: there is none.
  expect(await terminal(page).getAttribute('title')).toBeNull();
  // It sits just under the icon, inside the window.
  const b = await terminal(page).boundingBox();
  const t = await tip(page).boundingBox();
  expect(t?.y ?? 0).toBeGreaterThan((b?.y ?? 0) + (b?.height ?? 0) - 1);
  expect((t?.x ?? 0) + (t?.width ?? 0)).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);

  // Moving away hides it.
  await page.mouse.move(5, 500);
  await expect(tip(page)).toBeHidden();
});

test('a click or Esc hides the tooltip', async ({ page }) => {
  await open(page);
  await terminal(page).hover();
  await expect(tip(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip(page)).toBeHidden();
  await page.mouse.move(5, 500);
  await terminal(page).hover();
  await expect(tip(page)).toBeVisible();
  await terminal(page).click();
  await expect(tip(page)).toBeHidden();
});

test('reaching an icon with Tab shows its tooltip at once', async ({ page }) => {
  await open(page);
  await page
    .getByRole('button', { name: 'Full-screen cards: answer beside the conversation' })
    .focus();
  await page.keyboard.press('Shift+Tab');
  await expect(terminal(page)).toBeFocused();
  await expect(tip(page)).toBeVisible({ timeout: 150 });
  await expect(terminal(page)).toHaveAccessibleDescription(/monospace/);
});

test('a tooltip shows over a full-screen card too', async ({ page }) => {
  await open(page);
  const card = page.getByRole('article').first();
  await card.getByRole('button', { name: 'Full screen', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Exit full screen' }).hover();
  await expect(tip(page)).toBeVisible();
  await expect(tip(page)).toContainText('Back to the list');
});
