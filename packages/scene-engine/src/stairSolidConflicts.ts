import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { HomeStair } from './homeStairs';
import { stairMesh } from './stairs';
import { railingsMesh } from './stairRailings';
import { convexBetweenRings } from './meshBuilder';
import { convexSolidBounds, intersectConvexSolids, intersectSolidSurface, type ConvexSolid } from './stairConvexSolids';
import { polygonIsConvex, solidBoundsOverlap, solidPrismBounds, STAIR_SOLID_EPSILON, type SolidBounds, type SolidPrism, type SolidWitness } from './stairSolidPrimitives';

/**
 * Canonical stair solid-conflict classifier (E22d D1). Never interpret UNRESOLVED as clear.
 *
 * What is tested, and how:
 * - Volumes (positive-volume SAT, 1 mm linear tolerance): every convex solid the real meshes emit through their solid sink
 *   (open-riser treads and winder treads 0.04 m, mid landings 0.15 m, railing/baluster/newel/bracket bodies, well column and infill),
 *   the closed-riser flight profiles (exact extrusions from `baseY`, stairs.ts stairMesh) and closed winder bodies (base to tread).
 * - Surfaces (true zero-thickness triangles, no invented thickness): every triangle of the stair, well and railing meshes. A
 *   triangle conflicts only where positive area lies inside an obstacle inset by the same 1 mm, so touching is not a conflict.
 *   Radial (spiral/helical) steps and closed-riser shells are modelled as such shells, so surfaces are their complete model.
 * - Obstacles are exact convex prisms supplied by the caller (wall cells, columns, shared bodies). Provenance is kept: the stair's
 *   own well/newel solids are part of the stair and are never registered as obstacles by the callers.
 * A thin obstacle lying wholly inside a surface-only shell (radial steps, open-riser undersides) crosses no surface and is not
 * reported; this is the single documented limit of the surface model.
 * UNRESOLVED is returned only when the stair or an obstacle cannot be evaluated (malformed or non-finite geometry, a thrown solid).
 */
export type StairSolidStatus = 'CLEAR' | 'CONFIRMED_MODEL_INTERSECTION' | 'UNRESOLVED_EVIDENCE';
export interface StairSolidObstacle {
  spaceId: string;
  obstacleId: string;
  part: string;
  /** Either exact convex pieces or a conservative bound for an unsupported primitive. */
  prisms?: readonly SolidPrism[];
  unresolvedBounds?: SolidBounds;
}
export interface StairSolidConflict { connectionId: string; spaceId: string; obstacleId: string; obstaclePart: string; stairPart: string; kind: 'VOLUME' | 'SURFACE'; witness: SolidWitness }
/** `unresolvedSpaceIds`: the spaces whose obstacle could not be evaluated (empty when only the stair itself failed). */
export interface StairSolidResult { status: StairSolidStatus; conflicts: StairSolidConflict[]; unresolvedSpaceIds: string[] }
const MAX_RECORDS = 32;
type Part = { name: string; solid: ConvexSolid; bounds: SolidBounds };
type Triangle = { points: readonly [SolidWitness, SolidWitness, SolidWitness]; bounds: SolidBounds; name: string };
const convexPrism = (p: SolidPrism): ConvexSolid => convexBetweenRings(p.polygon.map(([x, z]) => [x, p.minY, z]), p.polygon.map(([x, z]) => [x, p.maxY, z]));
function rect(f: { start: Vec2; dir: Vec2; perp: Vec2 }, a: number, b: number, halfWidth: number): Vec2[] {
  const at = (u: number, v: number): Vec2 => [f.start[0] + u * f.dir[0] + v * f.perp[0], f.start[1] + u * f.dir[1] + v * f.perp[1]];
  return [at(a, -halfWidth), at(b, -halfWidth), at(b, halfWidth), at(a, halfWidth)];
}
export { polygonIsConvex };
function meshTriangles(mesh: MeshData | null | undefined, label: string, out: Triangle[]): boolean {
  if (!mesh) return true;
  const p = mesh.positions;
  let ok = true;
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const pt = (k: number): SolidWitness => [p[mesh.indices[k]! * 3]!, p[mesh.indices[k]! * 3 + 1]!, p[mesh.indices[k]! * 3 + 2]!];
    const points = [pt(i), pt(i + 1), pt(i + 2)] as const;
    if (!points.every((q) => q.every(Number.isFinite))) { ok = false; continue; }
    const ab = [points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]], ac = [points[2][0] - points[0][0], points[2][1] - points[0][1], points[2][2] - points[0][2]];
    if (Math.hypot(ab[1]! * ac[2]! - ab[2]! * ac[1]!, ab[2]! * ac[0]! - ab[0]! * ac[2]!, ab[0]! * ac[1]! - ab[1]! * ac[0]!) <= 1e-10) continue; // degenerate: no area, no surface
    out.push({ points, bounds: { minX: Math.min(points[0][0], points[1][0], points[2][0]), maxX: Math.max(points[0][0], points[1][0], points[2][0]), minY: Math.min(points[0][1], points[1][1], points[2][1]), maxY: Math.max(points[0][1], points[1][1], points[2][1]), minZ: Math.min(points[0][2], points[1][2], points[2][2]), maxZ: Math.max(points[0][2], points[1][2], points[2][2]) }, name: `${label}:${i / 3}` });
  }
  return ok;
}
function addParts(solids: readonly ConvexSolid[], label: string, parts: Part[]): boolean {
  let ok = true;
  for (const [i, solid] of solids.entries()) {
    try { parts.push({ name: `${label}:${i}`, solid, bounds: convexSolidBounds(solid) }); } catch { ok = false; }
  }
  return ok;
}
/** Decomposition of one stair into volumes and true surfaces, in the home frame. `failed` means something could not be evaluated. */
export function decomposeStair(stair: HomeStair): { parts: Part[]; surfaces: Triangle[]; failed: boolean } {
  const { layout, params, lowerY } = stair;
  if (!layout || !params || lowerY === null) return { parts: [], surfaces: [], failed: true };
  const parts: Part[] = [], surfaces: Triangle[] = [];
  let failed = false;
  try {
    const sink: ConvexSolid[] = [];
    const mesh = stairMesh(layout, params, sink);
    failed = !meshTriangles(mesh, 'stair', surfaces) || failed;
    failed = !addParts(sink, 'slab', parts) || failed;
  } catch { failed = true; }
  const closed = !params.openRisers && !layout.radial;
  try {
    if (closed) {
      for (const [i, f] of layout.flights.entries()) for (const [j, segment] of f.profile.entries()) {
        if (segment.y <= f.baseY) continue;
        const solid = { polygon: rect(f, segment.u0, segment.u1, params.width / 2), minY: f.baseY, maxY: segment.y };
        if (!solidPrismBounds(solid)) failed = true; else failed = !addParts([convexPrism(solid)], `flight:${i}:${j}`, parts) || failed;
      }
      // Closed winders: boarded core and outer cheek from the lower floor to the tread, so the body is solid.
      const base0 = layout.flights[0]?.baseY ?? lowerY;
      for (const [i, wd] of layout.winders.entries()) {
        const solid = { polygon: wd.polygon, minY: base0, maxY: wd.y };
        if (!solidPrismBounds(solid)) failed = true;
        else if (polygonIsConvex(wd.polygon)) failed = !addParts([convexPrism(solid)], `winder:${i}`, parts) || failed;
      }
    }
  } catch { failed = true; }
  // Self-generated well and railing solids are part of the stair, never independent room obstacles.
  try {
    const well = stair.railings?.wellRaised ?? stair.well;
    if (well) {
      failed = !addParts(well.solids ?? [], 'well', parts) || failed;
      failed = !meshTriangles(well.mesh, 'wellmesh', surfaces) || failed;
    }
  } catch { failed = true; }
  if (stair.railings) {
    try {
      const sink: ConvexSolid[] = [];
      const mesh = railingsMesh(stair.railings.paths, stair.railings.newels, stair.railings.brackets, sink);
      failed = !meshTriangles(mesh, 'rail', surfaces) || failed;
      failed = !addParts(sink, 'rail', parts) || failed;
    } catch { failed = true; }
  }
  if (!parts.length && !surfaces.length) failed = true;
  return { parts, surfaces, failed };
}

