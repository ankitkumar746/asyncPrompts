import { describe, expect, it } from 'vitest';
import { diagnose, type Facts, render } from './doctor.js';
import { applyHooks } from './install-hooks.js';
import { applyStatusLine } from './install-statusline.js';

const ROOT = '/abs';
const HOOK = `${ROOT}/dist/server/hook.js`;
const LINE = `${ROOT}/dist/server/statusline.js`;
const SERVER = `${ROOT}/dist/server/index.js`;

const installed = applyStatusLine(
  applyHooks({}, false, HOOK, undefined),
  undefined,
  false,
  LINE,
  undefined,
).settings;

const healthy: Facts = {
  root: ROOT,
  home: undefined,
  node: '22.1.0',
  claude: '2.1.352 (Claude Code)',
  exists: () => true,
  settings: installed,
  servers: { asyncPrompts: { command: 'node', args: [SERVER] } },
  hubRunning: true,
  desktop: { installed: 40, last: 38 },
};
const check = (facts: Partial<Facts>, name: RegExp) => {
  const found = diagnose({ ...healthy, ...facts }).find((c) => name.test(c.name));
  if (!found) throw new Error(`no check ${name}`);
  return found;
};

describe('doctor', () => {
  it('passes everything on a healthy setup', () => {
    expect(diagnose(healthy).map((c) => c.state)).toEqual(Array(8).fill('ok'));
  });

  it('fails an old or missing Node and Claude Code, comparing versions as numbers', () => {
    expect(check({ node: '20.9.0' }, /Node/).state).toBe('fail');
    expect(check({ node: '20.11.0' }, /Node/).state).toBe('ok');
    expect(check({ claude: '2.1.79 (Claude Code)' }, /Claude Code/).state).toBe('fail');
    expect(check({ claude: undefined }, /Claude Code/).state).toBe('fail');
    expect(check({ claude: 'something else' }, /Claude Code/).state).toBe('fail');
  });

  it('warns when the version is too old for some accounts', () => {
    expect(check({ claude: '2.1.80' }, /Claude Code/).detail).toMatch(/2\.1\.105\+ on Team/);
    expect(check({ claude: '2.1.110' }, /Claude Code/)).toMatchObject({ state: 'warn' });
    expect(check({ claude: '2.1.110' }, /Claude Code/).detail).toMatch(/API key needs 2\.1\.128/);
    expect(check({ claude: '2.1.128' }, /Claude Code/).state).toBe('ok');
  });

  it('says when the desktop app is older than its last change, and that it is optional', () => {
    const fix = 'npm run desktop';
    expect(check({ desktop: { installed: 37, last: 38 } }, /Desktop/)).toMatchObject({
      state: 'warn',
      fix,
    });
    expect(check({ desktop: { last: 38 } }, /Desktop/)).toMatchObject({ state: 'info', fix });
    // Not a Mac.
    const names = diagnose({ ...healthy, desktop: undefined }).map((c) => c.name);
    expect(names).not.toContain('Desktop app');
  });

  it('says how to register, and spots a registration whose file is gone or elsewhere', () => {
    const none = check({ servers: {} }, /Registered/);
    expect(none.state).toBe('fail');
    expect(none.fix).toContain(`claude mcp add --scope user asyncPrompts -- node "${SERVER}"`);
    const other = { asyncPrompts: { command: 'node', args: ['/old/dist/server/index.js'] } };
    expect(check({ servers: other }, /Registered/).state).toBe('warn');
    expect(
      check({ servers: other, exists: (p) => !p.startsWith('/old') }, /Registered/).state,
    ).toBe('fail');
  });

  it('tells missing hooks from ones for another copy or only some events', () => {
    expect(check({ settings: {} }, /Busy hooks/)).toMatchObject({
      state: 'warn',
      fix: 'npm run hooks:install',
    });
    const elsewhere = applyHooks({}, false, '/old/dist/server/hook.js', undefined);
    expect(check({ settings: elsewhere }, /Busy hooks/).detail).toMatch(/out of date/);
    const { Stop: _gone, ...some } = installed.hooks as Record<string, unknown[]>;
    const partial = { hooks: some } as Facts['settings'];
    expect(check({ settings: partial }, /Busy hooks/).detail).toMatch(/out of date/);
  });

  it("accepts the hooks beside the human's own, in any order", () => {
    const mine = { hooks: [{ type: 'command', command: 'say done' }] };
    const hooks = installed.hooks as Record<string, (typeof mine)[]>;
    const settings = { hooks: { ...hooks, Stop: [...(hooks.Stop ?? []), mine] } };
    expect(check({ settings }, /Busy hooks/).state).toBe('ok');
  });

  it('treats the status line and a stopped hub as optional', () => {
    expect(check({ settings: {} }, /Status line/).state).toBe('info');
    const elsewhere = applyStatusLine({}, undefined, false, '/old/dist/server/statusline.js');
    expect(check({ settings: elsewhere.settings }, /Status line/).state).toBe('warn');
    expect(check({ hubRunning: false }, /Hub/).state).toBe('info');
  });

  it('reports settings it cannot read instead of calling the hooks missing', () => {
    const c = check({ settings: new Error('Unexpected token') }, /Busy hooks/);
    expect(c.state).toBe('fail');
    expect(c.detail).toContain('Unexpected token');
  });

  it('prints one line per check, with the fix under it', () => {
    const text = render(diagnose({ ...healthy, settings: {} }));
    expect(text).toContain('✓ Node');
    expect(text).toMatch(/! Busy hooks.*\n +→ npm run hooks:install/);
    expect(text).toMatch(/badge/);
  });
});
