/** Part of `npm run desktop:check`: the cards as a stack you flip through. */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../src/core/types.js';
import type { HubClient } from '../src/hub/client.js';
import { type AppState, DrivenApp, type Frames } from './desktop-driver.js';

/** What the check has set up by the time a test runs. */
export interface World {
  dir: () => string;
  home: () => string;
  app: () => string;
  skipped: string | false;
  ask: (name: string, items: object[]) => Promise<{ key: string; client: HubClient }>;
  call: (
    client: HubClient,
    folder: string,
    tool: Parameters<HubClient['call']>[0],
    args: Record<string, unknown>,
  ) => Promise<void>;
  card: (id: string, more?: Record<string, unknown>) => object;
  stopHub: () => Promise<void>;
  startHub: () => Promise<void>;
}

const options = [
  { id: 'one', label: 'One' },
  { id: 'two', label: 'Two' },
];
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

    const swipe = async (by: number, more: { steps?: number; glide?: number; wheel?: boolean }) => {
      const [x = 0, y = 0, width = 0] = (await driven.state()).front;
      const order = { x: x + width / 2, y: y + 150, by, steps: 6, glide: 0, wheel: false };
      return driven.tell('swipe', { swipe: { ...order, ...more } });
    };

    beforeAll(async () => {
      if (world.skipped) return;
      mkdirSync(world.dir(), { recursive: true });
      await start();
      await driven.tell('click');
    }, 60_000);
    afterAll(async () => {
      if (!world.skipped) await driven?.quit();
    });
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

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

    it('flips with keys, a wheel, a swipe and "Later", and back again', async () => {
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
      await swipe(12, {});
      await front('b');
      await swipe(-3, { steps: 1, wheel: true });
      await front('c');
      await pause(450);
      await pressLater();
      await front('a');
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
      await until(async () =>
        expect(await driven.tell('focus', { text: 'Your answer…' })).toBe('true'),
      );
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

    it('scrolls a long card in front, and never flips it at the end of its text', async () => {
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
      await swipe(-40, { steps: 5, wheel: true });
      await swipe(-40, { steps: 10, glide: 20 });
      await pause(100);
      expect((await front('a')).scrolled).toBe(scrolled);
      await key('right');
      await front('b');
    });

    it('never answers the next card with the click or key meant for the last', async () => {
      const { answered } = await show(
        'stack clicks',
        ['a', 'b', 'c'].map((id) => card(id, { kind: 'result' })),
      );
      await pressSend();
      await state((now) => expect(now.stack[0]).toBe('b front'));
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
      await driven.tell('calm', { text: 'off' });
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

    it('turns smoothly, takes little memory, and does nothing while nothing moves', async () => {
      await driven.quit();
      await start();
      const rest = (await driven.state()).memory;
      await driven.tell('click');
      await show('stack smooth', [
        ...['a', 'b', 'c', 'd'].map((id) =>
          card(id, { priority: 'P1', kind: 'single_choice', options }),
        ),
        ...['e', 'f', 'g', 'h'].map((id) => card(id)),
      ]);
      const open = (await driven.state()).memory;
      const runs: Frames[] = [];
      let during = 0;
      for (let run = 0; run < 3; run++) {
        await pause(500);
        await driven.tell('count frames');
        for (let i = 0; i < 4; i++) {
          await driven.tell('flip');
          await pause(600);
        }
        const id = (await driven.state()).stack[0]?.split(' ')[0] ?? '';
        await driven.tell('write', { card: id, text: 'Yes.' });
        await driven.tell('send', { card: id });
        await pause(600);
        runs.push(JSON.parse(await driven.tell('frames')));
      }
      await driven.tell('flip');
      await state((now) => {
        expect(now.moving).toBeGreaterThan(0);
        during = now.memory;
      });
      await pause(700);
      const after = await driven.state();
      await pause(5000);
      const later = await driven.state();
      const used = later.processor - after.processor;
      const mb = (memory: number) => `${memory.toFixed(1)} MB`;
      console.log(
        [
          ...runs.map(
            (run) => `four flips and a send (aim: at most 3 late): ${JSON.stringify(run)}`,
          ),
          `memory: ${mb(rest)} never opened, ${mb(open)} open, ${mb(during)} in a flip, ${mb(after.memory)} after it, ${mb(later.memory)} later`,
          `processor over 5 s in which nothing moves: ${used.toFixed(3)} s`,
        ].join('\n'),
      );
      expect(Math.max(open, during, after.memory, later.memory)).toBeLessThan(50);
      expect(used).toBeLessThan(0.05);
      // How many are late depends on what else the Mac does, so this only notices
      // when it gets far worse. Read the numbers: the aim is 3, with nothing else running.
      expect(Math.min(...runs.map(({ late }) => late))).toBeLessThanOrEqual(10);
    });

    it('remembers that you chose "All cards"', async () => {
      await driven.tell('arrange', { text: 'all' });
      await driven.quit();
      await start();
      await driven.tell('click');
      await state((now) => {
        expect(now).toMatchObject({ arrangement: 'all', project: 'stack smooth' });
        expect(now.onScreen.length).toBeGreaterThan(0);
      });
    });
  });
}
