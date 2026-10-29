import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** Reviewed runner only. No standard global setup, admin upserts or audit maintenance. */
export default defineConfig({
  test: {
    root: './',
    include: ['test/surface-support.e2e.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
