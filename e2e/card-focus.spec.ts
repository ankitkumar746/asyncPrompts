/**
 * Reading room in a card: a long option list can be hidden so the
 * conversation gets the space, and a card can open full screen (the answer
 * below the conversation; beside it on a wide window, if chosen).
 */
import { expect, type Page, test } from '@playwright/test';
import { startDemo } from '../scripts/demo-agent.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
});
test.afterEach(async () => {
  await demo.close();
});

const CHOICE = 'payment-provider';
const QUESTION = 'guest-cart';
const byId = (page: Page, id: string) => page.locator(`[data-item="${id}"]`);

/** A thread long enough to scroll inside its card. */
function longThread(id: string, turns = 5) {
  for (let i = 1; i <= turns; i++) {
    demo.store.humanReply(id, { text: `Follow-up ${i}?` });
    demo.store.agentReply(id, {
      text: `Answer ${i}.\n\nA paragraph long enough to make the thread tall.\n\n- one\n- two\n- three`,
    });
  }
}

async function open(page: Page) {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
  await page.waitForTimeout(1200);
}

const height = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => el.getBoundingClientRect().height);

test('hiding the options gives the conversation the room, and you can still send', async ({
  page,
}) => {
  longThread(CHOICE);
  await open(page);
  const card = byId(page, CHOICE);
  await card.scrollIntoViewIfNeeded();
  const conversation = `[data-item="${CHOICE}"] .conversation`;
  const before = await height(page, conversation);

  await card.getByText('Adyen', { exact: true }).click();
  await card.getByRole('button', { name: 'Hide options' }).click();
  await expect(card.getByRole('radio')).toHaveCount(0);
  const toggle = card.getByRole('button', { name: /options · Picked: Adyen/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => height(page, conversation)).toBeGreaterThan(before + 120);

  // Still answerable while hidden.
  await card.getByRole('button', { name: 'Send choice' }).click();
  await expect.poll(() => demo.store.get(CHOICE)?.thread.at(-1)?.choices?.[0]?.id).toBe('adyen');
});

test('hidden options stay hidden across a section move, and open when Claude changes them', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, CHOICE);
  await card.getByRole('button', { name: 'Hide options' }).click();
  await expect(card.getByRole('button', { name: /options · Nothing picked/ })).toBeVisible();

  // To "Claude is working" and back: still hidden.
  demo.store.humanReply(CHOICE, { text: 'Fees?' });
  await expect(card).toHaveAttribute('data-status', 'awaiting_agent');
  demo.store.agentReply(CHOICE, { text: 'Roughly the same.' });
  await expect(card).toHaveAttribute('data-status', 'awaiting_human');
  await expect(card.getByRole('button', { name: /options · Nothing picked/ })).toBeVisible();
  await page.reload();
  await expect(card.getByRole('button', { name: /options · Nothing picked/ })).toBeVisible();

  // New options: shown again, so nothing new stays hidden.
  demo.store.agentReply(CHOICE, {
    text: 'Added one.',
    update: {
      options: [
        { id: 'stripe', label: 'Stripe' },
        { id: 'adyen', label: 'Adyen' },
        { id: 'braintree', label: 'Braintree' },
      ],
    },
  });
  await expect(card.getByRole('radio', { name: 'Braintree' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Hide options' })).toBeVisible();
});

test('sending with nothing picked while hidden shows the options again', async ({ page }) => {
  await open(page);
  const card = byId(page, CHOICE);
  await card.getByRole('button', { name: 'Hide options' }).click();
  await card.getByRole('button', { name: 'Send choice' }).click();
  await expect(card.getByRole('radio', { name: /Stripe/ })).toBeFocused();
});

test('full screen: answer below by default, beside on request, keeps your draft and pick', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  longThread(CHOICE);
  await open(page);
  const card = byId(page, CHOICE);
  await card.getByText('Mollie', { exact: true }).click();
  await card.getByRole('textbox', { name: 'Note for Claude' }).fill('Check iDEAL fees');
  await card.getByRole('button', { name: 'Full screen' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Mollie/ })).toBeChecked();
  await expect(dialog.getByRole('textbox', { name: 'Note for Claude' })).toHaveValue(
    'Check iDEAL fees',
  );
  expect(page.url()).toContain(`#card=${CHOICE}`);

  const parts = async () => {
    const conversation = await dialog.locator('.conversation').boundingBox();
    const side = await dialog.locator('.card__side').boundingBox();
    if (!conversation || !side) throw new Error('missing parts');
    return { conversation, side };
  };
  // By default the answer sits below the conversation, as in the list.
  let { conversation, side } = await parts();
  expect(side.y).toBeGreaterThanOrEqual(conversation.y + conversation.height - 6);
  // The card's own switch puts it beside, the conversation at most of the window's height.
  const layout = dialog.getByRole('button', { name: 'Answer beside the conversation' });
  await layout.click();
  await expect(layout).toHaveAttribute('aria-pressed', 'true');
  ({ conversation, side } = await parts());
  expect(side.x).toBeGreaterThan(conversation.x + conversation.width - 2);
  expect(conversation.height).toBeGreaterThan(800 * 0.55);
  // It opens at the newest message.
  const scroll = await dialog
    .locator('.conversation')
    .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(scroll).toBeLessThan(30);

  // The page behind can't be used.
  expect(await page.evaluate(() => document.querySelector('dialog')?.matches(':modal'))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.classList.contains('has-full'))).toBe(
    true,
  );

  // Esc closes; focus goes back to the button; the draft is still there.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Full screen' })).toBeFocused();
  await expect(card.getByRole('radio', { name: /Mollie/ })).toBeChecked();
  expect(page.url()).not.toContain('#card=');
});

