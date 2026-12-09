import { defineConfig, devices } from '@playwright/test';

/**
 * S7-05 (Işık-5) walkthrough with baked lightmaps & Day/Night switching e2e (desktop + Pixel 7 phone).
 * Mocked API, isolated Vite port 5357 (S7 e2e port).
 * Run with: `pnpm --filter @keyif/web exec playwright test -c playwright.light-walkthrough.config.ts --workers=1`
 */
const port = process.env.LIGHT_BAKE_WEB_PORT ?? '5357';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'light-walkthrough.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`,
    trace: 'retain-on-failure',
    screenshot: 'off',
    locale: 'tr-TR',
  },
  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    {
      name: 'phone',
      use: {
        ...devices['Pixel 7'],
      },
    },
  ],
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
