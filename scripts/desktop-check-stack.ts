/** Part of `npm run desktop:check`: the cards as a stack you flip through. */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../src/core/types.js';
import type { HubClient, PushHandler } from '../src/hub/client.js';
import {
  type AppState,
  DrivenApp,
  type Frames,
  type Moves,
  type SwipeOrder,
} from './desktop-driver.js';

/** What the check has set up by the time a test runs. */
export interface World {
  dir: () => string;
  home: () => string;
  app: () => string;
  skipped: string | false;
  ask: (
    name: string,
    items: object[],
    onPush?: PushHandler,
  ) => Promise<{ key: string; client: HubClient }>;
  call: (
    client: HubClient,
    folder: string,
    tool: Parameters<HubClient['call']>[0],
    args: Record<string, unknown>,
  ) => Promise<void>;
  card: (id: string, more?: Record<string, unknown>) => object;
  stopHub: () => Promise<void>;
  startHub: () => Promise<void>;
  /** The hub answers nothing until it is released. */
  holdHub: () => void;
  releaseHub: () => void;
  /** The file of a picture of 5 MB. */
  largePicture: () => string;
}

const options = [
  { id: 'one', label: 'One' },
  { id: 'two', label: 'Two' },
];
/** Million instructions of four flips and a send: about a tenth more than they take. */
const WORK = 1900;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });

