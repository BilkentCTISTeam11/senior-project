import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-36 real-database checks (credits an admin gives, and the photo-model charge): no globalSetup, AppModule, Redis or storage.
// See the header of the test file for how to run it.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/vendor-credits.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
