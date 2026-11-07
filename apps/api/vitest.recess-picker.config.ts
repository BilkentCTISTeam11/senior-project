import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * CV2-04g opt-in DB check (`test/recess-picker-hide.db-check.ts`): real PostgreSQL, only a scratch database named
 * keyif_cv216_scratch_<8hex> with the migrations applied (the test refuses anything else). Run:
 *   DATABASE_URL=postgresql://.../keyif_cv216_scratch_<8hex>?schema=public npx vitest run --config vitest.recess-picker.config.ts
 * *.db-check.ts is outside ordinary unit/e2e discovery.
 */
export default defineConfig({
  test: {
    root: './',
    include: ['test/recess-picker-hide.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
