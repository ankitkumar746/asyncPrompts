import { execFileSync } from 'node:child_process';
/** Part of `npm run desktop:check`: the icons, the list of projects, fades and info boxes. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });

export function listChecks({ ask, call, card, ...world }: World): void {
  describe('the icons and boxes', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });

    async function show(name: string, items: object[]) {
      const { client } = await ask(name, items);
      const folder = join(world.dir(), name);
      await until(async () => {
        await driven.tell('show', { text: name });
        const now = await driven.state();
        expect(now.project).toBe(name);
        expect(now.whole).toHaveLength(items.length);
        expect(now.onScreen).not.toEqual([]);
      });
      await pause(450);
      return {
        folder,
        reply: (id: string, status: string) =>
          call(client, folder, 'reply', { item_id: id, text: 'On it.', status }),
      };
    }

    /** The middle of something in the window. */
    async function middle(spot: string) {
      const [x, y, width, height] = (await driven.state()).spots[spot] ?? [];
      if (!width || !height) throw new Error(`${spot} is not in the window`);
      return { x: Number(x) + width / 2, y: Number(y) + height / 2 };
    }
    const hover = (place?: { x: number; y: number }) =>
      driven.tell('hover', place && { mouse: { ...place, click: 0 } });
    const click = (place: { x: number; y: number }) =>
      driven.tell('mouse', { mouse: { ...place, click: 1, inWindow: true } });

    beforeAll(async () => {
      if (world.skipped) return;
      mkdirSync(world.dir(), { recursive: true });
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
    }, 60_000);
    afterAll(async () => {
      if (!world.skipped) await driven?.quit();
    });
    beforeEach(async ({ skip }) => {
      skip(Boolean(world.skipped), world.skipped || undefined);
      await driven.tell('open all', { text: 'off' });
      await until(async () => {
        if (!(await driven.state()).isOpen) await driven.tell('click');
        expect((await driven.state()).isVisible).toBe(true);
      });
      await driven.tell('arrange', { text: 'stack' });
      await driven.tell('filter');
      await hover();
    });

    it('fade cards into the dark only where there are more of them', async () => {
      await show(
        'boxes long',
        Array.from({ length: 12 }, (_, i) => card(`a${i}`)),
      );
      await driven.tell('arrange', { text: 'all' });
      await driven.tell('open all');
      await state((now) => expect([now.reach, now.under]).toEqual([140, 0]));
      await driven.tell('wheel', { text: '500' });
      await state((now) => expect([now.reach, now.under]).toEqual([140, 1]));
      await until(async () => {
        await driven.tell('wheel', { text: '5000' });
        const now = await driven.state();
        expect([now.reach, now.under]).toEqual([50, 1]);
      });
      const { reply } = await show('boxes short', [card('a'), card('b')]);
      await reply('a', 'working');
      await driven.tell('arrange', { text: 'working' });
      await state((now) => expect([now.reach, now.under]).toEqual([0, 0]));
    });

    it('say what lies under the pointer, a moment later', async () => {
      await show('boxes words', [card('a')]);
      const names = [
        ...['Claude is working', 'Resolved', 'Highest Priority', 'Medium Priority'],
        ...['Low Priority', 'Light or Dark', 'Quit asyncPrompts on the desktop (⌘Q)', 'Project'],
      ];
      for (const name of names) {
        await hover(await middle(name));
        await state((now) => expect(now.tip).toBe(name));
        await until(async () => {
          // The box is there, close by, and in the window.
          const { spots } = await driven.state();
          const [x = 0, y = 0, width = 0, height = 0] = spots[name] ?? [];
          const [left = 0, top = 0, wide = 0, high = 0] = spots.box ?? [];
          expect(left - (x + width)).toBeLessThan(20);
          expect(x - (left + wide)).toBeLessThan(20);
          expect(top - (y + height)).toBeLessThan(20);
          expect(y - (top + high)).toBeLessThan(20);
          expect(wide).toBeGreaterThan(40);
          expect(left).toBeGreaterThanOrEqual(0);
        });
      }
      await hover();
      await state((now) => expect(now.tip).toBeUndefined());
      // Only passing by.
      await hover(await middle('Resolved'));
      await pause(100);
      await hover();
      await pause(400);
      expect((await driven.state()).tip).toBeUndefined();
    });

    it('keep the project’s box while the pointer is on it, and copy the full path', async () => {
      const { folder } = await show('boxes path', [card('a')]);
      await hover(await middle('Project'));
      await state((now) => expect(now.spots.box).toBeDefined());
      await until(async () => expect((await driven.state()).tip).toBe('Project'));
      const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).spots.box ?? [];
      const copy = { x: x + width - 50, y: y + height - 20 };
      await hover({ x: x + 40, y: y - 6 }); // on the way
      await hover(copy);
      await pause(400);
      expect((await driven.state()).tip).toBe('Project');
      expect(await driven.tell('copied')).toBe('nothing');
      await click(copy);
      await state((now) => expect(now.isCopied).toBe(true));
      expect(await driven.tell('copied')).toBe(folder);
      await hover({ x: x + width + 200, y: y + 200 });
      await state((now) => expect(now.tip).toBeUndefined());
      expect((await driven.state()).isOpen).toBe(true);
    });

    it('let the wheel beside the list of projects move nothing', async () => {
      await show(
        'boxes wheel',
        ['1', '2', '3', '4', '5', '6', '7', '8'].map((id) => card(id)),
      );
      await driven.tell('arrange', { text: 'all' });
      await driven.tell('open all');
      await state((now) => expect(now.arrangement).toBe('all'));
      const button = await middle('Project');
      const beside = { x: button.x + 500, y: button.y + 300 };
      const wheel = async () => {
        const before = (await driven.state()).scrolled;
        const swipe = { ...beside, by: -60, across: 0, steps: 6, glide: 0, wheel: true };
        await driven.tell('swipe', { swipe });
        await pause(300);
        return (await driven.state()).scrolled - before;
      };
      await click(button);
      await state((now) => expect(now.isChoosing).toBe(true));
      expect(await wheel()).toBeCloseTo(0, 0);
      await key('escape');
      await state((now) => expect(now.isChoosing).toBe(false));
      // Without the list it scrolls the cards. (The list's backdrop takes the wheel.)
      expect(Math.abs(await wheel())).toBeGreaterThan(20);
    });

    it('open a card of the list with a click, and fold it with one on its heading', async () => {
      await show('boxes fold', [card('a'), card('b')]);
      await driven.tell('arrange', { text: 'all' });
      await state((now) => expect(now.open).toEqual([]));
      await pause(700); // clicks count once the list lies still
      const place = async (id: string) => {
        const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).cards[id] ?? [];
        return { x, y, width, height };
      };
      const line = await place('a');
      expect(line.height).toBeLessThan(60);
      // The heading's words, the free room beside them, and beside the card's kind.
      for (const [dx, dy] of [
        [60, 72],
        [600, 72],
        [300, 34],
      ] as const) {
        await click({ x: line.x + 300, y: line.y + 27 });
        await state((now) => expect(now.open).toEqual(['a']));
        await pause(700);
        expect((await place('a')).height).toBeGreaterThan(100);
        await click({ x: line.x + dx, y: line.y + dy });
        await state((now) => expect(now.open, `${dx} ${dy}`).toEqual([]));
        await pause(700);
      }
      // The arrow counts once, not also as a click beside the heading.
      await click({ x: line.x + 300, y: line.y + 27 });
      await state((now) => expect(now.open).toEqual(['a']));
      await pause(700);
      await click({ x: line.x + line.width - 44, y: line.y + 34 });
      await state((now) => expect(now.open).toEqual([]));
      await driven.tell('arrange', { text: 'stack' });
    });

    it('list what is behind an icon, and lead back', async () => {
      const { reply } = await show('boxes lists', [card('a'), card('b'), card('c')]);
      await reply('b', 'working');
      await state((now) => expect(now.working).toEqual(['b']));
      const { spots } = await driven.state();
      await click(await middle('Claude is working'));
      await state((now) => {
        expect(now).toMatchObject({ arrangement: 'working', headline: ['Claude is working'] });
        expect(now.sections).toEqual({ 'Claude is working': ['b'] });
        expect(now.onScreen).toEqual([]); // folded
      });
      await pause(200);
      // The bar and the icons stay where you are about to click; the keys are others.
      expect({ ...(await driven.state()).spots, keys: [] }).toEqual({ ...spots, keys: [] });
      await click(await middle('Resolved'));
      await state((now) => expect(now.headline).toEqual(['Resolved', 'Nothing here right now.']));
      await click(await middle('Resolved'));
      await state((now) => expect(now.arrangement).toBe('stack'));
      await click(await middle('Claude is working'));
      await state((now) => expect(now.arrangement).toBe('working'));
      await key('escape');
      await state((now) => expect(now).toMatchObject({ arrangement: 'stack', isOpen: true }));
      await key('escape');
      await state((now) => expect(now.isOpen).toBe(false));
    });

    it('count a sent card when it lands, once', async () => {
      await show('boxes land', [card('a'), card('b')]);
      const [before = 0] = (await driven.state()).landed;
      await driven.tell('write', { card: 'a', text: 'Yes.' });
      await key('command return');
      const seen: AppState[] = [];
      await until(async () => {
        // As often as it answers, from the send until well after the landing.
        for (let i = 0; i < 20; i++) seen.push(await driven.state());
        expect(seen.at(-1)).toMatchObject({ flying: 0, working: ['a'] });
        expect(seen.at(-1)?.landed[0]).toBe(before + 1);
      });
      expect(seen.some(({ flying }) => flying === 1)).toBe(true);
      // The number shown rises with the landing, and not before.
      expect(seen.filter((now) => now.counts[0] !== (now.landed[0] ?? 0) - before)).toEqual([]);
      expect(seen.at(-1)?.counts).toEqual([1, 0]);
      // Closed in the middle of it, nothing is left in the air.
      await driven.tell('write', { card: 'b', text: 'Yes.' });
      await driven.tell('send', { card: 'b' });
      await key('escape');
      await state((now) => expect(now).toMatchObject({ isOpen: false, flying: 0 }));
    });

    it('run a wave only when the cards are asked for again', async () => {
      await show('boxes wave', [card('a'), card('b')]);
      const { waves, cardsHeard } = await driven.state();
      await key('right');
      await state((now) => expect(now.stack[0]).toBe('b front'));
      expect((await driven.state()).waves).toBe(waves);
      await key('command r');
      await state((now) => {
        expect(now.waves).toBe(waves + 1);
        expect(now.cardsHeard).toBeGreaterThanOrEqual(cardsHeard + 2);
        expect(now.stack[0]).toBe('b front');
      });
    });

    it('list the projects above everything, and close for a press beside them', async () => {
      await show('boxes projects', [card('a'), card('b')]);
      const button = await middle('Project');
      await hover(button);
      await state((now) => expect(now.tip).toBe('Project'));
      await click(button);
      await state((now) => expect(now.isChoosing).toBe(true));
      expect((await driven.state()).tip).toBeUndefined();
      await key('right');
      await key('escape');
      await state((now) => expect(now).toMatchObject({ isChoosing: false, isOpen: true }));
      expect((await driven.state()).stack[0]).toBe('a front');
      await click(button);
      await state((now) => expect(now.isChoosing).toBe(true));
      await click({ x: button.x + 700, y: button.y + 300 });
      await state((now) => expect(now).toMatchObject({ isChoosing: false, isOpen: true }));
      await click(button);
      const { projects, spots } = await driven.state();
      const row = projects.findIndex((name) => name !== 'boxes projects');
      const [x = 0, y = 0, , height = 0] = spots.Project ?? [];
      await state((now) => expect(now.isChoosing).toBe(true));
      await click({ x: x + 40, y: y + height + 12 + 6 + row * 54 + 26 });
      await state((now) => {
        expect(now).toMatchObject({ isChoosing: false, project: projects[row] });
      });
    });

    it('leave six points between the keys and the Dock', async () => {
      const { aboveDock } = await driven.state();
      expect([6, 36]).toContain(aboveDock);
    });

    it('are read by VoiceOver after the card, each with its name', async () => {
      await show('boxes spoken', [card('a'), card('b')]);
      await driven.tell('listen');
      const spoken = async () => (await driven.tell('spoken')).split(' | ');
      await until(async () => expect(await spoken()).toContain('Question a?'));
      const words = await spoken();
      console.log('VoiceOver reads:', words.join(' | '));
      const order = [
        ...['Two things need you', 'Project boxes spoken', 'Only highest priority'],
        ...[
          'Only low priority',
          'Put aside for later: 0 cards',
          'Claude wants to close: 0 cards',
          'Stack',
          'All cards',
          'Quit',
          'Question a?',
          'Later',
          'Send',
        ],
        ...['Claude is working: 0 cards', 'Resolved: 0 cards'],
      ];
      const places = order.map((name) => words.indexOf(name));
      expect(places).not.toContain(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
    });

    // Last: it quits the app.
    it('leave nothing on its own pasteboard once it quits', async () => {
      const name = await driven.tell('pasteboard');
      expect(name).not.toBe('');
      const board = (code: string) =>
        execFileSync('osascript', [
          '-l',
          'JavaScript',
          '-e',
          `ObjC.import('AppKit'); const p = $.NSPasteboard.pasteboardWithName(${JSON.stringify(name)}); ${code}`,
        ])
          .toString()
          .trim();
      board("p.clearContents; p.setStringForType($('probe'), $.NSPasteboardTypeString); ''");
      expect(await driven.tell('copied')).toBe('probe');
      await driven.quit();
      try {
        expect(board('ObjC.unwrap(p.stringForType($.NSPasteboardTypeString)) || ""')).toBe('');
      } finally {
        board("p.releaseGlobally; ''");
      }
    });
  });
}
