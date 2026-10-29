import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Dev server port and API proxy target, overridable so a second worktree can run beside the default stack.
const rootEnv = { ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), 'WEB_DEV_'), ...process.env };
const devPort = Number(rootEnv.WEB_DEV_PORT ?? 5173);
const apiTarget = rootEnv.WEB_DEV_API_PROXY ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // VITE_* variables live in the shared repo-root .env.
  envDir: '../..',
  server: {
    port: devPort,
    strictPort: true,
    proxy: {
      // Same-origin API in dev so auth cookies work without CORS friction.
      '/api': { target: apiTarget, changeOrigin: true },
      '/docs': { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    // Playwright specs live in e2e/ and run with `playwright test`, not vitest.
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
