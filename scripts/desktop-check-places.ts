/** Part of `npm run desktop:check`: the window comes back as you left it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const body = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a made-up text.`).join(
  '\n\n',
);
const HINT = 'Your answer…';

export function placeChecks({ ask, card, ...world }: World): void {
  describe('the window as you left it', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });

    const show = async (name: string, items: object[], arrangement = 'stack') => {
      await ask(name, items);
      await until(async () => {
        await driven.tell('show', { text: name });
        await driven.tell('arrange', { text: arrangement });
        const now = await driven.state();
        expect(now).toMatchObject({ project: name, isMoving: false, arrangement });
        expect(now.needs).toHaveLength(items.length);
      });
      await pause(300);
    };

    /** Until the cards and the window have left memory. */
    const closeAndOpen = async (close: () => Promise<unknown> = () => key('escape')) => {
      const { project, needs } = await driven.state();
      await close();
      await state((now) => expect(now.window).toBeUndefined());
      expect((await driven.state()).needs).toEqual([]);
      await driven.tell('click');
      await state((now) => expect(now).toMatchObject({ project, needs, isVisible: true }));
    };

    beforeAll(async () => {
      if (world.skipped) return;
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('click');
    }, 60_000);
    afterAll(() => driven?.quit());
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('shows the opened details where you had read to', async () => {
      await show('places stack', [card('a', { body }), card('b')]);
      await driven.tell('details', { card: 'a' });
      await pause(200);
      await driven.tell('wheel', { text: '430' });
      await state((now) => expect(now.scrolled).toBeGreaterThan(400));
      const before = await driven.state();
      await closeAndOpen();
      await state((now) => {
        expect(now.details).toEqual(['a']);
        expect(now.scrolled).toBeCloseTo(before.scrolled, 0);
      });
      expect((await driven.state()).front).toEqual(before.front);

      // Turned away from, it begins at its top again.
      await key('right');
      await state((now) => expect(now).toMatchObject({ isMoving: false, moving: 0 }));
      await key('left');
      await state((now) => {
        expect(now.stack[0]).toBe('a front');
        expect(now).toMatchObject({ isMoving: false, moving: 0, scrolled: 0, details: ['a'] });
      });
    });

    it('shows the list where you had scrolled it to, with the same cards open', async () => {
      const ids = Array.from({ length: 30 }, (_, i) => `c${i}`);
      await show(
        'places list',
        ids.map((id) => card(id, { body })),
        'all',
      );
      for (const id of ['c2', 'c20']) await driven.tell('fold', { card: id });
      await driven.tell('details', { card: 'c20' });
      await pause(300);
      for (let i = 0; i < 6; i++) await driven.tell('wheel', { text: '200' });
      await pause(300);
      const before = await driven.state();
      expect(before.scrolled).toBeGreaterThan(1000);
      expect(before.onScreen).toContain('c20');
      await closeAndOpen();
      await state((now) => {
        expect(now.open.sort()).toEqual(['c2', 'c20']);
        expect(now.onScreen).toContain('c20');
        expect(now.cards.c20?.[1]).toBeCloseTo(before.cards.c20?.[1] ?? 0, 0);
      });

      // Also after a look at the stack.
      await driven.tell('arrange', { text: 'stack' });
      await pause(300);
      await driven.tell('arrange', { text: 'all' });
      await state((now) => expect(now.cards.c20?.[1]).toBeCloseTo(before.cards.c20?.[1] ?? 0, 0));
      await driven.tell('arrange', { text: 'stack' });
    });

    it('shows a big card big again', async () => {
      await show('places big', [card('a', { body }), card('b')]);
      await driven.tell('details', { card: 'a' });
      const [x = 0, y = 0, width = 0] = (await driven.state()).front;
      await driven.tell('mouse', {
        mouse: { x: x + width - 44, y: y + 35, click: 1, inWindow: true },
      });
      await state((now) => expect(now.big).toBe('a'));
      await pause(450);
      for (let i = 0; i < 4; i++) await key('down');
      await state((now) => expect(now.bigScrolled).toBeGreaterThan(200));
      const { bigScrolled = 0 } = await driven.state();
      await closeAndOpen(() => driven.tell('click'));
      await state((now) => {
        expect(now.big).toBe('a');
        expect(now.bigScrolled).toBeCloseTo(bigScrolled, 0);
      });
      await key('escape');
      await state((now) => expect(now.big).toBeUndefined());
    });

    it('keeps the cursor and the lines you see in a field, wherever you click', async () => {
      await show('places field', [card('a', { body }), card('b')]);
      await until(async () => expect(await driven.tell('focus', { text: HINT })).toBe('true'));
      const lines = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n');
      await driven.tell('write', { card: 'a', text: lines });
      await pause(200);
      const field = async () => (await driven.state()).fields[HINT] ?? [];
      // Up from the last line to the tenth, so that lines are hidden on both sides.
      for (let i = 0; i < 7; i++) await key('up');
      const there = await field();
      expect(there[2]).toBeGreaterThan(50);
      const lineOf = (place = 0) => lines.slice(0, place).split('\n').length;
      expect(lineOf(there[0])).toBeLessThan(10);

      // A click on the card's text takes the cursor away.
      const { front } = await driven.state();
      const [x = 0, y = 0] = front;
      await driven.tell('details', { card: 'a' });
      await driven.tell('mouse', {
        mouse: { x: x + 60, y: y + 60, click: 1, inWindow: true },
      });
      await state((now) => expect(now.hasCursor).toBe(false));
      await driven.tell('wheel', { text: '300' });
      await pause(300);
      expect((await field()).slice(0, 3)).toEqual(there.slice(0, 3));

      // The wheel over it scrolls it, also without the cursor, and turns no card.
      const [, , , left = 0, top = 0, width = 0, height = 0] = await field();
      const over = { x: left + width / 2, y: top + height / 2, across: 0, glide: 0, wheel: true };
      await driven.tell('swipe', { swipe: { ...over, by: 30, steps: 1 } });
      await pause(300);
      const scrolled = (await field())[2] ?? 0;
      expect(scrolled).toBeLessThan(there[2] ?? 0);
      expect((await driven.state()).stack[0]).toBe('a front');

      await closeAndOpen();
      await until(async () =>
        expect((await field()).slice(0, 3)).toEqual([there[0], there[1], scrolled]),
      );
      // Back in it, you write on where you were.
      await driven.tell('focus', { text: HINT });
      await key('x');
      await state((now) => {
        const at = there[0] ?? 0;
        expect(now.drafts.a?.text).toBe(`${lines.slice(0, at)}x${lines.slice(at)}`);
      });
    });

    it('keeps the cursor in the message bar too', async () => {
      await show('places bar', [card('a')]);
      await key('/');
      await state((now) => expect(now).toMatchObject({ isWriting: true, hasCursor: true }));
      await driven.tell('write to Claude', { text: 'Half a thought' });
      for (let i = 0; i < 5; i++) await key('left');
      const there = (await driven.state()).fields['Message Claude…'];
      expect(there?.[0]).toBeGreaterThan(4);
      await key('escape');
      await state((now) => expect(now.isWriting).toBe(false));
      await key('/');
      await state((now) => {
        expect(now.hasCursor).toBe(true);
        expect(now.fields['Message Claude…']?.slice(0, 2)).toEqual(there?.slice(0, 2));
      });
      await key('escape');
    });
  });
}
