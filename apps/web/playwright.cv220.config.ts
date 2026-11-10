import { defineConfig, devices } from '@playwright/test';

/**
 * CV2-20 P0 baseline only (spec docs/tasks/catalog/CV2-20-spot-optics.md 14.4 / 14.15.2). Started by `apps/api/test/run-cv220-baseline.cjs`,
 * which brings up the scratch API (3101) and web (5274) first; E2E_BASE_URL is required, no web server is started here.
 */
const { defaultBrowserType: _ignored, ...iphone } = devices['iPhone 15'];
void _ignored;

export default defineConfig({
  testDir: './e2e',
  // CV220_SPEC picks another CV2-20 spec on the same scratch stack (the 20d screenshots); the default stays the P0 baseline.
  testMatch: process.env.CV220_SPEC ?? 'cv220-baseline.spec.ts',
  timeout: 600_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5274',
    trace: 'off',
    screenshot: 'off',
    locale: 'tr-TR',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    // 20b: the same Chromium on the Mac's GPU (Metal) instead of the headless software renderer, for the frame-time acceptance.
    {
      name: 'desktop-gpu',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        launchOptions: { args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] },
      },
    },
    // The touch run (14.15.2): WebKit with an iPhone profile (touch tier: `(hover: none), (pointer: coarse)`).
    { name: 'iphone-webkit', use: { ...iphone, browserName: 'webkit' } },
  ],
});
