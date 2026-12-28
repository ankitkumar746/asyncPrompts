/**
 * Records the README GIFs from the real UI, driven by the scripted demo
 * agent, into `.media/` (git-ignored) for review. A drawn cursor shows where
 * each click lands. Needs a built UI (`npm run build:web`), installed Google
 * Chrome and ffmpeg. `npm run media:publish` then pushes them to the media
 * repository; they are never committed here, so re-recording doesn't grow
 * this repository.
 * Usage: `npm run media` (all) or `npm run media -- topics projects` (some).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Locator, type Page } from '@playwright/test';
import type { NewItemInput, PriorityInput } from '../src/core/schema.js';
import { DEMO_ITEMS, startDemo } from './demo-agent.js';

const OUT = join(import.meta.dirname, '..', '.media');
/** Small enough that the cards read well at README width. */
const VIEWPORT = { width: 1280, height: 780 };
const GIF_WIDTH = 960;
/** Above the message bar. */
const FREE_BOTTOM = VIEWPORT.height - 110;

type Demo = Awaited<ReturnType<typeof startDemo>>;

/** Claude's priorities, so the priority labels and filter have something to show. */
const PRIORITY: Record<string, PriorityInput> = {
  'payment-provider': { level: 1, reason: 'Checkout is blocked until a provider is picked.' },
  'drop-coupons': { level: 1, reason: 'Blocks the promotions migration I am working on.' },
  'guest-cart': { level: 2, reason: 'Needed before the login change ships.' },
  'rate-limits': { level: 2, reason: 'Needed before launch, not today.' },
  'keyset-pagination': { level: 3, reason: 'A speed-up; nothing waits on it.' },
  'bench-orders': { level: 3, reason: 'For your information.' },
};
const ITEMS: NewItemInput[] = DEMO_ITEMS.map((i) => ({ ...i, priority: PRIORITY[i.id] }));
const only = (...ids: string[]) =>
  ids.map((id) => ITEMS.find((i) => i.id === id)).filter((i) => i !== undefined);

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A drawn arrow that follows the mouse (headless Chrome draws none), and
 * shrinks while the button is down. Added before the app's scripts; styled
 * through the CSSOM, which the page's CSP allows.
 */
function drawCursor() {
  const add = () => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '28');
    svg.setAttribute('viewBox', '0 0 22 28');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M2 2 L2 22 L7.5 17 L11 25.5 L14.5 24 L11 15.8 L18.5 15.8 Z');
    path.setAttribute('fill', '#111');
    path.setAttribute('stroke', '#fff');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    const s = svg.style;
    s.position = 'fixed';
    s.left = '0';
    s.top = '0';
    s.zIndex = '2147483647';
    s.pointerEvents = 'none';
    s.transformOrigin = '2px 2px';
    s.transform = 'translate(-40px, -40px)';
    s.filter = 'drop-shadow(0 1px 2px rgba(0,0,0,.35))';
    s.transition = 'scale 120ms ease-out';
    document.documentElement.appendChild(svg);
    addEventListener(
      'mousemove',
      (e) => {
        s.transform = `translate(${e.clientX - 2}px, ${e.clientY - 2}px)`;
      },
      true,
    );
    addEventListener('mousedown', () => s.setProperty('scale', '0.82'), true);
    addEventListener('mouseup', () => s.setProperty('scale', '1'), true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add);
  else add();
}

async function openPage(
  browser: Browser,
  demo: Demo,
  {
    theme = 'dark',
    rail = 'shown',
  }: { theme?: 'light' | 'dark'; rail?: 'shown' | 'collapsed' } = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: 'no-preference',
    // So copy buttons say "Copied".
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  // tsx names functions with a `__name` helper the page doesn't have.
  await context.addInitScript({ content: 'globalThis.__name ??= (f) => f;' });
  await context.addInitScript(drawCursor);
  if (rail === 'collapsed')
    await context.addInitScript(() => localStorage.setItem('asyncPrompts.rail', 'collapsed'));
  const page = await context.newPage();
  await page.goto(demo.newLaunchUrl());
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.waitForTimeout(900); // entrance animations
  return page;
}

