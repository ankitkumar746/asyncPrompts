import type { DeliveryHealth } from '../api/types';
import type { Reach } from './reach';

const WORDS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

/** Small counts read better as words in the hero sentence. */
export const word = (n: number): string => WORDS[n] ?? String(n);

export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
export const clock = (at: number): string => timeFormat.format(at);

const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
/** The time, and the day too unless it is today. */
export const moment = (at: number, now = Date.now()): string =>
  new Date(at).toDateString() === new Date(now).toDateString()
    ? clock(at)
    : `${dayFormat.format(at)}, ${clock(at)}`;

/**
 * Markdown as plain text, for places that can't render markup (folded rows,
 * the tab title, notifications): link text only, no marks.
 */
export const plain = (markdown: string): string =>
  markdown
    // Code spans are kept as written; only the text around them loses markup.
    .split(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/)
    .map((part, i) => {
      if (i % 3 === 1) return ''; // the backticks
      if (i % 3 === 2) return part; // a code span's text
      return (
        part
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/\*\*|__|~~/g, '')
          // A lone * or _ is emphasis only at a word's edge: snake_case stays.
          .replace(/(^|[^\p{L}\p{N}])[*_](?=\S)/gu, '$1')
          .replace(/(?<=\S)[*_](?![\p{L}\p{N}])/gu, '')
      );
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

export const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

/** "a", "a and b", "a, b and c". */
export function list(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function heroLine(needs: number): string {
  if (needs === 0) return 'Nothing needs you.';
  if (needs === 1) return 'One thing needs you.';
  return `${capitalize(word(needs))} things need you.`;
}

const HOW_REPLIES_TRAVEL: Record<Reach, string> = {
  live: 'Each reply reaches Claude the moment you send it.',
  listening: 'Claude is listening: each reply reaches it as you send it.',
  busy: 'Claude is mid-task: replies wait and reach it the moment it finishes.',
  unconfirmed: 'Replies are pushed to Claude. If it has gone quiet, nudge it in your terminal.',
  away: 'Claude picks up your replies when it next checks in.',
};

export function heroSub(counts: {
  total: number;
  needs: number;
  working: number;
  resolved: number;
  reach: Reach;
}): string {
  const { total, needs, working, resolved, reach } = counts;
  if (total === 0) return 'Claude has not asked anything yet. Its questions land here as it works.';
  const bits = [
    working ? `Claude is working on ${word(working)}` : 'Claude is waiting on nothing else',
  ];
  if (resolved) bits.push(`${word(resolved)} ${resolved === 1 ? 'is' : 'are'} settled`);
  const order = needs > 1 ? 'Answer in any order. ' : '';
  return `${bits.join(', and ')}. ${order}${HOW_REPLIES_TRAVEL[reach]}`;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const SEND_HINT = isMac ? '⌘↵' : 'Ctrl ↵';
