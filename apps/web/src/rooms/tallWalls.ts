import { Plane, Vector3, type Material, type Object3D } from 'three';
import { exteriorWallRanges, roomWallRects, type DollhouseRoomGeometry, type DollhouseWallLift, type NestedPair, type WallRect } from '@keyif/scene-engine';

/**
 * P3-6o: helpers of the classic 3B wall fade. Pure geometry plus the local material helper (nothing is imported from
 * `editor/three/*`).
 */

/** Two walls count as one plane when they are parallel within about 4 degrees. */
const PARALLEL_SIN = 0.07;
/** ... and at most this far apart in plan (m). */
export const NESTED_WALL_DISTANCE = 0.15;
const MIN_OVERLAP = 0.05;

function areaOf(room: DollhouseRoomGeometry): number {
  let a = 0;
  const ws = room.walls;
  for (const w of ws) a += w.start[0] * w.end[1] - w.end[0] * w.start[1];
  return Math.abs(a) / 2;
}

/** Do two wall rectangles lie in (nearly) one plane and overlap along it? */
export function wallsCoplanar(a: WallRect, b: WallRect, distance = NESTED_WALL_DISTANCE): boolean {
  const ax = a.bx - a.ax, az = a.bz - a.az;
  const la = Math.hypot(ax, az);
  const bx = b.bx - b.ax, bz = b.bz - b.az;
  const lb = Math.hypot(bx, bz);
  if (la < 1e-6 || lb < 1e-6) return false;
  const dx = ax / la, dz = az / la;
  if (Math.abs(dx * (bz / lb) - dz * (bx / lb)) > PARALLEL_SIN) return false;
  const perp = (px: number, pz: number) => Math.abs(-dz * (px - a.ax) + dx * (pz - a.az));
  if (perp((b.ax + b.bx) / 2, (b.az + b.bz) / 2) > distance) return false;
  const u0 = dx * (b.ax - a.ax) + dz * (b.az - a.az);
  const u1 = dx * (b.bx - a.ax) + dz * (b.bz - a.az);
  return Math.min(la, Math.max(u0, u1)) - Math.max(0, Math.min(u0, u1)) > MIN_OVERLAP;
}

/** Rooms scanned inside each other: the walls of the LARGER room of each pair that lie in the plane of a wall of the smaller one (the same physical wall, scanned twice). */
function nestedDuplicateWalls(rooms: readonly DollhouseRoomGeometry[], pairs: readonly NestedPair[], only?: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const byId = new Map(rooms.map((r) => [r.spaceId, r]));
  for (const p of pairs) {
    if (only && (!only.has(p.aId) || !only.has(p.bId))) continue;
    const ra = byId.get(p.aId), rb = byId.get(p.bId);
    if (!ra || !rb) continue;
    const [large, small] = areaOf(ra) >= areaOf(rb) ? [ra, rb] : [rb, ra];
    const smallRects = roomWallRects([small]);
    for (const l of roomWallRects([large])) if (smallRects.some((s) => wallsCoplanar(l, s))) out.add(l.id);
  }
  return out;
}

/**
 * P3-6o §2b: where two tall rooms are scanned inside each other, a wall of the LARGER room that lies in the plane of a wall of the
 * smaller one keeps the low cut (only the smaller room's wall stands tall there). Returns the ids (`${spaceId}:${wallIndex}`).
 */
export function nestedLowWalls(rooms: readonly DollhouseRoomGeometry[], pairs: readonly NestedPair[], tall: ReadonlySet<string>): Set<string> {
  return nestedDuplicateWalls(rooms, pairs, tall);
}

/**
 * E31: the outer walls of the home as wall lifts (`exteriorWallRanges` over ALL the placed rooms): the classic 3B draws them at full
 * height and fades the ones whose outer side the camera sees. Where two rooms are scanned inside each other the larger room's
 * copy of a wall is left out (the smaller room's wall carries it), so no two tall faces stand a few centimetres apart.
 */
export function exteriorLifts(rooms: readonly DollhouseRoomGeometry[], pairs: readonly NestedPair[]): DollhouseWallLift[] {
  const ranges = exteriorWallRanges(rooms);
  if (pairs.length === 0) return ranges;
  const duplicates = nestedDuplicateWalls(rooms, pairs);
  return ranges.filter((r) => !duplicates.has(`${r.spaceId}:${r.wallIndex}`));
}