/** A hand on the mouse: glide to the target (eased), then press. */
function hand(page: Page) {
  let at = { x: VIEWPORT.width * 0.62, y: VIEWPORT.height * 0.55 };
  /** Not in the message bar itself, or in something else that stays put. */
  const isOnPage = (target: Locator) =>
    target.evaluate((el) => {
      for (let at: Element | null = el; at; at = at.parentElement)
        if (getComputedStyle(at).position === 'fixed') return false;
      return true;
    });
  const glide = async (target: Locator, fx = 0.5, fy = 0.5) => {
    await target.scrollIntoViewIfNeeded();
    const aim = async () => {
      const box = await target.boundingBox();
      if (!box) throw new Error('target not visible');
      return { x: box.x + box.width * fx, y: box.y + box.height * fy };
    };
    let to = await aim();
    // The message bar at the bottom covers what lies behind it, and would take the click.
    for (let i = 0; i < 3 && to.y > FREE_BOTTOM && (await isOnPage(target)); i++) {
      const by = to.y - FREE_BOTTOM + 60;
      await page.evaluate((top) => scrollBy({ top, behavior: 'smooth' }), by);
      await page.waitForTimeout(600);
      to = await aim();
    }
    const steps = Math.max(12, Math.round(Math.hypot(to.x - at.x, to.y - at.y) / 18));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease in-out
      await page.mouse.move(at.x + (to.x - at.x) * e, at.y + (to.y - at.y) * e);
    }
    at = to;
    await page.waitForTimeout(220);
  };
  const click = async (target: Locator, fx = 0.5, fy = 0.5) => {
    await glide(target, fx, fy);
    const isFree = await target.evaluate((el, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return el.contains(hit) || Boolean(hit?.contains(el));
    }, at);
    if (!isFree) throw new Error(`something covers ${target}`);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await page.mouse.up();
    await page.waitForTimeout(350);
  };
  const type = async (text: string) => {
    await page.keyboard.type(text, { delay: 30 });
    await page.waitForTimeout(300);
  };
  /** Scroll by `dy` in small wheel steps, so it reads as scrolling. */
  const scroll = async (dy: number) => {
    const n = Math.max(1, Math.round(Math.abs(dy) / 40));
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, dy / n);
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(300);
  };
  return { glide, click, type, scroll, park: () => page.mouse.move(at.x, at.y) };
}

/**
 * Record a page via Chrome's screencast (no Playwright ffmpeg download needed).
 * Frames arrive only when something changes, so each one is held until the next.
 */
