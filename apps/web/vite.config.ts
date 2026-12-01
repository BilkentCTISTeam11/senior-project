import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { loadEnv, type ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';

// Dev server port and API proxy target, overridable so a second worktree can run beside the default stack.
const rootEnv = {
  ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), 'WEB_DEV_'),
  ...process.env,
};
const devPort = Number(rootEnv.WEB_DEV_PORT ?? 5173);
const apiTarget = rootEnv.WEB_DEV_API_PROXY ?? 'http://localhost:3000';

// The dev proxy sends X-Renoda-Surface like Caddy does (docs/architecture/subdomains-partner-admin.md 3.2, 4.2), from the dev
// hostname and VITE_SURFACE_HOSTS (`partner=partner.localhost;admin=admin.localhost;default=all`; a key may list hosts with
// commas). Unset = every host `all`, as today. A value the browser sent is always replaced.
const SURFACES = new Set(['consumer', 'partner', 'admin', 'app', 'all']);
const surfaceHosts = {
  ...loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), 'VITE_SURFACE'),
  ...process.env,
}.VITE_SURFACE_HOSTS;
const surfaceMap = new Map<string, string>();
let defaultSurface = 'all';
for (const entry of (surfaceHosts ?? '').split(';')) {
  const [key, value] = entry.split('=').map((part) => part.trim().toLowerCase());
  if (!key || !value || !SURFACES.has(key === 'default' ? value : key)) continue;
  if (key === 'default') defaultSurface = value;
  else for (const host of value.split(',')) if (host.trim()) surfaceMap.set(host.trim(), key);
}
const surfaceOf = (hostHeader: string | undefined) => {
  const host = (hostHeader ?? '').toLowerCase().replace(/:\d+$/, '');
  return surfaceMap.get(host) ?? defaultSurface;
};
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
  // VITE_* variables live in the shared repo-root .env.
  envDir: '../..',
  server: {
    port: devPort,
    strictPort: true,
    proxy: {
      // Same-origin API in dev so auth cookies work without CORS friction.
      '/api': { target: apiTarget, changeOrigin: true, configure: withSurface },
      '/docs': { target: apiTarget, changeOrigin: true, configure: withSurface },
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
