import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('has safe defaults', () => {
    const c = loadConfig({}, '/home/me/shop-api');
    expect(c).toMatchObject({
      port: 0,
      delivery: 'auto',
      openBrowser: false,
      sessionName: 'shop-api',
    });
    expect(c.home).toMatch(/\.asyncPrompts$/);
  });

  it('home: ASYNC_PROMPTS_HOME overrides', () => {
    expect(loadConfig({ ASYNC_PROMPTS_HOME: '/data/ap' }, '/x').home).toBe('/data/ap');
  });

  it('parses overrides', () => {
    const c = loadConfig(
      {
        ASYNC_PROMPTS_PORT: '4555',
        ASYNC_PROMPTS_DELIVERY: 'poll',
        ASYNC_PROMPTS_OPEN: '1',
        ASYNC_PROMPTS_SESSION_NAME: 'Demo',
      },
      '/x',
    );
    expect(c).toMatchObject({
      port: 4555,
      delivery: 'poll',
      openBrowser: true,
      sessionName: 'Demo',
    });
  });

  it('rejects invalid values', () => {
    expect(() => loadConfig({ ASYNC_PROMPTS_PORT: '70000' })).toThrow();
    expect(() => loadConfig({ ASYNC_PROMPTS_PORT: 'abc' })).toThrow();
    expect(() => loadConfig({ ASYNC_PROMPTS_DELIVERY: 'push' })).toThrow();
  });
});
