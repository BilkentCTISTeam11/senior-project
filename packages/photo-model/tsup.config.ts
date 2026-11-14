import { defineConfig } from 'tsup';

export default defineConfig({
  // `thread` is its own file: it is what a `worker_threads` worker is started on (see `src/run-in-thread.ts`).
  // `measure` is a command (`node dist/measure.js`), built so that it can be run where only `dist` is installed.
  entry: { index: 'src/index.ts', thread: 'src/thread.ts', measure: 'src/measure.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // `import.meta.url` in the CommonJS build (the API is CommonJS): `run-in-thread.ts` finds `thread` beside itself.
  shims: true,
});
