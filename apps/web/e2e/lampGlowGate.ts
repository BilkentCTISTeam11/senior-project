import { expect, type Page } from '@playwright/test';

/**
 * S7-07d (owner 2026-12-14): lighting is shown only in the bake. Before a bake is applied a switched-on lamp looks exactly like the same
 * lamp switched off (no glowing body, no flush disc, no halo, no hidden-LED glow). Glow assertions therefore run after this TEST-ONLY flip
 * of the lamp-glow gate (`useBakeStore.lightmapApplied`), which binds no lightmap.
 *
 * - The bake store is imported through the very `?t=`-stamped URL the app itself loaded (from the resource entries, as the editor store
 *   is in these specs); a plain `/src/editor/bake/bake.store.ts` import could be a second module instance with its own store.
 * - The flip also does what an applied bake does to the live rig: the display fill and key dim (x0.08 / x0.15, `Lights.tsx`) and the key
 *   light casts no shadow. Compare luminance only between states with the same gate.
 * - The gate is also closed while the bake signature is pending (`signaturePending`: a committed edit, or a drag in a baked room) and
 *   while the bound bake (`appliedBakeId`) is not the active one; the flip clears the first and binds the active bake's id (null without
 *   one). A committed edit after the flip holds the gate for the few ms its (async) signature takes: wait a few frames.
 * - Review 2: `BakeLightmapLayer` mounts with the canvas, after the editor DOM is visible, and resets `lightmapApplied` to false. The flip
 *   waits for the canvas root and a few frames first, and reads the flag again a few frames later: a reset fails loudly here instead of
 *   as a luminance mismatch later.
 *
 * Needs `keepModuleEntries` (all resource entries kept).
 */
export async function setLampGlowGate(page: Page, open: boolean): Promise<void> {
  await waitForCanvasRoot(page);
  await waitFrames(page, 6);
  const found = await page.evaluate(async (applied) => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => /\/src\/editor\/bake\/bake\.store\.ts(\?|$)/.test(name));
    if (!loaded) return false;
    const { useBakeStore } = await import(/* @vite-ignore */ loaded);
    const active = useBakeStore.getState().activeBake as { id: string } | null;
    useBakeStore.setState({ lightmapApplied: applied, signaturePending: false, appliedBakeId: applied ? (active?.id ?? null) : null });
    return true;
  }, open);
  if (!found) throw new Error('S7-07d: the app has not loaded bake.store.ts (resource entry missing; is keepModuleEntries on?)');
  await waitFrames(page, 4);
  const now = await lampGlowFlag(page);
  if (now !== open) throw new Error(`S7-07d: the lamp-glow gate was reset to ${String(now)} after the test flip to ${String(open)} (BakeLightmapLayer mounted late?)`);
}

/** The bake store's `lightmapApplied` now (null when the module is not loaded). */
async function lampGlowFlag(page: Page): Promise<boolean | null> {
  return page.evaluate(async () => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => /\/src\/editor\/bake\/bake\.store\.ts(\?|$)/.test(name));
    if (!loaded) return null;
    const { useBakeStore } = await import(/* @vite-ignore */ loaded);
    return useBakeStore.getState().lightmapApplied as boolean;
  });
}

/** Resolves after `count` animation frames of the page. */
export async function waitFrames(page: Page, count = 6): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    count,
  );
}

/** Waits until the R3F root of the editor canvas exists (the app's own R3F module, from the resource entries). */
export async function waitForCanvasRoot(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const fiber = performance
            .getEntriesByType('resource')
            .map((entry) => entry.name)
            .find((name) => name.includes('/@react-three_fiber.js'));
          const canvas = document.querySelector('canvas');
          if (!fiber || !canvas) return false;
          const { _roots } = await import(/* @vite-ignore */ fiber);
          return !!_roots.get(canvas)?.store.getState().scene;
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/**
 * The live fixture-halo instance count (the one `fixture-halos` InstancedMesh), read through the app's own R3F module; -1 without a root
 * or the mesh. Read it with `expect.poll` (or `expectNoHalos`): the InstancedMesh count is its capacity until its first frame.
 */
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

/** S7-07d: no halo is drawn: the count reaches 0 and stays 0 over a few more frames. */
export async function expectNoHalos(page: Page): Promise<void> {
  await expect.poll(() => haloCount(page), { timeout: 15_000 }).toBe(0);
  await waitFrames(page, 6);
  expect(await haloCount(page)).toBe(0);
}

/** S7-07d: at least one halo is drawn (polled: the count follows the gate in the frame loop). */
export async function expectHalos(page: Page): Promise<void> {
  await expect.poll(() => haloCount(page), { timeout: 15_000 }).toBeGreaterThan(0);
}

/** The products the editor store holds (through the app's own `editor.store.ts` module); [] before it is loaded. */
export async function editorProductIds(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .find((name) => /\/src\/editor\/editor\.store\.ts(\?|$)/.test(name));
    if (!loaded) return [];
    const { useEditorStore } = await import(/* @vite-ignore */ loaded);
    return Object.keys(useEditorStore.getState().products ?? {});
  });
}
