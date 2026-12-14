import { useBakeStore } from '../bake/bake.store';

/**
 * S7-07d (owner 2026-12-14): lighting is shown only in the bake. The one definition of the lamp-glow gate: a switched-on lamp
 * (its glow, flush disc and halo) and the hidden LED glow show only while a bake's lightmap is applied (`lightmapApplied`, also in
 * TOP_DOWN and with v1 bakes, where the baked camera is inactive). Before that, an on lamp looks exactly like the same lamp off.
 * Render and the bake are not gated: they classify emitters by the ungated base (`fixtureGlowBase`) and scene data.
 * Review should-fix 2 and review 2: closed too
 *  - while the live signature is pending (`signaturePending`: a committed edit that changed the signature input, or a drag in a baked
 *    room), so a lamp switched on or moved there does not glow over the old baked light;
 *  - while the bound bake is not the `activeBake` (`appliedBakeId`): the signature resolved to another bake (or none) and the layer has
 *    not unbound or rebound yet.
 * A test that sets only `lightmapApplied` (no bake, no bound id) opens it: null matches null.
 */
export const lampGlowShownOf = (s: {
  lightmapApplied: boolean;
  signaturePending: boolean;
  appliedBakeId: string | null;
  activeBake: { id: string } | null;
}): boolean => s.lightmapApplied && !s.signaturePending && (s.activeBake?.id ?? null) === s.appliedBakeId;

export function useLampGlowShown(): boolean {
  return useBakeStore(lampGlowShownOf);
}

/** The gate outside React (tests, imperative readers). */
export function lampGlowShownNow(): boolean {
  return lampGlowShownOf(useBakeStore.getState());
}
