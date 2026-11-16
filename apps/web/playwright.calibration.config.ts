import { defineConfig, devices } from '@playwright/test';

/**
 * M9-4 P1d: the owner's calibration admin page, every /api/v1 call mocked in the spec. Only a Vite dev server is started, on its own port (never the
 * shared 5173/5273/5573/5384/5394/5674 stacks) with the web flag on: `pnpm exec playwright test -c playwright.calibration.config.ts`.
 * `reuseExistingServer` is off on purpose: an occupied port fails instead of silently testing another worktree.
 */
const port = process.env.CALIBRATION_WEB_PORT ?? '5694';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'match-calibration.spec.ts',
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
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_ROOM_MATCH_CALIBRATION: '1' },
      },
});