/** The lifts of a room's own walls with overlapping stretches of one wall merged (a rail's stretch on an outer wall); body lifts pass through. */
export function mergeWallLifts(lifts: readonly DollhouseWallLift[]): DollhouseWallLift[] {
  const out: DollhouseWallLift[] = lifts.filter((l) => l.bodyId !== undefined);
  const byWall = new Map<string, DollhouseWallLift[]>();
  for (const l of lifts) {
    if (l.bodyId !== undefined) continue;
    const key = `${l.spaceId}:${l.wallIndex}`;
    (byWall.get(key) ?? byWall.set(key, []).get(key)!).push(l);
  }
  for (const list of byWall.values()) {
    const sorted = [...list].sort((a, b) => a.u0 - b.u0);
    let cur = { ...sorted[0]! };
    for (const l of sorted.slice(1)) {
      if (l.u0 <= cur.u1 + 1e-6) cur.u1 = Math.max(cur.u1, l.u1);
      else { out.push(cur); cur = { ...l }; }
    }
    out.push(cur);
  }
  return out;
}

/**
 * E31: the fade rectangles of a CUT room: one per lifted stretch of its own walls (same id as the wall, so the whole wall group
 * fades), trimmed to the stretch. The low part of a wall hides nothing and is no candidate.
 */
export function liftedWallRects(room: DollhouseRoomGeometry, lifts: readonly DollhouseWallLift[]): WallRect[] {
  const out: WallRect[] = [];
  const rects = roomWallRects([room]);
  for (const l of lifts) {
    if (l.spaceId !== room.spaceId || l.bodyId !== undefined) continue;
    const rect = rects.find((r) => r.id === `${room.spaceId}:${l.wallIndex}`);
    if (!rect) continue;
    const len = Math.hypot(rect.bx - rect.ax, rect.bz - rect.az);
    if (len < 1e-6) continue;
    const dx = (rect.bx - rect.ax) / len, dz = (rect.bz - rect.az) / len;
    out.push({ ...rect, ax: rect.ax + dx * l.u0, az: rect.az + dz * l.u0, bx: rect.ax + dx * l.u1, bz: rect.az + dz * l.u1 });
  }
  return out;
}

/**
 * P3-6o §2b: a lifted wall of a CUT room stands full height only over its u-range. Per wall index, one clip-plane set per range
 * for the second mesh: keep y >= cutY and the stretch between u0 and u1 (a lateral plane is left out where the range reaches the wall end).
 */
export function liftRangePlanes(
  room: DollhouseRoomGeometry,
  lifts: readonly DollhouseWallLift[],
  cutY: number,
): Map<number, Plane[][]> {
  const out = new Map<number, Plane[][]>();
  const rects = roomWallRects([room]);
  for (const l of lifts) {
    if (l.spaceId !== room.spaceId || l.bodyId !== undefined) continue;
    const rect = rects.find((r) => r.id === `${room.spaceId}:${l.wallIndex}`);
    if (!rect) continue;
    const len = Math.hypot(rect.bx - rect.ax, rect.bz - rect.az);
    if (len < 1e-6) continue;
    const dx = (rect.bx - rect.ax) / len, dz = (rect.bz - rect.az) / len;
    const planes = [new Plane(new Vector3(0, 1, 0), -cutY)];
    if (l.u0 > 1e-3) planes.push(new Plane(new Vector3(dx, 0, dz), -(dx * (rect.ax + dx * l.u0) + dz * (rect.az + dz * l.u0))));
    if (l.u1 < len - 1e-3) planes.push(new Plane(new Vector3(-dx, 0, -dz), dx * (rect.ax + dx * l.u1) + dz * (rect.az + dz * l.u1)));
    const list = out.get(l.wallIndex) ?? [];
    list.push(planes);
    out.set(l.wallIndex, list);
  }
  return out;
}

/**
 * Sets the opacity of every mesh material under `group` (the applyItemFade pattern): the original opacity, transparent flag and
 * depthWrite are remembered in `userData`; `transparent` flips only at alpha < 1 (and back), with `needsUpdate`; depthWrite is off at alpha <= 0.5.
 */
export function setGroupAlpha(group: Object3D, alpha: number): void {
  const traverse = (group as { traverse?: (fn: (o: Object3D) => void) => void }).traverse;
  if (typeof traverse !== 'function') return;
  traverse.call(group, (o: Object3D) => {
    const m = (o as unknown as { material?: Material | Material[] }).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      const u = (mat.userData ??= {}) as { fadeBase?: { opacity: number; transparent: boolean; depthWrite: boolean } };
      u.fadeBase ??= { opacity: mat.opacity, transparent: mat.transparent, depthWrite: mat.depthWrite };
      const base = u.fadeBase;
      mat.opacity = base.opacity * alpha;
      const transparent = alpha < 1 || base.transparent;
      if (mat.transparent !== transparent) {
        mat.transparent = transparent;
        mat.needsUpdate = true;
      }
      mat.depthWrite = alpha > 0.5 ? base.depthWrite : false;
    }
  });
}
