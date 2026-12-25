/** Part of `npm run desktop:check`: light and dark cards, and the button that turns them. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from './desktop-check-stack.js';
import { type AppState, DrivenApp } from './desktop-driver.js';

const until = <T>(check: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 30 });
const BUTTON = 'Light or Dark';
const CARD = {
  id: 'pay',
  kind: 'single_choice',
  title: 'Which payment provider should checkout use?',
  background: 'Checkout is ready except for payments. The `PaymentClient` hides which one it is.',
  recommendation: 'Stripe: the test mode is better, and we can switch later.',
  options: [
    { id: 'stripe', label: 'Stripe', description: '1.5% + 25 cents, best test tools' },
    { id: 'adyen', label: 'Adyen', description: 'Cheaper above 10,000 payments a month' },
  ],
  priority: 'P1',
  priority_reason: 'Blocks checkout.',
};
const CODE = {
  id: 'drop',
  kind: 'suggestion',
  title: 'Delete the old sessions table',
  background:
    "Nothing has read it since March.\n\n```sql\n-- keeps a copy for 30 days\nALTER TABLE sessions RENAME TO sessions_old;\nSELECT count(*) FROM sessions_old WHERE seen > '2026-03-01';\n```\n\n| Table | Rows |\n|---|---|\n| sessions | 0 |",
  priority: 'P2',
  priority_reason: 'Before the release.',
};

export function darkChecks({ ask, card, ...world }: World): void {
  describe('light and dark cards', { timeout: 60_000 }, () => {
    let driven: DrivenApp;
    const state = (check: (now: AppState) => unknown) =>
      until(async () => check(await driven.state()));

    /** How bright a point of a picture is, 0 to 255. */
    const read = (png: string, name: string) => {
      const folder = process.env.DARK_PICTURES ?? world.dir();
      mkdirSync(folder, { recursive: true });
      const [file, bmp] = [join(folder, `${name}.png`), join(world.dir(), `${name}.bmp`)];
      writeFileSync(file, Buffer.from(png, 'base64'));
      execFileSync('sips', ['-s', 'format', 'bmp', file, '--out', bmp], { stdio: 'pipe' });
      const bytes = readFileSync(bmp);
      const [start, width, height] = [10, 18, 22].map((at) => bytes.readInt32LE(at)) as [
        number,
        number,
        number,
      ];
      const size = bytes.readUInt16LE(28) / 8;
      const line = Math.ceil((width * size) / 4) * 4;
      return (x: number, y: number) => {
        const row = height > 0 ? height - 1 - Math.round(y) : Math.round(y);
        const at = start + row * line + Math.round(x) * size;
        return Math.max(...bytes.subarray(at, at + 3));
      };
    };
    const picture = async (name: string, live = false) => {
      const order = { width: 1440, height: 900, bright: false, floor: 80, scale: 1, live };
      return read(await driven.tell('picture', { picture: order }), name);
    };
    const press = async () => {
      const [x = 0, y = 0, width = 0, height = 0] = (await driven.state()).spots[BUTTON] ?? [];
      expect(width).toBeGreaterThan(0);
      const mouse = { x: x + width / 2, y: y + height / 2, inWindow: true, click: 1 as const };
      await driven.tell('mouse', { mouse });
    };
    const show = (name: string, arrangement: 'stack' | 'all') =>
      until(async () => {
        await driven.tell('show', { text: name });
        await driven.tell('arrange', { text: arrangement });
        const now = await driven.state();
        expect(now).toMatchObject({ project: name, arrangement, isMoving: false });
        expect(now.onScreen).not.toEqual([]);
      });

    beforeAll(async () => {
      if (world.skipped) return;
      await ask('shades', [CARD, CODE, card('c')]);
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('open all');
      await driven.tell('menu', { text: 'Light' });
      await driven.tell('click');
    }, 60_000);
    afterAll(async () => {
      if (!driven) return;
      await driven.tell('menu', { text: 'Light' });
      await driven.quit();
    });
    beforeEach(({ skip }) => skip(Boolean(world.skipped), world.skipped || undefined));

    it('turns the open cards with one press, and leaves what you were writing', async () => {
      await show('shades', 'all');
      await state((now) => expect(now.open).toContain('drop'));
      await until(async () =>
        expect(await driven.tell('focus', { text: 'Add a note…' })).toBe('true'),
      );
      await driven.tell('key', { text: 'x' });
      const light = await picture('list-light', true);
      const before = await driven.state();
      expect(before).toMatchObject({ shade: 'light', isDark: false, hasCursor: true });
      expect(light(20, 400)).toBeGreaterThan(230);

      await press();
      await state((now) => expect(now).toMatchObject({ shade: 'dark', isDark: true }));
      await until(async () => expect((await picture('list-dark', true))(20, 400)).toBeLessThan(80));
      const after = await driven.state();
      expect(after).toMatchObject({
        window: before.window,
        hasCursor: true,
        drafts: before.drafts,
      });
      expect([after.scrolled, after.open, after.fields]).toEqual([
        before.scrolled,
        before.open,
        before.fields,
      ]);

      await press();
      await state((now) => expect(now).toMatchObject({ shade: 'light', isDark: false }));
      await until(async () =>
        expect((await picture('list-light', true))(20, 400)).toBeGreaterThan(230),
      );
    });

    it('turns the stack dark, also while a card moves', async () => {
      await show('shades', 'stack');
      await driven.tell('menu', { text: 'Dark' });
      await state((now) => expect(now).toMatchObject({ shade: 'dark', isDark: true }));
      await picture('stack-dark');
      const [left = 0, top = 0, , height = 0] = (await driven.state()).front;
      const moments = (await driven.tell('moments', { moments: [0.05, 0.3] })).split(',');
      moments.forEach((png, i) => {
        const at = read(png, `turn-dark-${i}`);
        expect(at(left + 14, top + height / 2), `moment ${i}`).toBeLessThan(80);
      });
      await state((now) => expect(now.isMoving).toBe(false));
    });

    it('is as you left it after a restart', async () => {
      await driven.tell('menu', { text: 'Dark' });
      await state((now) => expect(now.isDark).toBe(true));
      await driven.quit();
      driven = new DrivenApp(world.app());
      await until(() => expect(driven.said.at(-1)).toMatch(/^tab \d+:/), 30_000);
      await driven.tell('click');
      await state((now) => expect(now).toMatchObject({ shade: 'dark', isDark: true }));
    });

    it('offers all three in the menu of the tab, and turns the tab too', async () => {
      const tab = async (name: string) => read(await driven.tell('tab picture'), name)(30, 6);
      await driven.tell('menu', { text: 'Dark' });
      await state((now) => expect(now.isDark).toBe(true));
      await until(async () => expect(await tab('tab-dark')).toBeLessThan(80));
      await driven.tell('menu', { text: 'Light' });
      await state((now) => expect(now.isDark).toBe(false));
      await until(async () => expect(await tab('tab-light')).toBeGreaterThan(230));

      const mac = execFileSync('sh', [
        '-c',
        'defaults read -g AppleInterfaceStyle 2>/dev/null || echo Light',
      ]);
      await driven.tell('menu', { text: 'Match the Mac' });
      const isDark = mac.toString().trim() === 'Dark';
      await state((now) => expect(now).toMatchObject({ shade: 'mac', isDark }));
    });
  });
}
