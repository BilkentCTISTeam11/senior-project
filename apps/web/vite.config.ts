import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv, type ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';
import { CATALOGUE_CDN_ORIGIN, LOCAL_CATALOGUE_PREFIX, localCatalogueProxyPattern } from './src/lib/localCatalogueAssets.ts';

// Dev server port and API proxy target, overridable so a second worktree can run beside the default stack.
const rootEnv = { ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), ['WEB_DEV_', 'ASSET_PUBLIC_URL', 'VITE_LOCAL_CATALOGUE_ASSETS']), ...process.env };
const devPort = Number(rootEnv.WEB_DEV_PORT ?? 5173);
const apiTarget = rootEnv.WEB_DEV_API_PROXY ?? 'http://localhost:3000';
const assetBridge = rootEnv.VITE_LOCAL_CATALOGUE_ASSETS === 'on' && rootEnv.ASSET_PUBLIC_URL?.replace(/\/$/, '') === CATALOGUE_CDN_ORIGIN;

// The dev proxy sends X-Renoda-Surface like Caddy does (docs/architecture/subdomains-partner-admin.md 3.2, 4.2), from the dev
// hostname and VITE_SURFACE_HOSTS (e.g. `partner=partner.localhost;admin=admin.localhost;default=all`). Same reading as
// parseSurfaceHosts in src/surface/surface.ts (not imported: that module needs the DOM types this config is not built with):
// unknown keys are ignored, a host claimed by two surfaces gets the default, no default means `all`. Unset = every host `all`,
// as today. A value the browser sent is always replaced.
const HOST_SURFACES = ['consumer', 'partner', 'admin', 'app'];
const surfaceHosts = {
  ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), 'VITE_SURFACE'),
  ...process.env,
}.VITE_SURFACE_HOSTS;
const surfaceMap = new Map<string, string>();
const claimedTwice = new Set<string>();
let defaultSurface = 'all';
for (const pair of (surfaceHosts ?? '').split(';')) {
  const at = pair.indexOf('=');
  if (at < 0) continue;
  const key = pair.slice(0, at).trim().toLowerCase();
  const value = pair
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (key === 'default') {
    if ([...HOST_SURFACES, 'all'].includes(value)) defaultSurface = value;
  } else if (HOST_SURFACES.includes(key)) {
    for (const entry of value.split(',')) {
      const host = entry.trim().replace(/\.$/, '');
      if (!host) continue;
      if (surfaceMap.has(host) && surfaceMap.get(host) !== key) claimedTwice.add(host);
      else surfaceMap.set(host, key);
    }
  }
}
for (const host of claimedTwice) surfaceMap.delete(host);
const surfaceOf = (hostHeader: string | undefined) =>
  surfaceMap.get((hostHeader ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')) ??
  defaultSurface;
// req.headers.host is the browser's own Host (changeOrigin rewrites only the outgoing one).
const withSurface: ProxyOptions['configure'] = (proxy) =>
  proxy.on('proxyReq', (proxyReq, req) =>
    proxyReq.setHeader('X-Renoda-Surface', surfaceOf(req.headers.host)),
  );

// Test time budgets scale with PERF_BUDGET_SCALE (CI sets 5; unset or below 1 means 1, so local runs are unchanged).
const perfScale = Number(process.env.PERF_BUDGET_SCALE);
const PERF_BUDGET_SCALE = Number.isFinite(perfScale) && perfScale >= 1 ? perfScale : 1;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // S7-06f: @jsquash/webp loads its WASM with `new URL(…, import.meta.url)`; pre-bundling would break that URL in dev.
  optimizeDeps: { exclude: ['@jsquash/webp'] },
  worker: { format: 'es' },
  // VITE_* variables live in the shared repo-root .env.
  envDir: '../..',
  server: {
    port: devPort,
    strictPort: true,
    proxy: {
      // Same-origin API in dev so auth cookies work without CORS friction.
      '/api': { target: apiTarget, changeOrigin: true, configure: withSurface },
      '/docs': { target: apiTarget, changeOrigin: true, configure: withSurface },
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
    ...(PERF_BUDGET_SCALE > 1
      ? { testTimeout: 5_000 * PERF_BUDGET_SCALE, hookTimeout: 10_000 * PERF_BUDGET_SCALE }
      : {}),
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
