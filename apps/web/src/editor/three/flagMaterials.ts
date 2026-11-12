/**
 * Flags every material of a scene for update, so three re-selects its program for the CURRENT light structure (cached programs are reused, a
 * changed structure compiles). CV2-20 20b review R3: on the WebKit iPhone profile, after the lights' structure changed at run time (maps added by a
 * late arming, then a caster element left parked) the room's shell stayed undrawn until this was done; doing it WITH the structure change keeps
 * the compile inside the warm-up window, doing it later would compile at the next pick.
 */
export function flagMaterialsForUpdate(root: {
  traverse: (visit: (object: unknown) => void) => void;
}): void {
  root.traverse((object) => {
    const material = (
      object as { material?: { needsUpdate: boolean } | { needsUpdate: boolean }[] }
    ).material;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) m.needsUpdate = true;
  });
}
