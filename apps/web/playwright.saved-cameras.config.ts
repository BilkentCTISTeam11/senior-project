import { defineConfig, devices } from '@playwright/test';

/**
 * S1-01 saved cameras in the real editor canvas. The API is answered inside the spec, so only a Vite dev server is started,
 * on the S1 e2e port (never the shared 3000/5173 stacks): `pnpm exec playwright test -c playwright.saved-cameras.config.ts`.
 * The pixel comparison needs a fixed canvas: 1440×900 at device pixel ratio 1 (the shot list's desktop size).
 * SAVED_CAMERA_SHOTS=<dir> writes the compared frames.
 */
const port = process.env.SAVED_CAMERAS_WEB_PORT ?? '5351';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'saved-cameras.spec.ts',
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
