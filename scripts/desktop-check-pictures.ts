/** Part of `npm run desktop:check`: pictures pasted into an answer or a message. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function pictureChecks({ ask, call, card, ...world }: World): void {
  describe('a pasted picture', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    let board = '';
    /** What a person may have: a screenshot as PNG and as TIFF, and a file. */
    let png = '';
    let tiff = '';
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));
    const key = (text: string) => driven.tell('key', { text });
    const save = async (name: string) => {
      const folder = process.env.PASTED_PICTURES;
      if (!folder) return;
      mkdirSync(folder, { recursive: true });
      for (const shade of ['Light', 'Dark']) {
        await driven.tell('menu', { text: shade });
        await state((now) => expect(now.isDark).toBe(shade === 'Dark'));
        const order = { width: 1440, height: 900, bright: true, floor: 80, scale: 1, live: false };
        const file = await driven.tell('picture', { picture: order });
        writeFileSync(
          join(folder, `mac-${name}-${shade.toLowerCase()}.png`),
          Buffer.from(file, 'base64'),
        );
      }
      await driven.tell('menu', { text: 'Light' });
    };
    /** Another program copies something, outside the app's sandbox as Finder is. */
    const copy = (code: string) =>
      execFileSync('osascript', [
        '-l',
        'JavaScript',
        '-e',
        `ObjC.import('AppKit'); const p = $.NSPasteboard.pasteboardWithName(${JSON.stringify(board)}); p.clearContents; ${code}; ''`,
      ]);
    const copyData = (file: string, type: string) =>
      copy(
        `p.setDataForType($.NSData.dataWithContentsOfFile(${JSON.stringify(file)}), ${JSON.stringify(type)})`,
      );
    const copyFile = (file: string) =>
      copy(`p.writeObjects($([$.NSURL.fileURLWithPath(${JSON.stringify(file)})]))`);
    const paste = async () => expect(await driven.tell('paste')).toBe('ok');
    const pasted = (id: string, count: number) =>
      state((now) => {
        expect(now.errors).toEqual({});
        expect(now.adding).toBe(0);
        expect(now.drafts[id]?.pictures ?? []).toHaveLength(count);
        expect(Object.keys(now.picturePlaces)).toHaveLength(count);
      });
    const press = async ([x = 0, y = 0, width = 0, height = 0]: number[] = []) => {
      expect(width).toBeGreaterThan(0);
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
    const focus = (text: string) =>
      until(async () => expect(await driven.tell('focus', { text })).toBe('true'));

    beforeAll(async () => {
      if (world.skipped) return;
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('arrange', { text: 'stack' });
      await driven.tell('click');
      await ask('pasted', [card('a', { title: 'Which page shows the error?' })]);
      await show('pasted');
      board = await driven.tell('pasteboard');
      const order = { width: 1200, height: 800, bright: true, floor: 80, scale: 1, live: false };
      png = join(world.dir(), 'Screenshot 1.png');
      tiff = join(world.dir(), 'copied.tiff');
      writeFileSync(png, Buffer.from(await driven.tell('picture', { picture: order }), 'base64'));
      execFileSync('sips', ['-s', 'format', 'tiff', png, '--out', tiff], { stdio: 'ignore' });
    }, 60_000);
    afterAll(() => driven?.quit());
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('is taken as macOS, other apps and Finder copy it', async () => {
      await focus('Your answer…');
      copyData(png, 'public.png');
      await paste();
      await pasted('a', 1);
      copyData(tiff, 'public.tiff');
      await paste();
      await pasted('a', 2);
      copyFile(png);
      await paste();
      await pasted('a', 3);
      const { drafts } = await driven.state();
      expect(drafts.a?.pictures?.map((file) => file.name)).toEqual([
        'image.png',
        'image.png',
        'Screenshot 1.png',
      ]);
    });

    it('stays text when it is a picture of the text', async () => {
      copy(
        `p.setStringForType($('Mon 12'), $.NSPasteboardTypeString); p.setDataForType($.NSData.dataWithContentsOfFile(${JSON.stringify(png)}), 'public.png')`,
      );
      await paste();
      await state((now) => expect(now.drafts.a?.text).toBe('Mon 12'));
      expect((await driven.state()).drafts.a?.pictures).toHaveLength(3);
      await driven.tell('write', {
        card: 'a',
        text: 'It is the checkout page, after I press Pay.',
      });
      await save('card');
    });

    it('is shown large at a click, and the cursor stays out of the way', async () => {
      const { picturePlaces } = await driven.state();
      const [first = []] = Object.values(picturePlaces);
      expect(first.slice(2)).toEqual([96, 64]);
      await press(first);
      await state((now) => {
        expect(now.enlargedPixels).toBe(1200);
        expect(now.enlarged?.[2]).toBeGreaterThan(600);
      });
      await pause(400);
      const [, , width = 0, height = 1] = (await driven.state()).enlarged ?? [];
      expect(width / height).toBeCloseTo(1.5, 2);
      await key('escape');
      await state((now) => expect(now).toMatchObject({ isOpen: true, isWriting: false }));
      await state((now) => expect(now.enlarged).toBeUndefined());
    });

    it('is taken out with its ×, and goes with the answer', async () => {
      const [x = 0, y = 0, width = 0] =
        Object.values((await driven.state()).picturePlaces)[0] ?? [];
      await driven.tell('mouse', {
        mouse: { x: x + width - 2, y: y + 2, inWindow: true, click: 1 },
      });
      await pasted('a', 2);
      expect((await driven.state()).enlarged).toBeUndefined();
      await driven.tell('send', { card: 'a' });
      await state((now) => {
        expect(now.working).toContain('a');
        expect(now.drafts.a).toBeUndefined();
      });
      await driven.tell('arrange', { text: 'working' });
      await state((now) => expect(now.cards.a).toBeDefined());
      await driven.tell('fold', { card: 'a' });
      await state((now) => expect(Object.keys(now.picturePlaces)).toHaveLength(2));
      await until(async () => expect((await driven.state()).pictures).toBe(2));
      await save('sent');
      await driven.tell('arrange', { text: 'stack' });
    });

    it('says why it was not taken', async () => {
      await ask('pasted no', [card('n')]);
      await show('pasted no');
      const bad = join(world.dir(), 'broken.png');
      writeFileSync(bad, 'not a picture');
      await focus('Your answer…');
      copyFile(bad);
      await paste();
      await state((now) =>
        expect(now.errors.n).toBe(
          'That picture can’t be read. Try a screenshot, or a PNG or JPEG.',
        ),
      );
      await save('note');
    });

    it('is a message on its own', async () => {
      const pushed: { content: string; meta: Record<string, string> }[] = [];
      const { client } = await ask('pasted message', [card('m')], async (content, meta) => {
        pushed.push({ content, meta });
      });
      await show('pasted message');
      await key('/');
      await focus('Message Claude…');
      copyData(png, 'public.png');
      await paste();
      await state((now) => expect(now).toMatchObject({ adding: 0 }));
      await state((now) => expect(Object.keys(now.picturePlaces)).toHaveLength(1));
      await save('bar');
      await key('command return');
      await until(() => expect(pushed).toHaveLength(1));
      console.log('Claude hears:', pushed[0]?.content);
      expect(pushed[0]?.content).toMatch(/view_images/);
      await state((now) => {
        expect(now).toMatchObject({ messagePictures: [], showsMessages: true, said: ['You: '] });
        expect(Object.keys(now.picturePlaces)).toHaveLength(1);
      });
      const { item_id, ack } = pushed[0]?.meta ?? {};
      const text = 'I can see it: the red box comes from the address check.';
      await call(client, join(world.dir(), 'pasted message'), 'reply', {
        item_id,
        text,
        channel_ack: ack,
      });
      await state((now) => expect(now.said).toHaveLength(2));
      await save('message');
      await key('escape');
    });
  });
}
