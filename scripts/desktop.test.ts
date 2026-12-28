import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, type TestContext, vi } from 'vitest';
import {
  APP,
  build,
  checkSetup,
  entitlements,
  infoPlist,
  install,
  installedApp,
  makeWay,
  openAgain,
  options,
  pack,
  remove,
  swap,
} from './desktop.js';

const SOCK = '/Users/me/.asyncPrompts/hub.sock';
const FOLDER = '/Users/me/.asyncPrompts';
/** Never the real app's id, so no test can touch an installed copy. */
const ID = 'io.github.ankitkumar746.asyncprompts.check';
/** For tests that read property lists or ask macOS what runs. */
const needsMac = ({ skip }: TestContext) =>
  skip(process.platform !== 'darwin', 'needs macOS tools (plutil, osascript)');

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ap-desktop-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** What macOS itself reads from a property list. */
function readPlist(xml: string): Record<string, unknown> {
  const file = join(dir, 'read.plist');
  writeFileSync(file, xml);
  execFileSync('plutil', ['-lint', '-s', file]);
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }),
  );
}

/** An app folder with nothing in it but its id. */
function fakeApp(id: string, commit = 'HEAD'): string {
  const app = join(dir, 'Applications', APP);
  mkdirSync(join(app, 'Contents'), { recursive: true });
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    infoPlist({ id, sock: SOCK, build: 1, commit }),
  );
  return app;
}

describe('the permissions', () => {
  it('are exactly the two exceptions and the files you hand it, and no network.client', () => {
    const xml = entitlements(SOCK, FOLDER);
    expect([...xml.matchAll(/<key>(.*?)<\/key>/g)].map((m) => m[1])).toEqual([
      'com.apple.security.app-sandbox',
      'com.apple.security.files.user-selected.read-only',
      'com.apple.security.temporary-exception.sbpl',
    ]);
    expect([...xml.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1])).toEqual([
      `(allow network-outbound (literal "${SOCK}"))`,
      `(allow file-read* (literal "${FOLDER}"))`,
    ]);
    expect(xml).not.toContain('network.client');
  });

  it('a path with a quote, a backslash, a space or & stays one literal', (test) => {
    needsMac(test);
    const folder = '/Users/me/a "b" \\c & <d>';
    expect(readPlist(entitlements(`${folder}/hub.sock`, folder))).toEqual({
      'com.apple.security.app-sandbox': true,
      'com.apple.security.files.user-selected.read-only': true,
      'com.apple.security.temporary-exception.sbpl': [
        '(allow network-outbound (literal "/Users/me/a \\"b\\" \\\\c & <d>/hub.sock"))',
        '(allow file-read* (literal "/Users/me/a \\"b\\" \\\\c & <d>"))',
      ],
    });
  });

  it('the app knows its id, its build and the socket, and stays out of the Dock', (test) => {
    needsMac(test);
    const sock = '/Users/me/R&D/hub.sock';
    expect(readPlist(infoPlist({ id: ID, sock, build: 42, commit: 'abc' }))).toMatchObject({
      CFBundleIdentifier: ID,
      CFBundleVersion: '42',
      CFBundleIconFile: 'AppIcon',
      AsyncPromptsSocket: sock,
      LSUIElement: true,
      LSMinimumSystemVersion: '26.0',
    });
  });
});

