import { defineConfig } from 'tsup';

export default defineConfig({
  // `seed-import` is its own entry (CV2-05b R2-3): the API and web builds never load its embedded data.
  entry: ['src/index.ts', 'src/seed-import.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
