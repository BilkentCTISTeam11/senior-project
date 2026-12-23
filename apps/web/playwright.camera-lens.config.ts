import { defineConfig, devices } from '@playwright/test';

/**
 * v1-7a lens panel (focal length, camera height, vertical correction) in the real editor canvas. The API is answered inside the spec and the
 * dev server runs on its own port: `pnpm exec playwright test -c playwright.camera-lens.config.ts`. CAMERA_LENS_SHOTS=<dir> writes pictures.
 * CAMERA_LENS_GPU=1 adds one test that traces a corrected saved camera on the machine's real GPU (headless Chromium over Vulkan); it skips
 * itself where there is no adapter and is not part of CI.
 */
const port = process.env.CAMERA_LENS_WEB_PORT ?? '5359';
const chrome = devices['Desktop Chrome'];

export default defineConfig({
  testDir: './e2e',
  testMatch: 'camera-lens.spec.ts',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' },
  projects: [
    { name: 'desktop', grepInvert: /real GPU/, use: { ...chrome, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
    { name: 'phone', grepInvert: /real GPU/, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 } },
    ...(process.env.CAMERA_LENS_GPU === '1'
      ? [
          {
            name: 'gpu',
            grep: /real GPU/,
            use: {
              ...chrome,
              viewport: { width: 1440, height: 900 },
              deviceScaleFactor: 1,
              launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] },
            },
          },
        ]
      : []),
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_CAMERA_LENS: '1', VITE_RENDER: 'true' },
      },
});