const near = (a: SolidBounds, b: SolidBounds) => a.maxX >= b.minX - STAIR_SOLID_EPSILON && a.minX <= b.maxX + STAIR_SOLID_EPSILON && a.maxY >= b.minY - STAIR_SOLID_EPSILON && a.minY <= b.maxY + STAIR_SOLID_EPSILON && a.maxZ >= b.minZ - STAIR_SOLID_EPSILON && a.minZ <= b.maxZ + STAIR_SOLID_EPSILON;

/**
 * Evaluates every supplied obstacle against the stair. A returned record limit never skips an obstacle: each obstacle keeps at most
 * one volume and one surface record (the first found), so one big wall cannot hide the others.
 */
export function stairSolidConflicts(stair: HomeStair, obstacles: readonly StairSolidObstacle[]): StairSolidResult {
  const geometry = decomposeStair(stair);
  let unresolved = geometry.failed;
  const unresolvedSpaces = new Set<string>();
  const fail = (obstacle: StairSolidObstacle) => { unresolved = true; unresolvedSpaces.add(obstacle.spaceId); };
  const conflicts: StairSolidConflict[] = [];
  const stairBounds = geometry.parts.map((p) => p.bounds).concat(geometry.surfaces.map((s) => s.bounds));
  for (const obstacle of obstacles) {
    if (!obstacle.prisms && !obstacle.unresolvedBounds) { fail(obstacle); continue; }
    if (obstacle.unresolvedBounds && stairBounds.some((b) => near(b, obstacle.unresolvedBounds!))) { fail(obstacle); continue; }
    let volume = false, surface = false;
    for (const prism of obstacle.prisms ?? []) {
      const pb = solidPrismBounds(prism);
      if (!pb || !polygonIsConvex(prism.polygon)) { fail(obstacle); continue; }
      let solid: ConvexSolid | null = null;
      const solidOf = () => (solid ??= convexPrism(prism));
      const push = (stairPart: string, kind: 'VOLUME' | 'SURFACE', witness: SolidWitness) => {
        if (conflicts.length < MAX_RECORDS) conflicts.push({ connectionId: stair.connectionId, spaceId: obstacle.spaceId, obstacleId: obstacle.obstacleId, obstaclePart: obstacle.part, stairPart, kind, witness });
      };
      if (!volume) for (const part of geometry.parts) {
        if (!solidBoundsOverlap(part.bounds, pb)) continue;
        try {
          const witness = intersectConvexSolids(part.solid, solidOf());
          if (witness) { volume = true; push(part.name, 'VOLUME', witness); break; }
        } catch { fail(obstacle); }
      }
      if (!surface) for (const tri of geometry.surfaces) {
        if (!near(tri.bounds, pb)) continue;
        try {
          const witness = intersectSolidSurface(tri.points, solidOf());
          if (witness) { surface = true; push(tri.name, 'SURFACE', witness); break; }
        } catch { fail(obstacle); }
      }
    }
  }
  return { status: conflicts.length ? 'CONFIRMED_MODEL_INTERSECTION' : unresolved ? 'UNRESOLVED_EVIDENCE' : 'CLEAR', conflicts, unresolvedSpaceIds: [...unresolvedSpaces].sort() };
}
