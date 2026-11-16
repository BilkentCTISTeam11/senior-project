import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// OC-11 slice 2a real-database checks (the refinement layer's runs and steps: the API's store, the worker's statements, the
// judge's wait and the gate's waiting queue): no globalSetup, AppModule, Redis, storage, Blender or model call. See the header
// of the test file for how to run it.
export default defineConfig({
  test: {
    root: resolve(__dirname, '..'),
    include: ['test/capture-refine.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
