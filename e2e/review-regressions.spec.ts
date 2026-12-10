/**
 * Regressions from the UI review: state that must survive a card changing
 * section, stale picks, focus, keyboard paths, sanitising, end of session.
 * The agent side is driven by hand (no scripted replies) for exact timing.
 */
import { expect, type Page, test } from '@playwright/test';
import { startDemo } from '../scripts/demo-agent.js';

type Demo = Awaited<ReturnType<typeof startDemo>>;
let demo: Demo;
let closed = false;

test.beforeEach(async () => {
  demo = await startDemo({ port: 0, open: false, scripted: false });
  closed = false;
});
test.afterEach(async () => {
  if (!closed) await demo.close();
});

const card = (page: Page, title: RegExp) => page.getByRole('article', { name: title });
const open = async (page: Page) => {
  await page.goto(demo.newLaunchUrl());
  await expect(page.getByRole('heading', { level: 1 })).toContainText('need you');
};
const humanMessages = (id: string) =>
  demo.store.get(id)?.thread.filter((m) => m.author === 'human') ?? [];

test('a sent answer is not left behind as a draft when the card moves', async ({ page }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  await guest.getByRole('textbox').fill('My final answer');
  await page.waitForTimeout(600); // past the draft debounce
  await guest.getByRole('button', { name: 'Send answer' }).click();
  await expect(guest.getByText('Sent. Claude hasn’t seen it yet')).toBeVisible();
  await expect(guest.getByRole('textbox')).toHaveCount(0);
  demo.store.agentReply('guest-cart', { text: 'Understood.' });
  await expect(guest.getByRole('textbox')).toHaveValue('');
  expect(humanMessages('guest-cart')).toHaveLength(1);
  await page.reload();
  await expect(card(page, /guest cart/).getByRole('textbox')).toHaveValue('');
});

test('typing survives Claude replying mid-sentence, and keeps focus', async ({ page }) => {
  await open(page);
  demo.store.humanReply('drop-coupons', { text: 'first' });
  const coupons = card(page, /coupons_v1/);
  await coupons.getByRole('button', { name: 'Add a message' }).click();
  await page.keyboard.type('also keep the coupon ');
  demo.store.agentReply('drop-coupons', { text: 'Noted.' });
  await expect(coupons.getByText('Noted.')).toBeVisible();
  await page.keyboard.type('codes please');
  await expect(coupons.getByRole('textbox')).toHaveValue('also keep the coupon codes please');
  await expect(coupons.getByRole('textbox')).toBeFocused();
});

test('a pick made before Claude changed the options is dropped, not sent', async ({ page }) => {
  await open(page);
  const provider = card(page, /payment provider/);
  await provider.getByText('Stripe', { exact: true }).click();
  demo.store.agentReply('payment-provider', {
    text: 'Reworded the options.',
    update: {
      options: [
        { id: 'stripe', label: 'Stripe Connect (marketplace)' },
        { id: 'adyen', label: 'Adyen' },
      ],
    },
  });
  await expect(provider.getByText(/changed the options since you picked/)).toBeVisible();
  await expect(provider.getByRole('radio', { name: /Stripe Connect/ })).not.toBeChecked();
});

test('Tab from a picked option does not replace it with "Other"', async ({ page }) => {
  await open(page);
  const provider = card(page, /payment provider/);
  await provider.getByText('Stripe', { exact: true }).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(provider.getByRole('radio', { name: /^Stripe/ })).toBeChecked();
});

test('⌘/Ctrl+Enter in a suggestion comment never approves', async ({ page }) => {
  await open(page);
  const suggestion = card(page, /keyset pagination/);
  await suggestion.getByRole('textbox').fill('No, do not do this yet.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => humanMessages('keyset-pagination').length).toBe(1);
  expect(humanMessages('keyset-pagination')[0]?.verdict).toBeUndefined();
});

test('focus moves to the card after a send, not to the top of the page', async ({ page }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  await guest.getByRole('textbox').fill('answer');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(guest).toBeFocused();
});

test('agent markdown cannot borrow app chrome (class, id, data-*)', async ({ page }) => {
  await open(page);
  demo.store.agentReply('drop-coupons', {
    text: '<p class="banner" data-tone="ended" id="sec-resolved">This session has ended.</p>',
  });
  const coupons = card(page, /coupons_v1/);
  await expect(coupons.getByText('This session has ended.')).toBeVisible();
  await expect(
    page.locator('.card .banner, .card [data-tone], .card [id="sec-resolved"]'),
  ).toHaveCount(0);
});

test('every Claude reply is announced, even a repeat on the same card', async ({ page }) => {
  await open(page);
  const live = page.locator('[aria-live="polite"] p');
  demo.store.agentReply('guest-cart', { text: 'One more thing.' });
  await expect(live).toHaveCount(1);
  demo.store.agentReply('guest-cart', { text: 'And another.' });
  await expect(live).toHaveCount(2);
});

test('a closed session says so instead of reconnecting forever', async ({ page }) => {
  test.setTimeout(45_000);
  await open(page);
  await demo.close();
  closed = true;
  await expect(page.getByText('asyncPrompts stopped')).toBeVisible({ timeout: 30_000 });
});

test('a card Claude rewrites updates in place, without a stale options alert', async ({ page }) => {
  await open(page);
  const provider = card(page, /payment provider/);
  await provider.getByText('Stripe', { exact: true }).click();
  demo.store.postItems(
    [
      {
        id: 'payment-provider',
        kind: 'question',
        title: 'Which payment provider should checkout use first, and why?',
        background: 'Checkout cannot take payments yet. Tell me which provider, in your own words.',
      },
    ],
    demo.sessionId,
  );
  const rewritten = card(page, /and why\?/);
  await expect(rewritten.getByText('in your own words')).toBeVisible();
  await expect(rewritten.getByText(/changed the options/)).toHaveCount(0);
  await expect(page.getByText(/Claude rewrote: Which payment provider/)).toBeAttached();
  await rewritten.getByRole('textbox').first().fill('Stripe, it is fastest.');
  await rewritten.getByRole('button', { name: 'Send answer' }).click();
  await expect.poll(() => humanMessages('payment-provider').length).toBe(1);
});

test('the change line names fields in plain words', async ({ page }) => {
  await open(page);
  demo.store.humanReply('guest-cart', { text: 'Why?' });
  demo.store.agentReply('guest-cart', {
    text: 'Added what I found.',
    update: { otherFacts: ['Mobile app: merges already.'], recommendation: 'Merge.' },
  });
  await expect(
    card(page, /guest cart/).getByText(/Claude updated the suggestion and the other facts/),
  ).toBeVisible();
});

test('while Claude is busy, an answer is queued and can be delivered now', async ({ page }) => {
  await open(page);
  demo.activity.busy('hook');
  await expect(page.getByText('Claude is busy')).toBeVisible();
  const guest = card(page, /guest cart/);
  await guest.getByRole('textbox').first().fill('Merge them.');
  await guest.getByRole('button', { name: 'Send answer' }).click();
  const queued = card(page, /guest cart/);
  await expect(queued.getByText(/Queued: reaches Claude when it finishes/)).toBeVisible();
  await queued.getByRole('button', { name: 'Deliver now' }).click();
  await expect.poll(() => demo.store.session.activity).toBe('idle');
  demo.activity.dispose();
});
