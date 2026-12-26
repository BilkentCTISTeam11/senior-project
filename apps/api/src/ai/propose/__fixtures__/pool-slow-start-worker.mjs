/* global setTimeout */
// `pool-test-worker.mjs` behind a slow module load: not ready for the first 1.5 s.
await new Promise((resolve) => setTimeout(resolve, 1_500));
await import('./pool-test-worker.mjs');
