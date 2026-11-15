import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-05, OC-10a part 2a and the size re-check's (review of 2026-11-16) real-database checks: no globalSetup, AppModule, Redis or storage. See the headers of the test files for how to run them.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/capture-evidence-sweep.db-check.ts', 'test/capture-evidence-purpose.db-check.ts', 'test/capture-evidence-recheck.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
