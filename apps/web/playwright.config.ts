import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

/**
 * Browser E2E against the running dev stack (api :3000 via the Vite proxy, web :5173).
 * CI starts both servers itself; locally run `pnpm dev` first. WEB_DEV_PORT (repo-root .env) moves the web port.
 */
const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const devPort =
  process.env.WEB_DEV_PORT ?? loadEnv('development', rootDir, 'WEB_DEV_').WEB_DEV_PORT ?? '5173';

export default defineConfig({
  testDir: './e2e',
  // TOUCH-01, S1-01, S1-02, S1-03, S1-04, R35, GENEL-14 and PRO-V2-14 run only through their own configs (playwright.touch.config.ts, playwright.saved-cameras.config.ts,
  // playwright.presentation.config.ts, playwright.display-lighting.config.ts, playwright.render.config.ts, playwright.r35.config.ts,
  // playwright.opening-resize.config.ts, and PRO-V2-14 through playwright.mm-input.config.ts).
  testIgnore: ['touch-zoom.spec.ts', 'saved-cameras.spec.ts', 'presentation-mode.spec.ts', 'display-lighting.spec.ts', 'render-view.spec.ts', 'camera-lens.spec.ts', 'render-memory.spec.ts', 'batch-render.spec.ts', 'batch-render-gpu.spec.ts', 'ai-review-r35.spec.ts', 'opening-resize.spec.ts', 'mm-input.spec.ts', 'mm-drawing.spec.ts', 'mm-editor.spec.ts'],
  timeout: 30_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${devPort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'tr-TR',
  },
  projects: [
    // Chromium-based phone emulation (390px class); WebKit is not installed on the dev box.
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // CV3-09r-9: the phone gate's emulated iPhone (viewport, DPR 3, touch, UA) on Chromium; the storage perf / shelf-hosting, wall-treatments and light-lines specs run here.
    { name: 'iphone', use: { ...devices['iPhone 15'], browserName: 'chromium' }, testMatch: /(storage-(perf|shelf-hosting)|wall-treatments|light-lines)\.spec\.ts/ },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${devPort} --strictPort`,
        url: `http://localhost:${devPort}`,
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
