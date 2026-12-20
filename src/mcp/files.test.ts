import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from '../test/fixtures.js';
import { tempDir } from '../test/temp.js';
import { createFileReader } from './files.js';

describe('attachment file reader', () => {
  const base = tempDir('ap-files-');
  const project = join(base, 'project');
  const outside = join(base, 'outside');
  mkdirSync(project);
  mkdirSync(outside);
  writeFileSync(join(project, 'shot.png'), PNG);
  writeFileSync(join(outside, 'secret.png'), PNG);
  symlinkSync(join(outside, 'secret.png'), join(project, 'link.png'));
  // No temp roots here: the fixtures themselves live in the temp folder.
  const read = createFileReader(async () => [project], { base: project, temp: [] });

  it('reads files inside an allowed root, relative or absolute', async () => {
    expect((await read('shot.png')).name).toBe('shot.png');
    expect((await read(join(project, 'shot.png'))).bytes).toEqual(PNG);
  });

  it('refuses paths outside the roots, including through ../ and symlinks', async () => {
    await expect(read(join(outside, 'secret.png'))).rejects.toThrow(/not found in the project/);
    await expect(read('../outside/secret.png')).rejects.toThrow(/not found in the project/);
    await expect(read('link.png')).rejects.toThrow(/not found in the project/);
  });

  it('says the same for missing and not-allowed (no existence oracle)', async () => {
    const missing = await read('nope.png').catch((e: Error) => e.message);
    const outsideMissing = await read(join(outside, 'nope.png')).catch((e: Error) => e.message);
    expect(missing).toMatch(/not found in the project/);
    expect(outsideMissing).toMatch(/not found in the project/);
    await expect(read('.')).rejects.toThrow(/not a file/);
  });

  it('allows the temp folder by default', async () => {
    const withTemp = createFileReader(async () => [project], { base: project });
    expect((await withTemp(join(outside, 'secret.png'))).name).toBe('secret.png');
  });

  it('accepts names that merely start with dots', async () => {
    writeFileSync(join(project, '..dots.png'), PNG);
    expect((await read('..dots.png')).name).toBe('..dots.png');
  });

  it('never treats / or the home directory as a project root', async () => {
    const broad = createFileReader(async () => ['/', homedir()], { base: '/', temp: [] });
    await expect(broad('/etc/hosts')).rejects.toThrow(/not found in the project/);
  });
});
