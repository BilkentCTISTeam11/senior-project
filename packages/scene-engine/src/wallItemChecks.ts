/**
 * Task 63 — wall-item placement checks. B: two wall items that overlap (BLOCK, `ITEM_OVERLAP` kind `wall`).
 * C: a wall item that runs into floor furniture (WARNING, kind `wall-floor`). Pure; exemptions are by category/kind,
 * never by id. Cheap rejects first (vertical band, then bounding box, then the polygon test).
 */
import type { Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from './geometry';
import type { PlacedEntry, PlacementIssue } from './validation';

/** Metres: the one tolerance of both checks. Contact thinner than this (frame on a shelf, art on a sofa back) is not an overlap. */
export const WALL_PLACEMENT_TOLERANCE = 0.02;
/** Art, mirrors and clocks that may rest on a wall shelf (bottom within 3 cm of the shelf top). */
const SHELF_ART = new Set(['tablo', 'ayna', 'duvar-saati']);
const SHELF_SLUG = 'duvar-rafi';
const SHELF_REST_TOLERANCE = 0.03;
/** Window dressing: layered over a window by design. Curtains are not checked against furniture (owner Q2). */
export const WINDOW_DRESSING = new Set(['perde', 'kornis', 'stor', 'tul']);
const OPENING_SLUGS = new Set(['kapi', 'pencere']);
/** Thin floor items never trip the wall-vs-floor warning: lamps, plants, anything smaller than this plan area (m²). */
const THIN_FLOOR_SLUGS = new Set(['lambader', 'bitki']);
const THIN_FLOOR_AREA = 0.12;
/** Radiator: warn only when furniture is closer than this to its face AND covers at least this share of its length. */
const RADIATOR_SLUG = 'petek';
export const RADIATOR_CLEARANCE = 0.1;
export const RADIATOR_COVERAGE = 0.5;

const slugOf = (e: PlacedEntry) => e.dims.categorySlug ?? '';
const unordered = (a: string, b: string, x: string, y: string) => (a === x && b === y) || (a === y && b === x);
const bottom = (e: PlacedEntry) => e.item.position.y;
const top = (e: PlacedEntry) => e.item.position.y + e.dims.height;
const band = (a: PlacedEntry, b: PlacedEntry) => Math.min(top(a), top(b)) - Math.max(bottom(a), bottom(b));

/** Layered-by-design wall pairs (interior review): by category, never by id. */
export function wallPairLayered(a: PlacedEntry, b: PlacedEntry): boolean {
  const sa = slugOf(a), sb = slugOf(b);
  if (OPENING_SLUGS.has(sa) || OPENING_SLUGS.has(sb)) return true; // OPENING_FRAME_COLLISION owns these
  if (sa === 'yatak-basligi' && ['tablo', 'duvar-aplik', 'ayna'].includes(sb)) return true;
  if (sb === 'yatak-basligi' && ['tablo', 'duvar-aplik', 'ayna'].includes(sa)) return true;
  if (unordered(sa, sb, 'duvar-aplik', 'ayna')) return true;
  // Owner Q2: window dressing is layered over whatever hangs behind it (radiator, shelf, cabinet, hood, art), and over
  // other window dressing: a sheer (tül) behind a blackout is the normal way to dress a window, and both are sold under
  // the one slug `perde`, so two curtains must not block (deploy check 2026-11-10 found such designs). Only two rails
  // in the same place still overlap.
  if (WINDOW_DRESSING.has(sa) || WINDOW_DRESSING.has(sb)) return !(sa === 'kornis' && sb === 'kornis');
  const rest = (art: PlacedEntry, shelf: PlacedEntry) =>
    SHELF_ART.has(slugOf(art)) && slugOf(shelf) === SHELF_SLUG && Math.abs(bottom(art) - top(shelf)) <= SHELF_REST_TOLERANCE;
  return rest(a, b) || rest(b, a);
}

const aabb = (c: readonly Vec2[]) => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of c) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x0, x1, z0, z1 };
};
const boxesMeet = (a: ReturnType<typeof aabb>, b: ReturnType<typeof aabb>) =>
  a.x0 <= b.x1 && b.x0 <= a.x1 && a.z0 <= b.z1 && b.z0 <= a.z1;

type Exempt = (a: PlacedEntry, b: PlacedEntry) => boolean;
const sameComposition = (a: PlacedEntry, b: PlacedEntry) =>
  a.item.compositionId !== undefined && a.item.compositionId === b.item.compositionId;

/** Issue B: optional guard that bounds pair checks (CPU) and emitted ITEM_OVERLAP issues (response size). */
export interface OverlapGuard {
  /** Called before checking a candidate pair; returns false when the pair-check CPU budget is exhausted. */
  canCheck(): boolean;
  /** Called when an overlap is detected; returns true if the issue should be emitted, false if capped. */
  recordMatch(): boolean;
}

