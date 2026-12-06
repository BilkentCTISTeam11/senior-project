/** carried under S4.5: which relations exist (scene links, trusted declarations, geometric support) and the rigid-motion verdict. */
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { S45 } from './constants';
import { convexContains, intersectionAreaChecked, isConvex, polyArea, polygonPerimeter } from './geometry';

export interface SupportPiece { readonly item: PlacedItem; readonly shape: readonly Vec2[]; readonly heightM: number }

/**
 * Is `inner` inside `host` (within eps)? Convex host: exact half-plane test. Non-convex host: the overlap area must cover the child's footprint up to a
 * tolerance of min(eps * perimeter, 0.5 % of the child's area): an eps strip along the whole perimeter alone would let an elongated child with a large
 * overhang count as "inside" (a 3 m x 1 cm strip has a 6 mm tolerance, which is 20 % of its area). 'unknown' when the polygon clipper failed.
 * A child that rests on two hosts is reported against BOTH (it must then travel rigidly with each host that moves: the stricter reading, which fails closed).
 */
function contains(host: readonly Vec2[], inner: readonly Vec2[]): 'yes' | 'no' | 'unknown' {
  if (isConvex(host)) return convexContains(host, inner, S45.epsM) ? 'yes' : 'no';
  const area = intersectionAreaChecked(host, inner);
  if (area === undefined) return 'unknown';
  const childArea = Math.abs(polyArea(inner));
  return area >= childArea - Math.min(S45.epsM * polygonPerimeter(inner), 0.005 * childArea) ? 'yes' : 'no';
}

/**
 * Geometric support (baseline): the child is not floor-anchored, its footprint lies inside the host's top surface and its base rests on the host top
 * (within eps). A flat rug therefore never carries a floor-standing table (that one is FLOOR anchored with base 0, the rug top is 0.02).
 * `uncertain` lists (child -> hosts) pairs whose containment could not be decided (clipper failure): the caller must treat them as uncertain carry.
 */
export function geometricHostsDetailed(pieces: ReadonlyMap<string, SupportPiece>): { hosts: Map<string, string[]>; uncertain: Map<string, string[]> } {
  const hosts = new Map<string, string[]>(), uncertain = new Map<string, string[]>();
  for (const [childId, child] of pieces) {
    if (child.item.anchor === 'FLOOR') continue;
    for (const [hostId, host] of pieces) {
      if (hostId === childId) continue;
      const top = host.item.position.y + host.heightM;
      if (Math.abs(child.item.position.y - top) > S45.epsM) continue;
      const inside = contains(host.shape, child.shape);
      if (inside === 'yes') hosts.set(childId, [...(hosts.get(childId) ?? []), hostId]);
      else if (inside === 'unknown') uncertain.set(childId, [...(uncertain.get(childId) ?? []), hostId]);
    }
  }
  return { hosts, uncertain };
}
export function geometricHosts(pieces: ReadonlyMap<string, SupportPiece>): Map<string, string[]> { return geometricHostsDetailed(pieces).hosts; }

export type RigidVerdict = 'pass' | 'fail' | 'uncertain';
/** pass <= 1 mm, fail > 5 mm, uncertain between (rotation likewise in rad). */
export function rigidVerdict(positionDevM: number, rotationDevRad: number): RigidVerdict {
  if (positionDevM > S45.carryFailM || rotationDevRad > S45.carryFailRad) return 'fail';
  if (positionDevM > S45.carryPassM || rotationDevRad > S45.carryPassRad) return 'uncertain';
  return 'pass';
}
