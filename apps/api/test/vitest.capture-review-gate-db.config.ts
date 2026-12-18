import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-11 part A real-database checks (the score gate's holds, queues, pull-in and decisions on the real stores): no globalSetup,
// AppModule, Redis, storage or model call. See the header of the test file for how to run it.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/capture-review-gate.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
