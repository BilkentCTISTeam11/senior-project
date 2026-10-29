import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Reviewed runner only (`pnpm --filter @keyif/api test:catalog-family-provenance:reviewed` -> test/run-catalog-family-provenance.cjs).
 * Real PostgreSQL (keyif_catalog_e2e or the runner's scratch database); no standard global setup, admin upserts, AppModule,
 * Redis or HTTP server. *.db-check.ts is outside ordinary unit/e2e discovery.
 */
export default defineConfig({
  test: {
    root: './',
    include: ['test/catalog-family-provenance.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
