import { defineConfig } from 'tsup';

export default defineConfig({
  // `seed-import` is its own entry (CV2-05b R2-3): the API and web builds never load its embedded data.
  // `variant-labels` is its own entry too (CV2-05v-5): its dictionaries are for the importer and the report tool, not for the API/web bundle.
  // `family-attach` is the CV2-05v-6b attach planner: importer-only (it embeds the seed data through `seed-import`).
  // `bulk-import` is the CV2-05f3 wave-1 planner: importer-only like `family-attach` (it embeds the seed data and the bulk role table).
  // `cv216-overlays` is the CV2-16a overlay entry (the API categories controller loads it): it embeds only the overlays and the base role
  // tables (`cv216-data.ts`), never `seed-data.ts`.
  // `cv222-overlays` and `catalog-gated` (CV2-22): the CV2-22 overlay entry and the one gate list (CV2-16a 15 + CV2-22 28) the categories controller loads;
  // they embed the three CV2-22 files (`cv222-data.ts`) and the `cv216-overlays` entry, never `seed-data.ts`.
  // `surface-spec` (CV2-16b1a) is the shared surface rule set: the API loads it, so it embeds nothing but zod.
  // `surface-import` is the CV2-16b1a surface record schema, frozen set and planner: importer-only (it embeds the paint palette, the
  // frozen set and the CV2-16 overlays).
  // `object-import` is the CV2-16c1 object record schema, frozen set, verify rules and planner: importer-only (it embeds the frozen
  // object set and the CV2-16 overlays).
  // `slug-refold` (CV2-17) is the refold planner: importer-only (it embeds the frozen surface sets through `surface-import`).
  // `tr-fold` (CV2-17) is the shared Turkish slug fold: the API loads it, so it has zero imports and embeds nothing.
  // `opening-delta` (CV2-16d1) is the opening seed-delta verifier and price overlay: importer-only (it embeds the seed data through `seed-import`).
  // `opening-g1a` (CV2-16g1a) is the G1a door tables, copy, prices, families and sources builder: pure, embeds nothing (the inspector and the sources script load it).
  // `opening-g2a` (CV2-16g2a) is the G2a PVC window and balcony door tables, copy, prices, families and sources builder: pure like `opening-g1a`.
  // `opening-g1b` (CV2-16g1b) is the G1b sliding door (barn, pocket, sürme) tables, copy, prices, families and sources builder: pure like `opening-g1a`.
  // `opening-g3a` (CV2-16g3a) is the G3a curtain tables, copy, prices, families and sources builder: pure like `opening-g1a`.
  // `curtain-types-g3a` (CV2-21 21a0) is the frozen modelKey -> curtain type map of the 33 G3a curtains: pure, its own entry keeps `dist/index.*` under its size cap.
  // `opening-sets` (CV2-16g3a) is the pure set registry (`OPENING_SETS`): g1a doors, g1b sliding doors, g2a PVC windows and balcony doors and g3a curtains; the inspector, importer and wrapper select a set through it.
  // `new-room-defaults` (CV2-19 C) derives the three new-room default product ids; its own entry keeps `dist/index.*` under its size cap.
  // `r4-freeze` is the CV2-05f2d freeze/acceptance core: local tooling only (it embeds the seed data through `bulk-import`), so the freeze code stays out of `dist/index.*`.
  entry: [
    'src/index.ts',
    'src/seed-import.ts',
    'src/variant-labels.ts',
    'src/family-attach.ts',
    'src/bulk-import.ts',
    'src/r4-freeze.ts',
    'src/cv216-overlays.ts',
    'src/cv222-overlays.ts',
    'src/catalog-gated.ts',
    'src/surface-spec.ts',
    'src/surface-import.ts',
    'src/object-import.ts',
    'src/tr-fold.ts',
    // `display-only` (S5): the licence vendor/source constants and the test-listing pattern; the API and importer load it, zero imports.
    'src/display-only.ts',
    'src/slug-refold.ts',
    'src/opening-delta.ts',
    'src/opening-g1a.ts',
    'src/opening-g1b.ts',
    'src/opening-g2a.ts',
    'src/opening-g3a.ts',
    'src/opening-sets.ts',
    'src/curtain-types-g3a.ts',
    'src/new-room-defaults.ts',
  ],
  format: ['esm', 'cjs'],
  // Every entry is self-contained (as the CJS output always was): ESM code splitting would move the seed data that `seed-import` and
  // `family-attach` share into a chunk, and the package-size tests assert the data sits in the `seed-import` entry itself.
  splitting: false,
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
