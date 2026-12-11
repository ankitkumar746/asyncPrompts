import { describe, expect, it } from 'vitest';
import { applyStatusLine } from './install-statusline.js';

const JS = '/abs/dist/server/statusline.js';
const OURS = `node "${JS}" "$PPID"`;

describe('install-statusline', () => {
  it('installs ours and keeps the human status line as the one it prints', () => {
    const settings = {
      model: 'opus',
      statusLine: { type: 'command', command: '~/bin/my-line.sh', padding: 1 },
    };
    const { settings: next, saved } = applyStatusLine(settings, undefined, false, JS, undefined);
    expect(next).toEqual({
      model: 'opus',
      statusLine: { type: 'command', command: OURS, padding: 1 },
    });
    expect(saved).toEqual({ next: '~/bin/my-line.sh', previous: settings.statusLine });
  });

  it('installs with no status line before: nothing to pass through', () => {
    const { settings: next, saved } = applyStatusLine({}, undefined, false, JS, undefined);
    expect(next.statusLine).toEqual({ type: 'command', command: OURS });
    expect(saved).toEqual({});
  });

  it('is idempotent: installing again keeps the saved one, not ours', () => {
    const first = applyStatusLine(
      { statusLine: { type: 'command', command: 'mine' } },
      undefined,
      false,
      JS,
      undefined,
    );
    const again = applyStatusLine(first.settings, first.saved, false, JS, undefined);
    expect(again).toEqual(first);
  });

  it('bakes ASYNC_PROMPTS_HOME into the command when set', () => {
    const { settings } = applyStatusLine({}, undefined, false, JS, "/h/it's");
    expect(settings.statusLine?.command).toBe(`ASYNC_PROMPTS_HOME='/h/it'\\''s' ${OURS}`);
  });

  it('remove puts the human status line back, or none', () => {
    const before = { statusLine: { type: 'command', command: 'mine', padding: 2 } };
    const installed = applyStatusLine(before, undefined, false, JS, undefined);
    expect(applyStatusLine(installed.settings, installed.saved, true, JS, undefined)).toEqual({
      settings: before,
      saved: undefined,
    });
    const bare = applyStatusLine({}, undefined, false, JS, undefined);
    expect(applyStatusLine(bare.settings, bare.saved, true, JS, undefined)).toEqual({
      settings: {},
      saved: undefined,
    });
  });

  it('remove leaves a status line that is not ours alone', () => {
    const settings = { statusLine: { type: 'command', command: 'mine' } };
    expect(applyStatusLine(settings, undefined, true, JS, undefined)).toEqual({
      settings,
      saved: undefined,
    });
  });
});
