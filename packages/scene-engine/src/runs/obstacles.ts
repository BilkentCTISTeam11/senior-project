/**
 * CV3-05a ADR-05a-3 — the one obstacle predicate of a kitchen run (`runObstacles`): the spans along a run where a module
 * of the run cannot stand (hard, exactly the engine's BLOCK predicates) or should not stand (soft: no-go appliances).
 * Users: the engine's `RUN_GAP` suppression, the planner, `fillRun`, the insert chips and the mid-drag check, so the
 * editor, the planner and the server agree.
 */
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { FLOOR_TALL_MIN_HEIGHT } from '../carcass/constants';
import { doorSwingPolygon, footprintCorners, openingCollisionVolumes, placedItemRotationY, swingArc } from '../geometry';
import { ensureCounterClockwise, wallsOf, type WallSegment } from '../polygon';
import { structureCorners } from '../structures';
import { interiorWallFaces } from '../structureOpenings';
import type { ProductDims } from '../validation';
import { WINDOW_WORKTOP_CLEARANCE } from './constants';
import { isCornerModule } from './corners';
import { alongInterval } from './frame';
import { isDoorLike } from './openings';
import type { RunLayout, RunMember, RunsLayout } from './types';

/** R5: product categories that nothing is built around (radiator, combi boiler, water heater, air conditioner). */
export const KITCHEN_NO_GO: ReadonlySet<string> = new Set(['petek', 'kombi', 'termosifon', 'klima']);
/** R5: a no-go item counts for a wall when its footprint comes within this distance of the wall face. */
export const NO_GO_WALL_REACH = 0.3;
/** R5: the margin around a no-go item's footprint along the run. */
export const NO_GO_MARGIN = 0.05;
/** R5: a no-go item is a BASE-run obstacle when its bottom is below this height (floor or low items). */
export const NO_GO_LOW_BOTTOM = 0.86;
/** R8: the planner's extra comfort margin beside a door (0.10 with the engine's `OPENING_END_MARGIN`). */
export const PLANNING_DOOR_MARGIN = 0.05;
/** R8: the planner's side margin beside a window for WALL runs and tall units. */
export const PLANNING_WINDOW_MARGIN = 0.05;

export type RunObstacleKind = 'door' | 'window' | 'tall' | 'noGo' | 'structure';

/**
 * Note 19 (05a1a re-check): a gap whose obstacle-free parts cannot take the narrowest fill module (line v1: 0.30 m) is
 * explained. Exclusive: a free part of exactly 0.30 still warns.
 */
export const RUN_GAP_OBSTACLE_SLACK = 0.3;

/**
 * One obstacle span in the run's `t`. `blocks`: a hard span (a module there is a BLOCK). `tallOnly` (05a1a extension):
 * the span blocks only tall members (a window above the worktop, or a wall unit over a tall unit's band); base-height
 * modules may stand there, so it never explains a gap.
 */
export interface RunObstacle {
  t0: number;
  t1: number;
  kind: RunObstacleKind;
  blocks: boolean;
  id: string;
  tallOnly?: boolean;
  /**
   * CV3-09 §4.6 (storage runs): the span blocks only members whose top is higher than this (a window sill: a low storage
   * module may stand under it, a taller one covers the glass). Replaces `tallOnly` for such spans; it never explains a gap.
   */
  blocksAbove?: number;
}

export interface RunObstacleOptions {
  /** The planner's comfort margins (R8): doors +0.05, windows +0.05 for WALL runs and tall units. */
  planning?: boolean;
  /** BASE runs: the module top a window sill is compared with (the planner: the template envelope over the floor). */
  baseTop?: number;
  /** WALL runs: the wall-unit band when the run has no members yet (the planner). */
  wallBand?: readonly [number, number];
  /** BASE runs: the top tall units reach (frame volumes above the worktop block tall members only). Default 2.40. */
  tallTop?: number;
  /** The run's module depth for the cross-wall spans (default: its members' depth, else 0.60 BASE / 0.35 WALL). */
  depth?: number;
  /** The room: door swings, opening frames, structures, and a WALL item's facing (else its stored rotation). */
  room?: ObstacleRoom;
}

