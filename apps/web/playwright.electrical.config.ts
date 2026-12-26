import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

/**
 * PRO-V2-12: the "Elektrik" panel, against a running API with ELECTRICAL_PLAN_ENABLED=true, a seeded database (WEB_DEV_API_PROXY in the repo-root
 * `.env`) and RATE_LIMIT_ENABLED=false. It starts a web server of its own on WEB_DEV_PORT:
 * `pnpm exec playwright test -c playwright.electrical.config.ts --workers=1`. MM_INPUT_SHOTS=<dir> writes pictures.
 */
const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const port = Number(process.env.WEB_DEV_PORT ?? loadEnv('development', rootDir, 'WEB_DEV_').WEB_DEV_PORT ?? '5173');
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: ['electrical.spec.ts'],
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 } },
  ],
  webServer: { command: `pnpm exec vite --port ${port} --strictPort`, url: baseURL, reuseExistingServer: false, timeout: 90_000, env: { VITE_MM_INPUT: '1', WEB_DEV_PORT: String(port) } },
});
