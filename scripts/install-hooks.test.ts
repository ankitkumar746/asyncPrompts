import { describe, expect, it } from 'vitest';
import { applyHooks } from './install-hooks.js';

const HOOK = '/abs/dist/server/hook.js';

describe('install-hooks', () => {
  const existing = {
    model: 'opus',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'log' }] }],
    },
  };

  it('adds busy/idle hooks and keeps everything else', () => {
    const next = applyHooks(existing, false, HOOK, undefined);
    expect(next.model).toBe('opus');
    expect(next.hooks?.PreToolUse).toEqual(existing.hooks.PreToolUse);
    expect(next.hooks?.Stop?.[0]).toEqual(existing.hooks.Stop[0]);
    expect(next.hooks?.Stop?.[1]?.hooks[0]).toEqual({
      type: 'command',
      command: `node "${HOOK}" idle "$PPID"`,
      async: true,
      timeout: 5,
    });
    expect(next.hooks?.UserPromptSubmit?.[0]?.hooks[0]).toMatchObject({
      command: `node "${HOOK}" busy "$PPID"`,
    });
    // Not on compaction: that can happen mid-turn.
    expect(next.hooks?.SessionStart?.[0]?.matcher).toBe('clear|resume');
  });

  it("bakes the installer's ASYNC_PROMPTS_HOME into the command, quoted for sh", () => {
    const home = "/Users/ann/it's here";
    const next = applyHooks(existing, false, HOOK, home);
    expect(next.hooks?.Stop?.[1]?.hooks[0]?.command).toBe(
      `ASYNC_PROMPTS_HOME='/Users/ann/it'\\''s here' node "${HOOK}" idle "$PPID"`,
    );
    // Still ours: re-installing (with or without a home) replaces it, --remove clears it.
    expect(applyHooks(next, false, HOOK, home)).toEqual(next);
    expect(applyHooks(next, false, HOOK, undefined)).toEqual(
      applyHooks(existing, false, HOOK, undefined),
    );
    expect(applyHooks(next, true, HOOK, home)).toEqual(existing);
  });

  it('is idempotent and removable', () => {
    const twice = applyHooks(applyHooks(existing, false, HOOK), false, HOOK);
    expect(twice).toEqual(applyHooks(existing, false, HOOK));
    const removed = applyHooks(twice, true, HOOK);
    expect(removed).toEqual(existing);
  });

  it('replaces the mcp_tool form with the command form; --remove clears both', () => {
    const legacy = {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: 'mcp_tool',
                server: 'asyncPrompts',
                tool: 'hook_activity',
                input: { state: 'idle' },
                timeout: 5,
              },
            ],
          },
        ],
      },
    };
    const next = applyHooks(legacy, false, HOOK);
    expect(JSON.stringify(next)).not.toContain('mcp_tool');
    expect(next.hooks?.Stop).toHaveLength(1);
    expect(next.hooks?.Stop?.[0]?.hooks[0]?.type).toBe('command');
    // A command-form install at another path is also replaced, not duplicated.
    const moved = applyHooks(next, false, '/other/dist/server/hook.js');
    expect(moved.hooks?.Stop).toHaveLength(1);
    expect(applyHooks(legacy, true, HOOK)).toEqual({});
    expect(applyHooks(next, true, HOOK)).toEqual({});
  });
});
