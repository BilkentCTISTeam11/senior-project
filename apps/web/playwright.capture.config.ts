import { defineConfig } from '@playwright/test';

/**
 * OC-09 E1: the capture review screens at phone width (360 × 640), with every API call mocked in the spec. Only a
 * Vite dev server is started, on its own port (never the shared 3000/5173/5273/5274 stacks), with the API proxy
 * pointed at a closed port so nothing can reach a real API:
 *
 *   pnpm exec playwright test -c playwright.capture.config.ts
 *
 * Needs: the workspace packages built (`@keyif/scene-schema` dist, as for `pnpm dev`) and Playwright's Chromium
 * (`pnpm exec playwright install chromium`). No database, no API, no storage.
 */
const port = process.env.CAPTURE_E2E_PORT ?? '5375';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'capture-review.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`,
    browserName: 'chromium',
    viewport: { width: 360, height: 640 },
    deviceScaleFactor: 2,
    hasTouch: true,
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'tr-TR',
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9' },
      },
});
