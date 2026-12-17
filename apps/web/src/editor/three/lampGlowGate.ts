import { createContext, useContext } from 'react';
import { type BakeState, useBakeStore } from '../bake/bake.store';
import type { CameraMode } from '../editor.store';

export type LightingMode = 'placement' | 'live' | 'baked' | 'detaching';
export const LightingContext = createContext<LightingMode | null>(null);
export const LightItem = createContext<string | null>(null);

type Binding = Pick<BakeState, 'lightmapApplied' | 'signaturePending' | 'appliedBakeId'> & {
  activeBake: { id: string } | null;
};

/** A binding, including an outgoing one, owns the direct-light budget until restore() has run. */
export const lampGlowShownOf = (s: Binding): boolean =>
  s.lightmapApplied && !s.signaturePending && s.appliedBakeId !== null && s.activeBake?.id === s.appliedBakeId;

export const bakeForView = (s: BakeState) =>
  s.signaturePending || s.soloId || s.lightingView !== 'automatic' ? null : s.activeBake;

export function lightingModeFor(s: BakeState, camera: CameraMode): LightingMode {
  if (s.lightmapApplied) return lampGlowShownOf(s) && s.lightingView === 'automatic' && !s.soloId ? 'baked' : 'detaching';
  const perspective = camera === 'ORBIT' || camera === 'WALKTHROUGH' || camera === 'DOLLHOUSE' || camera === 'TOP_3D';
  return perspective && (s.lightingView !== 'placement' || s.soloId) ? 'live' : 'placement';
}

export function useLampGlowShown(): boolean {
  const mode = useContext(LightingContext);
  const item = useContext(LightItem);
  const bound = useBakeStore(lampGlowShownOf);
  const visible = useBakeStore((s) => !s.soloId || s.soloId === item);
  return visible && (mode === null ? bound : mode === 'live' || mode === 'baked');
}

/** Imperative diagnostics for the baked binding, outside a viewport. */
export function lampGlowShownNow(): boolean {
  return lampGlowShownOf(useBakeStore.getState());
}