describe('checkSetup', () => {
  const ready = {
    platform: 'darwin',
    macos: '26.0',
    swift: 'Apple Swift version 6.2 (swiftlang-6.2)',
    sock: SOCK,
  };

  it('finds nothing wrong on a Mac that is ready', () => {
    expect(checkSetup(ready)).toEqual([]);
    expect(checkSetup({ ...ready, macos: '27.3.1' })).toEqual([]);
  });

  it('says only that it needs a Mac on another system', () => {
    expect(checkSetup({ platform: 'linux', macos: '', swift: undefined, sock: SOCK })).toEqual([
      'The desktop app needs a Mac.',
    ]);
  });

  it('names the macOS it needs and the one it found', () => {
    expect(checkSetup({ ...ready, macos: '15.6' })).toEqual([
      'The desktop app needs macOS 26 or later; this Mac has 15.6.',
    ]);
  });

  it("says how to get Apple's command line tools, or newer ones", () => {
    expect(checkSetup({ ...ready, swift: undefined })[0]).toContain('xcode-select --install');
    const old = checkSetup({ ...ready, swift: 'Apple Swift version 6.1.2 (swiftlang)' });
    expect(old).toHaveLength(1);
    expect(old[0]).toContain('6.1.2');
    const odd = checkSetup({ ...ready, swift: 'Swift, some day' });
    expect(odd[0]).toContain('Swift, some day');
  });

  it('refuses a socket path over 103 bytes, counting bytes and not letters', () => {
    const path = (length: number) => `/${'a'.repeat(length - 1)}`;
    expect(checkSetup({ ...ready, sock: path(103) })).toEqual([]);
    expect(checkSetup({ ...ready, sock: path(104) })[0]).toContain('104 bytes');
    expect(checkSetup({ ...ready, sock: `/${'é'.repeat(52)}` })[0]).toContain('105 bytes');
  });

  it('lists every problem at once', () => {
    expect(checkSetup({ ...ready, macos: '15.6', swift: undefined })).toHaveLength(2);
  });
});

