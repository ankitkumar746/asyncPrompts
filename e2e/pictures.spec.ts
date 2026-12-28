/**
 * Pasting pictures into a card's text box or the message bar: small inside the
 * box, removable, seen large on a click, and sent with the answer.
 */

import { startDemo } from '../scripts/demo-agent.js';
import { expect, type Locator, type Page, test } from './test.js';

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
const card = (page: Page, title: RegExp) => page.getByRole('article', { name: title });
const pasted = (box: Locator) => box.getByRole('button', { name: /^Picture \d+: show large$/ });
const thread = (id: string) => demo.store.list().find((i) => i.id === id)?.thread ?? [];
const held = () => demo.store.attachments.refs();

interface Paste {
  width?: number;
  height?: number;
  /** Every dot a random colour: such a picture can't be packed small. */
  noise?: boolean;
  count?: number;
  /** Text that lies on the clipboard beside the picture. */
  text?: string;
  /** Not a picture at all, though it says it is one. */
  broken?: boolean;
}

/** A paste as the browser makes one, without touching this computer's clipboard. */
const paste = (target: Locator, options: Paste = {}) =>
  target.evaluate(async (el, o: Paste) => {
    const canvas = document.createElement('canvas');
    canvas.width = o.width ?? 320;
    canvas.height = o.height ?? 200;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#c33';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (o.noise) {
      const dots = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < dots.data.length; i += 65536) {
        crypto.getRandomValues(dots.data.subarray(i, i + 65536));
      }
      ctx.putImageData(dots, 0, 0);
    }
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
    const data = new DataTransfer();
    for (let i = 0; i < (o.count ?? 1); i++) {
      const bytes = o.broken ? 'not a picture' : (blob as Blob);
      data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    }
    if (o.text) data.setData('text/plain', o.text);
    const event = new ClipboardEvent('paste', {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    return el.dispatchEvent(event); // false: the page took it
  }, options);

test('a picture pasted in a card is small in the box, kept over a reload, and sent alone', async ({
  page,
}) => {
  await open(page);
  const guest = card(page, /guest cart/);
  const box = guest.getByRole('textbox', { name: 'Your answer' });
  expect(await paste(box)).toBe(false);
  await expect(pasted(guest)).toHaveCount(1);
  await expect(pasted(guest).locator('img')).toBeVisible();
  // Inside the box, above the words (measured at once: the card may still be sliding in).
  const at = await guest.locator('.field').evaluate((field) => {
    const box = (selector: string) => field.querySelector(selector)?.getBoundingClientRect();
    return { picture: box('.pic'), words: box('textarea') };
  });
  expect(at.picture?.height).toBe(64);
  expect(at.picture?.bottom).toBeLessThanOrEqual(at.words?.top ?? 0);

  await expect(guest.locator('.draft[data-state="saved"]')).toBeVisible();
  await page.reload();
  await expect(pasted(guest).locator('img')).toBeVisible();

  await guest.getByRole('button', { name: 'Send answer' }).click();
  await expect.poll(() => thread('guest-cart').at(-1)?.author).toBe('human');
  const sent = thread('guest-cart').at(-1);
  expect(sent?.text).toBeUndefined();
  expect(sent?.attachments).toHaveLength(1);
  // It stays with the answer, and can be looked at there.
  const bubble = guest.locator('.msg--human');
  await expect(pasted(bubble).locator('img')).toBeVisible();
  await expect(bubble.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
});

test('× takes a picture out, here and in the hub; the text stays', async ({ page }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  const box = guest.getByRole('textbox', { name: 'Your answer' });
  await box.fill('Like this');
  await paste(box, { count: 2 });
  await expect(pasted(guest)).toHaveCount(2);
  await guest.getByRole('button', { name: 'Remove picture 1' }).click();
  await expect(pasted(guest)).toHaveCount(1);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('Like this');
  await expect.poll(() => held().length).toBe(1);
  await box.press('ControlOrMeta+Enter');
  await expect.poll(() => thread('guest-cart').at(-1)).toMatchObject({ text: 'Like this' });
  expect(thread('guest-cart').at(-1)?.attachments).toEqual([held()[0]]);
});

test('a click shows it large; Esc closes only that, also over a full-screen card', async ({
  page,
}) => {
  await open(page);
  await card(page, /guest cart/)
    .getByRole('button', { name: 'Full screen', exact: true })
    .click();
  const sheet = page.getByRole('dialog', { name: /guest cart/ });
  await paste(sheet.getByRole('textbox', { name: 'Your answer' }), { width: 900, height: 600 });
  await pasted(sheet).click();
  const viewer = page.getByRole('dialog', { name: 'Picture' });
  await expect(viewer.locator('img')).toBeVisible();
  expect((await viewer.locator('img').boundingBox())?.width).toBeGreaterThan(600);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await expect(pasted(sheet)).toBeFocused();

  await pasted(sheet).click();
  await viewer.click({ position: { x: 5, y: 5 } });
  await expect(viewer).toHaveCount(0);
  expect(thread('guest-cart')).toHaveLength(1); // nothing was sent
});

test('every kind of card takes one: with a choice, a verdict, a follow-up, "Not yet"', async ({
  page,
}) => {
  await open(page);
  const provider = card(page, /payment provider/);
  await provider.getByText('Adyen', { exact: true }).click();
  await paste(provider.getByRole('textbox', { name: 'Note for Claude' }));
  await expect(pasted(provider)).toHaveCount(1);
  await provider.getByRole('button', { name: 'Send choice' }).click();
  await expect.poll(() => thread('payment-provider').at(-1)?.attachments?.length).toBe(1);
  expect(thread('payment-provider').at(-1)?.choices).toMatchObject([{ id: 'adyen' }]);

  // Claude is working on it: add one more thing to what you sent.
  await provider.getByRole('button', { name: 'Add a message' }).click();
  await paste(provider.getByRole('textbox', { name: 'Message for Claude' }));
  await expect(provider.getByRole('button', { name: /^Remove/ })).toHaveCount(1);
  await provider.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => thread('payment-provider')).toHaveLength(3);
  expect(thread('payment-provider').at(-1)?.attachments).toHaveLength(1);

  const keyset = card(page, /keyset pagination/);
  await paste(keyset.getByRole('textbox', { name: 'Comment for Claude' }));
  await expect(pasted(keyset)).toHaveCount(1);
  await keyset.getByRole('button', { name: 'Reject' }).click();
  await expect.poll(() => thread('keyset-pagination').at(-1)?.verdict).toBe('reject');
  expect(thread('keyset-pagination').at(-1)?.attachments).toHaveLength(1);
  // The page knows it too: until then the card still holds what was sent.
  await expect(keyset.getByRole('button', { name: /^Remove/ })).toHaveCount(0);

  demo.store.agentReply('keyset-pagination', { text: 'Left it.' });
  demo.store.resolve('keyset-pagination', 'agent', 'propose', { summary: 'Left as it is.' });
  await keyset.getByRole('button', { name: 'Not yet' }).click();
  await paste(keyset.getByRole('textbox', { name: 'What is still open' }));
  await expect(keyset.getByRole('button', { name: /^Remove/ })).toHaveCount(1);
  await keyset.getByRole('button', { name: /not resolved/ }).click();
  await expect.poll(() => thread('keyset-pagination').at(-1)?.author).toBe('human');
  expect(thread('keyset-pagination').at(-1)?.attachments).toHaveLength(1);
});

