import {
  backWallIndex, ceilingArea, floorArea, footprintInsidePolygon, itemDims, pointInPolygon, placedItemRotationY, polygonArea, roomOpenings, structureFootprint, wallFacing, wallsOf,
  type ProductDims,
} from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';

const r2 = (n: number): number => Math.round(n * 100) / 100;

export type WallPosition = 'top' | 'right' | 'bottom' | 'left';

/** x right, z down: the wall whose outward normal points to -z is on top of the plan. */
function wallPosition(inwardNormal: Vec2): WallPosition {
  const [ox, oz] = [-inwardNormal[0], -inwardNormal[1]];
  return Math.abs(oz) >= Math.abs(ox) ? (oz < 0 ? 'top' : 'bottom') : ox > 0 ? 'right' : 'left';
}

const bbox = (polygon: readonly Vec2[]) => {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
};

export interface OpeningAlias { alias: string; id: string; type: 'DOOR' | 'WINDOW'; wallIndex: number | null; structureId: string | null }

/** `o1..oN` over every opening of the room, in `roomOpenings` order. Server-minted; the model only ever sees the alias. */
export function openingAliases(room: RoomDocument): OpeningAlias[] {
  return roomOpenings(room).map((o, i) => ({
    alias: `o${i + 1}`, id: o.id, type: o.type as 'DOOR' | 'WINDOW',
    wallIndex: 'wallIndex' in o ? o.wallIndex : null, structureId: 'structureId' in o ? o.structureId : null,
  }));
}

/** A zone survives when the largest axis-aligned rectangle inside the floor polygon covers at least this share of it (AI-14 F9a). */
export const ZONE_KEEP_SHARE = 0.6;

/**
 * At most 9 named rectangles from the room's bounding box: the 8 halves/quadrants plus `z-centre` (the middle third x third,
 * AI-14 F9a). A rectangle fully inside the floor polygon is kept as is (byte-identical to before); otherwise it is replaced by the
 * largest axis-aligned rectangle inside both it and the polygon, kept when that covers at least `ZONE_KEEP_SHARE` of it, so a
 * recess or a cut corner no longer deletes a whole side of the room. Zones stay convex rectangles. Only these zone ids exist.
 */
export function serverZones(room: RoomDocument): { id: string; polygon: [number, number][] }[] {
  const { minX, maxX, minZ, maxZ } = bbox(room.floorPolygon);
  const mx = (minX + maxX) / 2;
  const mz = (minZ + maxZ) / 2;
  const [tx0, tx1] = [minX + (maxX - minX) / 3, minX + (2 * (maxX - minX)) / 3];
  const [tz0, tz1] = [minZ + (maxZ - minZ) / 3, minZ + (2 * (maxZ - minZ)) / 3];
  const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const all: [string, [number, number][]][] = [
    ['z-left', rect(minX, minZ, mx, maxZ)], ['z-right', rect(mx, minZ, maxX, maxZ)],
    ['z-top', rect(minX, minZ, maxX, mz)], ['z-bottom', rect(minX, mz, maxX, maxZ)],
    ['z-nw', rect(minX, minZ, mx, mz)], ['z-ne', rect(mx, minZ, maxX, mz)],
    ['z-sw', rect(minX, mz, mx, maxZ)], ['z-se', rect(mx, mz, maxX, maxZ)],
    ['z-centre', rect(tx0, tz0, tx1, tz1)],
  ];
  const out: { id: string; polygon: [number, number][] }[] = [];
  for (const [id, polygon] of all) {
    if (footprintInsidePolygon(polygon, room.floorPolygon)) {
      out.push({ id, polygon: polygon.map(([x, z]) => [r2(x), r2(z)] as [number, number]) });
      continue;
    }
    const [x0, z0] = polygon[0]!;
    const [x1, z1] = polygon[2]!;
    const best = largestInscribedRect(room.floorPolygon, x0, z0, x1, z1, ZONE_KEEP_SHARE * (x1 - x0) * (z1 - z0));
    // Rounded inwards to the centimetre, so the rounded zone never pokes out of the polygon.
    if (best) out.push({ id, polygon: rect(ceil2(best[0]), ceil2(best[1]), floor2(best[2]), floor2(best[3])) });
  }
  return out;
}

const ceil2 = (n: number): number => Math.ceil(n * 100 - 1e-6) / 100 + 0; // + 0: never -0
const floor2 = (n: number): number => Math.floor(n * 100 + 1e-6) / 100 + 0;

/** Above this many polygon vertices the candidate edges are the box edges plus the 1/12 grid only (review S2: a 128-gon took 3.5 s). */
const EXACT_MAX_VERTICES = 24;

