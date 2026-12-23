/** Part of `npm run desktop:check`: messages to Claude that belong to no card. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const NOT_LISTENING =
  'Live delivery is off in this Claude session, so it would not see a message until it next checks. Turn on live delivery (see the README).';
const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });

export function messageChecks({ ask, call, card, ...world }: World): void {
  describe('a message to Claude', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });
    const picture = async (name: string) => {
      const folder = process.env.MESSAGE_PICTURES;
      if (!folder) return;
      mkdirSync(folder, { recursive: true });
      const order = { width: 1440, height: 900, bright: true, floor: 80, scale: 1, live: false };
      const png = await driven.tell('picture', { picture: order });
      writeFileSync(join(folder, `${name}.png`), Buffer.from(png, 'base64'));
    };
    const pressAt = async (spot: string) => {
      const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).spots[spot] ?? [];
      expect(width, spot).toBeGreaterThan(0);
      const place = { x: x + width / 2, y: y + height / 2, inWindow: true };
      await driven.tell('mouse', { mouse: { ...place, click: 1 } });
    };
    const show = (name: string) =>
      until(async () => {
        await driven.tell('show', { text: name });
        const now = await driven.state();
        expect(now).toMatchObject({ project: name, isMoving: false });
        expect(now.onScreen).not.toEqual([]);
      });

    beforeAll(async () => {
      if (world.skipped) return;
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('arrange', { text: 'stack' });
      await driven.tell('click');
    }, 60_000);
    afterAll(() => driven?.quit());
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('goes to the session that listens, and the reply stands over the bar', async () => {
      const pushed: { content: string; meta: Record<string, string> }[] = [];
      const { client } = await ask('message', [card('a'), card('b')], async (content, meta) => {
        pushed.push({ content, meta });
      });
      const folder = join(world.dir(), 'message');
      await show('message');
      await state((now) => expect(now.listens).toMatch(/^Claude is open/));
      await picture('closed');

      await key('/');
      await state((now) => {
        expect(now).toMatchObject({ isWriting: true, showsMessages: false, hasCursor: true });
      });
      await picture('open');
      // The keys of the cards are for the text now.
      await key('1');
      await state((now) => expect(now.message).toBe('1'));
      expect((await driven.state()).drafts).toEqual({});
      await driven.tell('write to Claude', { text: 'Please also run the tests.' });
      await picture('written');
      await key('escape');
      await state((now) => expect(now).toMatchObject({ isWriting: false, isOpen: true }));

      await pressAt('Message Claude (/)');
      await state((now) => {
        expect(now).toMatchObject({ isWriting: true, message: 'Please also run the tests.' });
      });
      await key('command return');
      await until(() => expect(pushed).toHaveLength(1));
      expect(pushed[0]?.content).toContain('Please also run the tests.');
      await state((now) => {
        expect(now).toMatchObject({ message: '', showsMessages: true, isWriting: true });
        expect(now.said).toEqual(['You: Please also run the tests.']);
      });
      // It is no card.
      expect((await driven.state()).needs).toEqual(['a', 'b']);
      await key('escape');
      await state((now) => expect(now.isWriting).toBe(false));

      const { item_id, ack } = pushed[0]?.meta ?? {};
      await call(client, folder, 'ask', {
        items: [card('slow', { title: 'Split the slow test?' })],
      });
      const text = 'They pass. **Two** were slow:\n\n- `hub.test.ts`\n- `store.test.ts`';
      await call(client, folder, 'reply', { item_id, text, channel_ack: ack });
      await state((now) => {
        expect(now).toMatchObject({ hasNewReply: true, listens: 'Claude is listening' });
      });
      await picture('replied');
      await key('/');
      await state((now) => {
        expect(now).toMatchObject({ showsMessages: true, hasNewReply: false });
        expect(now.said).toEqual(['You: Please also run the tests.', `Claude: ${text}`]);
      });
      await picture('messages');
      await driven.tell('listen');
      expect(await driven.tell('spoken')).toContain('1 new card: “Split the slow test?”');
      await key('down');
      await state((now) => expect(now.showsMessages).toBe(false));
      await key('up');
      await state((now) => expect(now.showsMessages).toBe(true));
      expect(await driven.tell('act', { text: '1 new card: “Split the slow test?”' })).toBe('true');
      await state((now) => {
        expect(now).toMatchObject({ isWriting: false, isMoving: false });
        expect(now.stack[0]).toBe('slow front');
      });
    });

    it('goes to the session you pick when several are open', async () => {
      const pushed: string[] = [];
      const listens = (name: string) => async (content: string) => {
        pushed.push(`${name}: ${content}`);
      };
      const options = Array.from({ length: 9 }, (_, i) => ({ id: `${i}`, label: `Option ${i}` }));
      await ask(
        'message two',
        [card('tall', { kind: 'single_choice', options })],
        listens('first'),
      );
      await ask('message two', [card('b')], listens('second'));
      await show('message two');
      await key('/');
      await driven.tell('write to Claude', { text: 'For the first one.' });
      await driven.tell('listen');
      const pick = async (name: RegExp) => {
        const all = (await driven.tell('spoken')).split(' | ');
        return driven.tell('act', { text: all.find((words) => name.test(words)) ?? 'none' });
      };
      // The second session may still be on its way to the app.
      await until(async () => expect(await pick(/^Session 2 · latest/)).toBe('true'));
      await picture('sessions');
      await key('escape');
      await state((now) => expect(now.isWriting).toBe(true));
      expect(await pick(/^Session 2 · latest/)).toBe('true');
      expect(await pick(/^Session 1/)).toBe('true');
      await key('command return');
      await until(() => expect(pushed).toHaveLength(1));
      expect(pushed[0]).toMatch(/^first: .*For the first one\./s);
      await key('escape');
    });

    it('says why nothing can be sent to a session that does not listen', async () => {
      await ask('message off', [card('a')]);
      await show('message off');
      await state((now) => expect(now.listens).toBe('Claude isn’t listening'));
      await picture('off-closed');
      await key('/');
      await driven.tell('write to Claude', { text: 'Hello?' });
      await picture('off-open');
      await key('command return');
      await state((now) => {
        expect(now).toMatchObject({ isWriting: true, message: 'Hello?', said: [] });
      });
      await driven.tell('listen');
      expect(await driven.tell('spoken')).toContain(NOT_LISTENING);
      await key('escape');
    });
  });
}
