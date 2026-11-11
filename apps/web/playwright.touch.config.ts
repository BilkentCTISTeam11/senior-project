import { defineConfig, devices } from '@playwright/test';

/**
 * TOUCH-01: phone touch rules (touch-action, 16px inputs) on a touch emulation (Chromium, Pixel 7) and a real WebKit
 * iPhone profile. API calls are mocked in the spec, so only a Vite dev server is started (own port, never the shared
 * 3000/5173/5273/5274 stacks): `pnpm exec playwright test -c playwright.touch.config.ts`.
 */
const port = process.env.TOUCH_WEB_PORT ?? '5374';
const { defaultBrowserType: _ignored, ...iphone } = devices['iPhone 15'];
void _ignored;

export default defineConfig({
  testDir: './e2e',
  testMatch: 'touch-zoom.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`,
    trace: 'off',
    screenshot: 'off',
    locale: 'tr-TR',
  },
  projects: [
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-webkit', use: { ...iphone, browserName: 'webkit' } },
    // Fine pointer: the 16px rule must not apply, compact fields keep their design size.
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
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
