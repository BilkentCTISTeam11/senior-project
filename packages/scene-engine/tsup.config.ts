import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // polygon-clipping (CJS-style default export) and earcut are bundled so web (Vite) and mobile (Metro) never resolve them.
  noExternal: ['polygon-clipping', 'earcut'],
});