/**
 * The largest axis-aligned rectangle `[x0, z0, x1, z1]` inside `polygon` and the box, of area at least `minArea`, else null.
 * Candidate edges per axis are the box edges, the polygon's vertex coordinates inside the box (exact for rectilinear rooms) and
 * a 1/12 grid of the box when an edge is diagonal: at most 2 + 24 + 11 = 37. A polygon with more than `EXACT_MAX_VERTICES`
 * vertices uses the box edges and the grid only (13 per axis), an approximation that keeps the search fast. Pure.
 */
function largestInscribedRect(
  polygon: readonly Vec2[], bx0: number, bz0: number, bx1: number, bz1: number, minArea: number,
): [number, number, number, number] | null {
  const n = polygon.length;
  const diagonal = polygon.some((p, i) => {
    const q = polygon[(i + 1) % n]!;
    return Math.abs(p[0] - q[0]) > 1e-6 && Math.abs(p[1] - q[1]) > 1e-6;
  });
  const exact = n <= EXACT_MAX_VERTICES;
  const axis = (lo: number, hi: number, k: 0 | 1): number[] => {
    const v = [lo, hi, ...(exact ? polygon.map((p) => p[k]).filter((c) => c > lo + 1e-6 && c < hi - 1e-6) : [])];
    if (diagonal || !exact) for (let i = 1; i < 12; i++) v.push(lo + ((hi - lo) * i) / 12);
    return [...new Set(v.map((c) => Math.round(c * 1e6) / 1e6))].sort((a, b) => a - b);
  };
  const xs = axis(bx0, bx1, 0);
  const zs = axis(bz0, bz1, 1);
  let best: [number, number, number, number] | null = null;
  let bestArea = minArea - 1e-9;
  for (let a = 0; a < xs.length; a++)
    for (let b = xs.length - 1; b > a; b--) {
      const w = xs[b]! - xs[a]!;
      if (w * (zs[zs.length - 1]! - zs[0]!) <= bestArea) break;
      for (let c = 0; c < zs.length; c++)
        for (let d = zs.length - 1; d > c; d--) {
          const area = w * (zs[d]! - zs[c]!);
          if (area <= bestArea) break;
          if (rectInsidePolygon(polygon, xs[a]!, zs[c]!, xs[b]!, zs[d]!)) {
            best = [xs[a]!, zs[c]!, xs[b]!, zs[d]!];
            bestArea = area;
            break;
          }
        }
    }
  return best;
}

/** True when the open rectangle lies inside the polygon: its centre is inside and no polygon edge enters its interior. */
function rectInsidePolygon(polygon: readonly Vec2[], x0: number, z0: number, x1: number, z1: number): boolean {
  const eps = 1e-6;
  if (!pointInPolygon([(x0 + x1) / 2, (z0 + z1) / 2], polygon)) return false;
  const [lx, hx, lz, hz] = [x0 + eps, x1 - eps, z0 + eps, z1 - eps];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i]!;
    const q = polygon[(i + 1) % polygon.length]!;
    // Liang-Barsky: does segment p-q meet the shrunken rectangle?
    let t0 = 0;
    let t1 = 1;
    const dx = q[0] - p[0];
    const dz = q[1] - p[1];
    const clips: [number, number][] = [[-dx, p[0] - lx], [dx, hx - p[0]], [-dz, p[1] - lz], [dz, hz - p[1]]];
    let hit = true;
    for (const [pk, qk] of clips) {
      if (Math.abs(pk) < 1e-12) {
        if (qk < 0) { hit = false; break; }
        continue;
      }
      const t = qk / pk;
      if (pk < 0) { if (t > t1) { hit = false; break; } if (t > t0) t0 = t; }
      else { if (t < t0) { hit = false; break; } if (t < t1) t1 = t; }
    }
    if (hit && t0 <= t1) return false;
  }
  return true;
}

export type Compass = 'north' | 'east' | 'south' | 'west';
/** AI-14 D2: north = top of the plan (-z), east = right (+x); the plan has no real heading. */
const COMPASS: Record<WallPosition, Compass> = { top: 'north', right: 'east', bottom: 'south', left: 'west' };

/**
 * Compact, number-only room view for the prompts. No ids: openings and zones are aliases. `plan` (AI-14 F9a; the relations stage
 * only) adds each wall's endpoints and compass side; the brief stage keeps the plain view so its cache key keeps hitting.
 */
