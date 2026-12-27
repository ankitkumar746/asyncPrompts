import { describe, expect, it } from 'vitest';
import { fitted, KEEP_BYTES, mayKeep, pastedPictures } from './pictures';

const file = (name: string, type: string) => ({ name, type }) as File;
const clipboard = (files: File[], text = '') => ({ files, getData: () => text });

describe('pastedPictures', () => {
  const shot = file('image.png', 'image/png');

  it('a screenshot is a picture', () => {
    expect(pastedPictures(clipboard([shot]))).toEqual([shot]);
  });

  it('text with a picture of itself (a spreadsheet) is text', () => {
    expect(pastedPictures(clipboard([shot], 'Total\t42'))).toEqual([]);
  });

  it('a picture file copied in Finder comes with its name as text: still a picture', () => {
    const copied = file('Checkout error.png', 'image/png');
    expect(pastedPictures(clipboard([copied], 'Checkout error.png'))).toEqual([copied]);
  });

  it('other files, and plain text, are left to the browser', () => {
    expect(pastedPictures(clipboard([file('notes.pdf', 'application/pdf')]))).toEqual([]);
    expect(pastedPictures(clipboard([], 'hello'))).toEqual([]);
  });
});

describe('how large a picture is sent', () => {
  it('its long side is at most 2576, in the same proportions, and never made larger', () => {
    expect(fitted(5152, 2000)).toEqual({ width: 2576, height: 1000 });
    expect(fitted(1000, 5152)).toEqual({ width: 500, height: 2576 });
    expect(fitted(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitted(20000, 1)).toEqual({ width: 2576, height: 1 });
  });

  it('is sent as it is when small enough and of a kind Claude reads', () => {
    const size = { width: 800, height: 600 };
    expect(mayKeep({ type: 'image/png', size: KEEP_BYTES }, size)).toBe(true);
    expect(mayKeep({ type: 'image/png', size: KEEP_BYTES + 1 }, size)).toBe(false);
    expect(mayKeep({ type: 'image/png', size: 10 }, { width: 2577, height: 10 })).toBe(false);
    expect(mayKeep({ type: 'image/tiff', size: 10 }, size)).toBe(false);
  });
});