describe('building, installing and removing', () => {
  beforeEach(needsMac);
  const opts = () => ({ id: ID, folder: join(dir, 'Applications'), containers: join(dir, 'C') });

  it('a data folder with too long a path stops everything before anything is made', async () => {
    const home = join(dir, 'x'.repeat(100));
    await expect(build({ home, out: join(dir, 'out'), id: ID })).rejects.toThrow(/bytes/);
    await expect(install({ ...opts(), home }, () => {})).rejects.toThrow(/bytes/);
    expect(readdirSync(dir)).toEqual([]);
  }, 30_000); // The first call of Swift takes 3 to 5 seconds on a fresh Mac.

  it("another program's app with the same name is neither replaced nor deleted", async () => {
    const app = fakeApp('com.example.other');
    await expect(install({ ...opts(), home: join(dir, 'home') }, () => {})).rejects.toThrow(
      /com\.example\.other/,
    );
    await expect(remove(opts(), () => {})).rejects.toThrow(/com\.example\.other/);
    expect(existsSync(join(app, 'Contents', 'Info.plist'))).toBe(true);
  });

  it('removing says what it deletes first, and leaves everything else', async () => {
    const app = fakeApp(ID);
    const storage = join(dir, 'C', ID);
    const other = join(dir, 'C', 'com.example.other');
    mkdirSync(storage, { recursive: true });
    mkdirSync(other);
    const said: string[] = [];
    await remove(opts(), (line) => {
      if (line.includes(app)) expect(existsSync(app)).toBe(true);
      if (line.includes(storage)) expect(existsSync(storage)).toBe(true);
      said.push(line);
    });
    expect(said.join('\n')).toContain(app);
    expect(said.join('\n')).toContain(storage);
    expect(existsSync(app)).toBe(false);
    expect(existsSync(storage)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it('takes the app off the login items before it deletes it', async () => {
    const app = fakeApp(ID);
    const bin = join(app, 'Contents', 'MacOS');
    const asked = join(dir, 'asked');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'asyncPrompts'), `#!/bin/sh\necho "$@" > '${asked}'\n`, {
      mode: 0o755,
    });
    const said: string[] = [];
    await remove(opts(), (line) => said.push(line));
    expect(readFileSync(asked, 'utf8')).toBe('--forget-login\n');
    expect(said.join('\n')).not.toContain('Login Items');
    expect(existsSync(app)).toBe(false);
  });

  it('never starts a copy from before the switch, which would open as usual', async () => {
    const app = fakeApp(ID);
    const info = join(app, 'Contents', 'Info.plist');
    execFileSync('plutil', ['-remove', 'AsyncPromptsCommit', info]);
    const bin = join(app, 'Contents', 'MacOS');
    const asked = join(dir, 'asked');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'asyncPrompts'), `#!/bin/sh\ntouch '${asked}'\n`, { mode: 0o755 });
    await remove(opts(), () => {});
    expect(existsSync(asked)).toBe(false);
    expect(existsSync(app)).toBe(false);
  });

  it('tells whether the installed app has the last change to it', async () => {
    const folder = join(dir, 'Applications');
    expect(await installedApp(folder)).toBe('none');
    const app = fakeApp(ID);
    expect(await installedApp(folder)).toBe('current');
    fakeApp(ID, 'f'.repeat(40)); // Not a commit of this copy.
    expect(await installedApp(folder)).toBeUndefined();
    const info = join(app, 'Contents', 'Info.plist');
    execFileSync('plutil', ['-remove', 'AsyncPromptsCommit', info]);
    expect(await installedApp(folder)).toBe('old');
  });

  it('says where to look when that fails, and deletes the app all the same', async () => {
    const app = fakeApp(ID); // It has no program to ask.
    const said: string[] = [];
    await remove(opts(), (line) => said.push(line));
    expect(said.join('\n')).toContain('System Settings > General > Login Items');
    expect(existsSync(app)).toBe(false);
  });

  it('says what is left when macOS protects the storage', async () => {
    const app = fakeApp(ID);
    const storage = join(dir, 'C', ID);
    mkdirSync(storage, { recursive: true });
    chmodSync(join(dir, 'C'), 0o500);
    const error = await remove(opts(), () => {}).catch((e: Error) => e);
    chmodSync(join(dir, 'C'), 0o700);
    expect(String(error)).toMatch(/Trash in Finder.*EACCES/s);
    expect(existsSync(app)).toBe(false);
  });

  it('removing leaves a dead link alone, as it was not listed', async () => {
    const storage = join(dir, 'C', ID);
    const link = join(dir, 'Applications', APP);
    mkdirSync(storage, { recursive: true });
    mkdirSync(join(dir, 'Applications'));
    symlinkSync(join(dir, 'gone'), link);
    await remove(opts(), () => {});
    expect(existsSync(storage)).toBe(false);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it('removing stops while another copy that uses the same storage is open', async () => {
    const app = fakeApp(ID);
    const storage = join(dir, 'C', ID);
    mkdirSync(storage, { recursive: true });
    const other = join(dir, 'Other', APP);
    const running = async () => [{ pid: 1, path: other }];
    await expect(remove(opts(), () => {}, running)).rejects.toThrow(other);
    expect(existsSync(app)).toBe(true);
    expect(existsSync(storage)).toBe(true);
  });

  it("a dead link in the app's place is refused before the build", async () => {
    const link = join(dir, 'Applications', APP);
    mkdirSync(join(dir, 'Applications'));
    symlinkSync(join(dir, 'gone'), link);
    // Too long a path, so that not even a failing test gets as far as building.
    const made = install({ ...opts(), home: join(dir, 'x'.repeat(100)) }, () => {});
    await expect(made).rejects.toThrow(`${link} is a link to something that is gone`);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it('removing what is not there says so', async () => {
    const said: string[] = [];
    await remove(opts(), (line) => said.push(line));
    expect(said).toEqual(['The desktop app is not installed.']);
  });

  it('an app with no readable id is left alone, with what to do about it', async () => {
    const app = fakeApp(ID);
    rmSync(join(app, 'Contents', 'Info.plist'));
    await expect(remove(opts(), () => {})).rejects.toThrow(/no readable id.*Trash/s);
    expect(existsSync(app)).toBe(true);
  });

  it('says what it replaces before it does, and nothing on a first install', async () => {
    const said: string[] = [];
    const app = join(dir, 'Applications', APP);
    await makeWay(app, ID, (line) => said.push(line));
    expect(said).toEqual([]);
    fakeApp(ID);
    await makeWay(app, ID, (line) => said.push(line));
    expect(said.join()).toContain(app);
  });

  it('a failed swap puts the old app back', () => {
    const app = fakeApp(ID);
    expect(() => swap(join(dir, 'missing.app'), app, join(dir, 'old.app'))).toThrow(/ENOENT/);
    expect(existsSync(join(app, 'Contents', 'Info.plist'))).toBe(true);
  });

  it("a failing swift shows its own words, not that Apple's tools are missing", async () => {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'xcode-select'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(bin, 'swift'), '#!/bin/sh\necho "license not agreed" >&2; exit 69\n', {
      mode: 0o755,
    });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const made = build({ home: join(dir, 'home'), out: join(dir, 'out'), id: ID });
    await expect(made).rejects.toThrow(/license not agreed/);
  });
});

describe('the packed app', () => {
  beforeEach(needsMac);
  /** Any program will do: it is packed and signed, never opened. */
  const packed = () => pack({ binary: '/usr/bin/true', home: dir, out: join(dir, 'out'), id: ID });

  it('has its icon', async () => {
    const icon = readFileSync(join(await packed(), 'Contents', 'Resources', 'AppIcon.icns'));
    expect(icon.subarray(0, 4).toString()).toBe('icns');
  });

  it('is signed with exactly the permissions written here', async () => {
    const args = ['-d', '--entitlements', '-', '--xml', await packed()];
    const signed = execFileSync('codesign', args, { encoding: 'utf8', stdio: 'pipe' });
    expect(readPlist(signed)).toEqual(readPlist(entitlements(join(dir, 'hub.sock'), dir)));
  });

  it('leaves your other files in the folder alone, and nothing of its own', async () => {
    const yours = join(dir, 'out', 'app.entitlements');
    mkdirSync(join(dir, 'out'));
    writeFileSync(yours, 'yours');
    await packed();
    await packed();
    expect(existsSync(yours) && readFileSync(yours, 'utf8')).toBe('yours');
    expect(readdirSync(join(dir, 'out')).sort()).toEqual(['app.entitlements', APP]);
  });

  it('does not replace an app that changed hands during the build', async () => {
    const app = join(dir, 'Applications', APP);
    const target = { binary: '/usr/bin/true', home: dir, out: join(dir, 'Applications'), id: ID };
    const taken = pack(target, async () => {
      fakeApp('com.example.other');
      return async () => {};
    });
    await expect(taken).rejects.toThrow(/com\.example\.other/);
    expect(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')).toContain(
      'com.example.other',
    );
    expect(readdirSync(join(dir, 'Applications'))).toEqual([APP]);
  });
});

describe('an update that fails half way', () => {
  beforeEach(needsMac);
  const folder = () => join(dir, 'Applications');
  const update = (
    beforeSwap: () => void,
    undo: () => Promise<void>,
    say?: (line: string) => void,
  ) =>
    pack(
      { binary: '/usr/bin/true', home: dir, out: folder(), id: ID },
      async () => {
        beforeSwap();
        return undo;
      },
      say,
    );

  it('undoes what was done for the swap, and says why the swap failed', async () => {
    fakeApp(ID);
    let undone = 0;
    const made = update(
      () => chmodSync(folder(), 0o500),
      async () => void undone++,
    );
    const error = await made.catch((e: Error) => e);
    chmodSync(folder(), 0o700);
    expect(String(error)).toMatch(/EACCES.*rename/);
    expect(undone).toBe(1);
  });

  it('goes on with the new copy when the old one can not be deleted, and says where it is', async () => {
    const contents = join(fakeApp(ID), 'Contents');
    let undone = 0;
    const said: string[] = [];
    const made = update(
      () => chmodSync(contents, 0o500),
      async () => void undone++,
      (line) => void said.push(line),
    );
    const result = await made.catch((e: Error) => e);
    execFileSync('chmod', ['-R', 'u+w', folder()]);
    expect(result).toBe(join(folder(), 'asyncPrompts.app'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/old copy could not be deleted.*\.asyncPrompts-/s);
    expect(undone).toBe(0);
    expect(existsSync(join(contents, 'MacOS', 'asyncPrompts'))).toBe(true);
  });

  it('says whether the old copy could be opened again, and never fails itself', async () => {
    const app = fakeApp(ID);
    const said: string[] = [];
    const say = (line: string) => void said.push(line);
    await openAgain(app, say, async () => '');
    await openAgain(app, say, () => Promise.reject(new Error('no such luck')));
    await openAgain(join(dir, 'gone.app'), say, async () => '');
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('the old one is open again');
    expect(said[1]).toContain('no such luck');
    expect(said[1]).not.toContain('is open again');
  });
});

describe('options', () => {
  it('--out needs a folder', () => {
    expect(options([]).out).toBeUndefined();
    expect(options(['--out', dir]).out).toBe(dir);
    expect(() => options(['--out', ''])).toThrow(/folder/);
  });

  it('--out refuses the install folder, however it is written', () => {
    const folder = join(dir, 'Applications');
    mkdirSync(folder);
    symlinkSync(folder, join(dir, 'link'));
    for (const out of [folder, `${folder}/`, join(dir, 'link')])
      expect(() => options(['--out', out], folder)).toThrow(/npm run desktop/);
  });
});
