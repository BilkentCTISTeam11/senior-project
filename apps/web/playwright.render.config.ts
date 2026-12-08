import { defineConfig, devices } from '@playwright/test';

/**
 * S1-04 render view with VITE_RENDER=true (shot size, time budget, saved camera). The API is answered inside the spec and the dev server
 * runs on its own S1 e2e port (never the shared 3000/5173 stacks): `pnpm exec playwright test -c playwright.render.config.ts`.
 * Headless Chromium has no WebGPU: the spec injects the device check and the session start (`window.__keyifRenderStub`, dev only); the
 * hand-over (`prepareRender`) and the camera restore are the real ones. VITE_RENDER is set in the server's environment, which wins over
 * the repo-root `.env`.
 */
const port = process.env.RENDER_WEB_PORT ?? '5355';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'render-view.spec.ts',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${port}`, trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec vite --port ${port} --strictPort`,
        url: `http://localhost:${port}`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: { WEB_DEV_API_PROXY: 'http://127.0.0.1:9', VITE_RENDER: 'true' },
      },
});
