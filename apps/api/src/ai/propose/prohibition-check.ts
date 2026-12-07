import { footprintCorners, footprintOf, itemDims, itemOpeningGap, polygonDistance, type Prohibition, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';

/**
 * S1.2.1: the flag-independent last line of the user's prohibitions. The layout objective enforces them only inside the experimental
 * selector pool (AI_HIERARCHICAL_LAYOUT=experimental); production runs the legacy path, so the pipeline measures the FINAL scene here
 * and, on a breach, returns the start poses (`PROHIBITED_BY_USER`). Pure; measures the same quantities as the engine's
 * `prohibitionBreach` (footprint gap to the reference, movement along a direction, an unchanged pose), 5 mm threshold.
 */
export const PROHIBITION_PROGRESS_M = 0.005;
const POSE_EPS_M = 1e-6;
/** `noMove { turnOk }`: the most a turn-only target may translate (matches the engine objective). */
const TURN_ONLY_TRANSLATION_M = 1e-3;
const POSE_EPS_RAD = 1e-6;

export interface ProhibitionCheck {
  baseline: SceneDocument;
  final: SceneDocument;
  /** The targeted items (what rests on them is held with them, so it is checked as well). */
  targetIds: Iterable<string>;
  prohibitions: readonly Prohibition[];
  /** Fixed references the request names (`moveReferenceItemId(s)`), used by notCloser / notFarther without their own reference. */
  referenceIds: readonly string[];
  /** FIX-01 Part 7: the wall openings the request names, and the room (its openings + floor) to measure them in. */
  openingIds?: readonly string[];
  room?: Parameters<typeof itemOpeningGap>[0];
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

interface ProhibitionVerdict {
  itemId: string;
  index: number;
  status: 'satisfied' | 'unmet' | 'unverified';
  label: string;
}

/** An unmeasurable prohibition must not be treated as satisfied by a changed scene. */
export function checkFinalProhibitions(c: ProhibitionCheck): ProhibitionVerdict[] {
  if (!c.prohibitions.length) return [];
  const before = byId(c.baseline), after = byId(c.final);
  const gap = (scene: Map<string, PlacedItem>, a: string, b: string): number | undefined => {
    const x = scene.get(a), y = scene.get(b);
    const dx = x && itemDims(x, c.products), dy = y && itemDims(y, c.products);
    if (!x || !y || !dx || !dy) return undefined;
    return polygonDistance(footprintCorners(footprintOf(x, dx, c.floorPolygon as Vec2[])), footprintCorners(footprintOf(y, dy, c.floorPolygon as Vec2[])));
  };
  return [...c.targetIds].flatMap(itemId => c.prohibitions.map((p, index): ProhibitionVerdict => {
    const start = before.get(itemId), now = after.get(itemId);
    const result = (status: ProhibitionVerdict['status'], label: string = p.kind): ProhibitionVerdict => ({ itemId, index, status, label });
    if (!start || !now) return result('unverified');
    const changed = poseChanged(start, now);
    if (p.kind === 'noMove') {
      const translated = Math.hypot(now.position.x - start.position.x, now.position.z - start.position.z) > TURN_ONLY_TRANSLATION_M || now.anchor !== start.anchor;
      return result((p.turnOk ? translated : changed) ? 'unmet' : 'satisfied');
    }
    if (p.kind === 'notDirection') {
      const dx = now.position.x - start.position.x, dz = now.position.z - start.position.z;
      if (Math.hypot(dx, dz) <= POSE_EPS_M) return result('satisfied');
      const u = direction(p.direction, c.heading);
      if (!u) return result('unverified', `notDirection:${p.direction}`);
      return dx * u[0] + dz * u[1] > PROHIBITION_PROGRESS_M
        ? result('unmet', `notDirection:${p.direction}`) : result('satisfied');
    }
    const refs = (p.openingId ? [] : p.referenceId ? [p.referenceId] : c.referenceIds).filter(r => r !== itemId);
    const openings = c.room ? (p.openingId ? [p.openingId] : p.referenceId ? [] : c.openingIds ?? []) : [];
    let unknown = !refs.length && !openings.length;
    for (const openingId of openings) {
      const g0 = itemOpeningGap(c.room!, c.products, start, openingId), g1 = itemOpeningGap(c.room!, c.products, now, openingId);
      if (g0 === undefined || g1 === undefined) { unknown = true; continue; }
      if (p.kind === 'notCloser' ? g0 - g1 > PROHIBITION_PROGRESS_M : g1 - g0 > PROHIBITION_PROGRESS_M) return result('unmet', `${p.kind}:${openingId}`);
    }
    for (const ref of refs) {
      const g0 = gap(before, itemId, ref), g1 = gap(after, itemId, ref);
      if (g0 === undefined || g1 === undefined) { unknown = true; continue; }
      if (p.kind === 'notCloser' ? g0 - g1 > PROHIBITION_PROGRESS_M : g1 - g0 > PROHIBITION_PROGRESS_M) {
        return result('unmet', `${p.kind}:${ref}`);
      }
    }
    return result(unknown && changed ? 'unverified' : 'satisfied');
  }));
}

/** Compatibility helper for callers interested only in a proven breach. */
export function finalProhibitionBreach(c: ProhibitionCheck): string | undefined {
  return checkFinalProhibitions(c).find(v => v.status === 'unmet')?.label;
}
