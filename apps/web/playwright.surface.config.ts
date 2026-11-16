import { defineConfig, devices } from '@playwright/test';

/**
 * M9-4 P3: the surface items and lights sections of the scan review sheet and the tray chip that places a cushion on a replaced sofa, on a phone
 * (Pixel 7) and a desktop profile. Every /api/v1 call is mocked in the spec, so only a Vite dev server is started, on its own port (never the shared
 * 5173/5273/5573/5384/5394/5674/5694/5714 stacks) with the web flag on:
 * `pnpm exec playwright test -c playwright.surface.config.ts`. `reuseExistingServer` is off on purpose: an occupied port fails instead of
 * silently testing another worktree.
 */
const port = process.env.MATCH_SURFACE_WEB_PORT ?? '5733';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'match-surface.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'off', screenshot: 'off', locale: 'tr-TR' },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_ROOM_MATCH: '1' },
      },
});
