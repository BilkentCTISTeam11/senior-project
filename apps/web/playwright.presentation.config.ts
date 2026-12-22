import { defineConfig, devices } from '@playwright/test';

/**
 * S1-02 presentation mode in the real editor. The API is answered inside the spec, so only a Vite dev server is started, on its own
 * port (5352; 5301 and 5351 belong to other S1 runs, never the shared 3000/5173 stacks):
 * `pnpm exec playwright test -c playwright.presentation.config.ts`. Desktop at the shot list's 1440×900, DPR 1; phone: Pixel 7.
 */
const port = process.env.PRESENTATION_WEB_PORT ?? '5352';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'presentation-mode.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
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