export type ObstacleRoom = Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'openings' | 'structureOpenings' | 'structures'>>;

const BASE_FAMILY = new Set(['BASE', 'BASE_SINK', 'BASE_DRAWER', 'BASE_CORNER_L', 'BASE_CORNER_BLIND']);

/** A tall member: a TALL or TALL_APPLIANCE module, or anything taller than `FLOOR_TALL_MIN_HEIGHT`. */
export const isTallMember = (m: Pick<RunMember, 'moduleType' | 'height'>): boolean =>
  m.moduleType === 'TALL' || m.moduleType === 'TALL_APPLIANCE' || m.height > FLOOR_TALL_MIN_HEIGHT;
/** A base-height member: the BASE family, and fillers / end panels up to `FLOOR_TALL_MIN_HEIGHT`. */
export const isBaseHeightMember = (m: Pick<RunMember, 'moduleType' | 'height'>): boolean =>
  m.moduleType !== null &&
  (BASE_FAMILY.has(m.moduleType) || ((m.moduleType === 'FILLER' || m.moduleType === 'END_PANEL') && m.height <= FLOOR_TALL_MIN_HEIGHT));
/** A member's bottom: its derived pose, else its cached position. */
export const memberBottom = (m: Pick<RunMember, 'pose' | 'item'>): number => (m.pose ?? m.item).position.y;

const meets = (a0: number, a1: number, b0: number, b1: number, eps = 1e-6) => Math.min(a1, b1) - Math.max(a0, b0) > eps;
export const runWallKey = (l: Pick<RunLayout, 'run'>): string =>
  'wallId' in l.run.wall ? `w:${l.run.wall.wallId}` : `s:${l.run.wall.structureId}:${l.run.wall.side}`;

interface NoGoItem { item: PlacedItem; corners: Vec2[]; bottom: number; top: number; category: string }
interface TallSpan { id: string; along: [number, number]; bottom: number; top: number }

/**
 * Per-call indexes (CV3-03b security 1: linear): the no-go items once, the tall BASE-run members and the WALL-run
 * members per wall key once. Build it once per validation and pass it to `runObstaclesIn` for every run.
 */
export interface RunObstacleIndex {
  noGo: NoGoItem[];
  talls: Map<string, TallSpan[]>;
  wallUnits: Map<string, TallSpan[]>;
  /** R1: inward door swings (`DOOR_SWING`, floor members only), opening frame and sill volumes (`OPENING_FRAME_COLLISION`) and structures (`STRUCTURE_COLLISION`). */
  arcs: { id: string; poly: Vec2[]; wallIndex?: number; structureId?: string }[];
  frames: { id: string; kind: 'door' | 'window'; poly: Vec2[]; y0: number; y1: number; wallIndex?: number; structureId?: string }[];
  structures: { id: string; poly: Vec2[] }[];
}