test('full screen: one column on a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  longThread(CHOICE);
  await open(page);
  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  const conversation = await dialog.locator('.conversation').boundingBox();
  const side = await dialog.locator('.card__side').boundingBox();
  if (!conversation || !side) throw new Error('missing parts');
  // (The conversation box overlaps its neighbours by a few pixels of focus-ring room.)
  expect(side.y).toBeGreaterThanOrEqual(conversation.y + conversation.height - 6);
  expect(conversation.height).toBeGreaterThan(200);
  // Everything fits the window: the send button is on screen.
  await expect(dialog.getByRole('button', { name: 'Send choice' })).toBeInViewport();
  // Side by side can't fit here, so there is no switch for it.
  await expect(dialog.getByRole('button', { name: 'Answer beside the conversation' })).toBeHidden();
});

test('full screen, stacked on a short laptop window: Send stays in view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  longThread(CHOICE);
  await open(page);
  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Send choice' })).toBeInViewport({ ratio: 1 });
});

test('full screen: a card that matches the default again follows it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const setting = page.getByRole('button', {
    name: 'Full-screen cards: answer beside the conversation',
  });
  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Answer beside the conversation' }).click();
  await expect(dialog.locator('.card--side')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await setting.click(); // default: beside (now the same as the card's)
  await setting.click(); // default: below again
  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog').locator('.card--side')).toHaveCount(0);
});

test('full screen: the header sets the default layout; a card can still differ', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const setting = page.getByRole('button', {
    name: 'Full-screen cards: answer beside the conversation',
  });
  await expect(setting).toHaveAttribute('aria-pressed', 'false');
  await setting.click();
  await expect(setting).toHaveAttribute('aria-pressed', 'true');

  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  const layout = dialog.getByRole('button', { name: 'Answer beside the conversation' });
  await expect(layout).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('.card--side')).toHaveCount(1);
  // This card goes back to below; the default stays beside.
  await layout.click();
  await expect(dialog.locator('.card--side')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(setting).toHaveAttribute('aria-pressed', 'true');
  await byId(page, CHOICE).getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog').locator('.card--side')).toHaveCount(0);
});