export function roomSummary(room: RoomDocument, opts: { plan?: boolean; opposite?: boolean } = {}) {
  const walls = wallsOf(room.floorPolygon);
  // AI-16 C (relations stage only, rev 2 item 10): the walls each wall looks across at (inward normals opposite, overlapping) and
  // their distance from the middle of the overlap, so the model can pick a TV wall the sofa faces 3-5 m away. Never in the brief
  // (its cache key) or the notes summary.
  const oppositeOf = (w: (typeof walls)[number]) => walls.flatMap((o) => {
    if (o.index === w.index) return [];
    const f = wallFacing(w, o);
    return f ? [{ i: o.index, distM: Math.round(f.distance * 10) / 10 }] : [];
  });
  const aliases = openingAliases(room);
  const box = bbox(room.floorPolygon);
  return {
    areaM2: r2(Math.max(polygonArea(room.floorPolygon), 0)),
    freeFloorM2: r2(floorArea(room)),
    ceilingAreaM2: r2(ceilingArea(room)),
    bboxM: [r2(box.maxX - box.minX), r2(box.maxZ - box.minZ)],
    ceilingM: r2(room.ceilingHeight),
    walls: walls.map((w) => ({
      i: w.index,
      lengthM: r2(w.length),
      position: wallPosition(w.inwardNormal),
      ...(opts.plan ? {
        compass: COMPASS[wallPosition(w.inwardNormal)],
        fromM: [r2(w.start[0]), r2(w.start[1])], toM: [r2(w.end[0]), r2(w.end[1])],
      } : {}),
      ...(opts.plan && opts.opposite ? { opposite: oppositeOf(w) } : {}),
      openings: aliases.filter((a) => a.wallIndex === w.index).map((a) => {
        const o = room.openings.find((x) => x.id === a.id)!;
        return { o: a.alias, type: a.type, offsetM: r2(o.offset), widthM: r2(o.width), sillM: r2(o.sillHeight), heightM: r2(o.height) };
      }),
    })),
    structures: (room.structures ?? []).map((s) => {
      const f = structureFootprint(s);
      return { kind: s.kind, atM: [r2(s.x), r2(s.z)], sizeM: [r2(f.width), r2(f.depth)] };
    }),
    structureOpenings: aliases.filter((a) => a.structureId !== null).map((a) => ({ o: a.alias, type: a.type })),
  };
}

export interface ExistingAlias { alias: string; item: PlacedItem }

/** `e1..eN` for the existing items that stay fixed (at most `limit`, in scene order). */
export function existingAliases(scene: SceneDocument, exclude: ReadonlySet<string>, limit = 40): ExistingAlias[] {
  return scene.items.filter((i) => !exclude.has(i.id)).slice(0, limit).map((item, i) => ({ alias: `e${i + 1}`, item }));
}

export function existingItemRow(entry: ExistingAlias, dims: ReadonlyMap<string, ProductDims>) {
  const d = itemDims(entry.item, dims);
  const base = { alias: entry.alias, category: d?.categorySlug ?? 'unknown', anchor: entry.item.anchor };
  if (!d) return { ...base, centreM: [r2(entry.item.position.x), r2(entry.item.position.z)] };
  return {
    ...base,
    ...(entry.item.wallIndex !== undefined ? { wall: entry.item.wallIndex } : {}),
    centreM: [r2(entry.item.position.x), r2(entry.item.position.z)],
    sizeM: [r2(d.width), r2(d.depth), r2(d.height)],
  };
}

/**
 * AI-31 D3 (env `AI_RELATIONS_CONTEXT`): where a moved item stands today, in the conventions of `existingItemRow` and the prompt's
 * compass: `centreM` [x, z] rounded to cm, `wall` the index of the wall its back is against (a WALL item's own `wallIndex`, a FLOOR
 * item within the design standards' wall contact and angle; absent otherwise) and `faces` the compass side its front looks at
 * (north = top of the plan, -z; four-way, the nearest side of a diagonal facing).
 */
export interface CurrentPose { centreM: [number, number]; wall?: number; faces: Compass }
export function currentPoseRow(item: PlacedItem, dims: ReadonlyMap<string, ProductDims>, room: RoomDocument): CurrentPose {
  const d = itemDims(item, dims);
  const wall = item.anchor === 'WALL' ? item.wallIndex : d && item.anchor === 'FLOOR' ? backWallIndex(item, d, room.floorPolygon) : undefined;
  const r = placedItemRotationY(item, room.floorPolygon);
  const [fx, fz] = [Math.sin(r), Math.cos(r)];
  const faces: Compass = Math.abs(fz) >= Math.abs(fx) ? (fz < 0 ? 'north' : 'south') : fx > 0 ? 'east' : 'west';
  return { centreM: [r2(item.position.x), r2(item.position.z)], ...(wall !== undefined ? { wall } : {}), faces };
}