export function runObstacleIndex(
  runs: Pick<RunsLayout, 'runs'>,
  scene: Pick<SceneDocument, 'items'>,
  dims: ReadonlyMap<string, ProductDims> | null | undefined,
  room?: ObstacleRoom,
): RunObstacleIndex {
  const polygon = room ? ensureCounterClockwise(room.floorPolygon) : undefined;
  const noGo: NoGoItem[] = [];
  if (dims)
    for (const item of scene.items) {
      if (item.runId !== undefined) continue;
      const d = dims.get(item.productId);
      if (!d || !KITCHEN_NO_GO.has(d.categorySlug ?? '')) continue;
      const rotationY = polygon ? placedItemRotationY(item, polygon) : item.rotationY;
      const corners = footprintCorners({ cx: item.position.x, cz: item.position.z, width: d.width, depth: d.depth, rotationY });
      if (!corners.every(([x, z]) => Number.isFinite(x) && Number.isFinite(z))) continue;
      noGo.push({ item, corners, bottom: item.position.y, top: item.position.y + d.height, category: d.categorySlug! });
    }
  const talls = new Map<string, TallSpan[]>();
  const wallUnits = new Map<string, TallSpan[]>();
  for (const l of runs.runs.values()) {
    if (!l.frame) continue;
    const key = runWallKey(l);
    const target = l.run.kind === 'BASE' ? talls : wallUnits;
    const list = target.get(key) ?? [];
    for (const m of l.members) {
      if (l.run.kind === 'BASE' && !isTallMember(m)) continue;
      const bottom = memberBottom(m);
      list.push({ id: m.item.id, along: alongInterval(l.frame, m.t0, m.t1), bottom, top: bottom + m.height });
    }
    target.set(key, list);
  }
  const arcs: RunObstacleIndex['arcs'] = [];
  const frames: RunObstacleIndex['frames'] = [];
  const structures: RunObstacleIndex['structures'] = [];
  if (room && polygon) {
    const walls = wallsOf(polygon);
    for (const o of room.openings ?? []) {
      const wall = walls[o.wallIndex];
      if (!wall) continue;
      if (o.type === 'DOOR') {
        const arc = doorSwingPolygon(polygon, o);
        if (arc) arcs.push({ id: o.id, poly: arc, wallIndex: o.wallIndex });
      }
      for (const v of openingCollisionVolumes(wall, o))
        frames.push({ id: o.id, kind: o.type === 'DOOR' ? 'door' : 'window', poly: v.corners, y0: v.vMin, y1: v.vMax, wallIndex: o.wallIndex });
    }
    const interior = (room.structures ?? []).filter((x) => x.kind === 'WALL');
    for (const o of room.structureOpenings ?? []) {
      const k = interior.findIndex((x) => x.id === o.structureId);
      if (k < 0) continue;
      const faces = interiorWallFaces(interior[k]!, k);
      for (const face of faces)
        for (const v of openingCollisionVolumes(face, o))
          frames.push({ id: o.id, kind: o.type === 'DOOR' ? 'door' : 'window', poly: v.corners, y0: v.vMin, y1: v.vMax, structureId: o.structureId });
      if (o.type === 'DOOR' && o.swing !== 'NONE') {
        const face = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
        arcs.push({ id: o.id, poly: swingArc(face, o, face.inwardNormal), structureId: o.structureId });
      }
    }
    for (const x of room.structures ?? []) structures.push({ id: x.id, poly: structureCorners(x) });
  }
  return { noGo, talls, wallUnits, arcs, frames, structures };
}

/**
 * The along-wall extent of the part of `poly` (convex) in front of `wall` between depth 0 and `depth` (clipped exactly),
 * or null when nothing of it is there.
 */