export function stackChecks({ ask, call, card, ...world }: World): void {
  describe('the stack', { timeout: 60_000 }, () => {
    let driven: DrivenApp;

    const start = async () => {
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
    };
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });
    /** The card in front, once nothing moves any more. */
    const front = async (id: string) => {
      await state((now) => {
        expect(now.stack[0]).toBe(`${id} front`);
        expect(now).toMatchObject({ isMoving: false, moving: 0 });
        expect(now.onScreen).toContain(id);
      });
      return driven.state();
    };
    /** Past the moment in which a card that came by itself takes no answer. */
    const settled = async (id: string) => {
      await front(id);
      await pause(450);
    };

    /** A project of its own in the window, with these cards in the stack. */
    async function show(name: string, items: object[]) {
      const { key: project, client } = await ask(name, items);
      const folder = join(world.dir(), name);
      const saved = join(world.home(), 'projects', project, 'state.json');
      await until(async () => {
        await driven.tell('show', { text: name });
        const now = await driven.state();
        expect(now).toMatchObject({ project: name, isMoving: false });
        expect(now.whole).toHaveLength(items.length);
        expect(now.onScreen).not.toEqual([]);
      });
      await pause(450);
      return {
        tell: (tool: Parameters<HubClient['call']>[0], args: Record<string, unknown>) =>
          call(client, folder, tool, args),
        answered: () =>
          (JSON.parse(readFileSync(saved, 'utf8')).items as Item[])
            .filter((item) => item.thread.some(({ author }) => author === 'human'))
            .map((item) => item.id),
      };
    }

    /** A click at so many points from the front card's lower right corner. */
    async function click(right: number, up: number, count: 1 | 2 = 1) {
      const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).front;
      const place = { x: x + width - right, y: y + height - up };
      await driven.tell('mouse', { mouse: { ...place, click: count, inWindow: true } });
    }
    const pressSend = (count: 1 | 2 = 1) => click(60, 47, count);
    const pressLater = () => click(150, 47);

    const swipe = async (by: number, more: Partial<SwipeOrder> = {}) => {
      const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).front;
      // Over the text of a long card, but not over the field of a short one.
      const place = { x: x + width / 2, y: y + (height > 400 ? 150 : 30) };
      const order = { ...place, by, across: 0, steps: 6, glide: 0, wheel: false };
      return driven.tell('swipe', { swipe: { ...order, ...more } });
    };

    /** Puts the cursor in the front card's field. */
    const putCursor = () =>
      until(async () => expect(await driven.tell('focus', { text: 'Your answer…' })).toBe('true'));

    /** Writes on a card and sends it. The hub takes the answer only after `meanwhile`. */
    async function sendSlowly(id: string, meanwhile: () => Promise<unknown>) {
      await driven.tell('write', { card: id, text: 'Yes.' });
      world.holdHub();
      try {
        await key('command return');
        await pause(100);
        expect((await driven.state()).needs).toContain(id);
        await meanwhile();
      } finally {
        world.releaseHub();
      }
      // All that moves from now until well after the answer has arrived.
      const seen: AppState[] = [];
      let arrived = 0;
      await until(async () => {
        const now = await driven.state();
        seen.push(now);
        if (now.working.includes(id)) arrived++;
        expect(arrived).toBeGreaterThan(10);
      });
      return seen;
    }
    const mostMoving = (seen: AppState[]) => Math.max(...seen.map(({ moving }) => moving));

    beforeAll(async () => {
      if (world.skipped) return;
      mkdirSync(world.dir(), { recursive: true });
      await start();
      await driven.tell('click');
    }, 60_000);
    afterAll(async () => {
      if (!world.skipped) await driven?.quit();
    });
    beforeEach(async ({ skip }) => {
      skip(Boolean(world.skipped), world.skipped || undefined);
      await driven.tell('arrange', { text: 'stack' }); // whatever a failed test left
      await driven.tell('calm', { text: 'off' });
    });

    it('is what the window opens as, with the first card in front', async () => {
      const first = { priority: 'P1' };
      await show('stack order', [
        ...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => card(id, first)),
        ...['g', 'h', 'i', 'j'].map((id) => card(id)),
      ]);
      const now = await driven.state();
      expect(now).toMatchObject({ arrangement: 'stack', behind: 9 });
      expect(now.stack).toEqual([
        'a front',
        ...['b line', 'c line', 'd line', 'e line'],
        ...['f edge', 'g edge', 'h edge'],
      ]);
      // What can be read: not the edges, nor the cards beyond them.
      expect(now.onScreen).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    it('flips with keys, a wheel and a swipe, and back again', async () => {
      await show(
        'stack flips',
        ['a', 'b', 'c'].map((id) => card(id)),
      );
      await key('right');
      await front('b');
      await key('left');
      await front('a');
      await key('down');
      await front('b');
      await swipe(-12, { glide: 20 }); // one card, however far it glides
      await front('c');
      await swipe(12);
      await front('b');
      await swipe(-3, { steps: 1, wheel: true });
      await front('c');
      await key('right');
      await front('a');
    });

    it('puts a card aside with "Later", shows it only there, and brings it back', async () => {
      const p1 = { priority: 'P1' };
      await show('stack later', [card('a', p1), card('b', p1), card('c')]);
      await driven.tell('write', { card: 'a', text: 'Half an ans' });
      await pressLater();
      await front('b');
      await state((now) => {
        expect(now.stack).toEqual(['b front', 'c edge']);
        expect(now).toMatchObject({ isMoving: false, moving: 0, flying: 0, hasCursor: false });
      });
      await driven.tell('filter', { text: '1' });
      await state((now) => expect(now.stack).toEqual(['b front']));
      await driven.tell('filter', { text: 'L' });
      await state((now) => expect(now.stack).toEqual(['a front']));
      expect((await driven.state()).drafts.a?.text).toBe('Half an ans');

      await driven.tell('listen');
      await until(async () =>
        expect((await driven.tell('spoken')).split(' | ')).toEqual(
          expect.arrayContaining(['Put aside for later: 1 card', 'Bring back']),
        ),
      );
      expect(await driven.tell('act', { text: 'Bring back' })).toBe('true');
      await state((now) => expect(now.stack).toEqual([]));
      await driven.tell('filter', { text: '' });
      await state((now) => expect(now.stack).toHaveLength(3));
    });

    it('finishes a flip at once when the next one begins', async () => {
      await show(
        'stack quick',
        ['a', 'b', 'c', 'd'].map((id) => card(id)),
      );
      for (let i = 0; i < 3; i++) await driven.tell('flip');
      const now = await driven.state();
      expect(now.stack[0]).toBe('d front');
      expect(now.moving).toBeLessThanOrEqual(4); // the pictures of one flip
      await front('d');
    });

    it('keeps what you wrote through a flip and another project', async () => {
      await show('stack drafts', [card('a'), card('b')]);
      await driven.tell('write', { card: 'a', text: 'Half a tho' });
      await key('right');
      await front('b');
      await show('stack elsewhere', [card('x')]);
      await driven.tell('show', { text: 'stack drafts' });
      await front('b');
      await key('left');
      expect((await front('a')).drafts.a?.text).toBe('Half a tho');
    });

    it('leaves the card you write on where it is, whatever the hub says', async () => {
      const { tell } = await show('stack writing', [card('a'), card('b')]);
      await putCursor();
      for (const letter of ['x', '1', 'left', '2']) await key(letter);
      const before = await driven.state();
      expect(before.drafts.a?.text).toBe('x21'); // keys of the text, not of the stack
      await tell('ask', { items: [card('urgent', { priority: 'P1' })] });
      await tell('reply', { item_id: 'b', text: 'What do you think?' });
      await tell('reply', { item_id: 'a', text: 'I have begun.', status: 'working' });
      for (let i = 0; i < 12; i++) {
        const now = await driven.state();
        expect(now.stack[0]).toBe('a front');
        expect(now).toMatchObject({ hasCursor: true, isMoving: false, moving: 0 });
        expect(now.front.slice(0, 3)).toEqual(before.front.slice(0, 3));
        await pause(50);
      }
      await state((now) => expect(now.working).toEqual(['a']));
      await key('x');
      expect((await driven.state()).drafts.a?.text).toBe('x2x1');
    });

    it('scrolls a long card in front, and flips it with a new swipe at the end of its text', async () => {
      const body = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
      await show('stack long', [card('a', { body }), card('b')]);
      await driven.tell('details', { card: 'a' });
      await pause(300);
      await swipe(-40, { steps: 10, wheel: true });
      await state((now) => expect(now.scrolled).toBeGreaterThan(300));
      for (let i = 0; i < 10; i++) {
        await swipe(-400, { steps: 5, wheel: true });
        await pause(50);
      }
      const { scrolled } = await driven.state();
      await pause(450); // a new turn of the wheel, at the end of the text
      expect((await front('a')).scrolled).toBe(scrolled);
      await swipe(-12, { rests: true, glide: 20 });
      await front('b');
    });

    it('flips a card a few points too tall, from its text, its heading and beside it', async () => {
      const options = ['a', 'b', 'c', 'd'].map((id) => ({
        id,
        label: `POST /auth/${id}, 5 per minute`,
        description: 'Slows password guessing. People behind one office share the 5.',
      }));
      const tall = card('tall', {
        kind: 'multi_choice',
        title: 'Which of these 4 endpoints should get a request limit before launch?',
        background: `${'No endpoint limits requests today, so one client can flood it. '.repeat(3)}`,
        recommendation: 'Login and checkout. Leave webhooks unlimited.',
        options,
      });
      await show('stack just too tall', [tall, card('z')]);
      const [x = 0, y = 0, width = 0] = (await driven.state()).front;
      const middle = x + width / 2;
      const places = { text: [middle, y + 300], heading: [middle, y + 70], beside: [60, y + 200] };
      for (const [name, [at = 0, down = 0]] of Object.entries(places)) {
        for (let i = 0; i < 2 && (await driven.state()).stack[0] === 'tall front'; i++) {
          await swipe(-12, { rests: true, glide: 10, x: at, y: down });
          await pause(600); // it has flipped, or has reached the end of the text
        }
        expect((await driven.state()).stack[0], name).toBe('z front');
        await key('left');
        await front('tall');
      }
    });

    it('never answers the next card with the click or key meant for the last', async () => {
      const { answered } = await show(
        'stack clicks',
        ['a', 'b', 'c'].map((id) => card(id, { kind: 'result' })),
      );
      const height = async () => (await driven.state()).front[3] ?? 0;
      const before = await height();
      await pressSend();
      await state((now) => expect(now.stack[0]).toBe('b front'));
      // The sent card leaves as it was, with one line more: your answer.
      expect((await height()) - before).toBeLessThan(35);
      for (const count of [2, 1] as const) await pressSend(count); // it still comes forward
      await key('command return');
      await pause(150);
      await pressSend(); // too soon to have read it
      await pause(500);
      expect(answered()).toEqual(['a']);
      await pressSend();
      await until(() => expect(answered()).toEqual(['a', 'b']));
      await settled('c');
    });

    it('picks with a number, and sends with Command+Return only what you chose', async () => {
      const kind = { kind: 'single_choice', options };
      const { answered } = await show('stack numbers', [card('a', kind), card('b', kind)]);
      await key('command return');
      await pause(200);
      expect(answered()).toEqual([]);
      await key('2');
      await state((now) => expect(now.drafts.a?.picks).toEqual(['two']));
      await key('right');
      await settled('b');
      await key('command return'); // b: nothing chosen there
      await pause(200);
      expect(answered()).toEqual([]);
      await key('left');
      await settled('a');
      await key('1');
      await key('command return');
      await until(() => expect(answered()).toEqual(['a']));
    });

    it('shows what you picked in place of the options when Claude comes back', async () => {
      const kind = { kind: 'single_choice', options };
      const { tell } = await show('stack settled', [card('a', kind), card('b')]);
      await driven.tell('listen');
      const spoken = async () => (await driven.tell('spoken')).split(' | ');
      await until(async () => expect(await spoken()).toContain('One'));
      const height = (await driven.state()).front[3] ?? 0;
      await key('2');
      await key('command return');
      await settled('b');
      await tell('reply', { item_id: 'a', text: 'Done. Please test it.' });
      await state((now) => expect(now.needs).toContain('a'));
      await key('left');
      await settled('a');
      await until(async () => expect(await spoken()).toContain('You picked: Two'));
      expect(await spoken()).not.toContain('One');
      await key('1'); // nothing to see that it would pick
      expect((await driven.state()).drafts.a).toBeUndefined();

      expect(await driven.tell('act', { text: 'Change your answer' })).toBe('true');
      await until(async () => expect(await spoken()).toContain('One'));
      expect(await spoken()).not.toContain('You picked: Two');
      await state((now) => expect(now.front[3]).toBeGreaterThan(height));
      await key('1');
      await state((now) => expect(now.drafts.a?.picks).toEqual(['one']));
    });

    it('leaves nothing behind when the window closes or shows something else', async () => {
      await show('stack other', [card('x')]);
      await show(
        'stack ends',
        ['a', 'b', 'c', 'd', 'e'].map((id) => card(id, { kind: 'result' })),
      );
      const isStill = async () =>
        expect(await driven.state()).toMatchObject({ isMoving: false, moving: 0 });
      const moves = () => state((now) => expect(now.moving).toBeGreaterThan(0));
      for (const begin of [() => driven.tell('flip'), () => driven.tell('send', { card: 'b' })]) {
        await begin();
        await moves();
        await driven.tell('click');
        await isStill();
        await driven.tell('click');
        await state((now) => expect(now.onScreen).not.toEqual([]));
      }
      await driven.tell('flip');
      await moves();
      await driven.tell('show', { text: 'stack other' });
      await isStill();
      await driven.tell('show', { text: 'stack ends' });
      await state((now) => expect(now.onScreen).not.toEqual([]));
      await driven.tell('flip');
      await moves();
      await driven.tell('arrange', { text: 'all' });
      await isStill();
      await driven.tell('arrange', { text: 'stack' });
      // Closed before the pictures are there.
      await driven.tell('flip');
      await driven.tell('click');
      await pause(100);
      await isStill();
      await driven.tell('click');
    });

    it('shows the next card at once with "Reduce motion", and lets the old one fade', async () => {
      await show('stack calm', [card('a'), card('b')]);
      await driven.tell('calm', { text: 'on' });
      await driven.tell('flip');
      const now = await driven.state();
      expect(now).toMatchObject({ isMoving: false, moving: 1 });
      expect(now.stack[0]).toBe('b front');
      await front('b');
    });

    it('is read by VoiceOver as the front card, and how many more there are', async () => {
      await show(
        'stack spoken', // where the titles of the cards behind can be seen
        ['a', 'b', 'c'].map((id) => card(id, { priority: 'P1' })),
      );
      await driven.tell('listen');
      const spoken = async () => (await driven.tell('spoken')).split(' | ');
      await until(async () => expect(await spoken()).toContain('Question a?'));
      expect(await spoken()).toContain('2 more cards');
      expect((await spoken()).join()).not.toMatch(/Question [bc]/);
      expect((await spoken()).join()).not.toMatch(/web page/);
      expect(await driven.tell('act', { text: 'Next card' })).toBe('true');
      await front('b');
      await until(async () => expect(await spoken()).toContain('Question b?'));
      expect(await driven.tell('act', { text: 'Previous card' })).toBe('true');
      await front('a');
    });

    it('moves nothing until the hub took the answer, and says so if it did not', async () => {
      await show('stack refused', [card('a'), card('b')]);
      await driven.tell('write', { card: 'a', text: 'My answer' });
      await world.stopHub();
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab faded/), 30_000);
      await driven.tell('send', { card: 'a' });
      const now = await driven.state();
      expect(now.errors.a).toContain("can't be reached");
      expect(now).toMatchObject({ isMoving: false, moving: 0 });
      expect(now.stack[0]).toBe('a front');
      expect(now.drafts.a?.text).toBe('My answer');
      await world.startHub();
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await state((then) => expect(then.whole).toContain('a'));
      await driven.tell('send', { card: 'a' });
      await front('b');
    });

    /** As much text as fills any window, with its details open. */
    const paragraphs = Array.from(
      { length: 20 },
      (_, i) =>
        `Paragraph ${i}. ${'It says a little more about what was found, and why that matters for the choice. '.repeat(4)}`,
    ).join('\n\n');
    const choice = (id: string, more: Record<string, unknown> = {}) =>
      card(id, { priority: 'P1', kind: 'single_choice', options, ...more });
    const openDetails = async (...ids: string[]) => {
      for (const id of ids) await driven.tell('details', { card: id });
    };
    const sendFront = async () => {
      const id = (await driven.state()).stack[0]?.split(' ')[0] ?? '';
      await driven.tell('pick', { card: id, text: 'one' });
      await driven.tell('send', { card: id });
    };
    const mb = (memory: number) => `${memory.toFixed(1)} MB`;

    /** Waits until nothing moves; the most memory until then. */
    const stopped = () => state((now) => expect(now).toMatchObject({ isMoving: false, moving: 0 }));
    /** The most memory it took at any moment of this, until nothing moves any more. */
    const mostMemory = async (act: () => Promise<unknown>) => {
      await driven.tell('watch memory');
      await act();
      await stopped();
      return Number(await driven.tell('most memory'));
    };
    /** Scrolls the text of the front card: its picture is made in another way then. */
    const scrollFront = () => driven.tell('wheel', { text: '300' });

    it('turns smoothly, also with long cards', { timeout: 180_000 }, async () => {
      // A new app, as one that VoiceOver has read does more from then on.
      await driven.quit();
      await start();
      await driven.tell('click');
      const ids = [...'abcdefghijkl'];
      const long = ids.filter((_, i) => i % 3 === 1);
      await show(
        'stack smooth',
        ids.map((id) => choice(id, long.includes(id) ? { body: paragraphs } : {})),
      );
      await openDetails(...long);
      // The Mac does other things too, so one count says little: again until
      // few frames were late in one, and one took little work.
      const counts: Frames[] = [];
      const least = (what: 'late' | 'work') => Math.min(...counts.map((count) => count[what]));
      while (counts.length < 8 && !(least('late') <= 3 && least('work') < WORK)) {
        await pause(counts.length ? 3000 : 1000);
        await driven.tell('count frames');
        for (let i = 0; i < 4; i++) {
          await driven.tell('flip');
          await pause(600);
        }
        await sendFront();
        await pause(600);
        counts.push(JSON.parse(await driven.tell('frames')));
      }
      console.log(
        `four flips and a send: ${counts.filter(({ late }) => late <= 3).length} of ${counts.length} counts had at most 3 late frames\n`,
        counts.map((count) => JSON.stringify(count)).join('\n'),
      );
      // Else there was nothing to count.
      for (const { moving, work } of counts) {
        expect(moving).toBeGreaterThan(100);
        expect(work).toBeGreaterThan(100);
      }
      expect(least('late')).toBeLessThanOrEqual(3);
      expect(least('work')).toBeLessThan(WORK);
    });

    it('turns cards as heavy as they get', { timeout: 180_000 }, async () => {
      const sentence = 'A made-up paragraph with *some* words and [a link](https://example.com/). ';
      const body = `${sentence.repeat(5)}\n\n`.repeat(60).slice(0, 19_500);
      const { tell } = await show('stack heavy', [
        choice('text', { body }),
        choice('photo', { attachments: [world.largePicture()] }),
        choice('talk'),
        choice('short'),
      ]);
      for (let i = 1; i <= 300; i++) {
        await tell('reply', { item_id: 'talk', text: `Message ${i} of a conversation` });
      }
      await openDetails('text', 'photo');
      for (let i = 0; i < 15; i++) await driven.tell('earlier', { card: 'talk' });
      const { stack } = await driven.state();
      await driven.tell('bring', { card: 'photo' });
      await front('photo');
      await until(async () => expect((await driven.state()).pictures).toBe(1), 20_000);
      await pause(3000);
      let most = 0;
      const lines: string[] = [];
      for (let i = 0; i < 2 * stack.length; i++) {
        if (i >= stack.length) await scrollFront();
        await driven.tell('count frames');
        most = Math.max(most, await mostMemory(() => driven.tell('flip')));
        const { late, worst, work, moving }: Frames = JSON.parse(await driven.tell('frames'));
        const now = await driven.state();
        lines.push(`to ${now.stack[0]}: ${late} late, the worst ${worst} ms, work ${work}`);
        expect(moving).toBeGreaterThan(20);
        // Only before anything moves, while a very long text is drawn.
        expect(worst).toBeLessThan(80);
        await pause(1000);
      }
      console.log(`${lines.join('\n')}\nat most ${mb(most)}`);
      // The same app takes 54 to 77 MB, depending on what else the Mac does.
      expect(most).toBeLessThan(85);
    });

    it('draws every picture as tall as its card, also in a tall window', async () => {
      const code = Array.from({ length: 90 }, (_, i) => `const line${i} = "${i}";`).join('\n');
      const rows = Array.from(
        { length: 24 },
        (_, i) => `| ${i} | ${i === 22 ? 'long '.repeat(40) : 'x'} |`,
      );
      const bodies: Record<string, string> = {
        code: `\`\`\`ts\n${code}\n\`\`\``,
        table: `| a | b |\n|---|---|\n${rows.join('\n')}`,
        text: `${'Some words of a paragraph. '.repeat(12)}\n\n`.repeat(6),
      };
      const names = ['talk', ...Object.keys(bodies)];
      const { tell } = await show(
        'stack heights',
        names.map((id) => choice(id, { body: bodies[id] })),
      );
      for (let i = 1; i <= 45; i++) await tell('reply', { item_id: 'talk', text: `Message ${i}` });
      await driven.tell('click');
      await driven.tell('resize', { text: '2160' });
      await driven.tell('click');
      try {
        await openDetails(...Object.keys(bodies));
        await driven.tell('earlier', { card: 'talk' });
        const heights: [string, number][] = [];
        for (const id of names) {
          await driven.tell('bring', { card: id });
          await settled(id);
          const height = (await driven.state()).front[3] ?? 0;
          await sendFront();
          let flightHeight = 0;
          await state((now) => {
            flightHeight = now.flightHeight ?? 0;
            expect(flightHeight).toBeGreaterThan(0);
          });
          console.log(`the picture of ${id}: ${flightHeight} high, the card ${height}`);
          heights.push([id, Math.round(flightHeight - height)]);
          await stopped();
        }
        expect(heights).toEqual(names.map((id) => [id, 0]));
      } finally {
        await driven.tell('click');
        await driven.tell('resize', { text: '' });
        await driven.tell('click');
      }
    });

    it('takes little memory, also for long cards in a tall window, and none while still', {
      timeout: 180_000,
    }, async () => {
      const ids = [...'abcdefghij'];
      // The second fill most of a tall window, but not all: they are drawn sharper.
      const texts = {
        'stack tall': paragraphs,
        'stack nearly': paragraphs.split('\n\n').slice(0, 7).join('\n\n'),
      };
      for (const [project, body] of Object.entries(texts)) {
        await show(
          project,
          ids.map((id) => choice(id, { body })),
        );
      }
      const windows = ['', '800', '1117', '1506', '1692', '2160'].map((height) => ({
        height,
        project: 'stack tall',
      }));
      windows.push({ height: '1506', project: 'stack nearly' });
      const most: Record<string, number> = {};
      const still: Record<string, number> = {};
      for (const { height, project } of windows) {
        await driven.quit();
        await start();
        const rest = (await driven.state()).memory;
        await driven.tell('arrange', { text: 'stack' });
        await driven.tell('resize', { text: height });
        await driven.tell('click');
        await until(async () => {
          await driven.tell('show', { text: project });
          const now = await driven.state();
          expect(now).toMatchObject({ project });
          expect(now.onScreen).not.toEqual([]);
        });
        await openDetails(...ids);
        await pause(700);
        const open = await driven.state();
        let during = 0;
        for (let i = 0; i < 4; i++) {
          if (i === 2) await scrollFront();
          during = Math.max(during, await mostMemory(() => driven.tell('flip')));
        }
        await pause(450); // sooner, no press on "Send" counts
        during = Math.max(during, await mostMemory(sendFront));
        await pause(700);
        const after = await driven.state();
        await pause(4000);
        const later = await driven.state();
        const used = later.processor - after.processor;
        const name = `${height || 'this screen'}, card ${Math.round(open.front[3] ?? 0)} high`;
        console.log(
          `memory in a window ${name}: ${mb(rest)} never opened, ${mb(open.memory)} open, ${mb(during)} in a flip or a send, ${mb(after.memory)} after it, ${mb(later.memory)} later; processor while still ${used.toFixed(3)} s`,
        );
        // Without what macOS takes for any app: 12 MB, or 16 for hours.
        most[name] = Math.max(open.memory, during, after.memory, later.memory) - rest;
        still[name] = used;
      }
      await driven.tell('resize', { text: '' });
      for (let i = 0; i < 2; i++) await driven.tell('click'); // a new window
      for (const [name, memory] of Object.entries(most)) expect(memory, name).toBeLessThan(45);
      for (const [name, used] of Object.entries(still)) expect(used, name).toBeLessThan(0.05);
    });

    it('flies no card over the one you write on, however slow the hub is', async () => {
      await show(
        'stack slow',
        ['a', 'b', 'c'].map((id) => card(id)),
      );
      const seen = await sendSlowly('a', async () => {
        await driven.tell('flip');
        await front('b');
        await putCursor();
        await key('x');
      });
      expect(mostMoving(seen)).toBe(0);
      expect(seen.every(({ hasCursor, stack }) => hasCursor && stack[0] === 'b front')).toBe(true);
      expect((await driven.state()).drafts.b?.text).toBe('x');
    });

    it('flies a card of the list from where it lies now, if you can see it', async () => {
      await show(
        'stack list',
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => card(id)),
      );
      await driven.tell('arrange', { text: 'all' });
      await driven.tell('open all');
      await state((now) => expect(now.onScreen).toContain('b'));
      await pause(450);
      let top = 0;
      const flown = await sendSlowly('b', async () => {
        const before = (await driven.state()).tops.b ?? 0;
        await driven.tell('wheel', { text: '70' });
        await state((now) => {
          top = now.tops.b ?? 0;
          expect(top).toBeLessThan(before - 50);
        });
      });
      const flight = flown.find(({ flightTop }) => flightTop !== undefined)?.flightTop;
      expect(flight).toBeCloseTo(top, 0);
      await state((now) => expect(now.moving).toBe(0));
      // Not over a card you write on, nor from out of sight.
      const overText = await sendSlowly('c', () =>
        driven.tell('write', { card: 'd', text: 'Half a tho' }),
      );
      expect(mostMoving(overText)).toBe(0);
      const unseen = await sendSlowly('d', async () => {
        await driven.tell('wheel', { text: '900' });
        // Above the list, or so far away that the list has let go of it.
        await state(({ tops, onScreen }) =>
          expect(!onScreen.includes('d') || (tops.d ?? 0) < -300).toBe(true),
        );
      });
      expect(mostMoving(unseen)).toBe(0);
      await driven.tell('open all', { text: 'off' });
    });

    it('keeps the cursor when no other card can come forward', async () => {
      await show('stack alone', [card('a')]);
      await putCursor();
      await key('x');
      await swipe(-3, { steps: 1, wheel: true });
      await swipe(-12);
      expect((await driven.state()).hasCursor).toBe(true);
      for (const letter of ['1', 'x']) await key(letter);
      expect((await driven.state()).drafts.a?.text).toBe('x1x');
    });

    it('takes the cursor off a card the moment it is sent', async () => {
      await show('stack cursor', [card('a'), card('b')]);
      await putCursor();
      await key('x');
      await key('command return');
      const isNext = async () => {
        const now = await driven.state();
        expect(now.stack[0]).toBe('b front');
        return now;
      };
      const now = await vi.waitFor(isNext, { timeout: 5000, interval: 1 });
      expect(now.hasCursor).toBe(false);
      await key('x');
      await front('b');
      expect((await driven.state()).drafts).toEqual({});
    });

    it('closes for a click beside the card, but not for the second one of a double-click', async () => {
      await show('stack beside', [card('a'), card('b')]);
      const [x = 0, y = 0, , height = 0] = (await driven.state()).front;
      const beside = { x: x + 50, y: y + height + 60, inWindow: true };
      await driven.tell('mouse', { mouse: { ...beside, click: 2 } });
      await pause(200);
      expect((await driven.state()).isOpen).toBe(true);
      await driven.tell('mouse', { mouse: { ...beside, click: 1 } });
      await state((now) => expect(now.isOpen).toBe(false));
      await driven.tell('click');
      await state((now) => expect(now.isOpen).toBe(true));
    });

    it('lets a flip play on when a card comes that it does not move', async () => {
      const { tell } = await show(
        'stack calmly',
        ['a', 'b', 'c'].map((id) => card(id, { priority: 'P1' })),
      );
      await driven.tell('flip');
      await state((now) => expect(now.moving).toBeGreaterThan(0));
      const began = Date.now();
      await tell('ask', { items: [card('z')] });
      const now = await driven.state();
      expect(now.stack).toContain('z edge');
      expect(Date.now() - began).toBeLessThan(300); // else it may just have ended
      expect(now.isMoving).toBe(true);
      expect(now.moving).toBeGreaterThan(0);
      await front('b');
    });

    it('enlarges a picture on a double-click, zooms where the pointer is, and puts it back', async () => {
      const { answered } = await show('stack picture', [
        card('photo', { attachments: [world.largePicture()] }),
        card('b'),
      ]);
      await openDetails('photo');
      await until(async () => expect((await driven.state()).pictures).toBe(1), 20_000);
      await pause(600);
      const twice = async (frame: number[] = []) => {
        const [x = 0, y = 0, width = 0, height = 0] = frame;
        const mouse = { x: x + width / 2, y: y + height / 2, inWindow: true };
        for (const click of [1, 2] as const)
          await driven.tell('mouse', { mouse: { ...mouse, click } });
      };
      const onCard = (await driven.state()).picture;
      await twice(onCard);
      // Sharper than on the card once all its pixels are there.
      await state((now) => expect(now.enlargedPixels).toBe(1290));
      await pause(400);
      const whole = (await driven.state()).enlarged ?? [];
      const [x = 0, y = 0, width = 0, height = 0] = whole;
      expect(height).toBeGreaterThan(1.5 * (onCard?.[3] ?? 0));

      const pointer = { x: x + width / 2, y: y + height / 3 };
      await swipe(12, { ...pointer, steps: 14, glide: 20 });
      const [start = 0, top = 0, wide = 0, high = 0] = (await driven.state()).enlarged ?? [];
      expect(wide / width).toBeCloseTo(Math.exp(14 * 12 * 0.005), 1);
      expect((pointer.x - start) / wide).toBeCloseTo(1 / 2, 2);
      expect((pointer.y - top) / high).toBeCloseTo(1 / 3, 2);
      const [left = 0] = (await driven.state()).enlarged ?? [];
      await driven.tell('mouse', { mouse: { ...pointer, click: 1, drag: 50, inWindow: true } });
      await state((now) => expect(now.enlarged?.[0]).toBeCloseTo(left + 50, 1));
      await swipe(-12, { ...pointer, steps: 20 });
      expect((await driven.state()).enlarged).toEqual(whole);

      // Nothing of that was for the cards, and no key is either.
      await key('command return');
      await key('down');
      await twice(whole);
      await state((now) => expect(now.enlarged).toBeUndefined());
      await front('photo');
      expect(answered()).toEqual([]);

      await twice((await driven.state()).picture);
      await state((now) => expect(now.enlarged).toBeDefined());
      await pause(400);
      await key('escape');
      await state((now) => expect(now.enlarged).toBeUndefined());
      expect((await driven.state()).isOpen).toBe(true);
      // On its heading: the text below may scroll.
      const [side = 0, above = 0] = (await driven.state()).front;
      await swipe(-12, { x: side + 200, y: above + 30 });
      await front('b');
    });

    it('leaves a sideways swipe to what lies in the card', async () => {
      await show('stack sideways', [card('a'), card('b')]);
      await swipe(-10, { across: -14, glide: 5 });
      await pause(100);
      expect((await driven.state()).stack[0]).toBe('a front');
      await swipe(-10, { across: -4 });
      await front('b');
    });

    it('takes no answer on a card whose rest has only just come', async () => {
      const { answered } = await show('stack late', [card('a', { kind: 'result' }), card('b')]);
      await driven.tell('load late', { card: 'a' });
      let now = await driven.state();
      expect(now.whole).not.toContain('a');
      const isWhole = async () => {
        now = await driven.state();
        expect(now.whole).toContain('a');
      };
      await vi.waitFor(isWhole, { timeout: 5000, interval: 1 });
      await until(async () => expect((await driven.state()).front[3]).toBeGreaterThan(200));
      await pressSend();
      await pause(600);
      expect(answered()).toEqual([]);
      await pressSend();
      await until(() => expect(answered()).toEqual(['a']));
    });

    it('takes no click on a card that Claude has just rewritten', async () => {
      const { tell, answered } = await show('stack anew', [
        card('a', { kind: 'result' }),
        card('b'),
      ]);
      await settled('a');
      const { cardsHeard, front: place } = await driven.state();
      await tell('ask', { items: [card('a', { kind: 'result', title: 'Another title' })] });
      const isThere = async () =>
        expect((await driven.state()).cardsHeard).toBeGreaterThan(cardsHeard);
      await vi.waitFor(isThere, { timeout: 5000, interval: 1 });
      await pressSend();
      expect((await driven.state()).front).toEqual(place); // else it is refused for that
      await pause(600);
      expect(answered()).toEqual([]);
      await pressSend();
      await until(() => expect(answered()).toEqual(['a']));
    });

    it('moves no card behind with "Reduce motion", where else it would', async () => {
      const { tell } = await show(
        'stack still',
        ['a', 'b', 'c', 'd', 'e'].map((id) => card(id, { priority: 'P1' })),
      );
      const watch = async (change: () => Promise<unknown>): Promise<Moves> => {
        await driven.tell('watch moves');
        await change();
        await pause(800);
        return JSON.parse(await driven.tell('moves'));
      };
      const leaves = (id: string) => () =>
        tell('reply', { item_id: id, text: 'On it.', status: 'working' });
      expect((await watch(leaves('b'))).moved).toBeGreaterThan(8);
      await driven.tell('calm', { text: 'on' });
      const stack = async () => (await driven.state()).stack.join();
      const goes = await watch(leaves('c'));
      expect(await stack()).not.toContain('c line');
      const comes = await watch(() => tell('reply', { item_id: 'c', text: 'And this?' }));
      expect(await stack()).toContain('c line');
      console.log('cards behind, with "Reduce motion":', JSON.stringify({ goes, comes }));
      for (const { moved, faded } of [goes, comes]) {
        expect(moved).toBeLessThanOrEqual(3);
        expect(faded).toBeLessThan(0.2);
      }
    });

    it('remembers that you chose "All cards"', async () => {
      await driven.tell('arrange', { text: 'all' });
      const { project } = await driven.state();
      await driven.quit();
      await start();
      await driven.tell('click');
      await state((now) => {
        expect(now).toMatchObject({ arrangement: 'all', project });
        expect(Object.keys(now.cards)).not.toEqual([]);
      });
    });
  });
}
