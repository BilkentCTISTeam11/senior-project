import type { Vec2 } from '@keyif/scene-schema';
import type { CaptureArchitecture, CaptureFloorEdge, CaptureFloorLevels, CaptureFloorRegion } from '../types';

/** Synthetic `architecture` blocks built from described rooms (LV-3 §8); never a real scan. Processed frame = world frame of `sampleScanV2` (5 x 4 m). */
export const rectangle = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

export const edge = (a: Vec2, b: Vec2, patch: Partial<CaptureFloorEdge> = {}): CaptureFloorEdge =>
  ({ a, b, rms: 0.01, observed: 0.9, riser: 0.3, toElevation: 0, ...patch });

export function region(polygon: Vec2[], elevation: number, patch: Partial<CaptureFloorRegion> = {}): CaptureFloorRegion {
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  return {
    elevation, mad: 0.004, polygon, holes: [], area: (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs)),
    samples: 4000, coverage: 0.95, edges: [], wallContact: 0.5, objectOverlap: 0, floorBeneath: 0, reachable: true, confidence: 'HIGH', ...patch,
  };
}

export function floorLevels(regions: CaptureFloorRegion[], patch: Partial<CaptureFloorLevels> = {}): CaptureFloorLevels {
  return {
    analysis: 'lv2-1', baseOffset: 0, noiseMad: 0.004, coverage: 0.9, unplaced: false,
    levels: [{ elevation: 0, mad: 0.004, area: 12 }], regions, ramps: [], belowResolution: 0, unknown: [], boxChecks: [], ...patch,
  };
}

export function architecture(floor: CaptureFloorLevels | undefined, patch: Partial<CaptureArchitecture> = {}): CaptureArchitecture {
  return {
    version: 1, frame: 'processed',
    sampling: { cell: 0.05, stride: 3, frames: 900, seconds: 80, reducedRateSeconds: 0, segments: 1, cellCapHit: false },
    alignment: { applied: 'walls', wallPeak: 0.02, wallMad: 0.01, matchedFraction: 0.9, degenerate: false, floorY: 0, floorYSession: 0, liveToProcessedDy: 0, floorDelta: 0 },
    ...(floor ? { floor } : {}), ...patch,
  };
}

/** The salon: the raised side east of x = 3, wall to wall (z 0 to 4), 30 cm, the step line observed 3.9 m of 4. */
export const salonStep = (elevation = 0.3) => region(rectangle(3, 0, 5, 4), elevation, {
  edges: [edge([3, 0.05], [3, 3.95])], wallContact: 0.6,
});
