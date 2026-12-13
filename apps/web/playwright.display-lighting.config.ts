import { defineConfig, devices } from '@playwright/test';

/**
 * S1-03a display lighting acceptance in the real editor canvas. The API is answered inside the spec and the product models are the
 * seed's CC0 GLBs served by `page.route`, so only a Vite dev server is started, on its own port (never the shared 3000/5173 stacks
 * nor the other S1 ports 5301/5351/5352/5353): `pnpm exec playwright test -c playwright.display-lighting.config.ts`.
 * The patches are measured at the shot list's desktop size (1440×900, DPR 1) and on a Pixel 7.
 * DISPLAY_LIGHTING_SHOTS=<dir> writes the day/night frames and the measured numbers.
 */
const port = process.env.DISPLAY_LIGHTING_WEB_PORT ?? '5354';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'display-lighting.spec.ts',
  timeout: 180_000,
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