test('full screen: Back closes it, and a reload with the link opens it again', async ({ page }) => {
  await open(page);
  const card = byId(page, QUESTION);
  await card.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await card.getByRole('button', { name: 'Full screen' }).click();
  await page.reload();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('heading', { level: 3 })).toContainText(
    'guest cart',
  );
  await page.getByRole('dialog').getByRole('button', { name: 'Exit full screen' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(page.url()).not.toContain('#card=');
});

test('full screen: Esc in the rename field cancels the rename only', async ({ page }) => {
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Rename card' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('textbox', { name: 'Your name for this card' })).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test('full screen: Tab stays inside, and sending keeps it open as the card moves', async ({
  page,
}) => {
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(
      () =>
        document.activeElement?.closest('dialog') !== null ||
        document.activeElement === document.body,
    );
    expect(inside).toBe(true);
  }
  await dialog.getByRole('textbox', { name: 'Your answer' }).fill('Merge them.');
  await dialog.getByRole('button', { name: 'Send answer' }).click();
  await expect(byId(page, QUESTION)).toHaveAttribute('data-status', 'awaiting_agent');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Merge them.')).toBeVisible();
});

test('full screen: resolving the card closes it and says so', async ({ page }) => {
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  demo.store.resolve(QUESTION, 'human', 'propose');
  demo.store.resolve(QUESTION, 'agent', 'accept');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#announcer')).toContainText('resolved');
  // The page is usable again.
  expect(await page.evaluate(() => document.documentElement.classList.contains('has-full'))).toBe(
    false,
  );
});

/** Where the tab is in its history (Chrome's Navigation API). */
const historyAt = (page: Page) =>
  page.evaluate(() => {
    const nav = (
      window as unknown as { navigation: { currentEntry: { index: number; url: string } } }
    ).navigation;
    return { index: nav.currentEntry.index, url: nav.currentEntry.url };
  });

test('full screen: a double-click on the button opens it and presses nothing inside', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, CHOICE);
  await card.getByRole('button', { name: 'Full screen' }).dblclick();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
  // The second click of the double-click, landing on an option in the sheet.
  const went = await dialog
    .getByText('Stripe', { exact: true })
    .evaluate((el) =>
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 })),
    );
  expect(went).toBe(false);
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  // A fresh click picks as usual.
  await dialog.getByText('Stripe', { exact: true }).click();
  await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(1);
});

test('full screen: closing leaves no extra history step, however it closes', async ({ page }) => {
  await open(page);
  const card = byId(page, QUESTION);
  const start = await historyAt(page);
  const dialog = page.getByRole('dialog');

  // Esc, Forward (opens again), Esc: back where it started.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.goForward();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => historyAt(page)).toEqual(start);

  // Opened, reloaded with the link, closed.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await page.reload();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Exit full screen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => historyAt(page)).toEqual(start);

  // Resolved while open.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await expect(dialog).toBeVisible();
  demo.store.resolve(QUESTION, 'human', 'propose');
  demo.store.resolve(QUESTION, 'agent', 'accept');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => historyAt(page)).toEqual(start);
});

