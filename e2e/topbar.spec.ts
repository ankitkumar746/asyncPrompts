/**
 * The top bar: the folder's short name with its full path on hover, the
 * settings behind one gear, and the theme as one icon that opens on hover.
 */

import { basename } from 'node:path';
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
const away = (page: Page) => page.mouse.move(5, 500);
const gear = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

test('the folder shows its last name; hovering shows the full path, which can be copied', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  const full = demo.store.session.fullPath ?? '';
  expect(full.startsWith('/')).toBe(true);
  const chip = page.getByRole('button', { name: /^Folder / });
  await expect(chip).toHaveText(basename(full));
  const path = page.locator('.folder__path');
  await expect(path).toBeHidden();
  await chip.hover();
  await expect(path).toHaveText(full);
  // The pointer can travel into the box without it closing.
  await page.getByRole('button', { name: 'Copy full path' }).hover();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Copy full path' }).click();
  await expect(page.locator('.folder__copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
  await away(page);
  await expect(path).toBeHidden();
});

test('the gear holds the settings; it closes on Esc, a press outside, or Tab past it', async ({
  page,
}) => {
  await open(page);
  await expect(panel(page)).toHaveCount(0);
  await gear(page).click();
  await expect(panel(page).getByRole('switch', { name: /Notifications/ })).toBeVisible();
  for (const name of ['Claude’s text', 'New cards start', 'After a summary, older messages are'])
    await expect(panel(page).getByRole('group', { name })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(gear(page)).toBeFocused();

  await gear(page).click();
  await page.mouse.click(5, 500);
  await expect(panel(page)).toHaveCount(0);

  await gear(page).click();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  await expect(panel(page)).toHaveCount(0);
});

test('the theme is one icon; hovering opens the choices, picking or leaving closes them', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page);
  const theme = page.getByRole('group', { name: 'Theme' });
  const width = async () => Math.round((await theme.boundingBox())?.width ?? 0);
  expect(await width()).toBe(32);
  // The icon fills it: no browser-default fieldset border or padding.
  const icon = await theme.locator('label:has(input:checked)').boundingBox();
  const box = await theme.boundingBox();
  expect(icon).toEqual(box);
  await theme.hover();
  await expect.poll(width).toBe(96);
  await away(page);
  await expect.poll(width).toBe(32);

  await theme.hover();
  await expect.poll(width).toBe(96);
  await theme.getByText('Dark', { exact: true }).locator('..').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(width).toBe(32);
  await page.reload();
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();

  // With the keyboard: focus opens it, the arrows choose.
  await gear(page).focus();
  await page.keyboard.press('Tab');
  await expect.poll(width).toBe(96);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('the bar fits at every width, with the filter and both icons in view', async ({ page }) => {
  await open(page);
  for (const width of [1600, 1440, 1300, 1200, 1100, 1000, 900, 800, 700, 620, 561, 480, 380]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page
      .locator('.topbar__in')
      .evaluate((el) => Math.max(0, el.scrollWidth - el.clientWidth));
    expect(over, `at ${width}px`).toBeLessThanOrEqual(1);
    await expect(page.locator('.pfilter')).toBeInViewport({ ratio: 1 });
    await expect(gear(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('group', { name: 'Theme' })).toBeInViewport({ ratio: 1 });
    await gear(page).click();
    const box = await panel(page).boundingBox();
    expect(box?.x ?? -1, `settings at ${width}px`).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
  }
});
