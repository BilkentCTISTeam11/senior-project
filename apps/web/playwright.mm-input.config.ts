import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

/**
 * PRO-V2-14: lengths in millimetres and the wall drawing on the page "Oda düzenleyici", and the room forms of the editor, against a running API with a seeded database (WEB_DEV_API_PROXY in the repo-root
 * `.env`, RATE_LIMIT_ENABLED=false). It starts two web servers of its own, one with VITE_MM_INPUT=1 and one without, on WEB_DEV_PORT and the
 * port after it: `pnpm exec playwright test -c playwright.mm-input.config.ts --workers=1`. MM_INPUT_SHOTS=<dir> writes pictures.
 */
const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const port = Number(process.env.WEB_DEV_PORT ?? loadEnv('development', rootDir, 'WEB_DEV_').WEB_DEV_PORT ?? '5173');
const server = (at: number, flag: string) => ({
  command: `pnpm exec vite --port ${at} --strictPort`,
  url: `http://localhost:${at}`,
  reuseExistingServer: false,
  timeout: 90_000,
  env: { VITE_MM_INPUT: flag, WEB_DEV_PORT: String(at) },
});
const use = { trace: 'retain-on-failure', screenshot: 'off', locale: 'tr-TR' } as const;
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 };
const [on, off] = [`http://localhost:${port}`, `http://localhost:${port + 1}`];

export default defineConfig({
  testDir: './e2e',
  testMatch: ['mm-input.spec.ts', 'mm-drawing.spec.ts', 'mm-editor.spec.ts'],
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use,
  projects: [
    { name: 'desktop', grepInvert: /without the flag/, use: { ...desktop, baseURL: on } },
    { name: 'phone', grepInvert: /without the flag/, use: { ...phone, baseURL: on } },
    { name: 'desktop-off', grep: /without the flag/, use: { ...desktop, baseURL: off } },
    { name: 'phone-off', grep: /without the flag/, use: { ...phone, baseURL: off } },
  ],
  webServer: [server(port, '1'), server(port + 1, '')],
});
