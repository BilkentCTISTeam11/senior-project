/** protectedRegions under S4.5: penetration > eps AND area > sliver for an intrusion; contact within eps passes; flat coverings never intrude. */
import type { Vec2 } from '@keyif/scene-schema';
import { polygonIntersectionArea } from '../../../stairOverlap';
import { S45 } from './constants';
import { convexPenetration, isConvex } from './geometry';

export interface RegionPiece { readonly id: string; readonly shape: readonly Vec2[]; readonly heightM: number }
export interface RegionFinding { readonly regionId: string; readonly itemId: string; readonly penetrationM: number; readonly areaM2: number }
export interface RegionVerdict {
  readonly intrusions: readonly RegionFinding[];
  readonly uncertain: readonly RegionFinding[];
  /** A protected object that did not move and already lies inside an explicitly protected region: the two instructions contradict each other. */
  readonly contradictions: readonly (RegionFinding & { readonly kind: 'protected_object_in_protected_region' })[];
  /** Slivers of unmoved protected objects are uncertain, never a contradiction. */
}

export function protectedRegionVerdict(
  pieces: readonly RegionPiece[], regions: readonly { readonly id: string; readonly polygon: readonly Vec2[] }[],
  protectedIds: ReadonlySet<string>, moved: ReadonlySet<string>,
): RegionVerdict {
  const intrusions: RegionFinding[] = [], uncertain: RegionFinding[] = [], contradictions: (RegionFinding & { kind: 'protected_object_in_protected_region' })[] = [];
  for (const piece of pieces) {
    if (piece.heightM <= S45.flatCoveringHeightM) continue;
    for (const region of regions) {
      const area = polygonIntersectionArea(piece.shape, region.polygon);
      if (area <= 0) continue;
      const penetration = isConvex(region.polygon) && isConvex(piece.shape) ? convexPenetration(piece.shape, region.polygon)
        // non-convex region: mean depth of the overlap along the footprint's longest edge (conservative proxy; documented)
        : area / Math.max(...piece.shape.map((p, i) => Math.hypot(p[0] - piece.shape[(i + 1) % piece.shape.length]![0], p[1] - piece.shape[(i + 1) % piece.shape.length]![1])));
      if (penetration <= S45.epsM) continue;
      const finding = { regionId: region.id, itemId: piece.id, penetrationM: penetration, areaM2: area };
      const fixed = protectedIds.has(piece.id) && !moved.has(piece.id);
      if (area > S45.sliverAreaM2) (fixed ? contradictions.push({ ...finding, kind: 'protected_object_in_protected_region' }) : intrusions.push(finding));
      else uncertain.push(finding);
    }
  }
  return { intrusions, uncertain, contradictions };
}
