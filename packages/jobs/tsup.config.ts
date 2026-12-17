import { defineConfig } from 'tsup';

export default defineConfig({
  // `photo-model` (OC-10a) is its own entry: it needs zod, and the root entry must stay a single file without it.
  entry: { index: 'src/index.ts', 'photo-model': 'src/photo-model.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
