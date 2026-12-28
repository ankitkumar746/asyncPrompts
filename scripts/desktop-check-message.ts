/** Part of `npm run desktop:check`: messages to Claude that belong to no card. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

    it('keeps the line you type in sight, there and on a card', async () => {
      await ask('typing', [card('a')]);
      await show('typing');
      /** The most of the cursor's line that was out of sight, once it was laid out. */
      const hidden = async (hint: string, keys: string[]) => {
        await until(async () => expect(await driven.tell('focus', { text: hint })).toBe('true'));
        const seen: number[] = [];
        for (const text of keys) {
          await key(text);
          await new Promise((done) => setTimeout(done, 25));
          seen.push((await driven.state()).fields[hint]?.[7] ?? 99);
        }
        return Math.max(...seen);
      };
      const lines = Array.from({ length: 9 }, () => ['x', 'return']).flat();
      const words = Array.from({ length: 90 }, () => 'x');
      await key('/');
      const most = [await hidden('Message Claude…', [...lines, ...words])];
      await driven.tell('write to Claude', { text: '' });
      await key('escape');
      most.push(await hidden('Your answer…', [...lines, ...words]));
      for (const points of most) expect(points).toBeLessThan(2);
    });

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
      // Started in the same millisecond, neither would be the later one.
      await new Promise((done) => setTimeout(done, 20));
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

    /** What VoiceOver would read has all of these. */
    const says = (...words: string[]) =>
      until(async () => {
        const spoken = (await driven.tell('spoken')).split(' | ');
        for (const word of words) expect(spoken, spoken.join(' | ')).toContain(word);
      });
    const answer = async (id: string, text: string) => {
      const title = `Question ${id}?`;
      await state((now) => {
        expect(now.stack[0]).toBe(`${id} front`);
        expect(now).toMatchObject({ isMoving: false, moving: 0 });
      });
      await new Promise((done) => setTimeout(done, 450));
      await driven.tell('write', { card: id, text });
      await key('command return');
      await state((now) => expect(now.working).toContain(id));
      await driven.tell('arrange', { text: 'working' });
      await driven.tell('listen');
      // The card lies there as one line; a press opens it.
      await until(async () => {
        const row = (await driven.tell('spoken')).split(' | ').find((said) => said.includes(title));
        expect(await driven.tell('act', { text: row ?? 'none' })).toBe('true');
      });
      await state((now) => expect(now.open).toContain(id));
    };
    afterEach(() => driven?.tell('arrange', { text: 'stack' }));

    it('an answer says that it waits while Claude is busy, and when Claude has it', async () => {
      const pushed: string[] = [];
      const { client } = await ask('answer', [card('a')], async (content) => {
        pushed.push(content);
      });
      await call(client, join(world.dir(), 'answer'), 'hook_activity', { state: 'busy' });
      await show('answer');
      await answer('a', 'Yes, please.');
      await driven.tell('listen');
      await says('Waiting, Claude is busy. It gets this when it finishes.', 'Deliver now');
      await picture('answer-waiting');
      expect(pushed).toEqual([]);
      expect(await driven.tell('act', { text: 'Deliver now' })).toBe('true');
      await until(() => expect(pushed).toHaveLength(1));
      await says('Delivered, Claude has your answer.');
      expect((await driven.tell('spoken')).split(' | ')).not.toContain('Deliver now');
      await picture('answer-delivered');
      await driven.tell('arrange', { text: 'all' }); // it has them too, further down
      await says('Delivered, Claude has your answer.');
    });

    it('an answer for a closed window goes to the open one when you say so', async () => {
      const pushed: string[] = [];
      const { client } = await ask('handed', [card('a')]);
      await show('handed');
      await answer('a', 'Yes, please.');
      client.close();
      await driven.tell('listen');
      const closed = 'The window that asked is closed';
      await says(`${closed}, Open Claude in this folder, then send it from here.`);
      await ask('handed', [card('b')], async (content) => {
        pushed.push(content);
      });
      await says(`${closed}, Another one is open in this folder.`, 'Send to open window');
      await picture('answer-closed');
      expect(pushed).toEqual([]);
      expect(await driven.tell('act', { text: 'Send to open window' })).toBe('true');
      await until(() => expect(pushed).toHaveLength(1));
      expect(pushed[0]).toContain('Yes, please.');
      expect(pushed[0]).toContain('Question a?');
      await says('Delivered, Claude has your answer.');
      await picture('answer-handed');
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
