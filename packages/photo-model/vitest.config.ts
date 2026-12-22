import { defineConfig } from 'vitest/config';

// The thread test starts a `worker_threads` worker that loads sharp and decodes photos.
export default defineConfig({ test: { testTimeout: 30_000 } });