test('full screen: a link to a card that is not open is dropped, and does not open a later card', async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => window.history.replaceState(null, '', '#card=later'));
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
  await expect.poll(() => page.url()).not.toContain('#card=');

  demo.store.postItems([{ id: 'later', kind: 'question', title: 'Posted later?' }], demo.sessionId);
  await expect(byId(page, 'later')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('full screen: Forward onto the link of a card resolved since is dropped too', async ({
  page,
}) => {
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  demo.store.resolve(QUESTION, 'human', 'propose');
  demo.store.resolve(QUESTION, 'agent', 'accept');
  await expect(byId(page, QUESTION)).toHaveCount(0);

  await page.goForward();
  await expect.poll(() => page.url()).not.toContain('#card=');
  // Claude reopens it: it comes back to the list, not full screen by itself.
  demo.store.resolve(QUESTION, 'agent', 'reopen');
  await expect(byId(page, QUESTION)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('full screen: closing from a field returns focus to the button, and keeps the text', async ({
  page,
}) => {
  await open(page);
  const card = byId(page, QUESTION);
  const dialog = page.getByRole('dialog');

  // Esc from the field.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await dialog.getByRole('textbox', { name: 'Your answer' }).fill('Keep this.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Full screen' })).toBeFocused();
  await expect(card.getByRole('textbox', { name: 'Your answer' })).toHaveValue('Keep this.');

  // The browser's Back from the field.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await dialog.getByRole('textbox', { name: 'Your answer' }).focus();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Full screen' })).toBeFocused();

  // A choice card's note.
  const choice = byId(page, CHOICE);
  await choice.getByRole('button', { name: 'Full screen' }).click();
  await dialog.getByRole('textbox', { name: 'Note for Claude' }).fill('Cheapest, please.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(choice.getByRole('button', { name: 'Full screen' })).toBeFocused();
  await expect(choice.getByRole('textbox', { name: 'Note for Claude' })).toHaveValue(
    'Cheapest, please.',
  );
});

test('full screen: an open "Not yet" form and "Add a message" stay open across it', async ({
  page,
}) => {
  demo.store.resolve(QUESTION, 'agent', 'propose');
  await open(page);
  const card = byId(page, QUESTION);
  const dialog = page.getByRole('dialog');
  await card.getByRole('button', { name: 'Not yet' }).click();
  await card.getByRole('button', { name: 'Full screen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'What is still open' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('textbox', { name: 'What is still open' })).toBeVisible();

  demo.store.humanReply(CHOICE, { text: 'Fees?' });
  const working = byId(page, CHOICE);
  await expect(working).toHaveAttribute('data-status', 'awaiting_agent');
  await working.getByRole('button', { name: 'Add a message' }).click();
  await working.getByRole('button', { name: 'Full screen' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Message for Claude' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Exit full screen' }).click();
  await expect(working.getByRole('textbox', { name: 'Message for Claude' })).toBeVisible();
});

test('full screen: announcements and banners are inside the sheet while it is open', async ({
  page,
}) => {
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.fullscreen__status [aria-live="polite"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.shell__main > .sr[aria-live="polite"]')).toHaveCount(1);
});

const setClaudes = (id: string, level: 1 | 2 | 3, reason: string) =>
  demo.store.agentReply(id, {
    text: `Priority: ${reason}`,
    update: { priority: { level, reason } },
  });

test('full screen: the priority label and pin work inside the sheet', async ({ page }) => {
  setClaudes(QUESTION, 2, 'Needed this week');
  await open(page);
  await byId(page, QUESTION).getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');

  await dialog.getByRole('button', { name: 'Pin card to the top of its section' }).click();
  await expect(dialog.getByRole('button', { name: 'Unpin card' })).toBeVisible();
  await expect.poll(() => demo.store.get(QUESTION)?.pinned).toBe(true);

  await dialog.getByRole('button', { name: /^Priority: P2/ }).click();
  await dialog.getByRole('menu').getByRole('menuitemradio', { name: /P1/ }).click();
  await expect(dialog.getByRole('button', { name: /^Priority: P1 · set by you/ })).toBeVisible();
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const card = byId(page, QUESTION);
  await expect(card.getByRole('button', { name: 'Unpin card' })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Priority: P1/ })).toBeVisible();
});

test('full screen: the priority filter never hides the card that is open', async ({ page }) => {
  setClaudes(QUESTION, 1, 'Blocks checkout');
  setClaudes(CHOICE, 2, 'Needed this week');
  await open(page);
  await page.locator('.pfilter').getByRole('button', { name: 'P1', exact: true }).click();
  await expect(byId(page, CHOICE)).toHaveCount(0);

  // Lowered to P3 while open: stays open, and stays in the list after.
  const card = byId(page, QUESTION);
  await card.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Priority: P1/ }).click();
  await dialog.getByRole('menu').getByRole('menuitemradio', { name: /P3/ }).click();
  await expect(dialog.getByRole('button', { name: /^Priority: P3/ })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();

  // Reloaded with its link while the filter would hide it: opens anyway.
  await card.getByRole('button', { name: 'Full screen' }).click();
  await page.reload();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: /^Priority: P3/ }),
  ).toBeVisible();
});
