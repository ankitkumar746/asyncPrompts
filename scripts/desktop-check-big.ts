/** Part of `npm run desktop:check`: the card that nearly fills the window. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const options = [
  {
    id: 'part',
    label: 'Automatic up to €50',
    description: 'By hand above that. About 4 a week stay with you.',
  },
  { id: 'all', label: 'All automatic', description: 'Large mistakes go out too.' },
  { id: 'none', label: 'By hand, as today' },
];
const paragraph = 'A made-up paragraph with some words that say nothing about anything. '.repeat(5);

export function bigChecks({ ask, card, ...world }: World): void {
  describe('a big card', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });
    const choice = (id: string, more: Record<string, unknown> = {}) =>
      card(id, { kind: 'single_choice', options, ...more });
    const picture = async (
      name: string,
      more: { width?: number; height?: number; live?: boolean } = {},
    ) => {
      const folder = process.env.BIG_PICTURES;
      if (!folder) return;
      mkdirSync(folder, { recursive: true });
      const order = { width: 1512, height: 945, bright: true, floor: 80, scale: 1, live: false };
      const png = await driven.tell('picture', { picture: { ...order, ...more } });
      writeFileSync(join(folder, `${name}.png`), Buffer.from(png, 'base64'));
    };
    /** Presses the button at the upper right of a card that lies here. */
    const pressSize = async (place: number[] | undefined, inward: number) => {
      const [x = 0, y = 0, width = 0] = place ?? [];
      const mouse = { x: x + width - inward, y: y + 35, click: 1 as const, inWindow: true };
      await driven.tell('mouse', { mouse });
    };
    /** Clicks here so many times, as fast as a person does. */
    const clickFast = async (x: number, y: number, times: 2 | 3) => {
      for (const click of [1, 2, 3] as const) {
        if (click > times) break;
        await driven.tell('mouse', { mouse: { x, y, click, inWindow: true } });
        if (click < times) await pause(90);
      }
    };
    const small = async () => {
      await state((now) => {
        expect(now.big).toBeUndefined();
        expect(now).toMatchObject({ isMoving: false, isOpen: true });
      });
      await pause(450);
    };
    const show = async (name: string, items: object[], arrangement = 'stack') => {
      const session = await ask(name, items);
      await until(async () => {
        await driven.tell('show', { text: name });
        await driven.tell('arrange', { text: arrangement });
        const now = await driven.state();
        expect(now).toMatchObject({ project: name, isMoving: false, arrangement });
        expect(now.needs).toHaveLength(items.length);
        expect(now.onScreen.length).toBeGreaterThan(arrangement === 'stack' ? 0 : -1);
      });
      await pause(400);
      return session;
    };
    const grown = async (id: string) => {
      await state((now) => expect(now).toMatchObject({ big: id, isMoving: false }));
      await pause(450);
    };

    const start = async () => {
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('click');
    };

    beforeAll(async () => {
      if (!world.skipped) await start();
    }, 60_000);
    afterAll(() => driven?.quit());
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('keeps what you write, and grows from the list too', async () => {
      await show('big list', [choice('a'), choice('b')], 'all');
      await driven.tell('fold', { card: 'b' });
      // Until it lies there open; before that, a click would meet the folded line.
      await state((now) => expect(now.cards.b?.[3]).toBeGreaterThan(200));
      await pause(300);
      await pressSize((await driven.state()).cards.b, 76);
      await grown('b');
      await until(async () =>
        expect(await driven.tell('focus', { text: 'Add a note…' })).toBe('true'),
      );
      await driven.tell('write', { card: 'b', text: 'Only for orders of this year.' });
      await picture('list');
      await key('escape');
      await state((now) => {
        expect(now.big).toBeUndefined();
        expect(now.open).toContain('b');
        expect(now.drafts.b?.text).toBe('Only for orders of this year.');
      });
      await driven.tell('arrange', { text: 'stack' });
    });

    it('says when Claude changed it, and when it was made to the pointer on that', async () => {
      const { client } = await show('card time', [card('a'), card('b')]);
      const folder = join(world.dir(), 'card time');
      const made = async () =>
        Object.entries((await driven.state()).spots).filter(([name]) => /^Created /.test(name));
      const hover = (mouse?: { x: number; y: number }) =>
        driven.tell('hover', mouse && { mouse: { ...mouse, click: 0 } });
      /** The pointer rests on the time that is in sight. */
      const tells = async () => {
        await until(async () => expect(await made()).toHaveLength(1));
        const [name = '', [x = 0, y = 0, width = 0, height = 0] = []] = (await made())[0] ?? [];
        await hover({ x: x + width / 2, y: y + height / 2 });
        await state((now) => {
          expect(now.tip).toBe(name);
          const [left = 0, top = 0, wide = 0] = now.spots.box ?? [];
          expect(left + wide / 2).toBeCloseTo(x + width / 2, 0); // right below it
          expect(top).toBeGreaterThan(y + height);
          expect(top).toBeLessThan(y + height + 20);
        });
      };
      await picture('time-made');
      expect(await made()).toEqual([]); // nothing more to say
      const args = { item_id: 'a', text: 'Which of the two?' };
      await client.call('reply', args, [folder], new AbortController().signal);
      await tells();
      await pause(200);
      await picture('time-changed');
      await hover();
      await state((now) => expect(now.tip).toBeUndefined());
      await pressSize((await driven.state()).front, 44);
      await grown('a');
      await tells();
      await picture('time-big');
      await key('escape');
      await small();
      await driven.tell('arrange', { text: 'all' });
      await driven.tell('open all');
      await tells();
      await picture('time-list');
      await hover();
      // The other card in front: nothing lies there any more.
      await driven.tell('arrange', { text: 'stack' });
      await driven.tell('open all', { text: 'off' });
      await key('right');
      await state((now) => expect(now.stack[0]).toBe('b front'));
      await until(async () => expect(await made()).toEqual([]));
    });

    it('offers to scroll a long text to its end, in the stack, big and in the list', async () => {
      const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
      await show('to the end', [card('a', { body: long }), card('b')]);
      const button = async () => (await driven.state()).spots['Scroll to end'];
      const offered = () => until(async () => expect(await button()).toBeDefined());
      const middle = async () => {
        const [x = 0, y = 0, width = 0, height = 0] = (await button()) ?? [];
        return { x: x + width / 2, y: y + height / 2 };
      };
      const press = async () => {
        await offered();
        await pause(200);
        const mouse = { ...(await middle()), click: 1 as const, inWindow: true };
        await driven.tell('mouse', { mouse });
        await until(async () => expect(await button()).toBeUndefined());
      };
      const turn = async (by: number, at: { x: number; y: number }) => {
        const swipe = { ...at, by, across: 0, steps: 5, glide: 0, wheel: true };
        await driven.tell('swipe', { swipe });
      };
      expect(await button()).toBeUndefined(); // its text fits
      await driven.tell('details', { card: 'a' });
      await offered();
      await picture('to-end-stack', { live: true });
      const { front } = await driven.state();
      const at = await middle();
      await turn(-20, at); // it is no obstacle for the wheel
      await state((now) => expect(now.scrolled).toBeGreaterThan(50));
      await press();
      const { scrolled, front: after } = await driven.state();
      expect(scrolled).toBeGreaterThan(1000);
      expect(after).toEqual(front);
      await turn(-400, at);
      expect((await driven.state()).scrolled).toBeCloseTo(scrolled, 0);
      expect((await driven.state()).stack[0]).toBe('a front');

      await pressSize(front, 44);
      await grown('a');
      await press();
      expect((await driven.state()).bigScrolled).toBeGreaterThan(500);
      await key('escape');
      await small();

      await driven.tell('arrange', { text: 'all' });
      await until(async () => {
        if (!(await driven.state()).open.includes('a')) await driven.tell('fold', { card: 'a' });
        expect((await driven.state()).cards.a?.[3]).toBeGreaterThan(200);
      });
      await press();
      await driven.tell('arrange', { text: 'stack' });
    });

    it('reaches the end of a conversation of which only a part is built', async () => {
      const { client } = await show('to the end of a talk', [card('talk'), card('b')]);
      for (let i = 1; i <= 60; i++) {
        const said = { item_id: 'talk', text: `Message ${i}. ${paragraph}` };
        await client.call(
          'reply',
          said,
          [join(world.dir(), 'to the end of a talk')],
          new AbortController().signal,
        );
      }
      await pause(500);
      for (let i = 0; i < 3; i++) await driven.tell('earlier', { card: 'talk' });
      await until(async () => expect((await driven.state()).spots['Scroll to end']).toBeDefined());
      await pause(300);
      const { spots } = await driven.state();
      const [x = 0, y = 0, width = 0, height = 0] = spots['Scroll to end'] ?? [];
      const at = { x: x + width / 2, y: y + height / 2 };
      await driven.tell('mouse', { mouse: { ...at, click: 1, inWindow: true } });
      await state((now) => expect(now.spots['Scroll to end']).toBeUndefined());
      const { scrolled } = await driven.state();
      const swipe = { ...at, by: -400, across: 0, steps: 5, glide: 0, wheel: true };
      await driven.tell('swipe', { swipe });
      await pause(200);
      expect((await driven.state()).scrolled - scrolled).toBeLessThan(25);
    });

    it('grows out of the stack, is answered there, and the next one is small', async () => {
      const body = `${paragraph}\n\n`.repeat(12);
      await show('big stack', [
        choice('a', { title: 'How should the shop pay out refunds?', body }),
        choice('b'),
        card('c'),
      ]);
      await driven.tell('details', { card: 'a' });
      const small = (await driven.state()).front;
      await pressSize(small, 44);
      await grown('a');
      const { bigCard = [], spots } = await driven.state();
      const [, top = 0, width = 0, height = 0] = bigCard;
      expect(width).toBeGreaterThan((small[2] ?? 0) * 1.2);
      expect(height).toBeGreaterThan(small[3] ?? 0);
      expect(top + height).toBeLessThan(spots.keys?.[1] ?? 0);
      expect((await driven.state()).onScreen).toContain('a');
      await key('1');
      await state((now) => expect(now.drafts.a?.picks).toEqual(['part']));
      await picture('beside');
      await picture('narrow', { width: 1000, height: 700 });

      // The keys move its text, not the cards behind it.
      await key('down');
      await state((now) => expect(now.bigScrolled).toBeGreaterThan(20));
      await key('right');
      await key('/');
      expect(await driven.state()).toMatchObject({ big: 'a', isWriting: false });

      // Escape makes it small first, and only then closes the window.
      await key('escape');
      await state((now) => expect(now.big).toBeUndefined());
      expect(await driven.state()).toMatchObject({ isOpen: true });
      expect((await driven.state()).stack[0]).toBe('a front');
      await pause(450);
      expect((await driven.state()).front).toEqual(small);

      await pressSize(small, 44);
      await grown('a');
      await driven.tell('listen');
      expect(await driven.tell('act', { text: 'Later' })).toBe('true');
      await state((now) => {
        expect(now.big).toBeUndefined();
        expect(now.stack[0]).toBe('b front');
        expect(now).toMatchObject({ isMoving: false, moving: 0, flying: 0 });
      });
      await pressSize((await driven.state()).front, 44);
      await grown('b');
      await key('2');
      await key('command return');
      await state((now) => {
        expect(now.working).toEqual(['b']);
        expect(now.big).toBeUndefined();
        expect(now.stack[0]).toBe('c front');
        expect(now).toMatchObject({ isMoving: false, moving: 0, flying: 0 });
      });
      expect((await driven.state()).drafts.a?.picks).toEqual(['part']);
    });

    it('is answered below its text, or at the right, with its options out of the way', async () => {
      const body = `${paragraph}\n\n`.repeat(12);
      const many = Array.from({ length: 9 }, (_, i) => ({
        id: `o${i + 1}`,
        label: `Way ${i + 1}`,
      }));
      await show('answer place', [
        choice('a', { title: 'How should the shop pay out refunds?', body, options: many }),
        choice('b'),
      ]);
      await driven.tell('details', { card: 'a' });
      await pressSize((await driven.state()).front, 44);
      await grown('a');
      const hint = 'Add a note…';
      /** Where its text, the note and the paper lie: left, top, width, height. */
      const places = async () => {
        const { bigText = [], fields, bigCard = [] } = await driven.state();
        return { text: bigText, note: fields[hint]?.slice(3, 7) ?? [], card: bigCard };
      };
      const click = async (fromRight: number) => {
        const [left = 0, top = 0, width = 0] = (await places()).card;
        const mouse = {
          x: left + width - fromRight,
          y: top + 37,
          click: 1 as const,
          inWindow: true,
        };
        await driven.tell('mouse', { mouse });
      };
      const bottom = ([, top = 0, , height = 0]: number[]) => top + height;
      expect((await driven.state()).answerPlace).toBe('below');
      const below = await places();
      expect(below.note[1]).toBeGreaterThan(bottom(below.text));
      expect(bottom(below.note)).toBeLessThan(bottom(below.card));
      expect(below.text[2]).toBeGreaterThan((below.card[2] ?? 0) - 100);
      expect(below.text[3]).toBeGreaterThan((below.card[3] ?? 0) * 0.25);
      await picture('below');

      // Without the options the text gets their room, and the note stays where it was.
      await driven.tell('write', { card: 'a', text: 'From Monday on.' });
      await driven.tell('listen');
      expect(await driven.tell('act', { text: 'Hide options' })).toBe('true');
      await until(async () =>
        expect((await places()).text[3]).toBeGreaterThan((below.text[3] ?? 0) + 150),
      );
      expect((await places()).note).toEqual(below.note);
      await picture('hidden');
      // A number shows them again, down to the one it picked.
      await key('9');
      await state((now) => expect(now.drafts.a?.picks).toEqual(['o9']));
      await until(async () => expect((await places()).text).toEqual(below.text));
      await pause(300);
      // It lies right above the note now: a click takes the pick away, another brings it back.
      const [noteLeft = 0, noteTop = 0] = below.note;
      const ninth = { x: noteLeft + 200, y: noteTop - 50, click: 1 as const, inWindow: true };
      for (const picks of [undefined, ['o9']]) {
        await driven.tell('mouse', { mouse: ninth });
        await state((now) => expect(now.drafts.a?.picks ?? []).toEqual(picks ?? []));
        await pause(500);
      }
      expect(await driven.tell('act', { text: 'Hide options' })).toBe('true');
      await until(async () => expect((await places()).text).not.toEqual(below.text));
      await picture('hidden-picked');

      // The icon moves the answer; what was picked, written and read stays.
      await key('down');
      await state((now) => expect(now.bigScrolled).toBeGreaterThan(20));
      const { bigScrolled = 0 } = await driven.state();
      await click(88);
      await state((now) => expect(now.answerPlace).toBe('right'));
      await until(async () => {
        const { text, note } = await places();
        expect(note[0]).toBeGreaterThan((text[0] ?? 0) + (text[2] ?? 0));
      });
      await state((now) => {
        expect(now.drafts.a).toMatchObject({ picks: ['o9'], text: 'From Monday on.' });
        expect(now.bigScrolled).toBeCloseTo(bigScrolled, 0);
      });
      await picture('right');
      // The next card is answered there too, and so is one after a new start.
      await key('escape');
      await small();
      await driven.quit();
      await start();
      await driven.tell('show', { text: 'answer place' });
      await state((now) => expect(now.stack[0]).toBe('a front'));
      await pause(500);
      await pressSize((await driven.state()).front, 44);
      await grown('a');
      expect((await driven.state()).answerPlace).toBe('right');
      await click(72);
      await state((now) => expect(now.answerPlace).toBe('below'));
      expect((await driven.state()).big).toBe('a');
      await key('escape');
      await small();
    });

    it('grows with a double-click on its heading in the stack, and is small after another', async () => {
      await show('big double', [choice('a'), choice('b')]);
      const { front } = await driven.state();
      const [x = 0, y = 0] = front;
      // The heading's words, the free room beside them, beside the card's kind, and
      // the paper's edge above and at the left.
      for (const [dx, dy] of [
        [60, 78],
        [650, 78],
        [420, 34],
        [420, 6],
        [8, 60],
      ] as const) {
        await clickFast(x + dx, y + dy, 2);
        await grown('a');
        const [left = 0, top = 0] = (await driven.state()).bigCard ?? [];
        await clickFast(left + (dx < 32 ? dx : 44 + dx), top + dy, 2);
        await small();
        expect((await driven.state()).front, `${dx} ${dy}`).toEqual(front);
      }
      // Everywhere at the paper's edge, also beside and below the text and the answer.
      for (const [across, down] of [
        [3, 3],
        [8, 'middle'],
        [-8, 'middle'],
        [300, -6],
        [-3, -20],
      ] as const) {
        const at = ([left = 0, top = 0, width = 0, height = 0]: number[]) =>
          [
            left + (across < 0 ? width : 0) + across,
            top + (down === 'middle' ? height / 2 : (down < 0 ? height : 0) + down),
          ] as const;
        await clickFast(...at(front), 2);
        await grown('a');
        await clickFast(...at((await driven.state()).bigCard ?? []), 2);
        await small();
        expect((await driven.state()).front, `${across} ${down}`).toEqual(front);
      }
      // Not on "Send" while nothing is picked, though that does nothing then.
      const [, , width = 0, height = 0] = front;
      await clickFast(x + width - 60, y + height - 48, 2);
      await pause(500);
      expect(await driven.state()).toMatchObject({ isOpen: true, isMoving: false });
      expect((await driven.state()).big).toBeUndefined();
      // One click does nothing here, and a third one presses nothing.
      await driven.tell('mouse', { mouse: { x: x + 60, y: y + 78, click: 1, inWindow: true } });
      await pause(500);
      expect((await driven.state()).big).toBeUndefined();
      await pause(700);
      await clickFast(x + 60, y + 78, 3);
      await grown('a');
      const [left = 0, top = 0] = (await driven.state()).bigCard ?? [];
      await clickFast(left + 60, top + 34, 3);
      await small();
      expect((await driven.state()).drafts.a?.picks ?? []).toEqual([]);
    });

    it('grows with a double-click from the list, open or folded, and lies open there after', async () => {
      await show('big double list', [choice('a'), choice('b')], 'all');
      await pause(700); // clicks count once the list lies still
      for (const was of ['folded', 'open']) {
        const [x = 0, y = 0] = (await driven.state()).cards.a ?? [];
        expect((await driven.state()).open).toEqual(was === 'open' ? ['a'] : []);
        await clickFast(x + 300, y + (was === 'open' ? 6 : 30), 2);
        await grown('a');
        const [left = 0, top = 0, width = 0] = (await driven.state()).bigCard ?? [];
        // Also above the answer, when that is at the right.
        await clickFast(left + (was === 'open' ? width - 200 : 300), top + 8, 2);
        await small();
        await pause(500); // no fold comes late
        expect((await driven.state()).open, was).toEqual(['a']);
        await pause(400);
      }
      // A slow one: the card is folded before the second click comes.
      const [x = 0, y = 0] = (await driven.state()).cards.a ?? [];
      const mouse = { x: x + 300, y: y + 30, inWindow: true };
      await driven.tell('mouse', { mouse: { ...mouse, click: 1 } });
      await state((now) => expect(now.open).toEqual([]));
      await pause(100);
      await driven.tell('mouse', { mouse: { ...mouse, click: 2 } });
      await grown('a');
      await key('escape');
      await small();
      expect((await driven.state()).open).toEqual(['a']);
      await driven.tell('arrange', { text: 'stack' });
    });

    it('takes little memory, also with a long text', async () => {
      // A new app, as one that VoiceOver has read holds more from then on.
      await driven.quit();
      await start();
      const body = `${paragraph}\n\n`.repeat(55);
      await show('big memory', [
        choice('text', { body, attachments: [world.largePicture()] }),
        choice('b'),
      ]);
      await driven.tell('details', { card: 'text' });
      await pause(2500);
      const before = (await driven.state()).memory;
      await driven.tell('watch memory');
      await pressSize((await driven.state()).front, 44);
      await grown('text');
      const most = Number(await driven.tell('most memory'));
      await pause(2000);
      const open = (await driven.state()).memory;
      await key('escape');
      await pause(2500);
      const after = (await driven.state()).memory;
      const mb = (n: number) => n.toFixed(1);
      console.log(
        `memory with a big card: ${mb(before)} MB before, ${mb(most)} as it grows, ${mb(open)} open, ${mb(after)} after`,
      );
      expect(most).toBeLessThan(60);
      expect(after).toBeLessThan(before + 8);
    });
  });
}
