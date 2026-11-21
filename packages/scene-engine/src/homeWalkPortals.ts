import { rotateY, spaceToHome, type RoomOpening, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { boxOf, dot, lerp, rayToPolygon, scale, sub, add, unit } from './homeWalkMath';
import {
  HOME_WALK_NEIGHBOUR_MAX,
  HOME_WALK_PORTAL_MAX_SILL,
  HOME_WALK_PORTAL_MIN_HEIGHT,
  HOME_WALK_STEP_UP,
  type WalkDiagnostic,
  type WalkPortal,
  type WalkRoom,
} from './homeWalkTypes';
import { ensureCounterClockwise, type WallSegment } from './polygon';
import type { SharedWalls } from './sharedWalls';
import { axisPoint, interiorWallAxis } from './structureOpenings';
import { isHangingWall } from './structures';

/**
 * P3-7 S11b: the portals of a home (pure). A portal is a corridor quad over the FULL aperture that reaches 0.3 m into both rooms; the walls of both
 * rooms are opened over it (`homeWalk` subtracts the quads from the wall edges), so the jamb clearance comes from the walker's radius, not from a
 * narrower corridor. Three sources, in this order, each deduplicated against the ones before:
 *  1. `sharedWalls()` body openings (a door, opening or window on either side cuts the whole body; windows and high sills are not portals);
 *  2. `HomeConnection` DOOR/OPENING: `openingAId` resolved in room A's `openings[]` or `structureOpenings[]`; the other room must lie within 0.5 m across
 *     the wall; null / unresolved -> no portal and a diagnostic (never guessed);
 *  3. a door/opening with a sill <= 0.15 m whose wall has a neighbour (an OUTDOOR room included) within 0.5 m on the same level.
 * Then gaps in interior walls (`structureOpenings`) of one room. The corridor's floor height blends from A's floor to B's; a difference above
 * `HOME_WALK_STEP_UP` gives no portal and a diagnostic.
 */

export interface RoomCtx {
  room: WalkRoom;
  space: DollhouseSpace;
  walls: WallSegment[];
}

const EXT = 0.3;
const SAME_DOOR_DISTANCE = 0.5;

interface Aperture {
  a0: Vec2;
  a1: Vec2;
  /** Unit direction across the wall, away from the room that owns it. */
  out: Vec2;
}

function wallAperture(ctx: RoomCtx, wallIndex: number, offset: number, width: number): Aperture | null {
  const w = ctx.walls[wallIndex];
  if (!w) return null;
  const u0 = Math.max(0, Math.min(w.length, offset));
  const u1 = Math.max(0, Math.min(w.length, offset + width));
  if (u1 - u0 < 0.1) return null;
  return {
    a0: [w.start[0] + w.dir[0] * u0, w.start[1] + w.dir[1] * u0],
    a1: [w.start[0] + w.dir[0] * u1, w.start[1] + w.dir[1] * u1],
    out: [-w.inwardNormal[0], -w.inwardNormal[1]],
  };
}

interface PortalDraft {
  id: string;
  source: WalkPortal['source'];
  a: RoomCtx;
  b: RoomCtx;
  a0: Vec2;
  a1: Vec2;
  b0: Vec2;
  b1: Vec2;
  out: Vec2;
  yA: number;
  yB: number;
  connectionId?: string;
  openingId?: string;
  kind: 'DOOR' | 'OPENING';
}

export interface PortalResult {
  portals: WalkPortal[];
  diagnostics: WalkDiagnostic[];
}

type Passable = { ok: true } | { ok: false; value: number };

/** A door or opening with a low sill and enough clear height; a window never. */
function passable(type: string, sill: number, clear: number): Passable {
  if (type === 'WINDOW') return { ok: false, value: sill };
  if (sill > HOME_WALK_PORTAL_MAX_SILL + 1e-9) return { ok: false, value: sill };
  if (clear < HOME_WALK_PORTAL_MIN_HEIGHT - 1e-9) return { ok: false, value: clear };
  return { ok: true };
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function buildPortals(ctxs: readonly RoomCtx[], input: DollhouseInput, shared: SharedWalls): PortalResult {
  const byId = new Map(ctxs.map((c) => [c.room.spaceId, c]));
  const portals: WalkPortal[] = [];
  const diagnostics: WalkDiagnostic[] = [];
  const pending: (WalkDiagnostic & { pair: string })[] = [];
  const structureDone = new Set<string>();

  const have = (a: string, b: string, centre: Vec2): boolean =>
    portals.some((p) => p.source !== 'STRUCTURE' && pairKey(p.spaceAId, p.spaceBId) === pairKey(a, b) && Math.hypot(p.centre[0] - centre[0], p.centre[1] - centre[1]) < SAME_DOOR_DISTANCE);

  /** Registers a portal unless the floors differ too much (diagnostic) or it duplicates one. Returns false when refused. */
  const register = (d: PortalDraft, diag: (x: WalkDiagnostic) => void): boolean => {
    const n = d.out;
    const midA = lerp(d.a0, d.a1, 0.5);
    const midB = lerp(d.b0, d.b1, 0.5);
    if (d.source !== 'STRUCTURE' && Math.abs(d.yB - d.yA) > HOME_WALK_STEP_UP + 1e-9) {
      diag({ code: 'PORTAL_STEP_TOO_HIGH', ...(d.connectionId ? { connectionId: d.connectionId } : {}), spaceId: d.a.room.spaceId, otherSpaceId: d.b.room.spaceId, value: Math.abs(d.yB - d.yA) });
      return false;
    }
    if (d.source !== 'STRUCTURE' && have(d.a.room.spaceId, d.b.room.spaceId, midA)) return true;
    const quad = ensureCounterClockwise([sub(d.a0, scale(n, EXT)), sub(d.a1, scale(n, EXT)), add(d.b1, scale(n, EXT)), add(d.b0, scale(n, EXT))]);
    const start = sub(midA, scale(n, EXT));
    const length = Math.max(1e-6, dot(sub(midB, midA), n) + 2 * EXT);
    portals.push({
      id: d.id,
      source: d.source,
      spaceAId: d.a.room.spaceId,
      spaceBId: d.b.room.spaceId,
      levelIds: [...new Set([d.a.room.levelId, d.b.room.levelId])],
      kind: d.kind,
      quad,
      box: boxOf(quad),
      centre: midA,
      width: Math.hypot(d.a1[0] - d.a0[0], d.a1[1] - d.a0[1]),
      dir: n,
      start,
      length,
      yA: d.yA,
      yB: d.yB,
      ...(d.connectionId ? { connectionId: d.connectionId } : {}),
      ...(d.openingId ? { openingId: d.openingId } : {}),
    });
    return true;
  };

  // 1. Shared wall bodies.
  for (const body of shared.bodies) {
    const a = byId.get(body.a.spaceId);
    const b = byId.get(body.b.spaceId);
    if (!a || !b) continue;
    const wa = a.walls[body.a.wallIndex];
    if (!wa) continue;
    const span = body.u1 - body.u0;
    if (span < 1e-6) continue;
    const yFloor = Math.max(a.room.baseY, b.room.baseY);
    body.openings.forEach((o, k) => {
      if (!(o.sources ?? []).some((s) => s.type !== 'WINDOW')) return; // a window is never a portal
      const sill = Math.max(0, o.y0 - yFloor);
      const clear = o.y1 - Math.max(o.y0, yFloor);
      if (!passable('DOOR', sill, clear).ok) return;
      const t0 = Math.max(0, (o.u0 - body.u0) / span);
      const t1 = Math.min(1, (o.u1 - body.u0) / span);
      if ((t1 - t0) * span < 0.1) return;
      const a0 = lerp(body.polygon[0], body.polygon[1], t0);
      const a1 = lerp(body.polygon[0], body.polygon[1], t1);
      const b0 = lerp(body.polygon[3], body.polygon[2], t0);
      const b1 = lerp(body.polygon[3], body.polygon[2], t1);
      const out = unit(sub(lerp(b0, b1, 0.5), lerp(a0, a1, 0.5))) ?? [-wa.inwardNormal[0], -wa.inwardNormal[1]];
      // Any door among the sources limits the passage to a door; only openings on every side leave an open-plan opening.
      const kind = (o.sources ?? []).some((s) => s.type === 'DOOR') ? 'DOOR' : 'OPENING';
      register({ id: `wall:${body.id}#${k}`, source: 'SHARED_WALL', kind, a, b, a0, a1, b0, b1, out, yA: a.room.baseY, yB: b.room.baseY, ...(o.sources?.[0] ? { openingId: o.sources[0].openingId } : {}) }, (x) => diagnostics.push(x));
    });
  }

  // Interior-wall gap of one room (a `structureOpenings[]` entry), shared by source 2 and the standalone pass.
  const structureGap = (ctx: RoomCtx, so: StructureOpening, connectionId: string | undefined, diag: (x: WalkDiagnostic) => void): boolean => {
    const s = ctx.space.room.structures.find((x) => x.id === so.structureId);
    if (!s || isHangingWall(s)) return false;
    const p = passable(so.type, so.sillHeight, so.height);
    if (!p.ok) {
      diag({ code: 'PORTAL_NOT_PASSABLE', ...(connectionId ? { connectionId } : {}), spaceId: ctx.room.spaceId, openingId: so.id, value: p.value });
      return true;
    }
    if (structureDone.has(`${ctx.room.spaceId}:${so.id}`)) return true;
    structureDone.add(`${ctx.room.spaceId}:${so.id}`);
    const axis = interiorWallAxis(s);
    const half = axis.thickness / 2;
    const home = (q: Vec2): Vec2 => {
      const h = spaceToHome(ctx.space, 0, q);
      return [h.x, h.z];
    };
    const u0 = Math.max(0, so.offset);
    const u1 = Math.min(axis.length, so.offset + so.width);
    if (u1 - u0 < 0.1) return true;
    const out = rotateY(axis.normal, ctx.space.rotationY) as Vec2;
    const draft: PortalDraft = {
      id: `struct:${ctx.room.spaceId}:${so.id}`,
      source: 'STRUCTURE',
      kind: so.type === 'OPENING' ? 'OPENING' : 'DOOR',
      a: ctx,
      b: ctx,
      a0: home(axisPoint(axis, u0, -half)),
      a1: home(axisPoint(axis, u1, -half)),
      b0: home(axisPoint(axis, u0, half)),
      b1: home(axisPoint(axis, u1, half)),
      out,
      yA: ctx.room.baseY,
      yB: ctx.room.baseY,
      openingId: so.id,
      ...(connectionId ? { connectionId } : {}),
    };
    register(draft, diag);
    return true;
  };

  // 2. Connections.
  const connections = [...input.connections].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (const c of connections) {
    if (c.kind !== undefined && c.kind !== 'DOOR' && c.kind !== 'OPENING') continue;
    if (c.spaceBId === null) continue; // "to outside": a boundary, not a portal
    const a = byId.get(c.spaceAId);
    const b = byId.get(c.spaceBId);
    if (!a || !b) {
      diagnostics.push({ code: 'CONNECTION_SPACE_MISSING', connectionId: c.id, spaceId: c.spaceAId, otherSpaceId: c.spaceBId });
      continue;
    }
    if (c.stale) {
      diagnostics.push({ code: 'CONNECTION_STALE', connectionId: c.id, spaceId: a.room.spaceId, otherSpaceId: b.room.spaceId });
      continue;
    }
    const pair = pairKey(a.room.spaceId, b.room.spaceId);
    const wallOpening: RoomOpening | undefined = c.openingAId === null ? undefined : a.space.room.openings.find((o) => o.id === c.openingAId);
    if (!wallOpening) {
      const so = c.openingAId === null ? undefined : a.space.room.structureOpenings.find((o) => o.id === c.openingAId);
      if (so && structureGap(a, so, c.id, (x) => diagnostics.push(x))) continue;
      pending.push({ code: 'CONNECTION_OPENING_MISSING', connectionId: c.id, spaceId: a.room.spaceId, otherSpaceId: b.room.spaceId, pair });
      continue;
    }
    const p = passable(wallOpening.type, wallOpening.sillHeight, wallOpening.height);
    if (!p.ok) {
      diagnostics.push({ code: 'PORTAL_NOT_PASSABLE', connectionId: c.id, spaceId: a.room.spaceId, otherSpaceId: b.room.spaceId, openingId: wallOpening.id, value: p.value });
      continue;
    }
    const ap = wallAperture(a, wallOpening.wallIndex, wallOpening.offset, wallOpening.width);
    if (!ap) {
      pending.push({ code: 'CONNECTION_OPENING_MISSING', connectionId: c.id, spaceId: a.room.spaceId, otherSpaceId: b.room.spaceId, openingId: wallOpening.id, pair });
      continue;
    }
    const mid = lerp(ap.a0, ap.a1, 0.5);
    const t = rayToPolygon(mid, ap.out, b.room.polygon, HOME_WALK_NEIGHBOUR_MAX);
    if (t === null) {
      pending.push({ code: 'PORTAL_NO_NEIGHBOUR', connectionId: c.id, spaceId: a.room.spaceId, otherSpaceId: b.room.spaceId, openingId: wallOpening.id, pair });
      continue;
    }
    register({ id: `conn:${c.id}`, source: 'CONNECTION', kind: wallOpening.type === 'OPENING' || c.kind === 'OPENING' ? 'OPENING' : 'DOOR', a, b, a0: ap.a0, a1: ap.a1, b0: add(ap.a0, scale(ap.out, t)), b1: add(ap.a1, scale(ap.out, t)), out: ap.out, yA: a.room.baseY, yB: b.room.baseY, connectionId: c.id, openingId: wallOpening.id }, (x) => diagnostics.push(x));
  }

  // 3. A door or opening with a neighbour within 0.5 m on the same level (an OUTDOOR room included).
  for (const a of ctxs) {
    for (const o of a.space.room.openings) {
      if (o.type === 'WINDOW') continue;
      if (!passable(o.type, o.sillHeight, o.height).ok) continue;
      const ap = wallAperture(a, o.wallIndex, o.offset, o.width);
      if (!ap) continue;
      const mid = lerp(ap.a0, ap.a1, 0.5);
      let best: { b: RoomCtx; t: number } | null = null;
      for (const b of ctxs) {
        if (b === a || b.room.levelId !== a.room.levelId) continue;
        const t = rayToPolygon(mid, ap.out, b.room.polygon, HOME_WALK_NEIGHBOUR_MAX);
        if (t !== null && (best === null || t < best.t - 1e-9)) best = { b, t };
      }
      if (!best) continue;
      const { b, t } = best;
      register({ id: `near:${a.room.spaceId}:${o.id}`, source: 'NEIGHBOUR', kind: o.type === 'OPENING' ? 'OPENING' : 'DOOR', a, b, a0: ap.a0, a1: ap.a1, b0: add(ap.a0, scale(ap.out, t)), b1: add(ap.a1, scale(ap.out, t)), out: ap.out, yA: a.room.baseY, yB: b.room.baseY, openingId: o.id }, (x) => diagnostics.push(x));
    }
  }

  // Gaps in interior walls.
  for (const a of ctxs) for (const so of a.space.room.structureOpenings) structureGap(a, so, undefined, () => undefined);

  // A connection whose opening is missing is only worth a diagnostic when no other source opened a way between the two rooms.
  const opened = new Set(portals.map((p) => pairKey(p.spaceAId, p.spaceBId)));
  for (const { pair, ...d } of pending) if (!opened.has(pair)) diagnostics.push(d);

  portals.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return { portals, diagnostics };
}
