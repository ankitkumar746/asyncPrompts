import { describe, expect, it } from 'vitest';
import { clock, moment, plain } from './format';

describe('moment', () => {
  it('names the day unless it is today', () => {
    const at = new Date(2026, 11, 26, 23, 35).getTime();
    expect(moment(at, new Date(2026, 11, 26, 23, 59).getTime())).toBe(clock(at));
    const later = moment(at, new Date(2026, 11, 27, 0, 1).getTime());
    expect(later).toContain('26');
    expect(later.endsWith(`, ${clock(at)}`)).toBe(true);
  });
});

describe('plain', () => {
  it('keeps underscores inside names', () => {
    expect(plain('Can I drop the legacy `coupons_v1` table?')).toBe(
      'Can I drop the legacy coupons_v1 table?',
    );
    expect(plain('Index on created_at and user_id')).toBe('Index on created_at and user_id');
  });

  it('keeps code spans as written', () => {
    expect(plain('Run `a * b` and `__init__`')).toBe('Run a * b and __init__');
  });

  it('drops emphasis and strikethrough markers', () => {
    expect(plain('**Bold**, *italic*, _also_, __strong__ and ~~gone~~')).toBe(
      'Bold, italic, also, strong and gone',
    );
  });

  it('keeps link text and collapses whitespace', () => {
    expect(plain('See [the docs](https://example.com)\n  now')).toBe('See the docs now');
  });
});
