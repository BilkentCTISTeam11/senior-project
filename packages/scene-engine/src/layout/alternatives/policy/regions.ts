/** protectedRegions under S4.5: penetration > eps AND area > sliver for an intrusion; contact within eps passes; flat coverings never intrude. */
import type { Vec2 } from '@keyif/scene-schema';
import { S45 } from './constants';
import { convexPenetration, intersectionAreaChecked, isConvex, polygonPenetration, polygonPerimeter, shifted } from './geometry';

/** `flatCovering`: the piece is a floor covering (FLOOR anchored, product kind `rug`) of height <= S45.flatCoveringHeightM: never an intrusion. */
export interface RegionPiece { readonly id: string; readonly shape: readonly Vec2[]; readonly heightM: number; readonly flatCovering?: boolean }
/** Category slugs of floor coverings (the engine's RUG_CATEGORIES in validation.ts: rug, kilim, mat). A low height alone never makes a floor covering. */
export const FLOOR_COVERING_SLUGS: ReadonlySet<string> = new Set(['hali', 'kilim', 'paspas']);
/**
 * Flat floor covering: FLOOR anchored with product kind `rug` AND a floor-covering category slug AND at most 2 cm high. Only such a piece is walked over and
 * never an intrusion. The same rule serves routes and regions; a thin item of any other category is an ordinary obstacle.
 */
export const isFlatCovering = (p: { readonly rug: boolean; readonly slug: string; readonly dims: { readonly height: number } }): boolean =>
  p.rug && FLOOR_COVERING_SLUGS.has(p.slug) && p.dims.height <= S45.flatCoveringHeightM;

/**
 * Penetration of a piece into a region. Both convex: exact SAT. Otherwise the max convex-part penetration over the convex decompositions
 * of both polygons. The decomposition can understate the true depth, so when it reports <= eps we additionally require that SOME
 * translation of length eps (along an edge normal of either polygon) separates the two; if none does the result is uncertain. A rough
 * proxy is never the reason for a pass.
 */
function penetrationOf(piece: readonly Vec2[], region: readonly Vec2[]): { depthM: number; uncertain: boolean } {
  if (isConvex(piece) && isConvex(region)) return { depthM: convexPenetration(piece, region), uncertain: false };
  const d = polygonPenetration(piece, region);
  if (d === undefined) return { depthM: S45.epsM * 2, uncertain: true };
  if (d > S45.epsM) return { depthM: d, uncertain: false };
  for (const poly of [piece, region]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len === 0) continue;
    const nx = (q[1] - p[1]) / len, nz = (p[0] - q[0]) / len;
    for (const sgn of [1, -1]) if ((intersectionAreaChecked(shifted(piece, sgn * nx * S45.epsM, sgn * nz * S45.epsM), region) ?? Infinity) <= 1e-9 * Math.max(1, polygonPerimeter(piece))) return { depthM: d, uncertain: false };
  }
  return { depthM: S45.epsM * 2, uncertain: true };
}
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
    if (piece.flatCovering) continue;
    for (const region of regions) {
      const area = intersectionAreaChecked(piece.shape, region.polygon);
      if (area === undefined) {
        // the polygon clipper failed on overlapping footprints: the overlap cannot be measured, so the result is uncertain (never "no overlap")
        uncertain.push({ regionId: region.id, itemId: piece.id, penetrationM: 0, areaM2: 0 });
        continue;
      }
      if (area <= 0) continue;
      const pen = penetrationOf(piece.shape, region.polygon);
      const penetration = pen.depthM;
      if (penetration <= S45.epsM) continue;
      const finding = { regionId: region.id, itemId: piece.id, penetrationM: penetration, areaM2: area };
      const fixed = protectedIds.has(piece.id) && !moved.has(piece.id);
      if (pen.uncertain) uncertain.push(finding);
      else if (area > S45.sliverAreaM2) {
        if (fixed) contradictions.push({ ...finding, kind: 'protected_object_in_protected_region' });
        else intrusions.push(finding);
      }
      else uncertain.push(finding);
    }
  }
  return { intrusions, uncertain, contradictions };
}
