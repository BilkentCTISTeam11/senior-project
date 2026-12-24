import { defineConfig, devices } from '@playwright/test';

/**
 * PRO-V1-7b: memory over many render sessions in a row, on the machine's real GPU (headless Chromium over Vulkan) in the dev render
 * harness. By hand only, never CI: `RENDER_MEMORY=1 pnpm exec playwright test -c playwright.render-memory.config.ts`. It skips itself where
 * there is no adapter. RENDER_MEMORY_OUT=<dir> writes the numbers and four pictures; RENDER_MEMORY_SIZE and RENDER_MEMORY_RUNS change the load.
 */
const port = process.env.RENDER_MEMORY_WEB_PORT ?? '5361';

export default defineConfig({
  testDir: './e2e',
  testMatch: process.env.RENDER_MEMORY === '1' ? 'render-memory.spec.ts' : [],
  timeout: 50 * 60_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] },
  },
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 90_000,
    env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_RENDER: 'true' },
  },
});