/** B: every unordered wall pair that overlaps in plan and in height. `exempt` is the engine's run/corner/slot test. */
export function wallOverlapIssues(wallItems: readonly PlacedEntry[], exempt: Exempt, guard?: OverlapGuard): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  const boxes = wallItems.map((w) => aabb(w.corners));
  outer: for (let i = 0; i < wallItems.length; i++)
    for (let j = i + 1; j < wallItems.length; j++) {
      if (guard && !guard.canCheck()) break outer;
      const a = wallItems[i]!, b = wallItems[j]!;
      if (band(a, b) <= WALL_PLACEMENT_TOLERANCE) continue;
      if (!boxesMeet(boxes[i]!, boxes[j]!)) continue;
      if (sameComposition(a, b) || exempt(a, b) || wallPairLayered(a, b)) continue;
      if (!convexPolygonsOverlap(a.corners, b.corners)) continue;
      if (guard && !guard.recordMatch()) continue;
      issues.push({
        code: 'ITEM_OVERLAP', severity: 'BLOCK', itemIds: [a.id, b.id],
        message: `${a.dims.name ?? 'A wall item'} and ${b.dims.name ?? 'another wall item'} overlap.`,
        details: { kind: 'wall', a: a.dims.name ?? '', b: b.dims.name ?? '' },
      });
    }
  return issues;
}

/** Radiator face test in the radiator's own frame: gap to the furniture on its room side and the share of its length covered. */
function radiatorBlocked(r: PlacedEntry, f: PlacedEntry): boolean {
  const c = Math.cos(r.fp.rotationY), s = Math.sin(r.fp.rotationY);
  const local = f.corners.map(([x, z]) => {
    const dx = x - r.fp.cx, dz = z - r.fp.cz;
    return [dx * c - dz * s, dx * s + dz * c] as const; // inverse of footprintCorners' rotation
  });
  const hw = r.fp.width / 2, hd = r.fp.depth / 2;
  const centre = local.reduce((acc, [, z]) => acc + z, 0) / local.length;
  const side = centre >= 0 ? 1 : -1;
  // Distance from the radiator face (z = side*hd) to the nearest furniture point on that side; 0 when they intersect.
  const gap = Math.max(0, Math.min(...local.map(([, z]) => (z - side * hd) * side)));
  const xs = local.map(([x]) => x);
  const covered = Math.max(0, Math.min(hw, Math.max(...xs)) - Math.max(-hw, Math.min(...xs)));
  return gap < RADIATOR_CLEARANCE && covered >= RADIATOR_COVERAGE * r.fp.width;
}

/** C: wall items against non-rug floor furniture. `rug` says whether a floor entry is a rug. */
export function wallFloorIssues(
  wallItems: readonly PlacedEntry[],
  floorItems: readonly PlacedEntry[],
  isRug: (e: PlacedEntry) => boolean,
  exempt: Exempt,
  guard?: OverlapGuard,
): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  if (!wallItems.length || !floorItems.length) return issues;
  const floors = floorItems
    .filter((f) => !isRug(f) && !THIN_FLOOR_SLUGS.has(slugOf(f)) && f.fp.width * f.fp.depth >= THIN_FLOOR_AREA)
    .map((f) => ({ f, box: aabb(f.corners) }));
  outer: for (const w of wallItems) {
    const sw = slugOf(w);
    if (WINDOW_DRESSING.has(sw)) continue;
    const isRadiator = sw === RADIATOR_SLUG;
    const wbox = aabb(w.corners);
    // A radiator's face test reaches 10 cm past the footprint.
    const reach = isRadiator ? RADIATOR_CLEARANCE : 0;
    for (const { f, box } of floors) {
      if (guard && !guard.canCheck()) break outer;
      if (band(w, f) <= WALL_PLACEMENT_TOLERANCE) continue;
      if (!boxesMeet({ x0: wbox.x0 - reach, x1: wbox.x1 + reach, z0: wbox.z0 - reach, z1: wbox.z1 + reach }, box)) continue;
      if (sameComposition(w, f) || exempt(w, f)) continue;
      if (sw === 'yatak-basligi' && slugOf(f) === 'yatak') continue;
      if (isRadiator ? !radiatorBlocked(w, f) : !convexPolygonsOverlap(w.corners, f.corners)) continue;
      if (guard && !guard.recordMatch()) continue;
      issues.push({
        code: 'ITEM_OVERLAP', severity: 'WARNING', itemIds: [w.id, f.id],
        message: 'This wall item runs into furniture.',
        details: { kind: 'wall-floor', a: w.dims.name ?? '', b: f.dims.name ?? '' },
      });
    }
  }
  return issues;
}
