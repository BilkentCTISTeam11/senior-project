import { defineConfig, devices } from '@playwright/test';

/**
 * GENEL-14: resizing a door/window by its edge handles, which need the build flag. Runs against the local stack (API and seeded database, as
 * playwright.config.ts) with its own dev server: `pnpm exec playwright test -c playwright.opening-resize.config.ts --workers=1`. A server
 * that already runs with VITE_OPENING_RESIZE_3D=1 is given with E2E_BASE_URL. OPENING_RESIZE_SHOTS=<dir> writes pictures.
 */
const port = process.env.OPENING_RESIZE_WEB_PORT ?? '5361';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'opening-resize.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'retain-on-failure', screenshot: 'only-on-failure', locale: 'tr-TR' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { VITE_OPENING_RESIZE_3D: '1' },
      },
});
