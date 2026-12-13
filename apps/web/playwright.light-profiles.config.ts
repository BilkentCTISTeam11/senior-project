import { defineConfig, devices } from '@playwright/test';

/**
 * S7-02 (Işık-2) light profile catalogue e2e acceptance. Mocked API, isolated Vite port 5357 (S7 e2e port).
 * Run with: `pnpm --filter @keyif/web exec playwright test -c playwright.light-profiles.config.ts --workers=1`
 */
const port = process.env.LIGHT_PROFILES_WEB_PORT ?? '5357';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'light-profiles.spec.ts',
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
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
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
