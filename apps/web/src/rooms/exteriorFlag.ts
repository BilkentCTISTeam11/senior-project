/**
 * The ONE `?exterior=1` flag of the P3-9 exterior (spec section 8, S6), in a module without three.js so the home page can read it without pulling the
 * overview's chunk: the exterior SKIN (the overview's outside stage, `homeEnvelopeMeshes.ts`) and the "Dış görünüm" CARD (the home page, its only
 * preview is that skin) both ask `exteriorSkinWanted`, so they always appear together. Off, the overview's output is exactly what it was.
 * `EXTERIOR_SKIN_DEFAULT` is what an address without the flag means: flip it to roll the exterior out (`?exterior=0` then still turns it off).
 * TODO(P3-gates.md): measure on the phone what the `scene.fog` toggle at the stage boundary costs (it recompiles every lit material) before the default is flipped.
 */
export const EXTERIOR_SKIN_DEFAULT = false;
export const exteriorSkinWanted = (search: string): boolean => {
  const flag = new URLSearchParams(search).get('exterior');
  return flag === '1' ? true : flag === '0' ? false : EXTERIOR_SKIN_DEFAULT;
};
