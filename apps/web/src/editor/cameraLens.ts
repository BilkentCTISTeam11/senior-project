import { create } from 'zustand';

/**
 * v1-7a: the lens panel's link to the 3D rig, which owns the camera. The rig registers how a change is applied and publishes a readout
 * while the panel is open. View state only: never in the scene, the undo history or the dirty flag (saving a camera stores it).
 */
export type LensChange =
  | { kind: 'focal'; mm: number }
  /** Eye height above the floor under it, metres. */
  | { kind: 'height'; metres: number }
  | { kind: 'correction'; on: boolean }
  /** The stored sign: positive = the frame moves down. */
  | { kind: 'shift'; shift: number }
  /** The default lens (50 degrees) without correction; the eye stays. */
  | { kind: 'reset' };
export type LensResult = 'OK' | 'TOO_STEEP' | 'UNAVAILABLE';

export interface LensReadout {
  focalMm: number;
  heightM: number;
  minHeightM: number;
  maxHeightM: number;
  /** The eye is above the ceiling over it (the default 3D view). */
  aboveCeiling: boolean;
  /** The eye is outside the walls, where Render refuses it. */
  outside: boolean;
  /** How far the view looks down (up: negative), whole degrees. */
  tiltDeg: number;
  /** Null: correction is off. */
  shift: number | null;
  /** False while the camera flies; the other values are then the last ones. */
  ready: boolean;
}

/** Null: no lens to show (another view, inspect, no rig). */
export const useCameraLens = create<{ readout: LensReadout | null }>(() => ({ readout: null }));

/** Publishes a readout; a call with the same values writes nothing. */
export function publishLens(next: LensReadout | null): void {
  const now = useCameraLens.getState().readout;
  if (now === next) return;
  if (now && next && (Object.keys(next) as (keyof LensReadout)[]).every((key) => now[key] === next[key])) return;
  useCameraLens.setState({ readout: next });
}

let apply: ((change: LensChange) => LensResult) | null = null;
export function registerLens(fn: (change: LensChange) => LensResult): () => void {
  apply = fn;
  return () => {
    if (apply !== fn) return;
    apply = null;
    publishLens(null);
  };
}
export const applyLens = (change: LensChange): LensResult => apply?.(change) ?? 'UNAVAILABLE';

/** The panel ships behind a build flag; stored corrected cameras restore and render without it. */
export const cameraLensEnabled = (flag: string | undefined = import.meta.env.VITE_CAMERA_LENS as string | undefined): boolean => flag === '1';
