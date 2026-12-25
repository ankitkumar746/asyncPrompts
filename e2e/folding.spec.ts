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
const NEEDS = '[data-status="awaiting_human"]';

test('new cards start folded, with a line of background and a "New" dot', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('asyncPrompts.newCards', 'folded'));
  await open(page);
  const limits = card(page, /request limit/);
  await expect(limits).toHaveClass(/card--folded/);
  await expect(limits.locator('.folded__bg')).toContainText('No endpoint limits requests today');
  await expect(limits.locator('.folded__dot')).toHaveText('New');

  // Opened once, it stays open (and no longer new) after a reload.
  await limits.locator('button.folded').click();
  await expect(limits).not.toHaveClass(/card--folded/);
  await expect(limits.getByRole('checkbox').first()).toBeVisible();
  await page.reload();
  await expect(limits).not.toHaveClass(/card--folded/);
  await expect(card(page, /guest cart/)).toHaveClass(/card--folded/);
});

test('the setting makes new cards start open', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('asyncPrompts.newCards', 'folded'));
  await open(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const setting = page.getByRole('group', { name: 'New cards start' });
  await expect(setting.getByRole('radio', { name: 'Folded' })).toBeChecked();
  await expect(page.locator(`${NEEDS}.card--folded`).first()).toBeVisible();
  await setting.getByText('Open', { exact: true }).click();
  await expect(setting.getByRole('radio', { name: 'Open' })).toBeChecked();
  await expect(page.locator(`${NEEDS}.card--folded`)).toHaveCount(0);
});

test('"Fold all" folds every card in the section, "Unfold all" opens them', async ({ page }) => {
  await open(page);
  const needs = page.locator(NEEDS);
  const total = await needs.count();
  expect(total).toBeGreaterThan(1);
  await expect(page.locator(`${NEEDS}.card--folded`)).toHaveCount(0);

  await page.getByRole('button', { name: 'Fold all cards in Needs you' }).click();
  await expect(page.locator(`${NEEDS}.card--folded`)).toHaveCount(total);
  const unfold = page.getByRole('button', { name: 'Unfold all cards in Needs you' });
  await expect(unfold).toBeVisible();

  await unfold.click();
  await expect(page.locator(`${NEEDS}.card--folded`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fold all cards in Needs you' })).toBeVisible();
});

test('options you answered are put away until you press Change or Claude changes them', async ({
  page,
}) => {
  await open(page);
  const pay = card(page, /payment provider/);
  await pay.locator('.opt', { hasText: 'Stripe' }).click();
  await pay.getByRole('button', { name: 'Send choice' }).click();
  await expect(pay).toHaveAttribute('data-status', 'awaiting_agent');
  demo.store.agentReply('payment-provider', { text: 'Built. Does it work for you?' });
  await expect(pay).toHaveAttribute('data-status', 'awaiting_human');
  await expect(pay.getByText('You picked: Stripe')).toBeVisible();
  await expect(pay.locator('.opt')).toHaveCount(0);

  // Change shows them again, ready for the keyboard; a reload puts them away.
  await pay.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(pay.getByRole('radio', { name: /Stripe/ })).toBeFocused();
  await expect(pay.getByRole('radio', { name: /Stripe/ })).not.toBeChecked();
  await page.reload();
  await expect(pay.locator('.opt')).toHaveCount(0);

  // What you picked and did not send yet stays in view.
  await pay.getByRole('button', { name: 'Change', exact: true }).click();
  await pay.locator('.opt', { hasText: 'Adyen' }).click();
  await expect(pay.locator('.draft[data-state="saved"]')).toBeVisible();
  await page.reload();
  await expect(pay.getByRole('radio', { name: /Adyen/ })).toBeChecked();
  await pay.locator('.opt', { hasText: 'Adyen' }).click(); // clears it
  await expect(pay.getByRole('radio', { name: /Adyen/ })).not.toBeChecked();
  await page.waitForTimeout(600); // the draft is saved a moment later
  await page.reload();
  await expect(pay.locator('.opt')).toHaveCount(0);

  // A plain reply needs no option.
  await pay.getByRole('textbox', { name: 'Reply to Claude' }).fill('Yes, it works');
  await pay.getByRole('button', { name: 'Send reply' }).click();
  await expect(pay).toHaveAttribute('data-status', 'awaiting_agent');
  demo.store.agentReply('payment-provider', {
    text: 'And which one second?',
    update: {
      options: [
        { id: 'adyen', label: 'Adyen' },
        { id: 'mollie', label: 'Mollie' },
      ],
    },
  });
  await expect(pay.getByRole('radio', { name: /Mollie/ })).toBeVisible();
  await expect(pay.getByText(/^You picked/)).toHaveCount(0);
});

test('options picked in an earlier answer show as answered', async ({ page }) => {
  await open(page);
  const limits = card(page, /request limit/);
  await limits.locator('.opt', { hasText: 'auth/login' }).click();
  await limits.locator('.opt', { hasText: 'POST /checkout' }).click();
  await limits.getByRole('button', { name: 'Send choices' }).click();
  await expect(limits).toHaveAttribute('data-status', 'awaiting_agent');

  // Claude follows up on the rest without narrowing the options.
  demo.store.agentReply('rate-limits', { text: 'What about search and webhooks?' });
  await expect(limits).toHaveAttribute('data-status', 'awaiting_human');
  await limits.getByRole('button', { name: 'Change', exact: true }).click();
  const login = limits.locator('.opt', { hasText: 'auth/login' });
  await expect(login).toHaveClass(/opt--answered/);
  await expect(login).toContainText('✓ answered');
  await expect(limits.locator('.opt', { hasText: 'GET /search' })).not.toHaveClass(/opt--answered/);
  // Still pickable: nothing is pre-ticked or locked.
  await expect(limits.getByRole('checkbox', { name: /auth\/login/ })).not.toBeChecked();
  await expect(limits.getByRole('checkbox', { name: /auth\/login/ })).toBeEnabled();
});
