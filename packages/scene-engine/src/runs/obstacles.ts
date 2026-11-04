/**
 * CV3-05a ADR-05a-3 — the one obstacle predicate of a kitchen run (`runObstacles`): the spans along a run where a module
 * of the run cannot stand (hard, exactly the engine's BLOCK predicates) or should not stand (soft: no-go appliances).
 * Users: the engine's `RUN_GAP` suppression, the planner, `fillRun`, the insert chips and the mid-drag check, so the
 * editor, the planner and the server agree.
 */
import type { PlacedItem, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { FLOOR_TALL_MIN_HEIGHT } from '../carcass/constants';
import { WINDOW_SILL_WIDTH_OVERHANG, footprintCorners, placedItemRotationY } from '../geometry';
import type { ProductDims } from '../validation';
import { FILLER_RANGE, WINDOW_WORKTOP_CLEARANCE } from './constants';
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

export type RunObstacleKind = 'door' | 'window' | 'tall' | 'noGo';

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
}

export interface RunObstacleOptions {
  /** The planner's comfort margins (R8): doors +0.05, windows +0.05 for WALL runs and tall units. */
  planning?: boolean;
  /** BASE runs: the module top a window sill is compared with (the planner: the template envelope over the floor). */
  baseTop?: number;
  /** WALL runs: the wall-unit band when the run has no members yet (the planner). */
  wallBand?: readonly [number, number];
  /** The room polygon, to read a WALL item's facing from its wall (else its stored rotation). */
  polygon?: readonly Vec2[];
}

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
}

export function runObstacleIndex(
  runs: Pick<RunsLayout, 'runs'>,
  scene: Pick<SceneDocument, 'items'>,
  dims: ReadonlyMap<string, ProductDims> | null | undefined,
  polygon?: readonly Vec2[],
): RunObstacleIndex {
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
  return { noGo, talls, wallUnits };
}

/**
 * ADR-05a-3: the obstacle spans of `runId` in its `t`, sorted by `t0` (empty for a detached or unknown run).
 * - Hard, BASE runs: doors; windows whose sill is below a base module's top + `WINDOW_WORKTOP_CLEARANCE` (the run's
 *   base-height members, or `baseTop`); any other window blocks tall members only (`tallOnly`); wall units of the
 *   same wall over a tall band block tall members only (the stack rule).
 * - Hard, WALL runs: doors whose top is above the lowest member bottom; windows overlapping the wall-unit band; tall
 *   BASE-run members of the same wall or face.
 * - Soft (`blocks: false`): no-go items (`KITCHEN_NO_GO`) within `NO_GO_WALL_REACH` of the wall: low ones for BASE runs,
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
  return runObstaclesIn(layout, runObstacleIndex(runs, scene, dims, opts.polygon), opts);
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
    if (isBase) {
      if (baseTop !== undefined && o.sill < baseTop + WINDOW_WORKTOP_CLEARANCE) {
        // Planning: also clear the sill ledge's side overhang (the frame-collision volume of the validation).
        const ledge = planning ? WINDOW_SILL_WIDTH_OVERHANG / 2 : 0;
        out.push({ t0: o.t0 - ledge, t1: o.t1 + ledge, kind: 'window', blocks: true, id: o.openingId });
      }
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

  const { wall } = frame;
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
    if (wMin > NO_GO_WALL_REACH || wMax < -NO_GO_MARGIN) continue;
    if (aMax < -NO_GO_MARGIN || aMin > frame.wallLength + NO_GO_MARGIN) continue;
    const [t0, t1] = toT(aMin, aMax);
    out.push({ t0: t0 - NO_GO_MARGIN, t1: t1 + NO_GO_MARGIN, kind: 'noGo', blocks: false, id: g.item.id });
  }
  return out.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1 || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * ADR-05a-3 (m2): whether the gap `[g0, g1]` lies inside the union of the run's obstacle spans (tall-only ones
 * excluded), each widened by `FILLER_RANGE[1]` on both sides. `obstacles` sorted by `t0` (as `runObstacles` returns).
 */
export function gapExplained(g0: number, g1: number, obstacles: readonly RunObstacle[]): boolean {
  const pad = FILLER_RANGE[1];
  let cursor = g0;
  for (const o of obstacles) {
    if (o.tallOnly) continue;
    const a = o.t0 - pad;
    const b = o.t1 + pad;
    if (b <= cursor) continue;
    if (a > cursor + 1e-9) return false; // a hole in the union before the gap is covered
    cursor = b;
    if (cursor >= g1 - 1e-9) return true;
  }
  return cursor >= g1 - 1e-9;
}
