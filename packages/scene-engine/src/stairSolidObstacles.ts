import { spaceToHome, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseSpace } from './homeDollhouse';
import { isHangingWall, structureBottom, structureCorners } from './structures';
import type { StairSolidObstacle } from './stairSolidConflicts';
import { convexPieces, type SolidPrism } from './stairSolidPrimitives';
import { signedArea } from './polygon';
import type { SharedWallBody } from './sharedWalls';
import { offsetPolygon } from './offset';
import { WALL_THICKNESS } from './extrude';

/** Exact structure solids from the same faceted outlines and vertical ranges as structureMesh. */
export function stairStructureObstacles(space: DollhouseSpace, levelY: number): StairSolidObstacle[] | null {
  const room = space.room;
  const numbers = [space.x, space.z, space.rotationY, space.elevation, levelY, room.ceilingHeight];
  if (!numbers.every(Number.isFinite) || room.ceilingHeight <= 0 || !Array.isArray(room.structures) || !Array.isArray(room.structureOpenings)) return null;
  const y = levelY + space.elevation;
  const transform = (p: Vec2): Vec2 => { const q = spaceToHome(space, levelY, p); return [q.x, q.z]; };
  const out: StairSolidObstacle[] = [];
  for (const structure of room.structures) {
    if (![structure.x, structure.z, structure.width, structure.depth, structure.rotationY].every(Number.isFinite) || structure.width <= 0 || structure.depth <= 0) return null;
    const bottom = structureBottom(structure, room.ceilingHeight), top = room.ceilingHeight;
    if (!(bottom < top)) return null;
    let prisms: SolidPrism[];
    if (structure.kind === 'WALL' && structure.shape === 'RECT' && !isHangingWall(structure)) {
      const holes = room.structureOpenings.filter((o) => o.structureId === structure.id);
      prisms = structureWallCells(structure, holes, bottom, top).map((cell) => ({ ...cell, polygon: cell.polygon.map(transform), minY: cell.minY + y, maxY: cell.maxY + y }));
    } else {
      prisms = [{ polygon: structureCorners(structure).map(transform), minY: y + bottom, maxY: y + top }];
    }
    out.push({ spaceId: space.id, obstacleId: structure.id, part: structure.kind === 'COLUMN' ? 'column' : 'interior-wall', prisms });
  }
  return out;
}

/** Exact rectangular-cell complement of the union of all opening rectangles. */
export function structureWallCells(s: RoomStructure, openings: readonly StructureOpening[], bottom: number, top: number): SolidPrism[] {
  const holes = openings.map((o) => ({ u0: Math.max(0, o.offset), u1: Math.min(s.width, o.offset + o.width), y0: Math.max(bottom, o.sillHeight), y1: Math.min(top, o.sillHeight + o.height) })).filter((o) => o.u1 > o.u0 && o.y1 > o.y0);
  const cuts = [...new Set([0, s.width, ...holes.flatMap((h) => [h.u0, h.u1])])].sort((a, b) => a - b);
  const dir: Vec2 = [Math.cos(s.rotationY), -Math.sin(s.rotationY)], normal: Vec2 = [Math.sin(s.rotationY), Math.cos(s.rotationY)];
  const at = (u: number, side: number): Vec2 => [s.x + dir[0] * (u - s.width / 2) + normal[0] * side, s.z + dir[1] * (u - s.width / 2) + normal[1] * side];
  const result: SolidPrism[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!, b = cuts[i + 1]!, midpoint = (a + b) / 2;
    const active = holes.filter((h) => h.u0 < midpoint && midpoint < h.u1).sort((x, z) => x.y0 - z.y0 || x.y1 - z.y1);
    const polygon = [at(a, -s.depth / 2), at(b, -s.depth / 2), at(b, s.depth / 2), at(a, s.depth / 2)];
    let current = bottom;
    for (const h of active) {
      if (h.y0 > current) result.push({ polygon, minY: current, maxY: h.y0 });
      current = Math.max(current, h.y1);
    }
    if (current < top) result.push({ polygon, minY: current, maxY: top });
  }
  return result;
}

