import { type Page } from '@playwright/test';

/**
 * S7-07d (owner 2026-12-14): lighting is shown only in the bake. Before a bake is applied a switched-on lamp looks exactly like the same
 * lamp switched off (no glowing body, no flush disc, no halo, no hidden-LED glow). Glow assertions therefore run after this TEST-ONLY flip
 * of the lamp-glow gate (`useBakeStore.lightmapApplied`), which binds no lightmap.
 *
 * - The bake store is imported through the very `?t=`-stamped URL the app itself loaded (from the resource entries, as the editor store
 *   is in these specs); a plain `/src/editor/bake/bake.store.ts` import could be a second module instance with its own store.
 * - The flip also does what an applied bake does to the live rig: the display fill and key dim (x0.08 / x0.15, `Lights.tsx`) and the key
 *   light casts no shadow. Compare luminance only between states with the same gate.
 * - A committed edit after the flip holds the gate for the few ms its (async) bake signature takes (`signaturePending`); wait a few frames.
 *
 * Needs `keepModuleEntries` (all resource entries kept).
 */
export async function setLampGlowGate(page: Page, open: boolean): Promise<void> {
  const found = await page.evaluate(async (applied) => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => /\/src\/editor\/bake\/bake\.store\.ts(\?|$)/.test(name));
    if (!loaded) return false;
    const { useBakeStore } = await import(/* @vite-ignore */ loaded);
    useBakeStore.setState({ lightmapApplied: applied, signaturePending: false });
    return true;
  }, open);
  if (!found) throw new Error('S7-07d: the app has not loaded bake.store.ts (resource entry missing; is keepModuleEntries on?)');
}

/** The live fixture-halo instance count (the one `fixture-halos` InstancedMesh), read through the app's own R3F module. */
export async function haloCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const fiber = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => name.includes('/@react-three_fiber.js'));
    if (!fiber) return -1;
    const { _roots } = await import(/* @vite-ignore */ fiber);
    const state = _roots.get(document.querySelector('canvas'))?.store.getState();
    const mesh = state?.scene.getObjectByName('fixture-halos') as { count: number } | undefined;
    return mesh ? mesh.count : -1;
  });
}
