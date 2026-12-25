/** Part of `npm run desktop:check`: "All", the cards of every project at once. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function allChecks({ ask, card, ...world }: World): void {
  describe('the cards of every project', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    let shop: string;
    let blog: string;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const press = async (label: string) =>
      until(async () => expect(await driven.tell('act', { text: label })).toBe('true'));
    /** Other checks have cards too. */
    const ours = (ids: string[]) =>
      ids.filter((id) => [shop, blog].includes(id.split('/')[0] ?? ''));

    /** For the eye, with ALL_PICTURES=<folder>. */
    const keepPicture = async (name: string, appearance = 'light') => {
      const folder = process.env.ALL_PICTURES;
      if (!folder) return;
      mkdirSync(folder, { recursive: true });
      const order = {
        width: 1512,
        height: 945,
        bright: appearance === 'light',
        floor: 80,
        scale: 1,
        live: false,
      };
      const png = await driven.tell('picture', { picture: order });
      writeFileSync(join(folder, `${name}.png`), Buffer.from(png, 'base64'));
    };

    beforeAll(async () => {
      if (world.skipped) return;
      shop = (
        await ask('all shop', [
          card('pay', { priority: 'P1', title: 'How should people pay?' }),
          card('sizes', { priority: 'P2', title: 'Which sizes do we list first?' }),
        ])
      ).key;
      blog = (
        await ask('all blog', [
          card('pay', { priority: 'P1', title: 'Should posts be free to read?' }),
        ])
      ).key;
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('listen');
      await driven.tell('click');
      await until(async () => {
        await driven.tell('show', { text: 'all shop' });
        await driven.tell('arrange', { text: 'all' });
        expect(await driven.state()).toMatchObject({
          project: 'all shop',
          needs: ['pay', 'sizes'],
        });
      });
    }, 60_000);
    afterAll(() => driven?.quit());
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('shows nothing until a priority is chosen, then those cards of every project', async () => {
      await press('Cards from all projects');
      await state((now) => {
        expect(ours(now.needs)).toHaveLength(3);
        expect(now).toMatchObject({ project: 'All projects', sections: {} });
        expect(now.headline[1]).toBe('Pick P1, P2 or P3 to see those cards from every project.');
      });
      await keepPicture('all-nothing-chosen');
      await press('Only highest priority');
      const shown = (now: AppState) => ours(Object.values(now.sections).flat()).sort();
      await state((now) => expect(shown(now)).toEqual([`${blog}/pay`, `${shop}/pay`].sort()));
      await keepPicture('all-p1');
      await keepPicture('all-p1-dark', 'dark');
      await press('Only medium priority');
      await state((now) => expect(shown(now)).toHaveLength(3));
      await press('Only medium priority');
    });

    it('sends an answer and a message to the project the card is from', async () => {
      const id = `${blog}/pay`;
      await driven.tell('arrange', { text: 'stack' });
      await driven.tell('bring', { card: id });
      await state((now) => {
        expect(now).toMatchObject({ isMoving: false, moving: 0, partner: 'all blog' });
        expect(now.stack[0]).toBe(`${id} front`);
      });
      await keepPicture('all-stack');
      await driven.tell('key', { text: '/' });
      await state((now) => expect(now).toMatchObject({ isWriting: true, partner: 'all blog' }));
      await pause(400);
      await keepPicture('all-message');
      await driven.tell('key', { text: 'escape' });

      await driven.tell('write', { card: id, text: 'Yes, free' });
      await driven.tell('send', { card: id });
      await state((now) => {
        expect(ours(now.working)).toEqual([id]);
        expect(ours(now.needs).sort()).toEqual([`${shop}/pay`, `${shop}/sizes`].sort());
        expect(now.errors).toEqual({});
      });
    });

    it('is still on after closing, brings new cards, and goes back to the project', async () => {
      await driven.tell('arrange', { text: 'all' });
      await driven.tell('key', { text: 'escape' });
      await state((now) => expect(now.window).toBeUndefined());
      expect((await driven.state()).needs).toEqual([]);
      await driven.tell('click');
      await state((now) => {
        expect(now).toMatchObject({ project: 'All projects', isVisible: true });
        expect(now.sections['Needs you'] ?? Object.values(now.sections)[0]).toContain(
          `${shop}/pay`,
        );
      });
      const { key } = await ask('all news', [card('late', { priority: 'P1' })]);
      await state((now) => expect(now.needs).toContain(`${key}/late`));
      await press('Only highest priority');
      await press('Cards from all projects');
      await state((now) =>
        expect(now).toMatchObject({ project: 'all shop', needs: ['pay', 'sizes'] }),
      );
    });

    it('shows what you put aside in any project under "Later"', async () => {
      await driven.tell('all');
      await driven.tell('filter', { text: '2' });
      await driven.tell('arrange', { text: 'stack' });
      const id = `${shop}/sizes`;
      await driven.tell('bring', { card: id });
      await state((now) => expect(now.stack[0]).toBe(`${id} front`));
      const inStack = (now: AppState) => ours(now.stack.map((card) => card.split(' ')[0] ?? ''));
      await driven.tell('listen');
      await press('Later');
      await state((now) => expect(inStack(now)).toEqual([]));
      await driven.tell('filter', { text: 'L' });
      await state((now) => expect(inStack(now)).toEqual([id]));
      await driven.tell('bring', { card: id });
      await state((now) => expect(now.stack[0]).toBe(`${id} front`));
      await pause(500);
      await keepPicture('all-later');
      await press('Bring back');
      await state((now) => expect(inStack(now)).toEqual([]));
      await driven.tell('all', { text: 'off' });
      await driven.tell('filter', { text: '' });
      await driven.tell('arrange', { text: 'all' });
    });

    it('takes little more memory for 20 projects than for one', async () => {
      const body = 'A made-up paragraph with some words that say nothing. '.repeat(40);
      const names = Array.from({ length: 20 }, (_, i) => `many ${i}`);
      const cards = Array.from({ length: 15 }, (_, i) =>
        card(`c${i}`, { body, priority: i ? 'P2' : 'P1' }),
      );
      for (const name of names) await ask(name, cards);
      const most = async (open: () => Promise<unknown>) => {
        await driven.tell('watch memory');
        await open();
        await driven.tell('filter', { text: '1' });
        for (let i = 0; i < 5; i++) await driven.tell('wheel', { text: '200' });
        await pause(1500);
        return Number(await driven.tell('most memory'));
      };
      const one = await most(async () => {
        // It may not have heard of the project yet.
        await until(async () => {
          await driven.tell('show', { text: 'many 0' });
          expect((await driven.state()).needs).toHaveLength(15);
        });
      });
      const all = await most(async () => {
        await driven.tell('all');
        await state((now) => expect(now.needs.length).toBeGreaterThanOrEqual(300));
      });
      if (process.env.ALL_PICTURES) console.log(`one project ${one} MB, all ${all} MB`);
      expect(all - one).toBeLessThan(15);
      await driven.tell('all', { text: 'off' });
      await driven.tell('filter', { text: '' });
    });
  });
}
