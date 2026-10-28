import { defineConfig } from 'vitest/config';
// `CV2_05B_MANIFEST_SRC=1` (runner flag `--manifest-src`) resolves @keyif/catalog-manifest from its sources, for a
// checkout whose package `dist/` has not been rebuilt yet. Without it the built package is used, as in production.
const src = (file: string) =>
  new URL(`../../packages/catalog-manifest/src/${file}`, import.meta.url).pathname;
export default defineConfig({
  resolve:
    process.env.CV2_05B_MANIFEST_SRC === '1'
      ? {
          alias: [
            { find: '@keyif/catalog-manifest/seed-import', replacement: src('seed-import.ts') },
            { find: /^@keyif\/catalog-manifest$/, replacement: src('index.ts') },
          ],
        }
      : {},
  test: {
    include: ['test/catalog-import.db-check.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
