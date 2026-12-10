import { describe, expect, it } from 'vitest';
import { DEMO_ITEMS } from '../../scripts/demo-agent.js';
import type { NewItemInput } from '../core/schema.js';
import { ASK_EXAMPLES } from './examples.js';
import { coldReaderNotes } from './lint.js';

const good: NewItemInput = {
  id: 'drop-coupons',
  kind: 'question',
  title: 'Can I drop the legacy `coupons_v1` table?',
  background:
    '`coupons_v1` is the coupon table from before the 2023 rewrite. No code reads it, but it blocks the promotions migration.',
};

describe('cold-reader notes', () => {
  it('says nothing about a self-contained card', () => {
    expect(coldReaderNotes(good)).toEqual([]);
  });

  it("says nothing about the tool's own examples or the demo cards", () => {
    for (const { other_facts, priority: _p, priority_reason: _r, ...example } of ASK_EXAMPLES) {
      const card = { ...example, otherFacts: other_facts } as NewItemInput;
      expect([example.id, coldReaderNotes(card)]).toEqual([example.id, []]);
    }
    for (const item of DEMO_ITEMS) expect([item.id, coldReaderNotes(item)]).toEqual([item.id, []]);
  });

  it('accepts a short but real background on a simple card', () => {
    expect(
      coldReaderNotes({
        ...good,
        title: 'Can I reset the staging database from production?',
        background: 'Staging DB is 3 weeks out of date.',
      }),
    ).toEqual([]);
    expect(coldReaderNotes({ ...good, background: 'Too short.' }).join()).toMatch(/very short/);
  });

  it('allows "option B" when an option is called that, and "the other option" with two', () => {
    const card: NewItemInput = {
      ...good,
      kind: 'single_choice',
      background: `${good.background} Option B keeps the table; the other option drops it.`,
      options: [
        { id: 'a', label: 'Option A: drop it', description: 'Frees the migration.' },
        { id: 'b', label: 'Option B: keep it', description: 'Blocks the migration.' },
      ],
    };
    expect(coldReaderNotes(card)).toEqual([]);
  });

  it('flags a background that only repeats the title', () => {
    const notes = coldReaderNotes({ ...good, background: 'Drop the coupons_v1 table?' });
    expect(notes.join()).toMatch(/repeats the title/);
  });

  it('flags references to the conversation', () => {
    const notes = coldReaderNotes({
      ...good,
      background: `${good.background} We go with option B as discussed.`,
    });
    expect(notes.join()).toMatch(/"(option B|as discussed)"/);
  });

  it('flags a name in the title the background never explains', () => {
    const notes = coldReaderNotes({ ...good, title: 'Can I drop `promo_legacy`?' });
    expect(notes.join()).toMatch(/names `promo_legacy`/);
  });

  it('flags file pointers without quoted lines, and options without consequences', () => {
    const notes = coldReaderNotes({
      ...good,
      kind: 'single_choice',
      background: `${good.background} See \`src/a.ts\` and \`src/b.ts\`, not \`/orders\` or \`src/\`.`,
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B', description: 'Keeps the old path.' },
      ],
    });
    expect(notes.join()).toMatch(/cannot open/);
    expect(notes.join()).toMatch(/1 of 2 options have no description/);
  });

  it('flags filler and stacked hedges, and an overlong shown layer', () => {
    const notes = coldReaderNotes({
      ...good,
      recommendation: 'n/a',
      background: `${good.background} It might matter; perhaps not; maybe later. ${'x'.repeat(600)}`,
    });
    expect(notes.join()).toMatch(/recommendation says nothing/);
    expect(notes.join()).toMatch(/hedges/);
    expect(notes.join()).toMatch(/always-shown part is long/);
  });
});
