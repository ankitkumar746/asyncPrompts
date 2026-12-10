import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dev: `npm run demo` starts the API (prints its port); `npm run dev:web`
// proxies /api to ASYNC_PROMPTS_API (default http://127.0.0.1:4545).
const api = process.env.ASYNC_PROMPTS_API ?? 'http://127.0.0.1:4545';

export default defineConfig({
  root: __dirname,
  base: '/',
  plugins: [react()],
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    // CSP is script-src 'self': never inline scripts.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    sourcemap: true,
  },
  server: {
    proxy: { '/api': { target: api, changeOrigin: true } },
  },
});