/** A rectangular void in the named wall's own frame: `u` along the wall from its start, `y` above the room floor. */
export interface SolidWallAperture { wallIndex: number; u0: number; u1: number; y0: number; y1: number }

/** Sutherland-Hodgman clip of a convex polygon to a half-plane `dot(p - origin, axis) >= limit` (or `<=` when `keepAbove` is false). */
function clipHalf(polygon: readonly Vec2[], origin: Vec2, axis: Vec2, limit: number, keepAbove: boolean): Vec2[] {
  const value = (p: Vec2) => ((p[0] - origin[0]) * axis[0] + (p[1] - origin[1]) * axis[1] - limit) * (keepAbove ? 1 : -1);
  const out: Vec2[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!, da = value(a), db = value(b);
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
const polygonArea = (p: readonly Vec2[]) => Math.abs(signedArea(p as Vec2[]));

/**
 * Room wall solids in home coordinates. The authored polygon is the inner face of a wall of fixed `WALL_THICKNESS` (extrudeRoom);
 * each edge owns the mitred trapezoid between the polygon edge and the offset outline, so the pieces tile the whole wall ring
 * exactly at convex and reflex corners alike (no corner wedges, no conservative bounds). The openings of the room (`r.openings`)
 * and `voids` (evidence-backed apertures and shared-wall intervals this wall skips, see `stairSharedWallObstacles`) are cut
 * as exact `u`/`y` cells of the edge; the mitre ends beyond the edge stay solid at full height like the rendered corner blocks.
 */
export function stairOuterWallObstacles(space: DollhouseSpace, levelY: number, voids: readonly SolidWallAperture[]): StairSolidObstacle[] | null {
  const r = space.room, p = r.floorPolygon;
  if (r.invalid || p.length < 3 || !Array.isArray(r.openings) || !Number.isFinite(levelY) || !Number.isFinite(space.elevation) || !Number.isFinite(space.x) || !Number.isFinite(space.z) || !Number.isFinite(space.rotationY) || !Number.isFinite(r.ceilingHeight) || r.ceilingHeight <= 0 || p.some((v) => !Number.isFinite(v[0]) || !Number.isFinite(v[1]))) return null;
  if (signedArea(p) <= 1e-9) return null;
  const yBase = levelY + space.elevation;
  const map = (point: Vec2): Vec2 => { const v = spaceToHome(space, levelY, point); return [v.x, v.z]; };
  const outer = offsetPolygon(p, WALL_THICKNESS);
  if (outer.length !== p.length || outer.some((v) => !Number.isFinite(v[0]) || !Number.isFinite(v[1]))) return null;
  if (r.openings.some((o) => !Number.isInteger(o.wallIndex) || o.wallIndex < 0 || o.wallIndex >= p.length || ![o.offset, o.width, o.height, o.sillHeight].every(Number.isFinite) || o.width <= 0 || o.height <= 0) || voids.some((o) => !Number.isInteger(o.wallIndex) || o.wallIndex < 0 || o.wallIndex >= p.length || ![o.u0, o.u1, o.y0, o.y1].every(Number.isFinite))) return null;
  const result: StairSolidObstacle[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-8) return null;
    const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // The mitre trapezoid of a short edge between two reflex corners can cross itself (a niche narrower than twice the wall thickness):
    // it is then covered by its convex lobes instead of being refused.
    const trapezoids = convexPieces([a, b, outer[(i + 1) % p.length]!, outer[i]!]);
    const holes = [
      ...r.openings.filter((o) => o.wallIndex === i).map((o) => ({ u0: o.offset, u1: o.offset + o.width, y0: o.sillHeight, y1: o.sillHeight + o.height })),
      ...voids.filter((o) => o.wallIndex === i),
    ].map((h) => ({ u0: Math.max(0, h.u0), u1: Math.min(len, h.u1), y0: Math.max(0, h.y0), y1: Math.min(r.ceilingHeight, h.y1) })).filter((h) => h.u1 > h.u0 && h.y1 > h.y0);
    const cuts = [...new Set([0, len, ...holes.flatMap((h) => [h.u0, h.u1])])].sort((x, z) => x - z);
    const prisms: SolidPrism[] = [];
    const add = (polygons: Vec2[][], y0: number, y1: number) => { for (const polygon of polygons) if (polygon.length >= 3 && polygonArea(polygon) > 1e-9 && y1 > y0) prisms.push({ polygon: polygon.map(map), minY: yBase + y0, maxY: yBase + y1 }); };
    const strip = (lo: number | null, hi: number | null): Vec2[][] => trapezoids.map((trapezoid) => {
      let poly: Vec2[] = trapezoid;
      if (lo !== null) poly = clipHalf(poly, a, dir, lo, true);
      if (hi !== null && poly.length) poly = clipHalf(poly, a, dir, hi, false);
      return poly;
    });
    // The mitre ends beyond the edge stay full-height solid (the rendered corner blocks).
    add(strip(null, 0), 0, r.ceilingHeight);
    add(strip(len, null), 0, r.ceilingHeight);
    for (let j = 0; j + 1 < cuts.length; j++) {
      const u0 = cuts[j]!, u1 = cuts[j + 1]!, mid = (u0 + u1) / 2;
      const polygon = strip(u0, u1);
      const spans = holes.filter((h) => h.u0 < mid && mid < h.u1).sort((x, z) => x.y0 - z.y0 || x.y1 - z.y1);
      let height = 0;
      for (const h of spans) {
        if (h.y0 > height) add(polygon, height, h.y0);
        height = Math.max(height, h.y1);
      }
      if (height < r.ceilingHeight) add(polygon, height, r.ceilingHeight);
    }
    result.push({ spaceId: space.id, obstacleId: `wall:${i}`, part: 'outer-wall', prisms });
  }
  return result;
}

/**
 * A shared wall body between two rooms' inner faces (home frame; `sharedWalls`). It replaces both rooms' own wall over its interval,
 * so it is the only solid there. Its openings (`u` in wall A's frame, `y` absolute) are cut as exact slices of the body quad.
 */
export function stairSharedBodyObstacle(body: SharedWallBody): StairSolidObstacle | null {
  const [a0, a1, b1, b0] = body.polygon;
  const len = body.u1 - body.u0;
  if (!(len > 1e-6) || !(body.yMax > body.yMin) || ![...a0, ...a1, ...b0, ...b1, body.yMin, body.yMax, body.u0, body.u1].every(Number.isFinite)) return null;
  const lerp = (p: Vec2, q: Vec2, t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const at = (u: number) => (u - body.u0) / len;
  const holes = body.openings.map((o) => ({ u0: Math.max(body.u0, o.u0), u1: Math.min(body.u1, o.u1), y0: Math.max(body.yMin, o.y0), y1: Math.min(body.yMax, o.y1) })).filter((o) => o.u1 - o.u0 > 1e-6 && o.y1 - o.y0 > 1e-6);
  const cuts = [...new Set([body.u0, body.u1, ...holes.flatMap((h) => [h.u0, h.u1])])].sort((x, z) => x - z);
  const prisms: SolidPrism[] = [];
  for (let j = 0; j + 1 < cuts.length; j++) {
    const u0 = cuts[j]!, u1 = cuts[j + 1]!, mid = (u0 + u1) / 2;
    const polygon: Vec2[] = [lerp(a0, a1, at(u0)), lerp(a0, a1, at(u1)), lerp(b0, b1, at(u1)), lerp(b0, b1, at(u0))];
    const spans = holes.filter((h) => h.u0 < mid && mid < h.u1).sort((x, z) => x.y0 - z.y0 || x.y1 - z.y1);
    let y = body.yMin;
    for (const h of spans) {
      if (h.y0 > y) prisms.push({ polygon, minY: y, maxY: h.y0 });
      y = Math.max(y, h.y1);
    }
    if (y < body.yMax) prisms.push({ polygon, minY: y, maxY: body.yMax });
  }
  return { spaceId: body.a.spaceId, obstacleId: `shared:${body.id}`, part: 'shared-wall', prisms };
}
