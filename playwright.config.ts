import { defineConfig } from '@playwright/test';

// Runs against the installed Google Chrome (no browser download) and the
// real server + scripted demo agent, started in-process by each spec.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
});
