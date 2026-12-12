import { test as base } from '@playwright/test';

export * from '@playwright/test';

/**
 * Specs written before new cards started folded keep them open: unless a
 * spec sets `asyncPrompts.newCards` itself, every page starts with "open".
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.addInitScript(() => {
      if (localStorage.getItem('asyncPrompts.newCards') === null) {
        localStorage.setItem('asyncPrompts.newCards', 'open');
      }
    });
    await use(context);
  },
});
