import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'src/**/*.test.ts',
      'test/**/*.test.ts',
      'scripts/**/*.test.ts',
      'web/src/**/*.test.ts',
    ],
    environment: 'node',
    coverage: { include: ['src/**'], exclude: ['src/**/*.test.ts'] },
  },
});
