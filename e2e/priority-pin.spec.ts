/**
 * Priority labels (P1-P3), the priority filter and pinning. Nothing reorders
 * on its own: a priority is a label, the filter only hides, and only a pin
 * (the human's own move) brings a card to the top of its section.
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

const byId = (page: Page, id: string) => page.locator(`[data-item="${id}"]`);
const idsIn = (page: Page, status: 'needs' | 'working') =>
  page
    .locator(`article.card--${status}`)
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.item));

async function open(page: Page) {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
  await page.waitForTimeout(1200); // cards rising in
}

const setClaudes = (id: string, level: 1 | 2 | 3, reason: string) =>
  demo.store.agentReply(id, {
    text: `Priority: ${reason}`,
    update: { priority: { level, reason } },
  });

test('every card shows its priority label without hovering, P1-P3 or P– when none', async ({
  page,
}) => {
  setClaudes('guest-cart', 1, 'Blocks the checkout work');
  await open(page);
  await page.mouse.move(2, 2); // pointer off every card
  const label = (id: string) => byId(page, id).locator('.card__top .prio');
  await expect(label('guest-cart')).toHaveText('P1');
  await expect(label('guest-cart')).toBeVisible();
  const other = (await idsIn(page, 'needs')).find((id) => id !== 'guest-cart') ?? '';
  const empty = label(other);
  await expect(empty).toHaveText('P–');
  expect(await empty.evaluate((el) => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0.5);
});

test("Claude's priority shows as a label; yours wins, survives reloads, and can go back", async ({
  page,
}) => {
  setClaudes('guest-cart', 2, 'Needed before the checkout work');
  await open(page);
  const card = byId(page, 'guest-cart');
  const pill = card.getByRole('button', { name: /^Priority: P2/ });
  await expect(pill).toHaveText('P2');
  await expect(card.locator('.msg__prio')).toContainText(
    'Claude setP2Needed before the checkout work',
  );

  await pill.click();
  const menu = card.getByRole('menu');
  await expect(menu.getByRole('menuitemradio', { name: /P2/ })).toBeFocused();
  await menu.getByRole('menuitemradio', { name: /P1/ }).click();
  await expect(card.getByRole('button', { name: /^Priority: P1 · set by you/ })).toBeVisible();
  expect(demo.store.get('guest-cart')?.humanPriority).toBe(1);

  // Claude changes its own; yours still shows.
  setClaudes('guest-cart', 3, 'Can wait after all');
  await page.reload();
  await expect(card.getByRole('button', { name: /^Priority: P1/ })).toHaveText('P1');

  // Back to Claude's, with the keyboard.
  await card.getByRole('button', { name: /^Priority: P1/ }).click();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('menu')).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Priority: P1/ })).toBeFocused();
  await card.getByRole('button', { name: /^Priority: P1/ }).click();
  await card.getByRole('menuitem', { name: 'Use Claude’s (P3)' }).click();
  await expect(card.getByRole('button', { name: /^Priority: P3/ })).toHaveText('P3');
  expect(demo.store.get('guest-cart')?.humanPriority).toBeUndefined();
});

test('the filter hides cards without reordering them, and the counts say so', async ({ page }) => {
  // Shown even before any card has a priority.
  await open(page);
  await expect(page.locator('.pfilter')).toBeVisible();
  const before = await idsIn(page, 'needs');

  setClaudes('rate-limits', 1, 'Blocks the launch');
  setClaudes('guest-cart', 1, 'Blocks checkout');
  setClaudes('payment-provider', 2, 'Needed this week');
  const filter = page.locator('.pfilter');
  await expect(filter).toBeVisible();
  await filter.getByRole('button', { name: 'P1', exact: true }).click();

  // Only the P1 cards, in the same order as before.
  await expect
    .poll(() => idsIn(page, 'needs'))
    .toEqual(before.filter((id) => id === 'rate-limits' || id === 'guest-cart'));
  const needsHead = page.locator('#sec-needs');
  await expect(needsHead).toContainText(`${before.length}· 2 shown`);
  // The hero and header still count every card.
  await expect(page.locator('.counts')).toContainText(`${before.length}need you`);

  // Remembered across a reload; P3 also has the cards without a priority.
  await page.reload();
  await expect(filter.getByRole('button', { name: 'P1', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(filter.getByRole('button')).toHaveText(['P1', 'P2', 'P3', 'Later', 'Review']);
  await filter.getByRole('button', { name: 'P3', exact: true }).click();
  await expect
    .poll(() => idsIn(page, 'needs'))
    .toEqual(before.filter((id) => id !== 'payment-provider'));

  // A filter that hides a whole section says so and offers the way back.
  await filter.getByRole('button', { name: 'P1', exact: true }).click();
  await filter.getByRole('button', { name: 'P3', exact: true }).click();
  setClaudes('payment-provider', 1, 'Blocks the launch');
  await filter.getByRole('button', { name: 'P2', exact: true }).click();
  await expect(page.getByText('Your filter hides all')).toBeVisible();
  await page.getByRole('button', { name: 'Show all' }).first().click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(before);
  await expect(needsHead).not.toContainText('shown');
});

test('a pinned card sits at the top of its section, follows it, and unpins on resolve', async ({
  page,
}) => {
  await open(page);
  const before = await idsIn(page, 'needs');
  const id = before[2] ?? '';
  const card = byId(page, id);
  await card.hover();
  await card.getByRole('button', { name: 'Pin card to the top of its section' }).click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual([id, ...before.filter((x) => x !== id)]);
  expect(demo.store.get(id)?.pinned).toBe(true);
  await expect(card.getByRole('button', { name: 'Unpin card' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Survives a reload, and shows on the folded row.
  await page.reload();
  await expect.poll(() => idsIn(page, 'needs')).toEqual([id, ...before.filter((x) => x !== id)]);
  await card.getByRole('button', { name: 'Fold card to one line' }).click();
  await expect(card.locator('.folded__pin')).toBeVisible();
  await card.locator('.folded').click();

  // It moves to "Claude is working" and stays on top there.
  const first = before[0] ?? '';
  demo.store.humanReply(first, { text: 'First one, answered', clientId: 'c-1' });
  demo.store.humanReply(id, { text: 'Pinned one, answered', clientId: 'c-2' });
  await expect.poll(() => idsIn(page, 'working')).toEqual([id, first]);

  // Resolving clears the pin.
  demo.store.resolve(id, 'agent', 'propose');
  demo.store.resolve(id, 'human', 'accept');
  expect(demo.store.get(id)?.pinned).toBeUndefined();
  await expect.poll(() => idsIn(page, 'working')).toEqual([first]);
});

test('a shown card never vanishes on its own: the filter is worked out again only on a chip change', async ({
  page,
}) => {
  setClaudes('rate-limits', 1, 'Blocks the launch');
  setClaudes('guest-cart', 1, 'Blocks checkout');
  await open(page);
  const filter = page.locator('.pfilter');
  const p1 = filter.getByRole('button', { name: 'P1', exact: true });
  await p1.click();
  const both = (await idsIn(page, 'needs')).filter((x) => x !== undefined);
  expect([...both].sort()).toEqual(['guest-cart', 'rate-limits']);

  // Mid-rename, Claude lowers the card: it stays, with its new label, and the
  // rename keeps its text and focus.
  const cart = byId(page, 'guest-cart');
  await cart.hover();
  await cart.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Half');
  setClaudes('guest-cart', 2, 'Can follow the launch');
  await expect(cart.locator('.msg__prio').last()).toContainText('Can follow the launch');
  await page.keyboard.type(' typed');
  await expect(cart.locator('.title-edit__field')).toBeFocused();
  await expect(cart.locator('.title-edit__field')).toHaveValue('Half typed');
  await page.keyboard.press('Escape');

  // Your own change doesn't hide it either.
  const limits = byId(page, 'rate-limits');
  await limits.getByRole('button', { name: /^Priority: P1/ }).click();
  await limits.getByRole('menu').getByRole('menuitemradio', { name: /P3/ }).click();
  await expect(limits.getByRole('button', { name: /^Priority: P3/ })).toBeVisible();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(both);

  // A new P1 card shows up; a chip change then applies the filter afresh.
  demo.store.postItems(
    [
      {
        id: 'new-p1',
        kind: 'question',
        title: 'Which region?',
        background: 'Needed for the launch.',
        priority: { level: 1, reason: 'Blocks the launch' },
      },
    ],
    demo.sessionId,
  );
  await expect.poll(() => idsIn(page, 'needs')).toEqual([...both, 'new-p1']);
  // Focus is still on rate-limits' priority button (which would keep it): leave the cards.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p1.click();
  await p1.click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['new-p1']);

  // A hidden card that comes to match shows up at once, in its place: one
  // Claude raises back to P1, and one that had no priority at all.
  setClaudes('guest-cart', 1, 'Blocks checkout again');
  setClaudes('payment-provider', 1, 'Blocks the launch too');
  await expect
    .poll(async () => (await idsIn(page, 'needs')).sort())
    .toEqual(['guest-cart', 'new-p1', 'payment-provider']);

  // A card you're typing in stays through a chip click, though it no longer matches.
  const field = cart.getByRole('textbox').first();
  await field.click();
  await page.keyboard.type('Still writing');
  setClaudes('guest-cart', 3, 'Can wait');
  await expect(cart.getByRole('button', { name: /^Priority: P3/ })).toBeVisible();
  await p1.click();
  await p1.click();
  await expect(cart).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Still writing');
  expect(await idsIn(page, 'needs')).not.toContain('rate-limits');
});

test('the priority menu stays on a narrow screen; Home and End move through it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  setClaudes('guest-cart', 2, 'Needed before the checkout work');
  await open(page);
  const card = byId(page, 'guest-cart');
  await card.getByRole('button', { name: /^Priority: P2/ }).click();
  const menu = card.getByRole('menu');
  const box = await menu.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
  const items = menu.getByRole('menuitemradio');
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: /^Later/ })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(items.first()).toBeFocused();
});

test('pin and unpin from the keyboard keep focus on the button as the card moves', async ({
  page,
}) => {
  await open(page);
  const before = await idsIn(page, 'needs');
  const id = before[2] ?? '';
  const card = byId(page, id);
  await card.hover();
  await card.getByRole('button', { name: 'Pin card to the top of its section' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => idsIn(page, 'needs')).toEqual([id, ...before.filter((x) => x !== id)]);
  await expect(card.getByRole('button', { name: 'Unpin card' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => idsIn(page, 'needs')).toEqual(before);
  await expect(
    card.getByRole('button', { name: 'Pin card to the top of its section' }),
  ).toBeFocused();
});

test('a card marked Later is put aside: only its chip shows it, and it can come back', async ({
  page,
}) => {
  setClaudes('guest-cart', 1, 'Blocks checkout');
  setClaudes('rate-limits', 1, 'Blocks the launch');
  await open(page);
  const before = await idsIn(page, 'needs');
  const others = before.filter((id) => id !== 'guest-cart');
  const card = byId(page, 'guest-cart');
  const chip = (name: string | RegExp) =>
    page.locator('.pfilter').getByRole('button', { name, exact: true });
  const count = page.locator('.counts button').first().locator('b');

  await card.getByRole('button', { name: /^Priority: P1/ }).click();
  await card.getByRole('menuitem', { name: /^Later/ }).click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(others);
  expect(demo.store.get('guest-cart')?.later).toBe(true);
  await expect(count).toHaveText(String(others.length));
  await expect(chip('Later 1')).toBeFocused(); // not lost with the card

  // Not among the P1 cards either, and there after a reload.
  await chip('P1').click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['rate-limits']);
  await chip('P1').click();
  await page.reload();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(others);
  await chip('Later 1').click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['guest-cart']);
  await expect(card.locator('.card__top .prio')).toHaveText('P1 · Later');

  // Claude writing on it doesn't bring it back; you do.
  demo.store.agentReply('guest-cart', { text: 'One more detail.' });
  await expect(card).toContainText('One more detail.');
  await chip('Later 1').click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(others);
  await chip('Later 1').click();
  await card.getByRole('button', { name: /^Priority: P1/ }).click();
  await card.getByRole('menuitem', { name: 'Bring back' }).click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual([]);
  await chip('Later').click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(before);
  expect(demo.store.get('guest-cart')?.later).toBeUndefined();
});

test('Review shows only the cards Claude wants to close', async ({ page }) => {
  setClaudes('guest-cart', 1, 'Blocks checkout');
  await open(page);
  const before = await idsIn(page, 'needs');
  const chip = (name: string) =>
    page.locator('.pfilter').getByRole('button', { name, exact: true });

  await chip('Review').click();
  await expect(page.getByText('Your filter hides all')).toBeVisible();
  // Yours to close is not Claude's: only what waits for your word is here.
  demo.store.resolve('guest-cart', 'human', 'propose');
  demo.store.resolve('rate-limits', 'agent', 'propose', { summary: 'Limits stay as they are.' });
  await expect(chip('Review 1')).toBeVisible();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['rate-limits']);
  await page.reload();
  await expect(chip('Review 1')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['rate-limits']);

  // One you put aside stays under Later.
  demo.store.resolve('payment-provider', 'agent', 'propose', { summary: 'Settled.' });
  await expect.poll(() => idsIn(page, 'needs')).toHaveLength(2);
  demo.store.setLater('payment-provider', true);
  await expect.poll(() => idsIn(page, 'needs')).toEqual(['rate-limits']);
  await expect(chip('Review 1')).toBeVisible();

  await byId(page, 'rate-limits').getByRole('button', { name: 'Agree & resolve' }).click();
  await expect.poll(() => demo.store.get('rate-limits')?.resolution.state).toBe('resolved');
  await expect(chip('Review')).toBeVisible();
  await chip('Review').click();
  await expect
    .poll(() => idsIn(page, 'needs'))
    .toEqual(
      before.filter((id) => !['rate-limits', 'payment-provider', 'guest-cart'].includes(id ?? '')),
    );
});

test('with every card put aside, the page says where they are; answering one brings it back', async ({
  page,
}) => {
  await open(page);
  const ids = (await idsIn(page, 'needs')).filter((id) => id !== undefined);
  for (const id of ids) demo.store.setLater(id, true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nothing needs you.');
  await expect(page.getByText('What you put aside is under Later.')).toBeVisible();
  // The chips show though no card has a priority.
  await page
    .locator('.pfilter')
    .getByRole('button', { name: `Later ${ids.length}` })
    .click();
  await expect.poll(() => idsIn(page, 'needs')).toEqual(ids);
  const first = ids[0] ?? '';
  demo.store.humanReply(first, { text: 'Now', clientId: 'later-1' });
  await expect.poll(() => idsIn(page, 'needs')).toEqual(ids.slice(1));
  expect(demo.store.get(first)?.later).toBeUndefined();
  await expect(page.locator('.counts')).toContainText('1working');
});
