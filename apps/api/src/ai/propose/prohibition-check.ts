import { footprintCorners, footprintOf, itemDims, polygonDistance, type Prohibition, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';

/**
 * S1.2.1: the flag-independent last line of the user's prohibitions. The layout objective enforces them only inside the experimental
 * selector pool (AI_HIERARCHICAL_LAYOUT=experimental); production runs the legacy path, so the pipeline measures the FINAL scene here
 * and, on a breach, returns the start poses (`PROHIBITED_BY_USER`). Pure; measures the same quantities as the engine's
 * `prohibitionBreach` (footprint gap to the reference, movement along a direction, an unchanged pose), 5 mm threshold.
 */
export const PROHIBITION_PROGRESS_M = 0.005;
const POSE_EPS_M = 1e-6;
const POSE_EPS_RAD = 1e-6;

export interface ProhibitionCheck {
  baseline: SceneDocument;
  final: SceneDocument;
  /** The targeted items (what rests on them is held with them, so it is checked as well). */
  targetIds: Iterable<string>;
  prohibitions: readonly Prohibition[];
  /** Fixed references the request names (`moveReferenceItemId(s)`), used by notCloser / notFarther without their own reference. */
  referenceIds: readonly string[];
  products: ReadonlyMap<string, ProductDims>;
  floorPolygon: readonly Vec2[];
  /** Camera heading (rotationY convention) for view-frame directions; without it those cannot be measured. */
  heading?: number;
}

const byId = (scene: SceneDocument) => new Map(scene.items.map((i) => [i.id, i]));
const poseChanged = (a: PlacedItem, b: PlacedItem) =>
  Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z) > POSE_EPS_M || Math.abs(a.position.y - b.position.y) > POSE_EPS_M
  || Math.abs(a.rotationY - b.rotationY) > POSE_EPS_RAD || a.anchor !== b.anchor || a.wallIndex !== b.wallIndex || a.parentItemId !== b.parentItemId;

function direction(d: string, heading: number | undefined): Vec2 | undefined {
  switch (d) {
    case 'north': return [0, -1];
    case 'south': return [0, 1];
    case 'east': return [1, 0];
    case 'west': return [-1, 0];
  }
  if (heading === undefined) return undefined;
  const fwd: Vec2 = [Math.sin(heading), Math.cos(heading)];
  switch (d) {
    case 'forward': return fwd;
    case 'backward': return [-fwd[0], -fwd[1]];
    case 'right': return [-Math.cos(heading), Math.sin(heading)];
    case 'left': return [Math.cos(heading), -Math.sin(heading)];
  }
  return undefined;
}

/** The first prohibition the final scene breaches, as a short label; undefined when none (or when it cannot be measured). */
export function finalProhibitionBreach(c: ProhibitionCheck): string | undefined {
  if (!c.prohibitions.length) return undefined;
  const before = byId(c.baseline), after = byId(c.final);
  const gap = (scene: Map<string, PlacedItem>, a: string, b: string): number | undefined => {
    const x = scene.get(a), y = scene.get(b);
    const dx = x && itemDims(x, c.products), dy = y && itemDims(y, c.products);
    if (!x || !y || !dx || !dy) return undefined;
    return polygonDistance(footprintCorners(footprintOf(x, dx, c.floorPolygon as Vec2[])), footprintCorners(footprintOf(y, dy, c.floorPolygon as Vec2[])));
  };
  for (const id of c.targetIds) {
    const start = before.get(id), now = after.get(id);
    if (!start || !now) continue;
    for (const p of c.prohibitions) {
      if (p.kind === 'noMove') { if (poseChanged(start, now)) return 'noMove'; continue; }
      if (p.kind === 'notDirection') {
        const u = direction(p.direction, c.heading);
        if (u && (now.position.x - start.position.x) * u[0] + (now.position.z - start.position.z) * u[1] > PROHIBITION_PROGRESS_M) return `notDirection:${p.direction}`;
        continue;
      }
      for (const ref of (p.referenceId ? [p.referenceId] : c.referenceIds).filter((r) => r !== id)) {
        const g0 = gap(before, id, ref), g1 = gap(after, id, ref);
        if (g0 === undefined || g1 === undefined) continue;
        if (p.kind === 'notCloser' ? g0 - g1 > PROHIBITION_PROGRESS_M : g1 - g0 > PROHIBITION_PROGRESS_M) return `${p.kind}:${ref}`;
      }
    }
  }
  return undefined;
}
