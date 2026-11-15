import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-10a part 2b real-database checks (the photo model job's tables and stores): no globalSetup, AppModule, Redis or storage.
// See the header of the test file for how to run it.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/photo-model-runs.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
