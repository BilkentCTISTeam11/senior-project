// Tests run against the package itself, not the generated Vite root (vite.config.ts renders the site on load).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // A full render takes about 35 s on a GitHub-hosted runner, and some tests render twice.
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