export function bandExtent(poly: readonly Vec2[], wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>, depth: number): [number, number] | null {
  let pts: [number, number][] = poly.map(([x, z]) => {
    const rx = x - wall.start[0], rz = z - wall.start[1];
    return [rx * wall.dir[0] + rz * wall.dir[1], rx * wall.inwardNormal[0] + rz * wall.inwardNormal[1]];
  });
  const clip = (keep: (w: number) => number) => {
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const ka = keep(a[1]), kb = keep(b[1]);
      if (ka >= 0) out.push(a);
      if ((ka >= 0) !== (kb >= 0)) {
        const t = ka / (ka - kb);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    pts = out;
  };
  clip((w) => w);
  clip((w) => depth - w);
  if (pts.length < 3) return null;
  let a0 = Infinity, a1 = -Infinity, w0 = Infinity, w1 = -Infinity;
  for (const [a, w] of pts) {
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    w0 = Math.min(w0, w);
    w1 = Math.max(w1, w);
  }
  return w1 - w0 > 1e-4 && a1 - a0 > 1e-6 ? [a0, a1] : null;
}

/**
 * ADR-05a-3: the obstacle spans of `runId` in its `t`, sorted by `t0` (empty for a detached or unknown run).
 * - Hard, BASE runs: doors; windows whose sill is below a base module's top + `WINDOW_WORKTOP_CLEARANCE` (the run's
 *   base-height members, or `baseTop`); any other window blocks tall members only (`tallOnly`); wall units of the
 *   same wall over a tall band block tall members only (the stack rule).
 * - Hard, WALL runs: doors whose top is above the lowest member bottom; windows overlapping the wall-unit band; tall
 *   BASE-run members of the same wall or face.
 * - Soft (`blocks: false`): no-go items (`KITCHEN_NO_GO`) within `NO_GO_WALL_REACH` of the wall, or within the run's module
 *   depth (a corner item on the next wall): low ones for BASE runs,
 *   wall-mounted ones overlapping the wall-unit band for WALL runs; widened by `NO_GO_MARGIN`.
 * - With `planning`: doors widened by `PLANNING_DOOR_MARGIN`, windows by `PLANNING_WINDOW_MARGIN` for WALL runs and
 *   tall units (R8). The engine's own BLOCK margins never change.
 */
export function runObstacles(
  runs: RunsLayout,
  runId: string,
  scene: Pick<SceneDocument, 'items'>,
  dims: ReadonlyMap<string, ProductDims> | null | undefined,
  opts: RunObstacleOptions = {},
): RunObstacle[] {
  const layout = runs.runs.get(runId);
  if (!layout?.frame) return [];
  return runObstaclesIn(layout, runObstacleIndex(runs, scene, dims, opts.room), opts);
}

/** `runObstacles` for one laid-out run with a prebuilt index (linear over a whole validation). */
export function runObstaclesIn(layout: RunLayout, index: RunObstacleIndex, opts: RunObstacleOptions = {}): RunObstacle[] {
  const frame = layout.frame;
  if (!frame) return [];
  const out: RunObstacle[] = [];
  const planning = opts.planning === true;
  const toT = (a0: number, a1: number): [number, number] => {
    const x = frame.sigma * (a0 - frame.fixedAlong);
    const y = frame.sigma * (a1 - frame.fixedAlong);
    return x <= y ? [x, y] : [y, x];
  };
  const isBase = layout.run.kind === 'BASE';
  const key = runWallKey(layout);

  // The wall-unit band: the run's own members, else the planner's band.
  let band: readonly [number, number] | undefined = opts.wallBand;
  if (!isBase && layout.members.length) {
    let lo = Infinity, hi = -Infinity;
    for (const m of layout.members) {
      const b = memberBottom(m);
      lo = Math.min(lo, b);
      hi = Math.max(hi, b + m.height);
    }
    band = [lo, hi];
  }
  // The base top a window sill is checked against: the planner's envelope, else the run's base-height members.
  let baseTop = opts.baseTop;
  if (isBase && baseTop === undefined) {
    let top = -Infinity;
    for (const m of layout.members) if (isBaseHeightMember(m)) top = Math.max(top, memberBottom(m) + m.height);
    if (top > -Infinity) baseTop = top;
  }

  for (const o of layout.openings) {
    if (isDoorLike(o)) {
      if (!isBase && !(band && o.top > band[0])) continue;
      const pad = planning ? PLANNING_DOOR_MARGIN : 0;
      out.push({ t0: o.t0 - pad, t1: o.t1 + pad, kind: 'door', blocks: true, id: o.openingId });
      continue;
    }
    const pad = planning ? PLANNING_WINDOW_MARGIN : 0;
    if (isBase && layout.lineKind === 'STORAGE' && baseTop === undefined) {
      // A storage run has no worktop: each member is judged by its own top against the sill (`RUN_OPENING_CONFLICT`).
      out.push({ t0: o.t0 - pad, t1: o.t1 + pad, kind: 'window', blocks: true, id: o.openingId, blocksAbove: o.sill });
    } else if (isBase) {
      if (baseTop !== undefined && o.sill < baseTop + WINDOW_WORKTOP_CLEARANCE)
        out.push({ t0: o.t0, t1: o.t1, kind: 'window', blocks: true, id: o.openingId });
      else out.push({ t0: o.t0 - pad, t1: o.t1 + pad, kind: 'window', blocks: true, id: o.openingId, tallOnly: true });
    } else if (band && meets(band[0], band[1], o.sill, o.top)) {
      out.push({ t0: o.t0 - pad, t1: o.t1 + pad, kind: 'window', blocks: true, id: o.openingId });
    }
  }

  if (isBase) {
    for (const w of index.wallUnits.get(key) ?? []) {
      const [t0, t1] = toT(w.along[0], w.along[1]);
      out.push({ t0, t1, kind: 'tall', blocks: true, id: w.id, tallOnly: true });
    }
  } else {
    for (const t of index.talls.get(key) ?? []) {
      if (band && !meets(band[0], band[1], t.bottom, t.top)) continue;
      const [t0, t1] = toT(t.along[0], t.along[1]);
      out.push({ t0, t1, kind: 'tall', blocks: true, id: t.id });
    }
  }

  // R1: the cross-wall BLOCK sources of the validation, as hard spans in the run's module band.
  const { wall } = frame;
  const plain = layout.members.filter((m) => !isCornerModule(m));
  const depth = opts.depth ?? (plain.length ? Math.max(...plain.map((m) => m.depth)) : isBase ? 0.6 : 0.35);
  const topBase = baseTop ?? 0.86;
  let tallTop = opts.tallTop ?? 2.4;
  for (const m of layout.members) if (isTallMember(m)) tallTop = Math.max(tallTop, memberBottom(m) + m.height);
  const own = (x: { wallIndex?: number; structureId?: string }) =>
    (x.wallIndex !== undefined && x.wallIndex === frame.roomWallIndex) || (x.structureId !== undefined && x.structureId === frame.structureId);
  const push = (poly: readonly Vec2[], kind: RunObstacleKind, id: string, tallOnly = false, blocksAbove?: number) => {
    const e = bandExtent(poly, wall, depth);
    if (!e || e[1] < 0 || e[0] > frame.wallLength) return;
    const [t0, t1] = toT(e[0], e[1]);
    out.push({ t0, t1, kind, blocks: true, id, ...(tallOnly ? { tallOnly: true } : {}), ...(blocksAbove !== undefined ? { blocksAbove } : {}) });
  };
  // CV3-09 §4.6: a storage run has no worktop, so a frame or sill ledge blocks the members that reach up to it.
  const byTop = layout.lineKind === 'STORAGE' && baseTop === undefined;
  // Door swings (`DOOR_SWING`): floor members only; the run's own doors are spans already.
  if (isBase) for (const a of index.arcs) if (!own(a)) push(a.poly, 'door', a.id);
  // Opening frames and sill ledges (`OPENING_FRAME_COLLISION`) of any wall or face reaching the band, by height.
  for (const f of index.frames) {
    if (isBase && byTop) push(f.poly, f.kind, f.id, false, f.y0);
    else if (isBase) {
      if (meets(0, topBase, f.y0, f.y1, 1e-4)) push(f.poly, f.kind, f.id);
      else if (meets(0, tallTop, f.y0, f.y1, 1e-4)) push(f.poly, f.kind, f.id, true);
    } else if (band && meets(band[0], band[1], f.y0, f.y1, 1e-4)) push(f.poly, f.kind, f.id);
  }
  // Columns and partitions (`STRUCTURE_COLLISION`); a face run's own structure is behind it.
  for (const x of index.structures) if (x.id !== frame.structureId) push(x.poly, 'structure', x.id);
  // Planning comfort only: the extra door margin on door spans that came from other walls.
  if (planning) for (const o of out) if (o.kind === 'door' && !layout.openings.some((x) => x.openingId === o.id)) { o.t0 -= PLANNING_DOOR_MARGIN; o.t1 += PLANNING_DOOR_MARGIN; }

  for (const g of index.noGo) {
    if (isBase ? !(g.bottom < NO_GO_LOW_BOTTOM) : !(g.item.anchor === 'WALL' && band && meets(band[0], band[1], g.bottom, g.top))) continue;
    let wMin = Infinity, wMax = -Infinity, aMin = Infinity, aMax = -Infinity;
    for (const [x, z] of g.corners) {
      const rx = x - wall.start[0], rz = z - wall.start[1];
      const w = rx * wall.inwardNormal[0] + rz * wall.inwardNormal[1];
      const a = rx * wall.dir[0] + rz * wall.dir[1];
      wMin = Math.min(wMin, w);
      wMax = Math.max(wMax, w);
      aMin = Math.min(aMin, a);
      aMax = Math.max(aMax, a);
    }
    // A no-go item the run's modules can actually reach counts, not only one within NO_GO_WALL_REACH of the wall: a
    // combi boiler 0.34 m out on the next wall at a corner meets a 0.35 m wall unit (ITEM_OVERLAP; property sweep #526).
    if (wMin > Math.max(NO_GO_WALL_REACH, depth) || wMax < -NO_GO_MARGIN) continue;
    if (aMax < -NO_GO_MARGIN || aMin > frame.wallLength + NO_GO_MARGIN) continue;
    const [t0, t1] = toT(aMin, aMax);
    out.push({ t0: t0 - NO_GO_MARGIN, t1: t1 + NO_GO_MARGIN, kind: 'noGo', blocks: false, id: g.item.id });
  }
  out.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1 || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // One span per source and extent (a frame volume can repeat its opening's own span).
  return out.filter((o, i) => {
    const p = out[i - 1];
    return !p || p.id !== o.id || p.kind !== o.kind || Math.abs(p.t0 - o.t0) > 1e-9 || Math.abs(p.t1 - o.t1) > 1e-9 || !!p.tallOnly !== !!o.tallOnly;
  });
}

/**
 * ADR-05a-3 (m2, note 19): whether the gap `[g0, g1]` is explained by the run's obstacles (tall-only ones excluded): it
 * lies inside the union of the spans widened by `RUN_GAP_OBSTACLE_SLACK`, and none of its obstacle-free parts can take
 * a module (each is shorter than the slack, exclusive). `obstacles` sorted by `t0` (as `runObstacles` returns).
 */
export function gapExplained(g0: number, g1: number, obstacles: readonly RunObstacle[]): boolean {
  const pad = RUN_GAP_OBSTACLE_SLACK - 1e-9;
  let cursor = g0;
  let covered = false;
  for (const o of obstacles) {
    if (o.tallOnly || o.blocksAbove !== undefined) continue;
    const a = o.t0 - pad;
    const b = o.t1 + pad;
    if (b <= cursor) continue;
    if (a > cursor + 1e-9) return false; // a hole in the union before the gap is covered
    cursor = b;
    if (cursor >= g1 - 1e-9) {
      covered = true;
      break;
    }
  }
  if (!covered) return false;
  // Every obstacle-free part of the gap is shorter than the narrowest module.
  let free = g0;
  for (const o of obstacles) {
    if (o.tallOnly || o.blocksAbove !== undefined || o.t1 <= free || o.t0 >= g1) continue;
    if (o.t0 - free >= RUN_GAP_OBSTACLE_SLACK - 1e-9) return false;
    free = Math.max(free, o.t1);
  }
  return g1 - free < RUN_GAP_OBSTACLE_SLACK - 1e-9;
}
