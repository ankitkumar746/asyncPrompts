import { describe, expect, it } from 'vitest';
import { movedBy, movedTo } from './order';

describe('moving a project within its group', () => {
  const group = ['a', 'b', 'c', 'd'];

  it('moves up and down one place, and stops at the ends', () => {
    expect(movedBy(group, 'c', -1)).toEqual(['a', 'c', 'b', 'd']);
    expect(movedBy(group, 'c', 1)).toEqual(['a', 'b', 'd', 'c']);
    expect(movedBy(group, 'a', -1)).toEqual(group);
    expect(movedBy(group, 'd', 1)).toEqual(group);
    expect(movedBy(group, 'x', 1)).toEqual(group);
  });

  it('places a dragged key at an index of the rest of the group', () => {
    expect(movedTo(group, 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(movedTo(group, 'a', 3)).toEqual(['b', 'c', 'd', 'a']);
    expect(movedTo(group, 'b', 2)).toEqual(['a', 'c', 'b', 'd']);
    expect(movedTo(group, 'b', 99)).toEqual(['a', 'c', 'd', 'b']);
  });
});
