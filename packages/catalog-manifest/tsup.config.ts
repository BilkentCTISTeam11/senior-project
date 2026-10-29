import { defineConfig } from 'tsup';

export default defineConfig({
  // `seed-import` is its own entry (CV2-05b R2-3): the API and web builds never load its embedded data.
  // `variant-labels` is its own entry too (CV2-05v-5): its dictionaries are for the importer and the report tool, not for the API/web bundle.
  entry: ['src/index.ts', 'src/seed-import.ts', 'src/variant-labels.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
