/** carried under S4.5: which relations exist (scene links, trusted declarations, geometric support) and the rigid-motion verdict. */
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { S45 } from './constants';
import { convexContains } from './geometry';

export interface SupportPiece { readonly item: PlacedItem; readonly shape: readonly Vec2[]; readonly heightM: number }

/**
 * Geometric support (baseline): the child is not floor-anchored, its footprint lies inside the host's top surface (within eps) and its base
 * rests on the host top (within eps). A flat rug therefore never carries a floor-standing table (that one is FLOOR anchored with base 0, the rug top is 0.02).
 */
export function geometricHosts(pieces: ReadonlyMap<string, SupportPiece>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [childId, child] of pieces) {
    if (child.item.anchor === 'FLOOR') continue;
    for (const [hostId, host] of pieces) {
      if (hostId === childId) continue;
      const top = host.item.position.y + host.heightM;
      if (Math.abs(child.item.position.y - top) > S45.epsM) continue;
      if (!convexContains(host.shape, child.shape, S45.epsM)) continue;
      out.set(childId, [...(out.get(childId) ?? []), hostId]);
    }
  }
  return out;
}

export type RigidVerdict = 'pass' | 'fail' | 'uncertain';
/** pass <= 1 mm, fail > 5 mm, uncertain between (rotation likewise in rad). */
export function rigidVerdict(positionDevM: number, rotationDevRad: number): RigidVerdict {
  if (positionDevM > S45.carryFailM || rotationDevRad > S45.carryFailRad) return 'fail';
  if (positionDevM > S45.carryPassM || rotationDevRad > S45.carryPassRad) return 'uncertain';
  return 'pass';
}