test('the message bar takes pictures too, and keeps them over a reload', async ({ page }) => {
  await open(page);
  const bar = page.locator('.pbar__bar');
  await paste(bar.getByRole('textbox'));
  await expect(pasted(bar)).toHaveCount(1);
  await page.reload();
  await expect(pasted(bar).locator('img')).toBeVisible();
  await bar.getByRole('button', { name: 'Send', exact: true }).click();
  const panel = page.getByRole('region', { name: /^Your messages/ });
  await expect(pasted(panel).locator('img')).toBeVisible();
  await expect(pasted(bar)).toHaveCount(0);
  const prompt = demo.store.list().find((i) => i.kind === 'prompt');
  expect(prompt?.thread.at(-1)?.attachments).toHaveLength(1);
  await page.reload();
  await expect(pasted(bar)).toHaveCount(0);
});

test('a large picture is made smaller; what cannot be sent is said, and nothing is lost', async ({
  page,
}) => {
  await open(page);
  const guest = card(page, /guest cart/);
  const box = guest.getByRole('textbox', { name: 'Your answer' });
  await box.fill('My words');
  await paste(box, { width: 3000, height: 1500, noise: true });
  await expect(pasted(guest).locator('img')).toBeVisible();
  const size = await pasted(guest)
    .locator('img')
    .evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
  expect(size).toEqual([2576, 1288]);
  expect(held()[0]?.size).toBeLessThan(5 * 1024 * 1024);

  await paste(box, { broken: true });
  await expect(guest.getByRole('alert')).toHaveText(
    'That picture can’t be read. Try a screenshot, or a PNG or JPEG.',
  );
  await paste(box, { count: 6 });
  await expect(pasted(guest)).toHaveCount(6);
  await expect(guest.getByRole('alert')).toHaveText(
    'One message can have up to 6 pictures. The rest were left out.',
  );
  await expect(box).toHaveValue('My words');
  await guest.getByRole('button', { name: 'Remove picture 6' }).click();
  await expect(guest.getByRole('alert')).toHaveCount(0);
});

test('text beside a picture on the clipboard stays text', async ({ page }) => {
  await open(page);
  const box = card(page, /guest cart/).getByRole('textbox', { name: 'Your answer' });
  expect(await paste(box, { text: 'Total\t42' })).toBe(true); // the browser pastes the text
  await expect(pasted(card(page, /guest cart/))).toHaveCount(0);
});

test('a draft picture the hub no longer has leaves the box, and says so', async ({ page }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  await paste(guest.getByRole('textbox', { name: 'Your answer' }));
  await expect(pasted(guest)).toHaveCount(1);
  await expect(guest.locator('.draft[data-state="saved"]')).toBeVisible();
  for (const { id } of held()) demo.store.removePicture(id);
  await page.reload();
  await expect(guest.getByRole('alert')).toHaveText(
    'A picture you pasted is no longer saved. Paste it again.',
  );
  await expect(pasted(guest)).toHaveCount(0);
});

test('Cancel on a follow-up throws its pictures away', async ({ page }) => {
  await open(page);
  const guest = card(page, /guest cart/);
  await guest.getByRole('textbox', { name: 'Your answer' }).fill('Merge');
  await guest.getByRole('button', { name: 'Send answer' }).click();
  await guest.getByRole('button', { name: 'Add a message' }).click();
  await paste(guest.getByRole('textbox', { name: 'Message for Claude' }));
  await expect(pasted(guest)).toHaveCount(1);
  await guest.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => held()).toEqual([]);
});
