import { defineConfig } from 'tsup';

export default defineConfig({
  // `blueprint` (OC-01) is its own entry: it is not part of what the web and mobile bundles import from the root.
  entry: { index: 'src/index.ts', blueprint: 'src/blueprint/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // polygon-clipping (CJS-style default export) and earcut are bundled so web (Vite) and mobile (Metro) never resolve them.
  noExternal: ['polygon-clipping', 'earcut'],
});
