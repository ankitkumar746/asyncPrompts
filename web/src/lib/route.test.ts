import { describe, expect, it } from 'vitest';
import { parseRoute, projectHashOf } from './route';

describe('parseRoute', () => {
  it('a project address names its key', () => {
    expect(parseRoute('#/p/abc123')).toEqual({ kind: 'project', key: 'abc123' });
    expect(parseRoute(projectHashOf('a b'))).toEqual({ kind: 'project', key: 'a b' });
  });

  it('a full-screen card leaves the selection alone', () => {
    expect(parseRoute('#card=db')).toEqual({ kind: 'card' });
  });

  it('a launch link asks for a reload (the code is exchanged at load)', () => {
    expect(parseRoute('#code=xyz&p=abc')).toEqual({ kind: 'code' });
  });

  it('anything else is nothing', () => {
    expect(parseRoute('')).toEqual({ kind: 'none' });
    expect(parseRoute('#/p/')).toEqual({ kind: 'none' });
    expect(parseRoute('#/p/a/b')).toEqual({ kind: 'none' });
    expect(parseRoute('#/p/%E0%A4%A')).toEqual({ kind: 'none' }); // bad escape
  });
});