async function recordFrames(page: Page, dir: string) {
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  let stopped = false;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    if (stopped) return; // late frames after stop
    const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
    try {
      writeFileSync(file, Buffer.from(data, 'base64'));
    } catch {
      return; // the take failed and its folder is gone
    }
    frames.push({ file, at: metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
  return async () => {
    stopped = true;
    await cdp.send('Page.stopScreencast');
    await cdp.detach();
    const end = Date.now() / 1000;
    const list = frames
      .map((f, i) => {
        const next = frames[i + 1]?.at ?? end;
        return `file '${f.file}'\nduration ${Math.max(0.01, next - f.at).toFixed(3)}`;
      })
      .join('\n');
    const listFile = join(dir, 'frames.txt');
    writeFileSync(listFile, `${list}\nfile '${frames.at(-1)?.file}'\n`);
    return listFile;
  };
}

/** Run `script` on `page` while recording, and write `docs/media/<name>.gif`. */
async function record(name: string, page: Page, script: () => Promise<void>) {
  const frameDir = mkdtempSync(join(tmpdir(), 'ap-media-'));
  try {
    const stop = await recordFrames(page, frameDir);
    await page.waitForTimeout(800);
    await script();
    await page.waitForTimeout(1200);
    const listFile = await stop();
    const out = join(OUT, `${name}.gif`);
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-vf',
      `fps=10,scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      out,
    ]);
    console.log(`${name}.gif ${(statSync(out).size / 1e6).toFixed(1)} MB`);
  } catch (error) {
    const seen = join(OUT, `${name}-failed.png`);
    await page.screenshot({ path: seen }).then(
      () => console.error(`See ${seen}`),
      () => {},
    );
    throw error;
  } finally {
    rmSync(frameDir, { recursive: true, force: true });
  }
}

const card = (page: Page, title: RegExp) => page.getByRole('article', { name: title });
const folded = (page: Page, title: RegExp) =>
  page.locator('button.folded').filter({ hasText: title });

/** Fold every open card to one line: the inbox view. */
async function foldAll(page: Page) {
  const fold = page.getByRole('button', { name: 'Fold card to one line' });
  while ((await fold.count()) > 0) {
    await fold.first().click();
    await page.waitForTimeout(150);
  }
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(500);
}

/**
 * The headline: one session, several topics. Jump into one, ask, jump to
 * another while Claude works on the first; its answer comes back inside its
 * own card, and it closes when both agree.
 */
async function topics(browser: Browser) {
  const demo = await startDemo({
    port: 0,
    open: false,
    delayMs: 2600,
    fakeHome: true,
    items: only(
      'payment-provider',
      'drop-coupons',
      'guest-cart',
      'rate-limits',
      'keyset-pagination',
    ),
  });
  try {
    const page = await openPage(browser, demo, { rail: 'collapsed' });
    await foldAll(page);
    const h = hand(page);
    await h.park();
    await record('topics', page, async () => {
      await page.waitForTimeout(600);
      // Topic 1: ask Claude to explain.
      await h.click(folded(page, /coupons_v1/), 0.3);
      const coupons = card(page, /coupons_v1/);
      await h.click(coupons.getByRole('textbox').first(), 0.3);
      await h.type('Who still queries it every night? Explain more.');
      await h.click(coupons.getByRole('button', { name: /Send/ }));
      await page.waitForTimeout(900);
      // Topic 2, while Claude works on topic 1.
      await h.click(folded(page, /payment provider/), 0.3);
      const payment = card(page, /payment provider/);
      await h.click(payment.getByText('Stripe', { exact: true }).first());
      await h.click(payment.getByRole('button', { name: /Send/ }));
      await page.waitForTimeout(600);
      // Topic 1 is back, with Claude's answer inside it.
      const answer = coupons.getByText(/here's more detail/i);
      await answer.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(500);
      await h.glide(answer, 0.2);
      await page.waitForTimeout(1800);
      await h.click(coupons.getByRole('textbox').first(), 0.3);
      await h.type('Fine, keep the dump and drop it.');
      await h.click(coupons.getByRole('button', { name: /Send/ }));
      await coupons.getByText('Claude thinks this is resolved').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(900);
      await h.click(coupons.getByRole('button', { name: 'Agree & resolve' }));
      await page.waitForTimeout(1800);
    });
    await page.context().close();
  } finally {
    await demo.close();
  }
}

/** Every project on one page: switch, see an ended session, collapse the list, themes. */
async function projects(browser: Browser) {
  const demo = await startDemo({
    port: 0,
    open: false,
    delayMs: 300,
    fakeHome: true,
    items: ITEMS,
  });
  try {
    await demo.addFolder('billing-api', [
      {
        id: 'invoice-format',
        kind: 'question',
        title: 'Should invoices be PDF, HTML, or both?',
        background:
          'Customers get a plain-text email today. Accounting asked for something they can file.',
        priority: { level: 2, reason: 'Needed for the January invoice run.' },
      },
      {
        id: 'tax-rounding',
        kind: 'question',
        title: 'Round tax per line or per invoice?',
        background: 'The two give different totals by up to a cent per line.',
        priority: { level: 1, reason: 'Blocks the tax tests.' },
      },
    ]);
    const docs = await demo.addFolder('docs-site', [
      {
        id: 'nav',
        kind: 'question',
        title: 'Keep the old URLs as redirects?',
        background: 'The new docs move every page. 40 external links point at the old addresses.',
        priority: { level: 3, reason: 'The new docs go live next month.' },
      },
    ]);
    docs.detach();
    await pause(500);
    const page = await openPage(browser, demo);
    const h = hand(page);
    await h.park();
    const row = (name: string) =>
      page.getByRole('navigation', { name: 'Projects' }).getByText(name, { exact: true });
    await record('projects', page, async () => {
      await page.waitForTimeout(500);
      await h.click(row('billing-api'));
      await page.waitForTimeout(1300);
      await h.click(row('docs-site'));
      await page.waitForTimeout(1500);
      await h.click(row('shop-api'));
      await page.waitForTimeout(900);
      await h.click(page.getByRole('button', { name: 'Collapse project list' }));
      // Off the folder's name, which slid under the pointer: its tooltip shows the demo's temp path.
      await h.glide(page.getByRole('heading', { level: 1 }));
      await page.waitForTimeout(900);
      await h.click(page.getByRole('button', { name: 'Show project list' }));
      await page.waitForTimeout(900);
      const theme = page.getByRole('group', { name: 'Theme' }).locator('label');
      await h.glide(page.getByRole('group', { name: 'Theme' }));
      await h.click(theme.nth(1));
      await h.glide(page.getByRole('heading', { level: 1 }));
      await page.waitForTimeout(1500);
      await h.glide(page.getByRole('group', { name: 'Theme' }));
      await h.click(theme.nth(2));
      await h.glide(page.getByRole('heading', { level: 1 }));
      await page.waitForTimeout(1200);
    });
    await page.context().close();
  } finally {
    await demo.close();
  }
}

/** What a card can hold: code, a diagram, a table; copy any of it. */
async function rich(browser: Browser) {
  const demo = await startDemo({
    port: 0,
    open: false,
    delayMs: 300,
    fakeHome: true,
    items: only('keyset-pagination', 'bench-orders'),
  });
  try {
    const page = await openPage(browser, demo, { rail: 'collapsed' });
    const h = hand(page);
    await h.park();
    const suggestion = card(page, /keyset pagination/);
    await record('rich', page, async () => {
      await page.waitForTimeout(500);
      await h.click(folded(page, /keyset pagination/), 0.3);
      await page.waitForTimeout(600);
      await h.click(suggestion.getByRole('button', { name: /^More/ }), 0.2);
      await suggestion.locator('.diagram svg').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(600);
      const code = suggestion.locator('.code').first();
      await h.glide(code, 0.6, 0.5);
      await h.click(code.locator('.code__copy'));
      await page.waitForTimeout(700);
      await h.scroll(330);
      await h.glide(suggestion.locator('.diagram'), 0.5, 0.5);
      await page.waitForTimeout(1600);
      await h.click(folded(page, /faster for slow requests/), 0.3);
      await page.waitForTimeout(600);
      const result = card(page, /faster for slow requests/);
      await h.click(result.getByRole('button', { name: /^More/ }), 0.2);
      await page.waitForTimeout(500);
      await h.glide(result.locator('table'), 0.5, 0.5);
      await page.waitForTimeout(1600);
    });
    await page.context().close();
  } finally {
    await demo.close();
  }
}

/** Staying on top of many cards: priorities, the filter, full screen. */
async function focus(browser: Browser) {
  const demo = await startDemo({
    port: 0,
    open: false,
    delayMs: 300,
    fakeHome: true,
    items: ITEMS,
  });
  try {
    const page = await openPage(browser, demo, { rail: 'collapsed' });
    await foldAll(page);
    const h = hand(page);
    await h.park();
    const chip = (label: string) =>
      page.locator('.pfilter__chip').filter({ hasText: new RegExp(`^${label}$`) });
    await record('focus', page, async () => {
      await page.waitForTimeout(700);
      await h.click(chip('P1'));
      await page.waitForTimeout(1500);
      await h.click(folded(page, /coupons_v1/), 0.3);
      await page.waitForTimeout(700);
      const coupons = card(page, /coupons_v1/);
      await h.click(coupons.getByRole('button', { name: 'Full screen' }));
      await page.waitForTimeout(1800);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(900);
      await h.click(chip('P1'));
      await page.waitForTimeout(1300);
    });
    await page.context().close();
  } finally {
    await demo.close();
  }
}

/**
 * The README's one GIF of the page: show only what is urgent, ask about one
 * topic, answer another while Claude works, agree on both, then dark and
 * another project.
 */
async function web(browser: Browser) {
  const demo = await startDemo({
    port: 0,
    open: false,
    delayMs: 2000,
    fakeHome: true,
    items: ITEMS,
  });
  try {
    await demo.addFolder('billing-api', [
      {
        id: 'tax-rounding',
        kind: 'single_choice',
        title: 'Round tax per line or per invoice?',
        background: 'The two give different totals by up to a cent per line.',
        options: [
          { id: 'line', label: 'Per line', description: 'Matches what the shop shows today.' },
          { id: 'invoice', label: 'Per invoice', description: 'What accounting asked for.' },
        ],
        priority: { level: 1, reason: 'Blocks the tax tests.' },
      },
      {
        id: 'invoice-format',
        kind: 'question',
        title: 'Should invoices be PDF, HTML, or both?',
        background:
          'Customers get a plain-text email today. Accounting asked for something they can file.',
        priority: { level: 2, reason: 'Needed for the January invoice run.' },
      },
    ]);
    await pause(500);
    const page = await openPage(browser, demo, { theme: 'light' });
    await foldAll(page);
    const h = hand(page);
    await h.park();
    const chip = (key: string) => page.locator(`.pfilter__chip[data-key="${key}"]`);
    const toTop = async () => {
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'smooth' }));
      await page.waitForTimeout(500);
    };
    await record('web', page, async () => {
      await page.waitForTimeout(500);
      // Only what is urgent.
      await h.click(chip('1'));
      await page.waitForTimeout(600);
      // Topic 1: ask Claude to explain.
      await h.click(folded(page, /coupons_v1/), 0.3);
      const coupons = card(page, /coupons_v1/);
      await h.click(coupons.getByRole('textbox').first(), 0.3);
      await h.type('Who still queries it every night?');
      await h.click(coupons.getByRole('button', { name: /Send/ }));
      await page.waitForTimeout(500);
      // Topic 2, while Claude works on topic 1.
      await h.click(folded(page, /payment provider/), 0.3);
      const payment = card(page, /payment provider/);
      await h.click(payment.getByText('Stripe', { exact: true }).first());
      await h.click(payment.getByRole('button', { name: /Send/ }));
      // Topic 1 is back, with Claude's answer inside it.
      const answer = coupons.getByText(/here's more detail/i);
      await answer.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(400);
      await h.glide(answer, 0.2);
      await page.waitForTimeout(1300);
      await h.click(coupons.getByRole('textbox').first(), 0.3);
      await h.type('Fine, keep the dump and drop it.');
      await h.click(coupons.getByRole('button', { name: /Send/ }));
      await coupons.getByText('Claude thinks this is resolved').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(500);
      // What Claude wants to close.
      await toTop();
      await h.click(chip('1'));
      await h.click(chip('review'));
      await page.waitForTimeout(900);
      for (const done of [payment, coupons]) {
        await h.click(done.getByRole('button', { name: 'Agree & resolve' }));
        await page.waitForTimeout(400);
      }
      await toTop();
      await h.click(chip('review'));
      await page.waitForTimeout(500);
      // Dark, and another project.
      const themes = page.getByRole('group', { name: 'Theme' });
      await h.glide(themes);
      await h.click(themes.locator('label').nth(2));
      await h.glide(page.getByRole('heading', { level: 1 }));
      await page.waitForTimeout(900);
      const list = page.getByRole('navigation', { name: 'Projects' });
      await h.click(list.getByText('billing-api', { exact: true }));
      await page.waitForTimeout(1500);
    });
    await page.context().close();
  } finally {
    await demo.close();
  }
}

const ALL = { web, topics, projects, rich, focus } as const;
type Name = keyof typeof ALL;
const wanted = process.argv.slice(2) as Name[];
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const name of wanted.length ? wanted : (Object.keys(ALL) as Name[]))
    await ALL[name](browser);
} finally {
  await browser.close();
}
