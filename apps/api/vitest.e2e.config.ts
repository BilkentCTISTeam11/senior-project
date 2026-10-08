import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Integration tests hit a real Postgres (DATABASE_URL) — run `pnpm infra:up` first.
export default defineConfig({
  test: {
    root: './',
    include: ['test/**/*.e2e.ts'],
    globalSetup: ['test/global-setup.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
