import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:8081',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'phone' }],
  // The specs open localhost:8081 because the running API CORS config permits that origin.
  // The harness still probes the requested 127.0.0.1 Metro address.
  webServer: {
    command: 'pnpm --filter @keyif/mobile exec expo start --web --port 8081',
    url: 'http://127.0.0.1:8081',
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
