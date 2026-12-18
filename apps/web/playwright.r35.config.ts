import { defineConfig, devices } from '@playwright/test';

/**
 * R35 baseline (docs/tasks/ai-room-design/S0-baseline-R35.md): measures assistant card arrival,
 * review decision visibility (primary action, material warning, price basis), Cancel thread
 * retention, Back/draft preservation, focus, and ~45% on-screen keyboard shrink across five
 * reference viewports. All /api/v1 requests are mocked via page.route, so only a Vite dev server
 * is started on an isolated port (no backend, no database, no AI provider calls).
 *
 * Run: `pnpm --filter @keyif/web exec playwright test -c playwright.r35.config.ts`
 */
const port = process.env.R35_WEB_PORT ?? '5375';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'ai-review-r35.spec.ts',
  timeout: 60_000,
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`,
    trace: 'off',
    screenshot: 'off',
    locale: 'tr-TR',
    reducedMotion: 'reduce',
  },
  projects: [
    // WebKit is not installed on this dev box; Chromium runs with mobile/desktop context overrides per viewport.
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: {
          WEB_DEV_API_PROXY: 'http://127.0.0.1:9',
          VITE_DESIGN_ALTERNATIVES_DEV: 'off',
        },
      },
});
