import { defineConfig, devices } from '@playwright/test';

/**
 * INS-3: inspect mode in the real editor canvas (desktop mouse, Chromium phone touch via CDP, WebKit iPhone profile). The API is
 * answered inside the spec, so only a Vite dev server is started, on its own port (never the shared 3000/5173/5273/5274
 * stacks): `pnpm exec playwright test -c playwright.inspect.config.ts`.
 */
const port = process.env.INSPECT_WEB_PORT ?? '5375';
const { defaultBrowserType: _ignored, ...iphone } = devices['iPhone 15'];
void _ignored;

export default defineConfig({
  testDir: './e2e',
  testMatch: 'inspect-mode.spec.ts',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'off', screenshot: 'off', locale: 'tr-TR' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-webkit', use: { ...iphone, browserName: 'webkit' } },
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
