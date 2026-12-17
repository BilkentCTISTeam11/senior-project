import { expect, type Page } from '@playwright/test';

/** Exercise the same local switch as the Lighting sheet. Never simulate a bound lightmap. */
export async function setLightingView(page: Page, view: 'automatic' | 'live' | 'placement'): Promise<void> {
  await waitForCanvasRoot(page);
  await page.evaluate(async (target) => {
    const loaded = performance.getEntriesByType('resource').map((entry) => entry.name)
      .find((name) => /\/src\/editor\/bake\/bake\.store\.ts(\?|$)/.test(name));
    if (!loaded) throw new Error('bake.store.ts is not loaded');
    const { useBakeStore } = await import(/* @vite-ignore */ loaded);
    useBakeStore.getState().setLightingView(target);
  }, view);
  await waitFrames(page);
}

/** Inspect the mounted light pool and actual binding, including the transition while an atlas is loading. */
export async function lightingState(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((entry) => entry.name);
    const path = resources.find((name) => /\/src\/editor\/bake\/bake\.store\.ts(\?|$)/.test(name));
    const fiber = resources.find((name) => name.includes('/@react-three_fiber.js'));
    if (!path || !fiber) return null;
    const { useBakeStore } = await import(/* @vite-ignore */ path);
    const { _roots } = await import(/* @vite-ignore */ fiber);
    const state = useBakeStore.getState();
    const scene = _roots.get(document.querySelector('canvas'))?.store.getState().scene;
    if (!scene) return null;
    const pool = scene.getObjectByName('lighting-preview');
    const sources: { id: string; kind: string; shadow: boolean; position: number[]; colour: number[]; intensity: number }[] = [];
    if (pool?.visible) for (const child of pool.children) {
      if (!child.userData.fixture || !child.visible || child.intensity <= 0) continue;
      sources.push({ id: child.userData.fixture, kind: child.type, shadow: child.castShadow, position: child.position.toArray(),
        colour: child.color.toArray(), intensity: child.intensity });
    }
    return {
      bound: Boolean(state.lightmapApplied && state.activeBake?.id && state.appliedBakeId === state.activeBake.id),
      applied: Boolean(state.lightmapApplied), live: Boolean(pool?.visible), sources, view: String(state.lightingView),
    };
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

/** Product lights have real sources. A centred halo would hide a placement regression. */
export async function expectLiveSources(page: Page): Promise<void> {
  await expect.poll(async () => (await lightingState(page))?.sources.length ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
  await expectNoHalos(page);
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
