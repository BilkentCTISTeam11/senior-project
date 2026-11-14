import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Dev server port and API proxy target, overridable so a second worktree can run beside the default stack.
const rootEnv = { ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), 'WEB_DEV_'), ...process.env };
const devPort = Number(rootEnv.WEB_DEV_PORT ?? 5173);
const apiTarget = rootEnv.WEB_DEV_API_PROXY ?? 'http://localhost:3000';

// Test time budgets scale with PERF_BUDGET_SCALE (CI sets 5; unset or below 1 means 1, so local runs are unchanged).
const perfScale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(perfScale) && perfScale >= 1 ? perfScale : 1;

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
    // CI sets PERF_BUDGET_SCALE (e.g. 5): the self-hosted runner is shared and slow. Unset, the vitest defaults (5 s / 10 s) stay.
    ...(PERF_BUDGET_SCALE > 1 ? { testTimeout: 5_000 * PERF_BUDGET_SCALE, hookTimeout: 10_000 * PERF_BUDGET_SCALE } : {}),
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
