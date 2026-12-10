/**
 * Cold-reader notes: cheap string checks for card text a human who has not
 * seen the conversation would struggle with. They never block a post (they
 * have false positives); the notes go back to the agent in the `ask` result,
 * and it can re-post the card under the same id before the human replies.
 * Deliberately no readability score: those don't predict comprehension.
 */
import type { NewItemInput } from '../core/schema.js';

const CHAT_REFERENCE =
  /\b(as (?:we )?(?:discussed|mentioned|said|agreed)|(?:mentioned|discussed) (?:earlier|above|before)|see above|option [A-D1-4]\b|the other (?:approach|option|one))/gi;
const HEDGE = /\b(might|possibly|perhaps|it seems|probably|maybe)\b/gi;
const FILLER = /^(n\/?a|none|no preference|nothing|tbd|-)\.?$/i;
const TICKED = /`([^`\n]{2,80})`/g;
/** Looks like a file the human would need to open: `src/cart/session.ts`, `a/b/c`. Not `/orders` or `src/`. */
const FILE_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|cs|php|sql|json|ya?ml|toml|ini|md|sh|css|scss|html|vue|svelte|tf|proto|xml|conf|cfg|env|lock)$/i;
const fileLike = (token: string) =>
  !token.startsWith('/') && (FILE_EXT.test(token) || /^[\w.-]+(\/[\w.-]+){2,}$/.test(token));

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]+/g) ?? []);

function overlap(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wb.size === 0) return 1;
  let shared = 0;
  for (const w of wb) if (wa.has(w)) shared += 1;
  return shared / wb.size;
}

/** Notes for one card; empty when nothing looks off. */
export function coldReaderNotes(item: NewItemInput): string[] {
  const notes: string[] = [];
  const background = item.background ?? '';
  const shown = [
    item.title,
    background,
    item.recommendation ?? '',
    item.impact ?? '',
    ...(item.options ?? []).flatMap((o) => [o.label, o.description ?? '']),
  ].join('\n');

  if (background.trim().length < 15) {
    notes.push('background is very short; say what the thing is and what is true now.');
  } else if (overlap(item.title, background) > 0.7) {
    notes.push('background mostly repeats the title; say what the thing is and what is true now.');
  }
  const options = item.options ?? [];
  const named = options.flatMap((o) => [o.id, o.label]).map((n) => n.toLowerCase());
  const reference = [...shown.matchAll(CHAT_REFERENCE)]
    .map((m) => m[0])
    .find((ref) => {
      const lower = ref.toLowerCase();
      // "Option B" is fine when an option is literally called that.
      if (lower.startsWith('option ')) {
        return !named.some((n) => n === lower.slice(7) || n.startsWith(lower));
      }
      // With exactly two options, "the other option" is unambiguous.
      if (lower.startsWith('the other')) return options.length !== 2;
      return true;
    });
  if (reference) {
    notes.push(`says "${reference}"; the human will not have this conversation open.`);
  }
  const explained = words(background);
  const unexplained = [...item.title.matchAll(TICKED)]
    .map((m) => m[1] as string)
    .find((name) => [...words(name)].some((w) => !explained.has(w)));
  if (unexplained) {
    notes.push(`the title names \`${unexplained}\`; say in a few words what it is.`);
  }
  const pointers = [...shown.matchAll(TICKED)].filter((m) => fileLike(m[1] as string));
  if (pointers.length >= 2 && !/```/.test(item.body ?? '')) {
    notes.push('names files the human cannot open; quote the lines that matter in body.');
  }
  const bare = options.filter((o) => !o.description?.trim()).length;
  if (options.length && bare * 2 >= options.length) {
    notes.push(
      `${bare} of ${options.length} options have no description; say what happens if each is picked.`,
    );
  }
  if (item.title.length > 140 || background.length > 600) {
    notes.push(
      'the always-shown part is long; move supporting facts to other_facts and evidence to body.',
    );
  }
  const filler = (['recommendation', 'impact'] as const).find((k) =>
    FILLER.test(item[k]?.trim() ?? 'x'),
  );
  if (filler) notes.push(`${filler} says nothing; leave the field out instead.`);
  if ((background.match(HEDGE) ?? []).length >= 3) {
    notes.push('background hedges a lot; state a real doubt once, as a fact ("Not checked: …").');
  }
  return notes;
}
