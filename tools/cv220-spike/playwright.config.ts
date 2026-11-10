// THROWAWAY (CV2-20 S0). Not part of apps/web's config: no dev stack needed, only the static server below on port 5480.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /cv220-spike\.spec\.ts/,
  timeout: 240_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5480' },
  webServer: { command: 'node serve.mjs 5480', url: 'http://127.0.0.1:5480/index.html', reuseExistingServer: true, timeout: 30_000 },
  projects: [
    // Real GPU path (Metal via ANGLE). Headless Chromium's default is SwiftShader (software), which is not a GPU measurement.
    { name: 'chromium-desktop-gpu', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] } } },
    { name: 'webkit-iphone', use: { ...devices['iPhone 15'] } },
  ],
});
