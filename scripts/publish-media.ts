/**
 * Publishes the GIFs `npm run media` recorded into `.media/` to the media
 * repository, and points the README at that commit. GIFs live there, not here,
 * so re-recording them never grows this repository's history.
 *
 * Needs a clone of github.com/ankitkumar746/asyncPrompts-media next to this
 * one (or its path in ASYNC_PROMPTS_MEDIA_REPO). Commit the README change
 * afterwards, in a pull request like any other.
 * Usage: `npm run media:publish`
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const FROM = join(ROOT, '.media');
const REPO = resolve(
  process.env.ASYNC_PROMPTS_MEDIA_REPO ?? join(ROOT, '..', 'asyncPrompts-media'),
);
const URL_BASE = 'https://raw.githubusercontent.com/ankitkumar746/asyncPrompts-media/';
const README = join(ROOT, 'README.md');

const git = (...args: string[]) =>
  execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();

if (!existsSync(join(REPO, '.git'))) {
  console.error(`No clone of asyncPrompts-media at ${REPO} (set ASYNC_PROMPTS_MEDIA_REPO).`);
  process.exit(1);
}
const gifs = existsSync(FROM) ? readdirSync(FROM).filter((f) => f.endsWith('.gif')) : [];
if (gifs.length === 0) {
  console.error('No GIFs in .media/: run `npm run media` first.');
  process.exit(1);
}

git('pull', '--ff-only', '--quiet');
for (const gif of gifs) copyFileSync(join(FROM, gif), join(REPO, gif));
git('add', ...gifs);
if (git('status', '--porcelain', '--', ...gifs) === '') {
  console.log('The media repository already has these GIFs.');
} else {
  git('commit', '--quiet', '--signoff', '-m', `media: ${gifs.join(', ')}`);
  git('push', '--quiet');
}
const sha = git('rev-parse', 'HEAD');

// Each GIF is linked at a fixed commit: a re-record gets new URLs, so no
// cache (GitHub's image proxy included) can show a stale one.
const pattern = new RegExp(`${URL_BASE.replace(/[.]/g, '\\.')}[0-9a-f]{7,40}/`, 'g');
const before = readFileSync(README, 'utf8');
const after = before.replace(pattern, `${URL_BASE}${sha}/`);
writeFileSync(README, after);
console.log(
  after === before
    ? `README already points at ${sha.slice(0, 7)}.`
    : `README now points at ${sha.slice(0, 7)}. Commit it in a pull request.`,
);
