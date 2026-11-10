import { defineConfig, devices } from '@playwright/test';

/**
 * CV2-21b: the layered-rail render harness (no API, no database). Run against a Vite dev server of this app on a free port:
 *   CV221B_EVIDENCE=1 E2E_BASE_URL=http://localhost:<port> pnpm exec playwright test -c e2e/harness/playwright.curtain-layers.config.ts
 * (`CV221B_EVIDENCE=1` writes the screenshots and frame-time records into docs/tasks/catalog/assets/cv2-21b; without it they go to test-results/.)
 * Projects: desktop Chrome, a Chromium phone and an iPhone-class WebKit.
 */
export default defineConfig({
  testDir: '..',
  testMatch: 'curtain-layers-render.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL, locale: 'tr-TR' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1100, height: 700 } } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-webkit', use: { ...devices['iPhone 14'] } },
  ],
});
