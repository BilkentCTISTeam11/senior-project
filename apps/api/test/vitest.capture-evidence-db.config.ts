import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-05 and OC-10a part 2a real-database checks: no globalSetup, AppModule, Redis or storage. See the headers of the test files for how to run them.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/capture-evidence-sweep.db-check.ts', 'test/capture-evidence-purpose.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
