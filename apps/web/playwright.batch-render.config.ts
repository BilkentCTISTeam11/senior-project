import { defineConfig, devices } from '@playwright/test';

/**
 * PRO-V1-7b part 2: the batch of saved cameras in the real editor canvas. The API is answered inside the spec and the session is a stand-in, so
 * it needs neither a database nor a GPU: `pnpm exec playwright test -c playwright.batch-render.config.ts`. BATCH_RENDER_SHOTS=<dir> writes pictures.
 * BATCH_RENDER_GPU=1 runs batch-render-gpu.spec.ts instead: real renders on the machine's GPU (headless Chromium over Vulkan) against a
 * running stack (E2E_BASE_URL, the API with PROJECT_RENDERS_ENABLED=true and SAVED_CAMERAS_ENABLED=true, the web with VITE_RENDER=true).
 */
const port = process.env.BATCH_RENDER_WEB_PORT ?? '5363';
const gpu = process.env.BATCH_RENDER_GPU === '1';
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

export default defineConfig({
  testDir: './e2e',
  testMatch: gpu ? 'batch-render-gpu.spec.ts' : 'batch-render.spec.ts',
  timeout: gpu ? 30 * 60_000 : 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`, trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' },
  projects: gpu
    ? [{ name: 'gpu', use: { ...desktop, launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] } } }]
    : [
        { name: 'desktop', grepInvert: /@phone/, use: desktop },
        // A narrow desktop window, not a phone: phones are refused before the panel.
        { name: 'narrow', grep: /@narrow/, use: { ...desktop, viewport: { width: 390, height: 844 } } },
        { name: 'phone', grep: /@phone/, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
      ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
        url: `http://127.0.0.1:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_RENDER: 'true' },
      },
});
