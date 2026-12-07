import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { CATALOGUE_CDN_ORIGIN, LOCAL_CATALOGUE_PREFIX, localCatalogueProxyPattern } from './src/lib/localCatalogueAssets.ts';

// Dev server port and API proxy target, overridable so a second worktree can run beside the default stack.
const rootEnv = { ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), ['WEB_DEV_', 'ASSET_PUBLIC_URL', 'VITE_LOCAL_CATALOGUE_ASSETS']), ...process.env };
const devPort = Number(rootEnv.WEB_DEV_PORT ?? 5173);
const apiTarget = rootEnv.WEB_DEV_API_PROXY ?? 'http://localhost:3000';
const assetBridge = rootEnv.VITE_LOCAL_CATALOGUE_ASSETS === 'on' && rootEnv.ASSET_PUBLIC_URL?.replace(/\/$/, '') === CATALOGUE_CDN_ORIGIN;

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
      ...(assetBridge ? {
        [localCatalogueProxyPattern]: {
          target: CATALOGUE_CDN_ORIGIN,
          changeOrigin: true,
          proxyTimeout: 20_000,
          followRedirects: false,
          rewrite: (path: string) => path.slice(LOCAL_CATALOGUE_PREFIX.length),
          bypass(req) {
            const address = req.socket.localAddress;
            if ((req.method !== 'GET' && req.method !== 'HEAD') ||
              !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '')) return false;
          },
          configure(proxy) {
            proxy.on('proxyReq', (request) => {
              for (const name of ['cookie', 'authorization', 'proxy-authorization', 'origin', 'referer']) request.removeHeader(name);
            });
            proxy.on('proxyRes', (response) => {
              delete response.headers['set-cookie'];
              delete response.headers.location;
            });
          },
        },
      } : {}),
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
