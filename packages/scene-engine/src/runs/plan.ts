/**
 * CV3-05a §4 (05a1a) — the kitchen planner: roles, the wall chain, corners, fridge, heights, the programme (sink,
 * cooking-zone marker, fill, end panels, hinges), the aisle check and the editing limits. Pure and deterministic; the
 * obstacles come from the engine's own `runObstacles` and every result is checked by `validateScene` in the tests.
 *
 * Coordinates: `u` is metres along a wall from its start (the wall's `dir`); a run's `t` only appears when the plan is
 * written as `runOffset`s. At a chain vertex P is the wall ending there (its high-u end), Q the wall starting there.
 */
import {
  CONFIG_MODULE_ANCHOR,
  type AnchorType,
  type ConfigModuleType,
  type ConfigRevisionPayload,
  type KitchenRun,
  type KitchenRunWallRef,
  type PlacedItem,
  type PlacedItemConfig,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from '../ceilingAreas';
import { allowedFinishIds, resolveConfig, type ConfigRejection } from '../config';
import { ensureCounterClockwise, wallsOf, type WallSegment } from '../polygon';
import { floorElevationAt } from '../raisedAreas';
import { structureCorners, wallAttachmentOf } from '../structures';
import { interiorWallFaces } from '../structureOpenings';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import {
  OPENING_FRAME_DEPTH, WINDOW_SILL_HEIGHT, WINDOW_SILL_INWARD_REACH, WINDOW_SILL_WIDTH_OVERHANG, distancePointToSegment, footprintInsidePolygon,
  convexPolygonsOverlap, doorSwingPolygon, openingCollisionVolumes, swingArc, windowHasSillLedge,
} from '../geometry';
import { resolveWall } from '../wallIds';
import { CORNER_ANGLE_TOL, FILLER_RANGE, RUN_EPS, WORKTOP_CORNER_REACH, WORKTOP_FRONT_OVERHANG } from './constants';
import { cornerOffsets, cornerVertex, isCornerModule, planCorner, type CornerChoice, type CornerLeg } from './corners';
import { fillSegment } from './fill';
import { alongInterval, fixedSideOf } from './frame';
import { applyRunPoses, deriveRuns, layoutRuns } from './layout';
import { isTallMember, runObstacleIndex, runObstaclesIn, runWallKey, type RunObstacle, type RunObstacleKind } from './obstacles';
import { runParts } from './parts';
import type { CornerType, RunLayout, RunsLayout } from './types';

export type { CornerChoice } from './corners';

// ───────────────────────────── constants ─────────────────────────────

/** R10: the shortest BASE run the planner creates or offers. */
export const KITCHEN_MIN_BASE_RUN = 0.6;
/** R10: the shortest WALL run the planner creates. */
export const KITCHEN_MIN_WALL_RUN = 0.4;
/** R10: a kitchen whose BASE runs are shorter than this in total gets `shortWorktop`. */
export const KITCHEN_SHORT_WORKTOP = 1.8;
/** OD5/R6: wall units are 0.90 high when the lowest ceiling over the run is at least this, else 0.72. */
export const WALL_UNIT_TALL_CEILING = 2.45;
/** OD5/R6: a wall unit's bottom never goes below this; 0.54 is the last step down. */
export const WALL_UNIT_MIN_BOTTOM = 1.4;
/** "Tavana kadar kapat": the top-to-ceiling gap the cornice preset closes. */
export const CEILING_CLOSE_RANGE: readonly [number, number] = [0.02, 0.2];
/** OD4/R9: the L corner needs this much free leg on both walls. */
export const L_CORNER_CLEAR = 0.9;
/** R9: a leg should never be left with an unusable stretch of this length before the next obstacle. */
export const CORNER_DEAD_STRETCH: readonly [number, number] = [0.15, 0.3];
/** OD6/R1: the hinge-side clearance between a solo fridge and its side wall. */
export const FRIDGE_WALL_CLEARANCE = 0.05;
/** R2: the scribe filler beside an integrated fridge at its wall. */
export const FRIDGE_SCRIBE = 0.05;
/** R4: the U refusal and the narrow-aisle warning. */
export const AISLE_REFUSE = 0.9;
export const AISLE_NARROW = 1.0;
/** R7: the sink widths in order of preference. */
export const SINK_WIDTHS: readonly number[] = [0.8, 0.9, 0.6];
/** R7: the cooking-zone marker width, its worktop distance to the sink, the ideal, and the side-wall distance. */
export const COOKING_ZONE_WIDTH = 0.6;
export const COOKING_ZONE_SINK: readonly [number, number] = [0.6, 1.2];
export const COOKING_ZONE_IDEAL = 0.9;
export const COOKING_ZONE_WALL = 0.4;
/** R7: a marker this close to a corner module, a tall unit or the fridge gap counts as adjacent (no module fits between). */
export const COOKING_ZONE_ADJACENT = 0.3;
/** A sink window must leave the worktop clear (R7). */
export const SINK_WINDOW_SILL = 0.88;

const GRID = 0.01;
const EPS = 1e-6;

// ───────────────────────────── roles (§4.1) ─────────────────────────────

export type KitchenRole =
  | 'baseFill' | 'sinkBase' | 'drawerBase' | 'baseFiller' | 'cornerL' | 'cornerBlind' | 'wallFill' | 'wallFiller'
  | 'wallCorner' | 'fridgeTall' | 'ovenTall' | 'tall' | 'endPanel';

export interface KitchenRoleEntry {
  productId: string;
  entry: TemplateCatalogEntry;
  payload: ConfigRevisionPayload;
}

export interface KitchenRoles {
  baseFill?: KitchenRoleEntry;
  sinkBase?: KitchenRoleEntry;
  drawerBase?: KitchenRoleEntry;
  baseFiller?: KitchenRoleEntry;
  cornerL?: KitchenRoleEntry;
  cornerBlind?: KitchenRoleEntry;
  wallFiller?: KitchenRoleEntry;
  wallCorner?: KitchenRoleEntry;
  fridgeTall?: KitchenRoleEntry;
  ovenTall?: KitchenRoleEntry;
  tall?: KitchenRoleEntry;
  endPanel?: KitchenRoleEntry;
  /** Every `wallFill` candidate; `wallFillFor(roles, h)` picks the one whose height range holds `h`. */
  wallFills: KitchenRoleEntry[];
}

const onlyNoDoors = (payload: ConfigRevisionPayload) => {
  const doors = payload.options.doors;
  return doors !== undefined && 'values' in doors && doors.values.length > 0 && doors.values.every((v) => v === 0);
};

/**
 * §4.1: each role of a line by module type, slots and option declarations (never by slug). Only placeable templates
 * (ACTIVE line, available, current revision known) take part; the first by product id wins a role.
 */
export function kitchenRoles(catalog: TemplateCatalog, lineId: string): KitchenRoles {
  const roles: KitchenRoles = { wallFills: [] };
  const ids = [...catalog.keys()].sort();
  for (const productId of ids) {
    const entry = catalog.get(productId)!;
    if (entry.lineId !== lineId || entry.lineStatus !== 'ACTIVE' || !entry.available) continue;
    const payload = entry.revisions.get(entry.currentRev);
    if (!payload) continue;
    const r: KitchenRoleEntry = { productId, entry, payload };
    const slots = payload.slots ?? [];
    const set = (role: Exclude<keyof KitchenRoles, 'wallFills'>) => {
      if (!roles[role]) roles[role] = r;
    };
    switch (entry.moduleType) {
      case 'BASE':
        if (!slots.length) set('baseFill');
        break;
      case 'BASE_SINK': set('sinkBase'); break;
      case 'BASE_DRAWER': set('drawerBase'); break;
      case 'FILLER': set('baseFiller'); break;
      case 'BASE_CORNER_L': set('cornerL'); break;
      case 'BASE_CORNER_BLIND': set('cornerBlind'); break;
      case 'WALL':
        if (Object.hasOwn(payload.options, 'panelOnly')) set('wallFiller');
        else if (!onlyNoDoors(payload)) roles.wallFills.push(r);
        break;
      case 'WALL_CORNER': set('wallCorner'); break;
      case 'TALL_APPLIANCE':
        if (slots[0]?.kind === 'FRIDGE_INT') set('fridgeTall');
        else if (slots[0]?.kind === 'OVEN_TALL') set('ovenTall');
        break;
      case 'TALL': set('tall'); break;
      case 'END_PANEL': set('endPanel'); break;
    }
  }
  return roles;
}

const inRange = (value: number, range: { min: number; max: number }) => value >= range.min - EPS && value <= range.max + EPS;

/** §4.1 `wallFill(h)`: a WALL template whose height range holds `h`. */
export const wallFillFor = (roles: KitchenRoles, h: number): KitchenRoleEntry | undefined =>
  roles.wallFills.find((r) => inRange(h, r.payload.params.height));

/** §4.1: the tool is available only with a base fill, a base filler and an end panel. */
export const kitchenAvailable = (roles: KitchenRoles): boolean => !!(roles.baseFill && roles.baseFiller && roles.endPanel);

/** OD3: the default look. */
export interface KitchenLook {
  frontFinish: string;
  handle: string;
  carcass: string;
  worktop: string;
}
export const DEFAULT_KITCHEN_LOOK: Readonly<KitchenLook> = { frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white', worktop: 'white-quartz' };

type Options = Record<string, string | number | boolean>;

/**
 * §4.1 `newModuleConfig`: the current revision, the minimum depth, declared option defaults (else the first value),
 * the look's finishes for the kinds the template offers. It must pass `resolveConfig` (with feasibility).
 */
export function newModuleConfig(
  role: KitchenRoleEntry,
  size: { width: number; height?: number },
  look: Partial<KitchenLook>,
  options: Options = {},
): { ok: true; config: PlacedItemConfig } | { ok: false; reason: 'refuse.config'; rejections: ConfigRejection[] } {
  const { payload, entry, productId } = role;
  const declared: Options = {};
  for (const [key, d] of Object.entries(payload.options)) {
    const value = d.default ?? ('values' in d ? d.values[0] : d.min);
    if (value !== undefined) declared[key] = value;
  }
  const config: PlacedItemConfig = {
    templateRev: entry.currentRev,
    width: round4(size.width),
    height: round4(size.height ?? payload.params.height.min),
    depth: payload.params.depth.min,
    options: { ...declared, ...options },
  };
  for (const kind of ['frontFinish', 'handle', 'carcass', 'worktop'] as const)
    if (payload.finishKinds.includes(kind) && look[kind] !== undefined) config[kind] = look[kind];
  const resolved = resolveConfig(
    {
      productId,
      rev: entry.currentRev,
      payload,
      finishes: allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: false }),
      carcass: { moduleType: entry.moduleType, line: entry.lineCarcass },
    },
    config,
    productId,
  );
  return resolved.ok ? { ok: true, config } : { ok: false, reason: 'refuse.config', rejections: resolved.rejections };
}

const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;

// ───────────────────────────── wall units (§4.3) ─────────────────────────────

/**
 * OD5/R6: the wall-unit height for a lowest ceiling `c` (or the user's 0.72 / 0.90): 0.90 when `c ≥ 2.45`, else 0.72;
 * the bottom is `min(wallUnitBottom + h, c) − h`; below 1.40 it steps down to 0.54; still below → null (`wallTooLow`).
 */
export function wallUnitPlan(
  ceiling: number,
  wallUnitBottom: number,
  override?: number,
): { height: number; bottom: number; top: number } | null {
  const first = override ?? (ceiling >= WALL_UNIT_TALL_CEILING - EPS ? 0.9 : 0.72);
  for (const h of [first, ...[0.72, 0.54].filter((x) => x < first - EPS)]) {
    const bottom = Math.min(wallUnitBottom + h, ceiling) - h;
    if (bottom >= WALL_UNIT_MIN_BOTTOM - EPS) return { height: h, bottom: round4(bottom), top: round4(bottom + h) };
  }
  return null;
}

/** OD5: the tall height that meets the wall units: `wallUnitBottom + h` (2.35 for 0.90; 2.17 for 0.72 and 0.54). */
export const tallHeightFor = (wallUnitBottom: number, h: number): number => round4(wallUnitBottom + Math.max(h, 0.72));

/** "Tavana kadar kapat": the cornice height (whole cm) that closes a top-to-ceiling gap of 2–20 cm, else null. */
export function ceilingCloseHeight(ceiling: number, top: number): number | null {
  const gap = ceiling - top;
  if (gap < CEILING_CLOSE_RANGE[0] - EPS || gap > CEILING_CLOSE_RANGE[1] + EPS) return null;
  return Math.max(CEILING_CLOSE_RANGE[0], Math.floor(gap * 100 + 1e-6) / 100);
}

// ───────────────────────────── chain (§4.2) ─────────────────────────────

export type KitchenChainRefusal = 'empty' | 'tooMany' | 'notAdjacent' | 'faceMixed' | 'hasRun' | 'unknownWall';

export interface KitchenChainWall {
  ref: KitchenRunWallRef;
  key: string;
  roomWallIndex: number | null;
  structureId?: string;
  wall: WallSegment;
  length: number;
  /** Along-wall spans of existing runs on this wall, by kind. */
  occupied: { BASE: [number, number][]; WALL: [number, number][] };
}

export interface KitchenChainCorner {
  vertex: number;
  /** Indexes into `walls`: P ends at the vertex, Q starts there. */
  p: number;
  q: number;
  angleDeg: number;
  status: 'ok' | 'angle';
}

export interface KitchenChain {
  walls: KitchenChainWall[];
  corners: KitchenChainCorner[];
  shape: 'straight' | 'L' | 'U';
}

type PlanRoom = RoomDocument;

const refKey = (ref: KitchenRunWallRef) => ('wallId' in ref ? `w:${ref.wallId}` : `s:${ref.structureId}:${ref.side}`);

function faceSegment(room: PlanRoom, ref: { structureId: string; side: 'A' | 'B' }): WallSegment | null {
  const k = (room.structures ?? []).filter((s) => s.kind === 'WALL').findIndex((s) => s.id === ref.structureId);
  const s = (room.structures ?? []).find((x) => x.id === ref.structureId);
  if (!s || s.kind !== 'WALL' || k < 0) return null;
  const [a, b] = interiorWallFaces(s, k);
  return ref.side === 'A' ? a : b;
}

/**
 * §4.2 `kitchenChain`: the picks normalised along the ring (with the wrap), a contiguous chain of 1–3 room walls or
 * exactly one interior-wall face. A reflex vertex splits the chain (no corner there). With `scene`, existing runs on
 * the picked walls are recorded; a multi-wall chain over a wall with a BASE run, or a wall left without a free
 * 0.60 m stretch, is `hasRun` (a second run on the same wall is allowed when the stretches are disjoint, m4).
 */
export function kitchenChain(
  room: PlanRoom,
  picks: readonly KitchenRunWallRef[],
  scene?: Pick<SceneDocument, 'items' | 'kitchenRuns'>,
  templates?: TemplateCatalog | null,
): KitchenChain | { refused: KitchenChainRefusal } {
  if (!picks.length) return { refused: 'empty' };
  const unique = [...new Map(picks.map((p) => [refKey(p), p])).values()];
  const faces = unique.filter((p) => 'structureId' in p);
  if (faces.length && unique.length > 1) return { refused: 'faceMixed' };
  if (unique.length > 3) return { refused: 'tooMany' };
  const walls: KitchenChainWall[] = [];
  const corners: KitchenChainCorner[] = [];
  if (faces.length) {
    const ref = faces[0] as { structureId: string; side: 'A' | 'B' };
    const seg = faceSegment(room, ref);
    if (!seg || !(seg.length > RUN_EPS)) return { refused: 'unknownWall' };
    walls.push({ ref, key: refKey(ref), roomWallIndex: null, structureId: ref.structureId, wall: seg, length: seg.length, occupied: { BASE: [], WALL: [] } });
  } else {
    const n = room.floorPolygon.length;
    const all = wallsOf(room.floorPolygon);
    const indexes = new Set<number>();
    for (const p of unique) {
      const r = resolveWall(room, p);
      if (!r || !('wallId' in p)) return { refused: 'unknownWall' };
      indexes.add(r.index);
    }
    let order: number[];
    if (indexes.size === n) order = [...indexes].sort((a, b) => a - b);
    else {
      const starts = [...indexes].filter((i) => !indexes.has((i - 1 + n) % n));
      if (starts.length !== 1) return { refused: 'notAdjacent' };
      order = [];
      for (let i = starts[0]!; indexes.has(i) && order.length < indexes.size; i = (i + 1) % n) order.push(i);
      if (order.length !== indexes.size) return { refused: 'notAdjacent' };
    }
    for (const i of order) {
      const seg = all[i]!;
      const ref = { wallId: room.walls![i]!.id };
      walls.push({ ref, key: refKey(ref), roomWallIndex: i, wall: seg, length: seg.length, occupied: { BASE: [], WALL: [] } });
    }
    for (let k = 0; k + 1 < order.length; k++) {
      const vertex = order[k + 1]!;
      const c = cornerVertex(room.floorPolygon, vertex, all);
      if (c.status === 'reflex') continue;
      corners.push({ vertex, p: k, q: k + 1, angleDeg: c.angleDeg, status: c.status });
    }
  }
  if (scene?.kitchenRuns?.length) {
    const layout = layoutRuns(room, scene, null, templates);
    for (const l of layout.runs.values()) {
      if (!l.frame || !l.members.length) continue;
      const w = walls.find((x) => x.key === runWallKey(l));
      if (!w) continue;
      w.occupied[l.run.kind].push(alongInterval(l.frame, l.extent[0], l.extent[1]));
    }
    for (const w of walls) {
      if (!w.occupied.BASE.length) continue;
      if (walls.length > 1) return { refused: 'hasRun' };
      const free = subtract([[0, w.length]], w.occupied.BASE);
      if (!free.some(([a, b]) => b - a >= KITCHEN_MIN_BASE_RUN - EPS)) return { refused: 'hasRun' };
    }
  }
  return { walls, corners, shape: corners.length === 0 ? 'straight' : corners.length === 1 ? 'L' : 'U' };
}

function subtract(pieces: [number, number][], spans: readonly (readonly [number, number])[]): [number, number][] {
  let out = pieces.map((p) => [...p] as [number, number]);
  for (const [s0, s1] of spans) {
    const next: [number, number][] = [];
    for (const [a, b] of out) {
      if (s1 <= a + EPS || s0 >= b - EPS) {
        next.push([a, b]);
        continue;
      }
      if (s0 > a + EPS) next.push([a, s0]);
      if (s1 < b - EPS) next.push([s1, b]);
    }
    out = next;
  }
  return out;
}

// ───────────────────────────── request and result ─────────────────────────────

export type KitchenFridge = { kind: 'SOLO'; width: 0.6 | 0.7 | 0.8 | 0.9 } | { kind: 'BUILT_IN' } | { kind: 'NONE' };

export interface KitchenPlanRequest {
  lineId: string;
  picks: KitchenRunWallRef[];
  /** OD6: required. */
  fridge: KitchenFridge;
  /** OD4: per chain vertex; absent → the preselected choice. */
  corners?: Record<number, CornerChoice>;
  extras?: { ovenTall?: boolean; pantry?: boolean };
  /** OD5: wall units (default on); the height from the ceiling unless 0.72 / 0.90 is given. */
  wallUnits?: boolean;
  wallHeight?: 0.72 | 0.9;
  /** "Tavana kadar kapat" (default off, O6). */
  ceilingClose?: boolean;
  /** OD2: auto-fill (default on); off is "Boş başla" (corner modules, the fridge and one 60 per run). */
  autoFill?: boolean;
  /** "Açık uçlara yan panel" (default on). */
  endPanels?: boolean;
  /** "Kapının diğer tarafı": the `doorSegments[].key`s of the summary to create as extra runs (+1 placement each). */
  doorSegments?: string[];
  look?: Partial<KitchenLook>;
}

export interface PlannedMember {
  id: string;
  runId: string;
  productId: string;
  role: KitchenRole;
  anchor: AnchorType;
  runOffset: number;
  config: PlacedItemConfig;
}

export type KitchenPlanWarning =
  | { code: 'aisle.narrow'; runId: string; cm: number; to: 'wall' | 'structure' | 'run' }
  | { code: 'shortWorktop'; cm: number }
  | { code: 'wallTooLow'; wallKey: string; ceiling: number }
  | { code: 'fridgeNoWall' }
  | { code: 'fridgeNoSpace' }
  | { code: 'noSink' }
  | { code: 'noCookingZone' }
  | { code: 'noGo'; category: string; itemId: string; kind: 'BASE' | 'WALL' }
  | { code: 'panelSkipped'; runId: string; reason: EndPanelSkipReason };

export interface KitchenCornerOptions {
  vertex: number;
  angleDeg: number;
  status: 'ok' | 'angle';
  allowL: boolean;
  /** R9 `corner.lBlocked`: what is within 0.90 m of the vertex (or the angle). */
  lBlocked?: { what: RunObstacleKind | 'wallEnd' | 'angle' | 'run'; id?: string };
  /** The owners a 1.00 blind corner fits for (its owner leg 1.055 free, the joiner leg 0.60). */
  blindOwners: ('P' | 'Q')[];
  /** The owners a plain corner may have: its joiner leg is clear for the owner module's depth (both when neither is). */
  noneOwners: ('P' | 'Q')[];
  /** "Devam eden duvar": the longer wall, Q on a tie. */
  defaultOwner: 'P' | 'Q';
  preselect: CornerChoice;
}

export interface KitchenPlanSummary {
  shape: KitchenChain['shape'];
  runs: number;
  modules: number;
  /** Placements the plan adds (`placementCount`: a run is one). */
  placements: number;
  sink: boolean;
  cookingZone: boolean;
  /** §4.1: marker roles the line lacks (the planner then omits that marker). */
  missingRoles: ('sinkBase' | 'drawerBase')[];
  corners: KitchenCornerOptions[];
  /** Per chain wall: the lowest ceiling, the wall-unit height (null: `wallTooLow`) and the "Tavana kadar kapat" height. */
  walls: { key: string; ceiling: number; wallHeight: number | null; ceilingClose: number | null }[];
  fridge: { placed: boolean; wallKey?: string; side?: 'start' | 'end' };
  /** Stretches beyond a door, offered as extra runs (opt-in). */
  doorSegments: { key: string; wallKey: string; u0: number; u1: number }[];
  /** Free stretches the fill left (no module fits), along-wall metres. */
  freeStretches: { wallKey: string; u0: number; u1: number }[];
  warnings: KitchenPlanWarning[];
}

export type KitchenPlanRefusal =
  | { refused: KitchenChainRefusal }
  | { refused: 'unavailable' }
  | { refused: 'corner'; vertex: number }
  | { refused: 'aisle.refuseU'; cm: number }
  | { refused: 'refuse.config'; role: KitchenRole }
  | { refused: 'nothing' }
  | { refused: 'limit.runs' }
  | { refused: 'limit.modules' };

export interface KitchenPlan {
  runs: KitchenRun[];
  members: PlannedMember[];
  summary: KitchenPlanSummary;
}

export interface KitchenPlanOptions {
  /** Product dims (no-go categories). */
  dims?: ReadonlyMap<string, ProductDims> | null;
  /** New ids (deterministic `kr…`/`km…` by default, skipping ids the scene uses). */
  newId?: (kind: 'run' | 'item') => string;
  /** Runs and members of the whole design after the plan (the store's limits). */
  maxRuns?: number;
  maxMembers?: number;
}

// ───────────────────────────── internal model ─────────────────────────────

type EndKind = 'wall' | 'open' | 'corner';
type Side = 'lo' | 'hi';

interface Span { u0: number; u1: number; kind: RunObstacleKind | 'run' | 'fridge'; id: string; blocks: boolean; tallOnly?: boolean }

interface PlanWall {
  i: number;
  cw: KitchenChainWall;
  L: number;
  /** End classes ignoring chain corners. */
  raw: Record<Side, 'wall' | 'open'>;
  base: Span[];
  windows: Span[];
  ceiling: number;
  wallUnit: { height: number; bottom: number; top: number } | null;
  tallH: number;
  fridgeZone?: [number, number];
  baseTop: number;
  /** The clearance a module of each kind needs from a wall-closed end (> 0 only at an acute vertex). */
  endMin: Record<'BASE' | 'WALL', Record<Side, number>>;
  /** What an earlier corner of the chain took from each end (BASE), and whether that is a corner module. */
  occ: Record<Side, Occupied>;
  /** The reflex marks of `occ` as first set (for the WALL corners). */
  wallOcc?: Record<Side, Occupied>;
  /** Ends at a dead chain vertex where this wall is the implicit joiner (its runs stop short there). */
  deadCorner: Side[];
}

interface Occupied { d: number; module: boolean }
const FREE: Occupied = { d: 0, module: false };
/** A reflex chain vertex: the engine pairs the runs there implicitly, so a corner module needs a plain neighbour. */
const REFLEX: Occupied = { d: 0, module: true };

function reflexAt(ctx: Ctx, chain: KitchenChain, cw: KitchenChainWall, side: Side): boolean {
  if (cw.roomWallIndex === null || chain.walls.length < 2) return false;
  const n = ctx.room.floorPolygon.length;
  const vertex = side === 'lo' ? cw.roomWallIndex : (cw.roomWallIndex + 1) % n;
  const other = side === 'lo' ? (cw.roomWallIndex - 1 + n) % n : (cw.roomWallIndex + 1) % n;
  return chain.walls.some((w) => w.roomWallIndex === other) && cornerVertex(ctx.room.floorPolygon, vertex).status === 'reflex';
}
/** A run holding a corner module at one end keeps room for one plain module before a corner at its other end. */
const occupiedLength = (o: Occupied) => o.d + (o.module ? 0.3 : 0);

interface PCorner { vertex: number; role: 'owner' | 'joiner'; type: CornerType; min: number; partner: PRun; zone: boolean }

interface PMod {
  u0: number;
  u1: number;
  role: KitchenRole;
  height: number;
  options: Options;
  fixed: boolean;
  corner?: boolean;
  tall?: boolean;
  fridge?: boolean;
}

interface PRun {
  kind: 'BASE' | 'WALL';
  w: PlanWall;
  s0: number;
  s1: number;
  ends: Record<Side, EndKind>;
  corner: Partial<Record<Side, PCorner>>;
  mods: PMod[];
  obs: Span[];
  fixedEnd: 'START' | 'END';
  id: string;
  fridgeGap?: [number, number];
  doorSegment?: boolean;
  /** The stretch had a wall-closed end before the fridge gap took it (no optional corner filler then). */
  wallEnded: boolean;
  /** The stretch length before the fridge (the "longest run" of §4.3/§4.4). */
  len0: number;
}

interface Ctx {
  room: PlanRoom;
  scene: SceneDocument;
  catalog: TemplateCatalog;
  roles: KitchenRoles;
  req: Required<Pick<KitchenPlanRequest, 'wallUnits' | 'ceilingClose' | 'autoFill' | 'endPanels'>> & KitchenPlanRequest;
  look: KitchenLook;
  dims: ReadonlyMap<string, ProductDims> | null;
  polygon: Vec2[];
  panelT: number;
  wub: number;
  warnings: KitchenPlanWarning[];
  free: KitchenPlanSummary['freeStretches'];
}

const sideAt = (r: PRun, side: Side) => (side === 'lo' ? r.s0 : r.s1);
const overlaps = (a0: number, a1: number, b0: number, b1: number, eps = 1e-6) => Math.min(a1, b1) - Math.max(a0, b0) > eps;
const grid = (x: number) => Math.round(x / GRID) * GRID;

// ───────────────────────────── per-wall obstacles ─────────────────────────────

function wallEndKind(room: PlanRoom, cw: KitchenChainWall, side: Side): 'wall' | 'open' {
  if (cw.roomWallIndex !== null) {
    const n = room.floorPolygon.length;
    const vertex = side === 'lo' ? cw.roomWallIndex : (cw.roomWallIndex + 1) % n;
    const c = cornerVertex(room.floorPolygon, vertex);
    return c.status !== 'reflex' && c.angleDeg <= 90 + CORNER_ANGLE_TOL + 1e-9 ? 'wall' : 'open';
  }
  const structure = (room.structures ?? []).find((s) => s.id === cw.structureId);
  if (!structure || !wallAttachmentOf(structure, room.floorPolygon)) return 'open';
  const point = side === 'lo' ? cw.wall.start : cw.wall.end;
  return wallsOf(ensureCounterClockwise(room.floorPolygon)).some((w) => distancePointToSegment(point, w.start, w.end) <= 0.005) ? 'wall' : 'open';
}

/** The lowest ceiling over a wall stretch at the wall-unit depth (the I5 sampling: points along and across). */
function lowestCeiling(room: PlanRoom, w: WallSegment, u0: number, u1: number, depth: number): number {
  let c = Infinity;
  const steps = Math.max(2, Math.ceil((u1 - u0) / 0.25));
  for (let k = 0; k <= steps; k++) {
    const u = u0 + ((u1 - u0) * k) / steps;
    for (const d of [0, depth]) {
      const x = w.start[0] + w.dir[0] * u + w.inwardNormal[0] * d;
      const z = w.start[1] + w.dir[1] * u + w.inwardNormal[1] * d;
      c = Math.min(c, ceilingElevationAt(room, x, z));
    }
  }
  return c;
}

const provisionalRun = (id: string, kind: 'BASE' | 'WALL', ref: KitchenRunWallRef): KitchenRun => ({ id, kind, wall: ref, fixedEnd: 'START', inset: 0 });

/** Obstacles of a provisional (START, inset 0) run on a chain wall, so `t` is `u`. */
function wallObstacles(ctx: Ctx, layout: RunsLayout, runId: string, scene: Pick<SceneDocument, 'items'>, opts: Parameters<typeof runObstaclesIn>[2]): RunObstacle[] {
  const l = layout.runs.get(runId);
  if (!l?.frame) return [];
  return runObstaclesIn(l, runObstacleIndex(layout, scene, ctx.dims, ctx.polygon), opts);
}

const toSpan = (o: RunObstacle): Span => ({ u0: o.t0, u1: o.t1, kind: o.kind, id: o.id, blocks: o.blocks, ...(o.tallOnly ? { tallOnly: true } : {}) });

function planWalls(ctx: Ctx, chain: KitchenChain): PlanWall[] {
  const ids = chain.walls.map((_, i) => `__plan_b${i}`);
  const scene: SceneDocument = { ...ctx.scene, kitchenRuns: [...(ctx.scene.kitchenRuns ?? []), ...chain.walls.map((cw, i) => provisionalRun(ids[i]!, 'BASE', cw.ref))] };
  const layout = layoutRuns(ctx.room, scene, ctx.dims, ctx.catalog);
  const baseH = ctx.roles.baseFill?.payload.params.height.min ?? 0.86;
  return chain.walls.map((cw, i) => {
    const L = cw.length;
    const occ = { lo: reflexAt(ctx, chain, cw, 'lo') ? REFLEX : FREE, hi: reflexAt(ctx, chain, cw, 'hi') ? REFLEX : FREE };
    const mid: Vec2 = [cw.wall.start[0] + cw.wall.dir[0] * L / 2 + cw.wall.inwardNormal[0] * 0.3, cw.wall.start[1] + cw.wall.dir[1] * L / 2 + cw.wall.inwardNormal[1] * 0.3];
    const baseTop = floorElevationAt(ctx.room, mid[0], mid[1]) + baseH;
    const obstacles = wallObstacles(ctx, layout, ids[i]!, scene, { planning: true, baseTop, polygon: ctx.polygon }).map(toSpan);
    const openings = layout.runs.get(ids[i]!)?.openings ?? [];
    const windows: Span[] = openings.filter((o) => o.type !== 'DOOR' && !(o.type === 'OPENING' && o.sill <= 0.02)).map((o) => ({ u0: o.t0, u1: o.t1, kind: 'window', id: o.openingId, blocks: false }));
    const base = [
      ...obstacles,
      ...doorArcSpans(ctx, cw, baseDepth()),
      ...cw.occupied.BASE.map(([a, b]): Span => ({ u0: a, u1: b, kind: 'run', id: 'run', blocks: true })),
    ].sort((a, b) => a.u0 - b.u0);
    const ceiling = lowestCeiling(ctx.room, cw.wall, 0, L, 0.35);
    const wallUnit = wallUnitPlan(ceiling, ctx.wub, ctx.req.wallHeight);
    const tallH = Math.min(tallHeightFor(ctx.wub, wallUnit?.height ?? (ceiling >= WALL_UNIT_TALL_CEILING ? 0.9 : 0.72)), Math.floor(ceiling * 100 + 1e-6) / 100);
    const raw = { lo: wallEndKind(ctx.room, cw, 'lo'), hi: wallEndKind(ctx.room, cw, 'hi') };
    const endMin = (side: Side, depth: number, band: readonly [number, number]) => {
      if (raw[side] !== 'wall' || cw.roomWallIndex === null) return 0;
      const n = ctx.room.floorPolygon.length;
      const c = cornerVertex(ctx.room.floorPolygon, side === 'lo' ? cw.roomWallIndex : (cw.roomWallIndex + 1) % n);
      const leg = { width: 0.6, depth };
      const sweep = cornerOffsets(c.v, c.wp, c.wq, side === 'lo', 'NONE', leg, leg).ownerWallMin;
      return Math.ceil(Math.max(sweep, adjacentOpeningClearance(ctx.room, cw.roomWallIndex, side, depth, band)) * 1000 - 1e-6) / 1000;
    };
    return {
      endMin: {
        BASE: { lo: endMin('lo', 0.6, [0, baseTop]), hi: endMin('hi', 0.6, [0, baseTop]) },
        WALL: { lo: endMin('lo', 0.35, wallBandOf(wallUnitPlan(lowestCeiling(ctx.room, cw.wall, 0, L, 0.35), ctx.wub, ctx.req.wallHeight))), hi: endMin('hi', 0.35, wallBandOf(wallUnitPlan(lowestCeiling(ctx.room, cw.wall, 0, L, 0.35), ctx.wub, ctx.req.wallHeight))) },
      },
      occ, wallOcc: { ...occ },
      deadCorner: [],
      i, cw, L, raw,
      base, windows, ceiling, wallUnit, tallH, baseTop,
    };
  });
}

const baseDepth = () => 0.6 + 0.02;

/**
 * The inward swing arcs of the doors of other walls (and of interior-wall doors) that reach into a wall's base band,
 * as door spans along it (`DOOR_SWING` blocks floor modules there). Conservative: the arc's whole along-wall extent.
 */
function doorArcSpans(ctx: Ctx, cw: KitchenChainWall, depth: number): Span[] {
  const arcs: { id: string; poly: Vec2[] }[] = [];
  for (const o of ctx.room.openings) {
    if (o.type !== 'DOOR' || o.wallIndex === cw.roomWallIndex) continue;
    const poly = doorSwingPolygon(ctx.polygon, o);
    if (poly) arcs.push({ id: o.id, poly });
  }
  const structures = (ctx.room.structures ?? []).filter((s) => s.kind === 'WALL');
  for (const o of ctx.room.structureOpenings ?? []) {
    if (o.type !== 'DOOR' || o.swing === 'NONE') continue;
    const k = structures.findIndex((s) => s.id === o.structureId);
    if (k < 0) continue;
    const faces = interiorWallFaces(structures[k]!, k);
    const face = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
    if (cw.structureId === o.structureId) continue;
    arcs.push({ id: o.id, poly: swingArc(face, o, face.inwardNormal) });
  }
  const w = cw.wall;
  const out: Span[] = [];
  for (const arc of arcs) {
    let wMin = Infinity, aMin = Infinity, aMax = -Infinity;
    for (const [x, z] of arc.poly) {
      const rx = x - w.start[0], rz = z - w.start[1];
      wMin = Math.min(wMin, rx * w.inwardNormal[0] + rz * w.inwardNormal[1]);
      const a = rx * w.dir[0] + rz * w.dir[1];
      aMin = Math.min(aMin, a);
      aMax = Math.max(aMax, a);
    }
    if (wMin > depth || aMax < 0 || aMin > cw.length) continue;
    out.push({ u0: aMin - 0.01, u1: aMax + 0.01, kind: 'door', id: arc.id, blocks: true });
  }
  return out;
}

const wallBandOf = (w: { bottom: number; top: number } | null): [number, number] => (w ? [w.bottom, w.top] : [1.45, 2.35]);

/**
 * A module at a wall end overhangs the adjacent wall by its depth: an opening of that wall within the depth (and the
 * module's height band) needs the module to keep clear of its frame (the sill ledge's reach for a window). 0 otherwise.
 */
function adjacentOpeningClearance(room: PlanRoom, wallIndex: number, side: Side, depth: number, band: readonly [number, number]): number {
  const n = room.floorPolygon.length;
  const other = side === 'lo' ? (wallIndex - 1 + n) % n : (wallIndex + 1) % n;
  const otherLength = wallsOf(room.floorPolygon)[other]!.length;
  let need = 0;
  for (const o of room.openings) {
    if (o.wallIndex !== other) continue;
    const ledge = windowHasSillLedge(o);
    const lo = o.sillHeight - (ledge ? WINDOW_SILL_HEIGHT : 0);
    if (!(Math.min(band[1], o.sillHeight + o.height) - Math.max(band[0], lo) > EPS)) continue;
    const overhang = ledge ? WINDOW_SILL_WIDTH_OVERHANG / 2 : 0;
    // Distance of the opening from the shared vertex along the other wall.
    const d = side === 'lo' ? otherLength - (o.offset + o.width) - overhang : o.offset - overhang;
    if (d < depth - EPS) need = Math.max(need, (ledge ? WINDOW_SILL_INWARD_REACH : OPENING_FRAME_DEPTH) + 0.005);
    // An inward door's leaf sweeps up to its width into the room (DOOR_SWING).
    if (o.type === 'DOOR' && o.swing.startsWith('INWARD') && d < depth - EPS) need = Math.max(need, o.width + 0.005);
  }
  return need;
}

// ───────────────────────────── corners (§4.2) ─────────────────────────────

/** Distance from the vertex along a leg to the first obstacle that a base module meets (tall-only spans excluded). */
function legObstacles(w: PlanWall, side: Side): { d0: number; d1: number; kind: Span['kind']; id: string }[] {
  return w.base
    .filter((s) => !s.tallOnly)
    .map((s) => (side === 'lo' ? { d0: s.u0, d1: s.u1, kind: s.kind, id: s.id } : { d0: w.L - s.u1, d1: w.L - s.u0, kind: s.kind, id: s.id }))
    .filter((s) => s.d1 > 0)
    .sort((a, b) => a.d0 - b.d0);
}

const firstObstacle = (w: PlanWall, side: Side) => legObstacles(w, side)[0];
const freeLeg = (w: PlanWall, side: Side) =>
  Math.min(w.L - occupiedLength(w.occ[side === 'lo' ? 'hi' : 'lo']), Math.max(0, firstObstacle(w, side)?.d0 ?? Infinity));

function cornerOptionsOf(ctx: Ctx, P: PlanWall, Q: PlanWall, c: KitchenChainCorner): KitchenCornerOptions {
  const defaultOwner: 'P' | 'Q' = P.L > Q.L + EPS ? 'P' : 'Q';
  let lBlocked: KitchenCornerOptions['lBlocked'];
  if (c.status !== 'ok') lBlocked = { what: 'angle' };
  else
    for (const [w, side] of [[P, 'hi'], [Q, 'lo']] as const) {
      const hit = legObstacles(w, side).find((o) => o.d0 < L_CORNER_CLEAR - EPS);
      if (hit) {
        lBlocked = { what: hit.kind === 'fridge' ? 'tall' : hit.kind, ...(hit.kind !== 'run' ? { id: hit.id } : {}) };
        break;
      }
      if (freeLeg(w, side) < L_CORNER_CLEAR - EPS) {
        lBlocked = { what: 'wallEnd' };
        break;
      }
    }
  const allowL = !lBlocked && !!ctx.roles.cornerL;
  const blindOwners: ('P' | 'Q')[] = [];
  if (c.status === 'ok' && ctx.roles.cornerBlind)
    for (const owner of [defaultOwner, defaultOwner === 'Q' ? 'P' : 'Q'] as const) {
      const pc = planCorner(ctx.room, c.vertex, 'BASE', { type: 'BLIND', owner });
      const [ow, jw] = owner === 'Q' ? [{ w: Q, s: 'lo' as Side }, { w: P, s: 'hi' as Side }] : [{ w: P, s: 'hi' as Side }, { w: Q, s: 'lo' as Side }];
      if (pc.ownerOffsetMin + 1.0 <= freeLeg(ow.w, ow.s) + EPS && pc.joinerReserve <= freeLeg(jw.w, jw.s) + EPS) blindOwners.push(owner);
    }
  // A plain corner's owner module overhangs the joiner leg by its depth: keep that stretch of the joiner leg clear.
  const legOf = (owner: 'P' | 'Q') => (owner === 'Q' ? { w: P, s: 'hi' as Side } : { w: Q, s: 'lo' as Side });
  // …and the owner's own leg must take a module at the vertex, or the corner is only a gap (left unlinked then).
  const ownLeg = (owner: 'P' | 'Q') => (owner === 'Q' ? { w: Q, s: 'lo' as Side } : { w: P, s: 'hi' as Side });
  const clearOwners = ([defaultOwner, defaultOwner === 'Q' ? 'P' : 'Q'] as const).filter(
    (o) => freeLeg(legOf(o).w, legOf(o).s) >= 0.6 - EPS && freeLeg(ownLeg(o).w, ownLeg(o).s) >= 0.6 - EPS,
  );
  const noneOwners: ('P' | 'Q')[] = [...clearOwners];
  const candidates: CornerChoice[] = [
    ...(allowL ? [{ type: 'L', owner: 'Q' } as CornerChoice] : []),
    ...blindOwners.map((owner): CornerChoice => ({ type: 'BLIND', owner })),
    ...noneOwners.slice(0, 1).map((owner): CornerChoice => ({ type: 'NONE', owner })),
  ];
  // R9 tie-break: never leave 0.15–0.30 m before the next obstacle on either leg.
  const dead = (choice: CornerChoice) => {
    const pc = planCorner(ctx.room, c.vertex, 'BASE', choice);
    const width = choice.type === 'L' ? 0.9 : choice.type === 'BLIND' ? 1.0 : 0;
    const legs: [PlanWall, Side, number][] = choice.owner === 'Q'
      ? [[Q, 'lo', pc.ownerOffsetMin + width], [P, 'hi', pc.joinerReserve]]
      : [[P, 'hi', pc.ownerOffsetMin + width], [Q, 'lo', pc.joinerReserve]];
    return legs.some(([w, side, used]) => {
      const o = firstObstacle(w, side);
      if (!o) return false;
      const left = o.d0 - used;
      return left >= CORNER_DEAD_STRETCH[0] - EPS && left < CORNER_DEAD_STRETCH[1] - EPS;
    });
  };
  // Nothing fits (both legs blocked next to the vertex): a plain corner owned by the default wall; `planKitchen` refuses it.
  const preselect = candidates.find((choice) => !dead(choice)) ?? candidates[0] ?? { type: 'NONE', owner: defaultOwner };
  return { vertex: c.vertex, angleDeg: c.angleDeg, status: c.status, allowL, ...(lBlocked ? { lBlocked } : {}), blindOwners, noneOwners, defaultOwner, preselect };
}

function choiceAllowed(o: KitchenCornerOptions, choice: CornerChoice): boolean {
  if (choice.type === 'L') return o.allowL && choice.owner === 'Q';
  if (choice.type === 'BLIND') return o.blindOwners.includes(choice.owner);
  return o.noneOwners.includes(choice.owner);
}

// ───────────────────────────── intervals and feasibility ─────────────────────────────

interface Interval { a: number; b: number; ends: Record<Side, EndKind | 'fixed'> }

/** The usable bounds of a run: a corner end starts after its reserve (joiner) or owner minimum. */
function bounds(r: PRun): [number, number] {
  let a = r.s0, b = r.s1;
  if (r.corner.lo) a = Math.max(a, r.s0 + r.corner.lo.min);
  if (r.corner.hi) b = Math.min(b, r.s1 - r.corner.hi.min);
  return [a, b];
}

const KIND_RANK: Record<EndKind | 'fixed', number> = { open: 0, wall: 1, fixed: 2, corner: 3 };

/** The free intervals of a run between its bounds, fixed modules and (non-tall-only) obstacles, with their end kinds. */
function intervalsOf(r: PRun, mods: readonly PMod[]): Interval[] {
  const [A, B] = bounds(r);
  const blocks = [
    ...mods.map((m) => ({ u0: m.u0, u1: m.u1, kind: (m.corner ? 'corner' : 'fixed') as EndKind | 'fixed' })),
    ...r.obs.filter((s) => !s.tallOnly).map((s) => ({ u0: s.u0, u1: s.u1, kind: 'open' as EndKind | 'fixed' })),
  ]
    .filter((c) => c.u1 > A - EPS && c.u0 < B + EPS)
    .sort((x, y) => x.u0 - y.u0 || KIND_RANK[y.kind] - KIND_RANK[x.kind]);
  const out: Interval[] = [];
  let cursor = A;
  let kind: EndKind | 'fixed' = r.ends.lo;
  for (const c of blocks) {
    if (c.u0 > cursor + EPS) {
      out.push({ a: cursor, b: Math.min(c.u0, B), ends: { lo: kind, hi: c.kind } });
      cursor = c.u1;
      kind = c.kind;
    } else if (c.u1 > cursor + EPS) {
      cursor = c.u1;
      kind = c.kind;
    } else if (c.u1 >= cursor - EPS && KIND_RANK[c.kind] > KIND_RANK[kind]) kind = c.kind;
    if (cursor >= B - EPS) break;
  }
  if (cursor < B - EPS) out.push({ a: cursor, b: B, ends: { lo: kind, hi: r.ends.hi } });
  return out.filter((iv) => iv.b - iv.a > EPS);
}

interface FillPlan { iv: Interval; lambda: number; forced: number; optional: boolean; panels: number }

/**
 * `final`: the fill that is written. Besides the §4.4 optional corner filler (a run without a wall-closed end), an
 * interval closed by modules at both ends may then take one filler, so a rest of 3–15 cm never stays as a gap (the
 * sink and marker search keeps the strict §4.4 rule).
 */
function fillPlanOf(ctx: Ctx, r: PRun, iv: Interval, final = false): FillPlan {
  const forced = (iv.ends.lo === 'wall' ? 1 : 0) + (iv.ends.hi === 'wall' ? 1 : 0);
  const noWall = !r.wallEnded && r.ends.lo !== 'wall' && r.ends.hi !== 'wall';
  const closedBy = (k: EndKind | 'fixed') => k === 'fixed' || k === 'corner';
  const optional = (noWall && (iv.ends.lo === 'corner' || iv.ends.hi === 'corner')) || (final && closedBy(iv.ends.lo) && closedBy(iv.ends.hi));
  const panels = r.kind === 'BASE' && ctx.req.endPanels ? (iv.ends.lo === 'open' ? 1 : 0) + (iv.ends.hi === 'open' ? 1 : 0) : 0;
  return { iv, lambda: iv.b - iv.a - panels * ctx.panelT, forced, optional, panels };
}

function standardsCm(role: KitchenRoleEntry | undefined): number[] | undefined {
  const std = role?.payload.params.width.standard;
  return std ? std.map((w) => Math.round(w * 100)) : undefined;
}

const fillRole = (ctx: Ctx, r: PRun) => (r.kind === 'BASE' ? ctx.roles.baseFill : wallFillFor(ctx.roles, r.w.wallUnit?.height ?? 0.72));

function fillOf(ctx: Ctx, r: PRun, p: FillPlan) {
  return fillSegment(Math.max(0, p.lambda), { forced: p.forced, optional: p.optional, standards: standardsCm(fillRole(ctx, r)) });
}

/** §4.4 sink/marker rule: internal and wall intervals fill to under 1 cm, an interval with an open end to under 5 cm. */
function intervalsFeasible(ctx: Ctx, r: PRun, mods: readonly PMod[]): boolean {
  for (const iv of intervalsOf(r, mods)) {
    const plan = fillPlanOf(ctx, r, iv);
    const fill = fillOf(ctx, r, plan);
    // Without a module the open ends' panels still close the neighbouring fixed module, so only Λ is left.
    const anchored = iv.ends.lo === 'fixed' || iv.ends.lo === 'corner' || iv.ends.hi === 'fixed' || iv.ends.hi === 'corner';
    const rest = fill.modules.length ? fill.rest : anchored ? Math.max(0, plan.lambda) : iv.b - iv.a;
    const open = iv.ends.lo === 'open' || iv.ends.hi === 'open';
    if (!(rest < (open ? 0.05 : 0.01) - 1e-9)) return false;
  }
  return true;
}

// ───────────────────────────── the planner (§4.3, §4.4) ─────────────────────────────

const defaultIds = (scene: SceneDocument) => {
  const used = new Set([...scene.items.map((i) => i.id), ...(scene.kitchenRuns ?? []).map((r) => r.id)]);
  const counters = { run: 0, item: 0 };
  return (kind: 'run' | 'item') => {
    let id: string;
    do id = `${kind === 'run' ? 'kr' : 'km'}${++counters[kind]}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
};

/**
 * §4.6 `planKitchen`: the runs and members of a new kitchen on the picked walls, and the setup summary, or why not.
 * BASE runs get the plinth and worktop (OD3), WALL runs a cornice only with "Tavana kadar kapat".
 */
export function planKitchen(
  room: PlanRoom,
  scene: SceneDocument,
  catalog: TemplateCatalog,
  request: KitchenPlanRequest,
  options: KitchenPlanOptions = {},
): KitchenPlan | KitchenPlanRefusal {
  const roles = kitchenRoles(catalog, request.lineId);
  if (!kitchenAvailable(roles)) return { refused: 'unavailable' };
  const chain = kitchenChain(room, request.picks, scene, catalog);
  if ('refused' in chain) return chain;
  const line = roles.baseFill!.entry.lineCarcass;
  const ctx: Ctx = {
    room, scene, catalog, roles,
    req: { wallUnits: true, ceilingClose: false, autoFill: true, endPanels: true, ...request },
    look: { ...DEFAULT_KITCHEN_LOOK, ...request.look },
    dims: options.dims ?? null,
    polygon: ensureCounterClockwise(room.floorPolygon),
    panelT: roles.endPanel!.payload.params.width.min ?? line.panelT,
    wub: line.wallUnitBottom,
    warnings: [],
    free: [],
  };
  const newId = options.newId ?? defaultIds(scene);
  const walls = planWalls(ctx, chain);

  // Corners in chain order: each one's options see what the previous corner took from the shared wall.
  const cornerOpts: KitchenCornerOptions[] = [];
  const choices: (CornerChoice | null)[] = [];
  for (const c of chain.corners) {
    const P = walls[c.p]!, Q = walls[c.q]!;
    const o = cornerOptionsOf(ctx, P, Q, c);
    cornerOpts.push(o);
    const dead = !o.allowL && !o.blindOwners.length && !o.noneOwners.length;
    const choice = request.corners?.[c.vertex] ?? (dead ? null : o.preselect);
    if (choice && !choiceAllowed(o, choice)) return { refused: 'corner', vertex: c.vertex };
    choices.push(choice);
    if (!choice) {
      // A dead corner (nothing fits): an implicit plain corner whose joiner is the leg with less room stops short.
      // The joiner must not lose a corner module an earlier corner put at its other end.
      const canJoin = (w: PlanWall, side: Side, owner: 'P' | 'Q') =>
        w.L - occupiedLength(w.occ[side === 'lo' ? 'hi' : 'lo']) >= planCorner(room, c.vertex, 'BASE', { type: 'NONE', owner }).joinerReserve - EPS;
      const pCan = canJoin(P, 'hi', 'Q'), qCan = canJoin(Q, 'lo', 'P');
      if (!pCan && !qCan) return { refused: 'corner', vertex: c.vertex };
      const pShort = pCan && (!qCan || freeLeg(P, 'hi') <= freeLeg(Q, 'lo'));
      const reserve = planCorner(room, c.vertex, 'BASE', { type: 'NONE', owner: pShort ? 'Q' : 'P' }).joinerReserve;
      const span: Span = pShort
        ? { u0: P.L - reserve, u1: P.L + 1, kind: 'run', id: 'corner', blocks: true }
        : { u0: -1, u1: reserve, kind: 'run', id: 'corner', blocks: true };
      (pShort ? P : Q).base.push(span);
      (pShort ? P : Q).deadCorner.push(pShort ? 'hi' : 'lo');
      continue;
    }
    const pc = planCorner(room, c.vertex, 'BASE', choice);
    const width = choice.type === 'L' ? (roles.cornerL?.payload.params.width.min ?? 0.9) : choice.type === 'BLIND' ? (roles.cornerBlind?.payload.params.width.min ?? 1) : 0;
    const [ow, os, jw, js] = choice.owner === 'Q' ? [Q, 'lo', P, 'hi'] as const : [P, 'hi', Q, 'lo'] as const;
    ow.occ = { ...ow.occ, [os]: { d: pc.ownerOffsetMin + width, module: width > 0 } };
    jw.occ = { ...jw.occ, [js]: { d: pc.joinerReserve, module: false } };
  }

  // BASE stretches: the wall minus doors and existing runs; corners need a stretch on both legs at the vertex.
  const splitters = (w: PlanWall) => w.base.filter((s) => s.kind === 'door' || s.kind === 'run').map((s) => [s.u0, s.u1] as [number, number]);
  const pieces = walls.map((w) => subtract([[0, w.L]], splitters(w)).filter(([a, b]) => b - a >= KITCHEN_MIN_BASE_RUN - EPS));
  const atVertex = (k: number, side: Side) => pieces[k]!.find(([a, b]) => (side === 'lo' ? a <= EPS : b >= walls[k]!.L - EPS));
  const liveCorners = chain.corners.map((c, ci) => choices[ci] !== null && !!atVertex(c.p, 'hi') && !!atVertex(c.q, 'lo'));
  const cornerAt = (k: number, side: Side) =>
    chain.corners.findIndex((c, ci) => liveCorners[ci] && ((side === 'hi' && c.p === k) || (side === 'lo' && c.q === k)));

  const runs: PRun[] = [];
  const doorSegments: KitchenPlanSummary['doorSegments'] = [];
  walls.forEach((w, k) => {
    const list = pieces[k]!;
    const touches = list.filter(([a, b]) => (a <= EPS && cornerAt(k, 'lo') >= 0) || (b >= w.L - EPS && cornerAt(k, 'hi') >= 0));
    const chosen = touches.length ? touches : list.length ? [list.reduce((best, p) => (p[1] - p[0] > best[1] - best[0] + EPS ? p : best))] : [];
    for (const p of list) {
      const key = `${w.cw.key}@${Math.round(p[0] * 1000)}`;
      const isChosen = chosen.includes(p);
      if (!isChosen) doorSegments.push({ key, wallKey: w.cw.key, u0: round4(p[0]), u1: round4(p[1]) });
      if (!isChosen && !request.doorSegments?.includes(key)) continue;
      const endKind = (side: Side, at: number): EndKind => {
        const atEnd = side === 'lo' ? at <= EPS : at >= w.L - EPS;
        if (!atEnd) return 'open';
        return cornerAt(k, side) >= 0 ? 'corner' : w.raw[side];
      };
      runs.push({
        kind: 'BASE', w, s0: p[0], s1: p[1], ends: { lo: endKind('lo', p[0]), hi: endKind('hi', p[1]) }, corner: {}, mods: [],
        obs: w.base.filter((s) => s.kind !== 'door' && s.kind !== 'run' && overlaps(s.u0, s.u1, p[0], p[1])),
        fixedEnd: 'START', id: '', ...(isChosen ? {} : { doorSegment: true }), wallEnded: false, len0: 0,
      });
      const added = runs[runs.length - 1]!;
      if (added.ends.lo === 'wall') added.s0 += w.endMin.BASE.lo;
      if (added.ends.hi === 'wall') added.s1 -= w.endMin.BASE.hi;
      added.wallEnded = added.ends.lo === 'wall' || added.ends.hi === 'wall';
      added.len0 = p[1] - p[0];
    }
  });
  if (!runs.length) return { refused: 'nothing' };
  for (const w of walls)
    if (runs.some((r) => r.w === w))
      for (const s of w.base) if (s.kind === 'noGo') ctx.warnings.push({ code: 'noGo', category: categoryOf(ctx, s.id), itemId: s.id, kind: 'BASE' });

  // Corner modules and reserves (§4.2).
  const runAt = (k: number, side: Side) => runs.find((r) => r.w.i === k && r.ends[side] === 'corner');
  chain.corners.forEach((c, ci) => {
    if (!liveCorners[ci]) return;
    const P = runAt(c.p, 'hi');
    const Q = runAt(c.q, 'lo');
    if (!P || !Q) return;
    const choice = choices[ci]!;
    const pc = planCorner(room, c.vertex, 'BASE', choice);
    const [owner, joiner, oSide, jSide] = choice.owner === 'Q' ? [Q, P, 'lo', 'hi'] as const : [P, Q, 'hi', 'lo'] as const;
    owner.corner[oSide] = { vertex: c.vertex, role: 'owner', type: choice.type, min: pc.ownerOffsetMin, partner: joiner, zone: false };
    joiner.corner[jSide] = { vertex: c.vertex, role: 'joiner', type: choice.type, min: pc.joinerReserve, partner: owner, zone: choice.type !== 'NONE' };
    if (choice.type !== 'NONE') {
      const role = choice.type === 'L' ? roles.cornerL! : roles.cornerBlind!;
      const width = role.payload.params.width.min;
      const [u0, u1] = oSide === 'lo' ? [owner.s0 + pc.ownerOffsetMin, owner.s0 + pc.ownerOffsetMin + width] : [owner.s1 - pc.ownerOffsetMin - width, owner.s1 - pc.ownerOffsetMin];
      owner.mods.push({
        u0, u1, role: choice.type === 'L' ? 'cornerL' : 'cornerBlind', height: role.payload.params.height.min, fixed: true, corner: true,
        options: choice.type === 'BLIND' ? { blindSide: choice.owner === 'Q' ? 'L' : 'R' } : {},
      });
    }
  });
  // An unmatched corner end (a missing run) is a plain wall end again.
  for (const r of runs)
    for (const side of ['lo', 'hi'] as const) if (r.ends[side] === 'corner' && !r.corner[side]) r.ends[side] = r.w.raw[side];

  // Fridge and talls (§4.3).
  const fridgeInfo = placeFridge(ctx, runs);

  for (const r of runs) r.fixedEnd = fixedEndOf(r);

  // Sink and cooking-zone marker (§4.4), then the fill.
  const missingRoles: KitchenPlanSummary['missingRoles'] = [];
  if (!roles.sinkBase) missingRoles.push('sinkBase');
  if (!roles.drawerBase) missingRoles.push('drawerBase');
  let sink: { run: PRun; mod: PMod } | null = null;
  let cooking = false;
  const baseRuns = runs.filter((r) => r.kind === 'BASE');
  if (ctx.req.autoFill) {
    if (roles.sinkBase) {
      sink = placeSink(ctx, baseRuns);
      if (!sink) ctx.warnings.push({ code: 'noSink' });
    }
    if (sink && roles.drawerBase) {
      cooking = placeMarker(ctx, baseRuns, sink);
      if (!cooking) ctx.warnings.push({ code: 'noCookingZone' });
    } else if (roles.drawerBase && roles.sinkBase) ctx.warnings.push({ code: 'noCookingZone' });
    for (const r of baseRuns) fillRun(ctx, r);
  } else for (const r of baseRuns) startEmpty(ctx, r);
  for (const r of baseRuns) assignHinges(ctx, r, runs);

  // WALL runs (OD5) after the BASE plan, so the tall members are obstacles.
  let wallRuns: PRun[] = [];
  if (ctx.req.wallUnits) wallRuns = planWallRuns(ctx, chain, walls, baseRuns, runs);

  // CORNER_CONFLICT guard: when both runs end in a corner module at a linked vertex (a run between two corners whose
  // middle an obstacle took), this vertex's module goes, the corner becomes plain and the space is refilled.
  for (const r of [...baseRuns, ...wallRuns])
    for (const side of ['lo', 'hi'] as const) {
      const c = r.corner[side];
      if (!c || c.role !== 'owner' || c.type === 'NONE') continue;
      const partner = c.partner;
      const pSide: Side = partner.corner.lo?.partner === r ? 'lo' : 'hi';
      const endMod = (x: PRun, xs: Side) => [...x.mods].sort((a, b) => (xs === 'lo' ? a.u0 - b.u0 : b.u1 - a.u1))[0];
      if (!endMod(partner, pSide)?.corner) continue;
      r.mods = r.mods.filter((m) => !(m.corner && (side === 'lo' ? m.u0 - r.s0 : r.s1 - m.u1) <= c.min + EPS));
      c.type = 'NONE';
      partner.corner[pSide] = { ...partner.corner[pSide]!, type: 'NONE', zone: false };
      if (ctx.req.autoFill) fillRun(ctx, r);
      else startEmpty(ctx, r);
    }
  // A plain corner whose runs do not both come to it (a dead stretch before an obstacle) only leaves an open worktop
  // corner: unlink it, so each run simply ends there.
  for (const r of [...baseRuns, ...wallRuns])
    for (const side of ['lo', 'hi'] as const) {
      const c = r.corner[side];
      if (!c || c.type !== 'NONE') continue;
      const near = (x: PRun, xs: Side, min: number) =>
        x.mods.some((m) => (xs === 'lo' ? m.u0 - x.s0 : x.s1 - m.u1) <= min + WORKTOP_CORNER_REACH + EPS);
      const partnerSide: Side = c.partner.corner.lo?.partner === r ? 'lo' : 'hi';
      const pc = c.partner.corner[partnerSide];
      if (!pc) continue;
      if (!near(r, side, c.min) || !near(c.partner, partnerSide, pc.min)) {
        delete r.corner[side];
        delete c.partner.corner[partnerSide];
      }
    }
  const all = [...baseRuns.filter((r) => r.mods.length || needsRun(r)), ...wallRuns.filter((r) => r.mods.length || needsRun(r))];
  for (const r of all) r.id = newId('run');
  // Corner links only between runs that exist.
  const kept = new Set(all);
  for (const r of all) for (const side of ['lo', 'hi'] as const) if (r.corner[side] && !kept.has(r.corner[side]!.partner)) delete r.corner[side];
  for (const r of all) r.fixedEnd = fixedEndOf(r);

  // Assemble.
  const out = assemble(ctx, all, newId);
  if ('refused' in out) return out;
  let { kitchenRuns, members } = out;

  // End panels (M4) from the run parts' open ends.
  if (ctx.req.endPanels) {
    const withPlan = sceneWithPlan(room, scene, kitchenRuns, members, catalog, ctx.dims);
    const panels = planEndPanels(room, withPlan, kitchenRuns.filter((r) => r.kind === 'BASE').map((r) => r.id), catalog, ctx.dims, { panelT: ctx.panelT });
    const applied = applyEndPanels(ctx, kitchenRuns, members, panels, newId);
    if ('refused' in applied) return applied;
    ({ kitchenRuns, members } = applied);
    for (const s of panels.skipped) ctx.warnings.push({ code: 'panelSkipped', runId: s.runId, reason: s.reason });
  }

  // Aisle (R4).
  const finalScene = sceneWithPlan(room, scene, kitchenRuns, members, catalog, ctx.dims);
  const layout = layoutRuns(room, finalScene, ctx.dims, catalog);
  const planned = new Set(kitchenRuns.map((r) => r.id));
  for (const a of runAisle(room, layout)) {
    if (!planned.has(a.runId)) continue;
    if (a.to === 'run' && chain.shape === 'U' && a.distance < AISLE_REFUSE - EPS) return { refused: 'aisle.refuseU', cm: Math.floor(a.distance * 100 + 1e-6) };
    if (a.distance < AISLE_NARROW - EPS) ctx.warnings.push({ code: 'aisle.narrow', runId: a.runId, cm: Math.floor(a.distance * 100 + 1e-6), to: a.to });
  }

  const baseLength = kitchenRuns
    .filter((r) => r.kind === 'BASE')
    .reduce((sum, r) => sum + members.filter((m) => m.runId === r.id).reduce((max, m) => Math.max(max, m.runOffset + m.config.width), 0), 0);
  if (baseLength < KITCHEN_SHORT_WORKTOP - EPS) ctx.warnings.push({ code: 'shortWorktop', cm: Math.round(baseLength * 100) });

  const maxRuns = options.maxRuns ?? 8;
  const maxMembers = options.maxMembers ?? 60;
  if ((scene.kitchenRuns?.length ?? 0) + kitchenRuns.length > maxRuns) return { refused: 'limit.runs' };
  if (scene.items.filter((i) => i.runId !== undefined && i.slot === undefined).length + members.length > maxMembers) return { refused: 'limit.modules' };

  return {
    runs: kitchenRuns,
    members,
    summary: {
      shape: chain.shape,
      runs: kitchenRuns.length,
      modules: members.length,
      placements: kitchenRuns.length,
      sink: !!sink,
      cookingZone: cooking,
      missingRoles,
      corners: cornerOpts,
      walls: walls.map((w) => ({
        key: w.cw.key,
        ceiling: round4(w.ceiling),
        wallHeight: w.wallUnit?.height ?? null,
        ceilingClose: w.wallUnit ? ceilingCloseHeight(w.ceiling, w.wallUnit.top) : null,
      })),
      fridge: fridgeInfo,
      doorSegments,
      freeStretches: ctx.free,
      warnings: ctx.warnings,
    },
  };
}

/** An L or blind corner's joiner stays (it holds the corner link the corner module needs, and the leg B panel). */
const needsRun = (r: PRun) => Object.values(r.corner).some((c) => c && c.role === 'joiner' && c.type !== 'NONE' && c.partner.mods.some((m) => m.corner));

/** §4.3: one corner → that end; two → START; else the single wall-closed end; else START. */
function fixedEndOf(r: PRun): 'START' | 'END' {
  const lo = !!r.corner.lo, hi = !!r.corner.hi;
  if (lo !== hi) return lo ? 'START' : 'END';
  if (lo && hi) return 'START';
  const wl = r.ends.lo === 'wall', wh = r.ends.hi === 'wall';
  if (wl !== wh) return wl ? 'START' : 'END';
  return 'START';
}

// ───────────────────────────── fridge ─────────────────────────────

function placeFridge(ctx: Ctx, runs: PRun[]): KitchenPlanSummary['fridge'] {
  const { roles, req } = ctx;
  const fridge = req.fridge;
  const extras: KitchenRoleEntry[] = [
    ...(req.extras?.ovenTall && roles.ovenTall ? [roles.ovenTall] : []),
    ...(req.extras?.pantry && roles.tall ? [roles.tall] : []),
  ];
  const builtIn = fridge.kind === 'BUILT_IN' && !!roles.fridgeTall;
  if (fridge.kind === 'NONE' && !extras.length) return { placed: false };
  const talls = [...(builtIn ? [roles.fridgeTall!] : []), ...extras];
  const solo = fridge.kind === 'SOLO' ? FRIDGE_WALL_CLEARANCE + fridge.width : 0;
  const tallWidth = (t: KitchenRoleEntry) => (inRange(0.6, t.payload.params.width) ? 0.6 : t.payload.params.width.min);
  const tallW = talls.reduce((s, t) => s + tallWidth(t), 0);

  const need = (wallSide: boolean) => {
    const scribe = !solo && wallSide && talls.length ? FRIDGE_SCRIBE : 0;
    const panel = solo && talls.length && req.endPanels ? ctx.panelT : 0;
    return { scribe, panel, total: solo + scribe + panel + tallW };
  };
  const fits = (r: PRun, side: Side, wallSide: boolean) => {
    if (r.kind !== 'BASE' || r.ends[side] === 'corner' || r.corner[side]) return false;
    const total = need(wallSide).total + tallEndExtra(ctx, r, side, talls.length > 0);
    const [a, b] = side === 'lo' ? [r.s0, r.s0 + total] : [r.s1 - total, r.s1];
    const [A, B] = bounds(r);
    if (a < A - EPS || b > B + EPS) return false;
    if (r.mods.some((m) => overlaps(m.u0, m.u1, a, b))) return false;
    if (r.obs.some((s) => overlaps(s.u0, s.u1, a, b))) return false;
    // OD6: never under a window (talls also keep the planning window margin).
    if (r.w.windows.some((s) => overlaps(s.u0, s.u1, a, b))) return false;
    if (talls.length && r.w.base.some((s) => s.tallOnly && overlaps(s.u0, s.u1, a, b))) return false;
    // The tall stack keeps clear of the adjacent wall's openings at the run's other end too.
    const other: Side = side === 'lo' ? 'hi' : 'lo';
    const zone = tallEndExtra(ctx, r, other, talls.length > 0);
    if (zone > 0 && (other === 'lo' ? a < r.s0 + zone - EPS : b > r.s1 - zone + EPS)) return false;
    return true;
  };
  const order = (sides: Side[]) =>
    runs
      .filter((r) => r.kind === 'BASE')
      .map((r, i) => ({ r, i }))
      .sort((x, y) => y.r.len0 - x.r.len0 || x.i - y.i)
      .flatMap(({ r }) => sides.map((side) => ({ r, side })));
  let pick = order(['lo', 'hi']).find(({ r, side }) => r.ends[side] === 'wall' && fits(r, side, true));
  if (!pick) {
    pick = order(['hi', 'lo']).find(({ r, side }) => r.ends[side] === 'open' && fits(r, side, false));
    if (pick) ctx.warnings.push({ code: 'fridgeNoWall' });
  }
  if (!pick) {
    ctx.warnings.push({ code: 'fridgeNoSpace' });
    return { placed: false };
  }
  const { r, side } = pick;
  const wallSide = r.ends[side] === 'wall';
  const { scribe, panel } = need(wallSide);
  const dir = side === 'lo' ? 1 : -1;
  let at = sideAt(r, side) + dir * tallEndExtra(ctx, r, side, talls.length > 0);
  const span = (w: number): [number, number] => {
    const a = at, b = at + dir * w;
    at = b;
    return a <= b ? [a, b] : [b, a];
  };
  if (solo) {
    const gap = span(solo);
    r.fridgeGap = gap;
    r.w.fridgeZone = gap;
    if (side === 'lo') r.s0 = gap[1];
    else r.s1 = gap[0];
    r.ends[side] = 'open';
    if (panel) span(panel);
  } else if (scribe) {
    const [u0, u1] = span(scribe);
    r.mods.push({ u0, u1, role: 'baseFiller', height: roles.baseFiller!.payload.params.height.min, options: {}, fixed: true });
  }
  talls.forEach((t, k) => {
    const [u0, u1] = span(tallWidth(t));
    const role: KitchenRole = t === roles.fridgeTall ? 'fridgeTall' : t === roles.ovenTall ? 'ovenTall' : 'tall';
    const options: Options = {};
    // R11: the integrated fridge hinges on the side away from the worktop (its wall side).
    if (role === 'fridgeTall' && k === 0 && Object.hasOwn(t.payload.options, 'hinge')) options.hinge = hingeTowards(r.w, side === 'lo' ? -1 : 1);
    r.mods.push({ u0, u1, role, height: clampHeight(r.w.tallH, t), options, fixed: true, tall: true, fridge: role === 'fridgeTall' });
  });
  // A leftover under 0.30 m between the tall stack and the next module (nothing fits there) is closed: a solo fridge
  // gap takes it; a built-in fridge's scribe filler widens (to its maximum) and the rest stays at the wall.
  if (talls.length) {
    const stack = r.mods.filter((m) => m.tall);
    const [A, B] = bounds(r);
    const others = r.mods.filter((m) => !m.tall && !(m.role === 'baseFiller' && m.fixed));
    const next = dir > 0
      ? Math.min(B, ...others.filter((m) => m.u0 >= at - EPS).map((m) => m.u0), ...r.w.base.filter((o) => o.u0 >= at - EPS).map((o) => o.u0))
      : Math.max(A, ...others.filter((m) => m.u1 <= at + EPS).map((m) => m.u1), ...r.w.base.filter((o) => o.u1 <= at + EPS).map((o) => o.u1));
    const left = Math.abs(next - at);
    if (left > EPS && left < 0.3 - EPS) {
      for (const m of stack) {
        m.u0 += dir * left;
        m.u1 += dir * left;
      }
      at += dir * left;
      if (solo) {
        if (side === 'lo') r.s0 += left;
        else r.s1 -= left;
        r.fridgeGap = side === 'lo' ? [r.fridgeGap![0], r.fridgeGap![1] + left] : [r.fridgeGap![0] - left, r.fridgeGap![1]];
      } else {
        const filler = r.mods.find((m) => m.role === 'baseFiller' && m.fixed);
        if (filler) {
          const grow = Math.min(left, FILLER_RANGE[1] - (filler.u1 - filler.u0));
          // The filler keeps its wall side; it grows toward the stack, and what it cannot take stays at the wall.
          if (side === 'lo') { filler.u0 += left - grow; filler.u1 += left; } else { filler.u1 -= left - grow; filler.u0 -= left; }
        }
      }
    }
  }
  const lo = Math.min(at, sideAt(r, side)), hi = Math.max(at, sideAt(r, side));
  r.w.fridgeZone = r.fridgeGap ? [Math.min(r.fridgeGap[0], lo), Math.max(r.fridgeGap[1], hi)] : [lo, hi];
  return { placed: true, wallKey: r.w.cw.key, side: side === 'lo' ? 'start' : 'end' };
}

/** Talls at a wall end clear the adjacent wall's openings over their whole height (the base band is cleared already). */
function tallEndExtra(ctx: Ctx, r: PRun, side: Side, talls: boolean): number {
  if (!talls || r.ends[side] !== 'wall' || r.w.cw.roomWallIndex === null) return 0;
  const need = adjacentOpeningClearance(ctx.room, r.w.cw.roomWallIndex, side, 0.6, [0, r.w.tallH]);
  return Math.max(0, need - r.w.endMin.BASE[side]);
}

const clampHeight = (h: number, role: KitchenRoleEntry) => {
  const { min, max } = role.payload.params.height;
  return round4(Math.max(min, Math.min(max, h)));
};

/** The hinge value that puts the hinge toward −u (`dir` −1) or +u (+1): `'L'` is local −X (§2). */
function hingeTowards(w: PlanWall, dir: 1 | -1): 'L' | 'R' {
  const n = w.cw.wall.inwardNormal;
  const localX: Vec2 = [n[1], -n[0]];
  const plusUIsPlusX = localX[0] * w.cw.wall.dir[0] + localX[1] * w.cw.wall.dir[1] > 0;
  return (dir > 0) === plusUIsPlusX ? 'R' : 'L';
}

// ───────────────────────────── sink and marker ─────────────────────────────

/** Candidate offsets on the 1 cm grid of the run's fixed-end distance, nearest the ideal centre first (ties: fixed end). */
function candidates(r: PRun, width: number, ideal: number): { u0: number; d: number; off: number }[] {
  const [A, B] = bounds(r);
  const L = r.w.L;
  const out: { u0: number; d: number; off: number }[] = [];
  // d is the distance of the module's fixed-end edge from the fixed wall end.
  const dMin = r.fixedEnd === 'START' ? A : L - B;
  const dMax = r.fixedEnd === 'START' ? B - width : L - A - width;
  for (let d = Math.ceil(dMin / GRID - 1e-6) * GRID; d <= dMax + EPS; d = grid(d + GRID)) {
    const u0 = r.fixedEnd === 'START' ? d : L - d - width;
    out.push({ u0, d, off: Math.abs(u0 + width / 2 - ideal) });
  }
  return out.sort((x, y) => (Math.abs(x.off - y.off) > 1e-9 ? x.off - y.off : x.d - y.d));
}

/** Free of modules and obstacles, and (with end panels) leaving a panel's room at an open run end or gap edge. */
function clear(ctx: Ctx, r: PRun, u0: number, u1: number, mods: readonly PMod[]): boolean {
  if (mods.some((m) => overlaps(m.u0, m.u1, u0, u1)) || r.obs.some((s) => !s.tallOnly && overlaps(s.u0, s.u1, u0, u1))) return false;
  if (r.kind !== 'BASE' || !ctx.req.endPanels) return true;
  const p = ctx.panelT;
  if (r.ends.lo === 'open' && u0 < r.s0 + p - EPS) return false;
  if (r.ends.hi === 'open' && u1 > r.s1 - p + EPS) return false;
  return !r.obs.some((s) => !s.tallOnly && (overlaps(s.u0 - p, s.u0, u0, u1) || overlaps(s.u1, s.u1 + p, u0, u1)));
}

/** The centre of the run's largest free interval after the panel reservations (§4.4 sink fallback). */
function largestFreeCentre(ctx: Ctx, r: PRun): number | undefined {
  let best: { len: number; centre: number } | undefined;
  for (const iv of intervalsOf(r, r.mods)) {
    const p = fillPlanOf(ctx, r, iv);
    const a = iv.a + (p.panels && iv.ends.lo === 'open' ? ctx.panelT : 0);
    const b = iv.b - (p.panels && iv.ends.hi === 'open' ? ctx.panelT : 0);
    if (!best || b - a > best.len + EPS) best = { len: b - a, centre: (a + b) / 2 };
  }
  return best?.centre;
}

function placeSink(ctx: Ctx, runs: PRun[]): { run: PRun; mod: PMod } | null {
  const role = ctx.roles.sinkBase!;
  const widths = SINK_WIDTHS.filter((w) => inRange(w, role.payload.params.width));
  // R7: the widest window over a BASE run whose sill clears the worktop and that is not a no-go span.
  let ideal: { run: PRun; centre: number } | null = null;
  let widest = 0;
  for (const r of runs)
    for (const win of r.w.windows) {
      const span = r.w.base.find((s) => s.id === win.id);
      if (!span || !span.tallOnly) continue; // base-blocking (sill below the worktop) or unknown
      if (!overlaps(win.u0, win.u1, r.s0, r.s1)) continue;
      if (r.obs.some((s) => s.kind === 'noGo' && overlaps(s.u0, s.u1, win.u0, win.u1))) continue;
      const width = win.u1 - win.u0;
      if (width > widest + EPS) {
        widest = width;
        ideal = { run: r, centre: (win.u0 + win.u1) / 2 };
      }
    }
  const byLength = [...runs].sort((a, b) => b.len0 - a.len0);
  const order = ideal ? [ideal.run, ...byLength.filter((r) => r !== ideal!.run)] : byLength;
  for (const r of order) {
    const centre = ideal && ideal.run === r ? ideal.centre : (largestFreeCentre(ctx, r) ?? (r.s0 + r.s1) / 2);
    for (const width of widths)
      for (const c of candidates(r, width, centre)) {
        const u1 = c.u0 + width;
        if (!clear(ctx, r, c.u0, u1, r.mods)) continue;
        const mod: PMod = { u0: c.u0, u1, role: 'sinkBase', height: role.payload.params.height.min, options: {}, fixed: true };
        if (!intervalsFeasible(ctx, r, [...r.mods, mod])) continue;
        r.mods.push(mod);
        return { run: r, mod };
      }
  }
  return null;
}

/** The distance of a module's near edge from a run's vertex end. */
const fromVertex = (r: PRun, side: Side, m: { u0: number; u1: number }) => (side === 'lo' ? m.u0 - r.s0 : r.s1 - m.u1);

function placeMarker(ctx: Ctx, runs: PRun[], sink: { run: PRun; mod: PMod }): boolean {
  const role = ctx.roles.drawerBase!;
  const width = COOKING_ZONE_WIDTH;
  if (!inRange(width, role.payload.params.width)) return false;
  const targets: { r: PRun; dist: (u0: number) => number }[] = [
    { r: sink.run, dist: (u0) => Math.max(u0 - sink.mod.u1, sink.mod.u0 - (u0 + width)) },
  ];
  for (const side of ['lo', 'hi'] as const) {
    const c = sink.run.corner[side];
    if (!c || !runs.includes(c.partner)) continue;
    const other = c.partner;
    const oSide: Side = other.corner.lo?.partner === sink.run ? 'lo' : 'hi';
    const ds = fromVertex(sink.run, side, sink.mod);
    targets.push({ r: other, dist: (u0) => ds + fromVertex(other, oSide, { u0, u1: u0 + width }) - 0.6 });
  }
  for (const { r, dist } of targets) {
    const blockers: [number, number][] = [
      ...r.mods.filter((m) => m.corner || m.tall).map((m) => [m.u0, m.u1] as [number, number]),
      ...(r.fridgeGap ? [r.fridgeGap] : []),
    ];
    for (const side of ['lo', 'hi'] as const) {
      const c = r.corner[side];
      if (c?.zone) blockers.push(side === 'lo' ? [r.s0, r.s0 + c.min] : [r.s1 - c.min, r.s1]);
    }
    const walls: number[] = [];
    if (r.ends.lo === 'wall') walls.push(0);
    if (r.ends.hi === 'wall') walls.push(r.w.L);
    let best: { u0: number; d: number; off: number } | null = null;
    for (const c of candidates(r, width, (r.s0 + r.s1) / 2)) {
      const u1 = c.u0 + width;
      const dd = dist(c.u0);
      if (dd < COOKING_ZONE_SINK[0] - EPS || dd > COOKING_ZONE_SINK[1] + EPS) continue;
      if (!clear(ctx, r, c.u0, u1, r.mods)) continue;
      if (r.w.windows.some((s) => overlaps(s.u0, s.u1, c.u0, u1))) continue;
      if (blockers.some(([a, b]) => Math.max(a - u1, c.u0 - b) < COOKING_ZONE_ADJACENT - EPS)) continue;
      if (walls.some((x) => Math.min(Math.abs(c.u0 - x), Math.abs(u1 - x)) < COOKING_ZONE_WALL - EPS)) continue;
      const off = Math.abs(dd - COOKING_ZONE_IDEAL);
      if (best && (off > best.off + EPS || (Math.abs(off - best.off) <= EPS && c.d >= best.d))) continue;
      const mod: PMod = { u0: c.u0, u1, role: 'drawerBase', height: role.payload.params.height.min, options: {}, fixed: true };
      if (!intervalsFeasible(ctx, r, [...r.mods, mod])) continue;
      best = { u0: c.u0, d: c.d, off };
    }
    if (best) {
      r.mods.push({ u0: best.u0, u1: best.u0 + width, role: 'drawerBase', height: role.payload.params.height.min, options: {}, fixed: true });
      return true;
    }
  }
  return false;
}

// ───────────────────────────── fill ─────────────────────────────

function fillRun(ctx: Ctx, r: PRun): void {
  const fillRoleEntry = fillRole(ctx, r);
  const fillerRole = r.kind === 'BASE' ? ctx.roles.baseFiller : ctx.roles.wallFiller;
  const height = r.kind === 'BASE' ? (fillRoleEntry?.payload.params.height.min ?? 0.86) : (r.w.wallUnit?.height ?? 0.72);
  const fixedLo = r.fixedEnd === 'START';
  for (const iv of intervalsOf(r, r.mods)) {
    const plan = fillPlanOf(ctx, r, iv, true);
    const fill = fillRoleEntry ? fillOf(ctx, r, plan) : null;
    if (!fill || !fill.modules.length) {
      if (iv.b - iv.a >= 0.05 - EPS) ctx.free.push({ wallKey: r.w.cw.key, u0: round4(iv.a), u1: round4(iv.b) });
      continue;
    }
    const usePanels = plan.panels > 0;
    const wallLo = iv.ends.lo === 'wall', wallHi = iv.ends.hi === 'wall';
    const fillers = fill.fillers.slice(0, fill.forcedCount);
    const optional = fill.fillers.slice(fill.forcedCount);
    const fLo: number[] = [], fHi: number[] = [];
    // Forced fillers against their walls (two walls: the first to the fixed side).
    if (wallLo && wallHi) {
      if (fillers[0] !== undefined) (fixedLo ? fLo : fHi).push(fillers[0]);
      if (fillers[1] !== undefined) (fixedLo ? fHi : fLo).push(fillers[1]);
    } else if (wallLo) fLo.push(...fillers);
    else if (wallHi) fHi.push(...fillers);
    if (optional.length) {
      const cornerLo = iv.ends.lo === 'corner', cornerHi = iv.ends.hi === 'corner';
      const toLo = cornerLo || cornerHi ? cornerLo && (!cornerHi || !fixedLo) : !fixedLo;
      (toLo ? fLo : fHi).push(...optional);
    }
    const panelLo = usePanels && iv.ends.lo === 'open' ? ctx.panelT : 0;
    const panelHi = usePanels && iv.ends.hi === 'open' ? ctx.panelT : 0;
    const rest = Math.max(0, iv.b - iv.a - panelLo - panelHi - fill.coverage / 100);
    // The rest: at a wall end (scribe), else at an open end, else at the far side.
    const restLo = wallLo && wallHi ? fixedLo : wallLo ? true : wallHi ? false
      : iv.ends.lo === 'open' && iv.ends.hi !== 'open' ? true : iv.ends.hi === 'open' && iv.ends.lo !== 'open' ? false : !fixedLo;
    // Modules largest first from the run's fixed end.
    const modules = fixedLo ? [...fill.modules] : [...fill.modules].reverse();
    let u = iv.a + (restLo ? rest : 0);
    const push = (cm: number, role: KitchenRole) => {
      const w = cm / 100;
      r.mods.push({ u0: u, u1: u + w, role, height, options: {}, fixed: false });
      u += w;
    };
    // The rest of an open end lies beyond its panel (the panel itself comes from `planEndPanels`).
    u += panelLo;
    for (const f of fLo) if (fillerRole) push(f, r.kind === 'BASE' ? 'baseFiller' : 'wallFiller');
    for (const m of modules) push(m, r.kind === 'BASE' ? 'baseFill' : 'wallFill');
    for (const f of fHi) if (fillerRole) push(f, r.kind === 'BASE' ? 'baseFiller' : 'wallFiller');
  }
  r.mods.sort((a, b) => a.u0 - b.u0);
}

/**
 * OD2 "Boş başla": the corner modules and the fridge stay; one standard 60 goes into every run without a plain module,
 * next to its fixed end (so a corner module never stands alone at both ends of its run).
 */
function startEmpty(ctx: Ctx, r: PRun): void {
  if (r.mods.some((m) => !m.corner && !m.tall && m.role !== 'baseFiller')) return;
  const ivs = intervalsOf(r, r.mods);
  const iv = r.fixedEnd === 'START' ? ivs[0] : ivs[ivs.length - 1];
  if (!iv) return;
  // The standard 60, or the largest standard width the interval takes (a short run between corner modules).
  const plan = fillPlanOf(ctx, r, iv);
  const width = (iv.b - iv.a >= 0.6 - EPS ? 60 : fillOf(ctx, r, { ...plan, forced: 0, optional: false }).modules[0] ?? 0) / 100;
  if (!width) return;
  const height = r.kind === 'BASE' ? 0.86 : (r.w.wallUnit?.height ?? 0.72);
  const u0 = r.fixedEnd === 'START' ? iv.a : iv.b - width;
  r.mods.push({ u0, u1: u0 + width, role: r.kind === 'BASE' ? 'baseFill' : 'wallFill', height, options: {}, fixed: false });
  r.mods.sort((a, b) => a.u0 - b.u0);
}

// ───────────────────────────── hinges (R11) ─────────────────────────────

function assignHinges(ctx: Ctx, r: PRun, all: readonly PRun[]): void {
  const closed: [number, number][] = [];
  if (r.ends.lo === 'wall') closed.push([0, 0]);
  if (r.ends.hi === 'wall') closed.push([r.w.L, r.w.L]);
  for (const other of all) {
    if (other.w !== r.w) continue;
    for (const m of other.mods) if (m.tall) closed.push([m.u0, m.u1]);
    if (other.fridgeGap) closed.push(other.fridgeGap);
  }
  const corners: [number, number][] = r.mods.filter((m) => m.corner).map((m) => [m.u0, m.u1]);
  for (const side of ['lo', 'hi'] as const) {
    const c = r.corner[side];
    if (c?.zone) corners.push(side === 'lo' ? [r.s0, r.s0 + c.min] : [r.s1 - c.min, r.s1]);
  }
  for (const m of r.mods) {
    if (m.fridge || m.corner || m.u1 - m.u0 > 0.6 + EPS) continue;
    const entry = roleEntryOf(ctx, m.role, r);
    if (!entry || !Object.hasOwn(entry.payload.options, 'hinge')) continue;
    // Away from an adjacent corner module.
    const corner = corners.find(([a, b]) => Math.max(a - m.u1, m.u0 - b) <= FILLER_RANGE[1] + EPS);
    if (corner) {
      m.options.hinge = hingeTowards(r.w, corner[0] + corner[1] < m.u0 + m.u1 ? 1 : -1);
      continue;
    }
    const c = (m.u0 + m.u1) / 2;
    let best: { dist: number; dir: 1 | -1 } | null = null;
    for (const [a, b] of closed) {
      if (Math.abs(a - m.u0) < EPS && Math.abs(b - m.u1) < EPS) continue; // a tall unit is not its own closed end
      const dist = c < a ? a - c : c > b ? c - b : 0;
      const dir: 1 | -1 = (a + b) / 2 >= c ? 1 : -1;
      if (!best || dist < best.dist - EPS) best = { dist, dir };
    }
    if (best) m.options.hinge = hingeTowards(r.w, best.dir);
  }
}

// ───────────────────────────── WALL runs ─────────────────────────────

function planWallRuns(ctx: Ctx, chain: KitchenChain, walls: PlanWall[], baseRuns: PRun[], all: PRun[]): PRun[] {
  const { roles } = ctx;
  const fillEntry = (w: PlanWall) => (w.wallUnit ? wallFillFor(roles, w.wallUnit.height) : undefined);
  // The provisional scene with the planned BASE members, so the tall units are obstacles of the WALL runs.
  const provisional = provisionalBase(ctx, baseRuns);
  const ids = walls.map((_, i) => `__plan_w${i}`);
  const scene: SceneDocument = { ...provisional, kitchenRuns: [...(provisional.kitchenRuns ?? []), ...walls.map((w, i) => provisionalRun(ids[i]!, 'WALL', w.cw.ref))] };
  const layout = layoutRuns(ctx.room, scene, ctx.dims, ctx.catalog);
  const out: PRun[] = [];
  const obsByWall = walls.map((w, i) => {
    if (!w.wallUnit) return [] as Span[];
    const obstacles = wallObstacles(ctx, layout, ids[i]!, scene, { planning: true, wallBand: [w.wallUnit.bottom, w.wallUnit.top], polygon: ctx.polygon }).map(toSpan);
    return [
      ...obstacles,
      ...w.cw.occupied.WALL.map(([a, b]): Span => ({ u0: a, u1: b, kind: 'run', id: 'run', blocks: true })),
      ...(w.fridgeZone ? [{ u0: w.fridgeZone[0], u1: w.fridgeZone[1], kind: 'fridge', id: 'fridge', blocks: true } as Span] : []),
    ].sort((a, b) => a.u0 - b.u0);
  });
  walls.forEach((w, k) => {
    if (!baseRuns.some((r) => r.w === w)) return;
    if (!w.wallUnit || !fillEntry(w)) {
      if (!w.wallUnit) ctx.warnings.push({ code: 'wallTooLow', wallKey: w.cw.key, ceiling: round4(w.ceiling) });
      return;
    }
    for (const s of obsByWall[k]!) if (s.kind === 'noGo') ctx.warnings.push({ code: 'noGo', category: categoryOf(ctx, s.id), itemId: s.id, kind: 'WALL' });
    const splitters = obsByWall[k]!.filter((s) => s.kind === 'door' || s.kind === 'run' || s.kind === 'fridge' || s.kind === 'tall');
    const pieces = subtract([[0, w.L]], splitters.map((s) => [s.u0, s.u1] as [number, number])).filter(([a, b]) => b - a >= KITCHEN_MIN_WALL_RUN - EPS);
    for (const p of pieces) {
      const base = baseRuns.find((r) => r.w === w && overlaps(r.s0, r.s1, p[0], p[1]));
      if (!base) continue;
      const endKind = (side: Side): EndKind => {
        const at = side === 'lo' ? p[0] <= EPS : p[1] >= w.L - EPS;
        return at ? w.raw[side] : 'open';
      };
      out.push({
        kind: 'WALL', w, s0: p[0], s1: p[1], ends: { lo: endKind('lo'), hi: endKind('hi') }, corner: {}, mods: [],
        obs: obsByWall[k]!.filter((s) => !splitters.includes(s) && overlaps(s.u0, s.u1, p[0], p[1])), fixedEnd: 'START', id: '', wallEnded: false, len0: p[1] - p[0],
      });
      const added = out[out.length - 1]!;
      added.wallEnded = added.ends.lo === 'wall' || added.ends.hi === 'wall' || !!(w.fridgeZone && base.wallEnded);
    }
  });
  // Corners (§4.2): WALL_CORNER (owner Q) at 0.72 / 0.90 with both legs free for 0.60, else NONE with the BASE owner.
  const wallOcc = new Map<PRun, Record<Side, Occupied>>();
  chain.corners.forEach((c) => {
    const P = out.find((r) => r.w.i === c.p && r.s1 >= r.w.L - EPS);
    const Q = out.find((r) => r.w.i === c.q && r.s0 <= EPS);
    const baseQ = baseRuns.find((r) => r.w.i === c.q && r.corner.lo?.vertex === c.vertex);
    if (!P || !Q) return;
    if (!baseQ) {
      // No BASE corner here: the wall units must not meet at the vertex either (the implicit joiner stops short).
      const pShort = P.w.deadCorner.includes('hi') || (!Q.w.deadCorner.includes('lo') && P.s1 - P.s0 <= Q.s1 - Q.s0);
      if (pShort) { P.s1 -= 0.35; P.ends.hi = 'open'; } else { Q.s0 += 0.35; Q.ends.lo = 'open'; }
      return;
    }
    const baseOwnerQ = baseQ.corner.lo!.role === 'owner';
    const h = P.w.wallUnit!.height;
    // R9: never leave 0.15–0.30 m before the next obstacle on a leg.
    const deadAfter = (r: PRun, side: Side, used: number) => {
      const next = r.obs.filter((o) => !o.tallOnly).map((o) => (side === 'lo' ? o.u0 - r.s0 : r.s1 - o.u1)).filter((d) => d >= used - EPS).sort((a, b) => a - b)[0];
      if (next === undefined) return false;
      const left = next - used;
      return left >= CORNER_DEAD_STRETCH[0] - EPS && left < CORNER_DEAD_STRETCH[1] - EPS;
    };
    const room = (r: PRun, side: Side) => {
      const other: Side = side === 'lo' ? 'hi' : 'lo';
      const reflex = r.w.wallOcc?.[other] === REFLEX ? 0.3 : 0;
      return r.s1 - r.s0 - Math.max(reflex, occupiedLength(wallOcc.get(r)?.[other] ?? FREE));
    };
    const legFree = (r: PRun, side: Side, need = 0.6) =>
      room(r, side) >= need - EPS && !r.obs.some((s) => !s.tallOnly && (side === 'lo' ? s.u0 - r.s0 : r.s1 - s.u1) < need - EPS);
    const useCorner = !!roles.wallCorner && c.status === 'ok' && (Math.abs(h - 0.72) < EPS || Math.abs(h - 0.9) < EPS)
      && Math.abs(Q.w.wallUnit!.height - h) < EPS && inRange(h, roles.wallCorner.payload.params.height) && legFree(P, 'hi') && legFree(Q, 'lo')
      && !deadAfter(P, 'hi', 0.6) && !deadAfter(Q, 'lo', 0.6);
    // m1: NONE takes the BASE owner, unless its module would overhang an obstacle on the other leg (then the other run).
    const near = (r: PRun, side: Side) => r.obs.some((s) => !s.tallOnly && (side === 'lo' ? s.u0 - r.s0 : r.s1 - s.u1) < 0.35 - EPS);
    let noneOwnerQ = baseOwnerQ;
    if (noneOwnerQ ? near(P, 'hi') && !near(Q, 'lo') : near(Q, 'lo') && !near(P, 'hi')) noneOwnerQ = !noneOwnerQ;
    // The joiner keeps its 0.35 reserve clear of what the run already holds at its other end.
    const joinerFits = (ownerQ: boolean) => (ownerQ ? room(P, 'hi') : room(Q, 'lo')) >= 0.35 - EPS;
    if (!useCorner && !joinerFits(noneOwnerQ)) {
      if (!joinerFits(!noneOwnerQ)) {
        // No plain corner fits either: the shorter piece stops 0.35 short of the vertex, unlinked.
        if (P.s1 - P.s0 <= Q.s1 - Q.s0) { P.s1 -= 0.35; P.ends.hi = 'open'; } else { Q.s0 += 0.35; Q.ends.lo = 'open'; }
        return;
      }
      noneOwnerQ = !noneOwnerQ;
    }
    const choice: CornerChoice = useCorner ? { type: 'L', owner: 'Q' } : { type: 'NONE', owner: noneOwnerQ ? 'Q' : 'P' };
    const pc = planCorner(ctx.room, c.vertex, 'WALL', choice);
    const [owner, joiner, oSide, jSide] = choice.owner === 'Q' ? [Q, P, 'lo', 'hi'] as const : [P, Q, 'hi', 'lo'] as const;
    const cornerWidth = useCorner ? roles.wallCorner!.payload.params.width.min : 0;
    wallOcc.set(owner, { ...(wallOcc.get(owner) ?? { lo: FREE, hi: FREE }), [oSide]: { d: pc.ownerOffsetMin + cornerWidth, module: useCorner } });
    wallOcc.set(joiner, { ...(wallOcc.get(joiner) ?? { lo: FREE, hi: FREE }), [jSide]: { d: pc.joinerReserve, module: false } });
    owner.ends[oSide] = 'corner';
    joiner.ends[jSide] = 'corner';
    owner.corner[oSide] = { vertex: c.vertex, role: 'owner', type: choice.type, min: pc.ownerOffsetMin, partner: joiner, zone: false };
    joiner.corner[jSide] = { vertex: c.vertex, role: 'joiner', type: choice.type, min: pc.joinerReserve, partner: owner, zone: useCorner };
    if (useCorner) {
      const width = roles.wallCorner!.payload.params.width.min;
      owner.mods.push({ u0: owner.s0 + pc.ownerOffsetMin, u1: owner.s0 + pc.ownerOffsetMin + width, role: 'wallCorner', height: h, options: {}, fixed: true, corner: true });
    }
  });
  for (const r of out) {
    // Wall-closed ends keep clear of an acute wall and of the adjacent wall's openings (after the corners are known).
    if (r.ends.lo === 'wall') r.s0 += r.w.endMin.WALL.lo;
    if (r.ends.hi === 'wall') r.s1 -= r.w.endMin.WALL.hi;
    r.fixedEnd = fixedEndOf(r);
    if (ctx.req.autoFill) fillRun(ctx, r);
    else startEmpty(ctx, r);
    assignHinges(ctx, r, all);
  }
  return out;
}

function categoryOf(ctx: Ctx, itemId: string): string {
  const item = ctx.scene.items.find((i) => i.id === itemId);
  return (item && ctx.dims?.get(item.productId)?.categorySlug) ?? '';
}

// ───────────────────────────── assembly ─────────────────────────────

function roleEntryOf(ctx: Ctx, role: KitchenRole, r: PRun): KitchenRoleEntry | undefined {
  if (role === 'wallFill') return wallFillFor(ctx.roles, r.w.wallUnit?.height ?? 0.72);
  return ctx.roles[role as Exclude<KitchenRole, 'wallFill'>];
}

function assemble(
  ctx: Ctx,
  runs: PRun[],
  newId: (kind: 'run' | 'item') => string,
): { kitchenRuns: KitchenRun[]; members: PlannedMember[] } | KitchenPlanRefusal {
  const line = ctx.roles.baseFill!.entry.lineCarcass;
  const kitchenRuns: KitchenRun[] = [];
  const members: PlannedMember[] = [];
  for (const r of runs) {
    const L = r.w.L;
    const fixedSide: Side = r.fixedEnd === 'START' ? 'lo' : 'hi';
    let inset = 0;
    if (!r.corner[fixedSide] && r.mods.length)
      inset = r.fixedEnd === 'START' ? Math.min(...r.mods.map((m) => m.u0)) : L - Math.max(...r.mods.map((m) => m.u1));
    inset = Math.max(0, round4(inset));
    const corners: KitchenRun['corners'] = {};
    if (r.corner.lo) corners.start = r.corner.lo.partner.id;
    if (r.corner.hi) corners.end = r.corner.hi.partner.id;
    const run: KitchenRun = {
      id: r.id, kind: r.kind, wall: r.w.cw.ref, fixedEnd: r.fixedEnd, inset,
      ...(Object.keys(corners).length ? { corners } : {}),
    };
    if (r.kind === 'BASE') {
      run.plinth = { height: line.plinthH, recess: line.toeRecess, finish: ctx.look.frontFinish };
      run.worktop = { finish: ctx.look.worktop };
    } else if (ctx.req.ceilingClose && r.w.wallUnit) {
      const h = ceilingCloseHeight(r.w.ceiling, r.w.wallUnit.top);
      if (h !== null) run.cornice = { height: h, finish: ctx.look.frontFinish };
    }
    kitchenRuns.push(run);
    for (const m of r.mods) {
      const entry = roleEntryOf(ctx, m.role, r);
      if (!entry) return { refused: 'refuse.config', role: m.role };
      const made = newModuleConfig(entry, { width: m.u1 - m.u0, height: m.height }, ctx.look, m.options);
      if (!made.ok) return { refused: 'refuse.config', role: m.role };
      const t0 = r.fixedEnd === 'START' ? m.u0 - inset : L - inset - m.u1;
      members.push({
        id: newId('item'), runId: r.id, productId: entry.productId, role: m.role,
        anchor: CONFIG_MODULE_ANCHOR[entry.entry.moduleType as ConfigModuleType], runOffset: round4(Math.max(0, t0)), config: made.config,
      });
    }
  }
  return { kitchenRuns, members };
}

/** A provisional scene of the planned BASE runs (u frames, START/inset 0) for the WALL obstacles. */
function provisionalBase(ctx: Ctx, runs: PRun[]): SceneDocument {
  const kitchenRuns: KitchenRun[] = [];
  const items: PlacedItem[] = [...ctx.scene.items];
  runs.forEach((r, i) => {
    const id = `__plan_base${i}`;
    kitchenRuns.push({ id, kind: 'BASE', wall: r.w.cw.ref, fixedEnd: 'START', inset: 0 });
    r.mods.forEach((m, k) => {
      const entry = roleEntryOf(ctx, m.role, r);
      if (!entry) return;
      items.push(plannedItem({
        id: `${id}_${k}`, runId: id, productId: entry.productId, role: m.role, anchor: 'FLOOR', runOffset: m.u0,
        config: { templateRev: entry.entry.currentRev, width: m.u1 - m.u0, height: m.height, depth: entry.payload.params.depth.min, options: {} },
      }));
    });
  });
  return { ...ctx.scene, items, kitchenRuns: [...(ctx.scene.kitchenRuns ?? []), ...kitchenRuns] };
}

/**
 * A planned member as a placed item with a provisional pose (`applyRunPoses` writes the real one). The store's
 * `buildRunMember` (05a1b) adds the product's asset version; the engine and the tests use this.
 */
export function plannedItem(m: PlannedMember): PlacedItem {
  return {
    id: m.id, productId: m.productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0,
    anchor: m.anchor, origin: 'MANUAL', runId: m.runId, runOffset: m.runOffset, config: m.config,
  };
}

/** The scene with a plan's runs and members added and their poses derived. */
export function sceneWithPlan(
  room: PlanRoom,
  scene: SceneDocument,
  runs: readonly KitchenRun[],
  members: readonly PlannedMember[],
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
): SceneDocument {
  const next: SceneDocument = { ...scene, items: [...scene.items, ...members.map(plannedItem)], kitchenRuns: [...(scene.kitchenRuns ?? []), ...runs] };
  return applyRunPoses(room, next, dims, templates);
}

function applyEndPanels(
  ctx: Ctx,
  runs: KitchenRun[],
  members: PlannedMember[],
  panels: EndPanelPlan,
  newId: (kind: 'run' | 'item') => string,
): { kitchenRuns: KitchenRun[]; members: PlannedMember[] } | KitchenPlanRefusal {
  const role = ctx.roles.endPanel!;
  const kitchenRuns = runs.map((r) => (panels.insets.has(r.id) ? { ...r, inset: panels.insets.get(r.id)! } : r));
  const next = members.map((m) => (panels.offsets.has(m.id) ? { ...m, runOffset: panels.offsets.get(m.id)! } : m));
  for (const p of panels.panels) {
    const made = newModuleConfig(role, { width: role.payload.params.width.min, height: p.height }, ctx.look);
    if (!made.ok) return { refused: 'refuse.config', role: 'endPanel' };
    next.push({ id: newId('item'), runId: p.runId, productId: role.productId, role: 'endPanel', anchor: 'FLOOR', runOffset: p.runOffset, config: made.config });
  }
  return { kitchenRuns, members: next };
}

// ───────────────────────────── end panels (M4) ─────────────────────────────

export type EndPanelSkipReason = 'fixed-corner' | 'corner' | 'inset' | 'gap' | 'obstacle' | 'wall' | 'occupied';

export interface EndPanelPlan {
  panels: { runId: string; runOffset: number; height: number; at: 'far' | 'fixed' | 'gap' | 'legB' }[];
  /** New `inset`s (a panel at a fixed end without a corner: `inset −= panelT`). */
  insets: Map<string, number>;
  /** New `runOffset`s of the shifted members (`+= panelT`, world poses kept). */
  offsets: Map<string, number>;
  skipped: { runId: string; u: number; reason: EndPanelSkipReason }[];
}

/**
 * §4.4 (M4) `planEndPanels`: an END_PANEL at each `openEnds` entry of the BASE runs `runIds`, mapped from wall `u` to
 * run `t` through the frame: appended at the far end; at a fixed end without a corner by `inset −= panelT` and every
 * offset `+= panelT`; at leg B of an L into the partner run; on each edge of a mid-run gap when `gap − 2·panelT ≥ 0`
 * (else skipped and listed). Worktop steps get none. The panel is 0.86 high, or its tall neighbour's height. A panel
 * that would meet a blocking obstacle, a member or the wall end is skipped and listed. WALL runs get none (O7).
 */
export function planEndPanels(
  room: PlanRoom,
  scene: SceneDocument,
  runIds: readonly string[],
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
  opts: { panelT?: number; height?: number } = {},
): EndPanelPlan {
  const result: EndPanelPlan = { panels: [], insets: new Map(), offsets: new Map(), skipped: [] };
  const derived = deriveRuns(room, scene, dims, templates);
  const parts = runParts(room, derived.scene, derived.layout, templates, dims);
  const index = runObstacleIndex(derived.layout, derived.scene, dims, ensureCounterClockwise(room.floorPolygon));
  const baseHeight = opts.height ?? 0.86;
  for (const runId of runIds) {
    const l = derived.layout.runs.get(runId);
    if (!l?.frame || l.run.kind !== 'BASE' || !l.members.length) continue;
    const frame = l.frame;
    const panelT = opts.panelT ?? templates.get(l.members[0]!.item.productId)?.lineCarcass.panelT ?? 0.018;
    const obstacles = runObstaclesIn(l, index);
    const along = l.members.map((m) => ({ m, a: alongInterval(frame, m.t0, m.t1) }));
    const minT0 = Math.min(...l.members.map((m) => m.t0));
    const maxT1 = Math.max(...l.members.map((m) => m.t1));
    let shift = 0;
    const pending: { t0: number; t1: number; height: number; at: 'far' | 'gap'; u: number; gap?: number; fixed?: boolean }[] = [];
    const seen = new Set<string>();
    for (const e of parts.runs.get(runId)?.openEnds ?? []) {
      if (e.side === 'legB') {
        legBPanel(derived.layout, e, panelT, baseHeight, result);
        continue;
      }
      const hit = along
        .map(({ m, a }) => ({ m, edge: e.side === 'end' ? a[1] : a[0] }))
        .filter((x) => Math.abs(x.edge - e.u) <= FILLER_RANGE[0] + EPS)
        .sort((x, y) => Math.abs(x.edge - e.u) - Math.abs(y.edge - e.u))[0];
      if (!hit) continue;
      const key = `${hit.m.item.id}:${e.side}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const a0 = e.side === 'end' ? hit.edge : hit.edge - panelT;
      const a1 = a0 + panelT;
      const ts = [frame.sigma * (a0 - frame.fixedAlong), frame.sigma * (a1 - frame.fixedAlong)].sort((x, y) => x - y) as [number, number];
      const height = hit.m.height > baseHeight + EPS && isTallMember(hit.m) ? hit.m.height : baseHeight;
      if (ts[1] <= minT0 + EPS) {
        // The fixed end.
        if (l.run.corners?.[fixedSideOf(l.run)] !== undefined) result.skipped.push({ runId, u: e.u, reason: 'fixed-corner' });
        else if (l.run.inset < panelT - EPS) result.skipped.push({ runId, u: e.u, reason: 'inset' });
        else if (meetsBlocking(obstacles, ts[0], ts[1], height) || hitsFrame(room, frame.wall, a0, a1, height)) result.skipped.push({ runId, u: e.u, reason: 'obstacle' });
        else {
          shift = panelT;
          pending.push({ t0: ts[0], t1: ts[1], height, at: 'far', u: e.u, fixed: true });
        }
        continue;
      }
      if (ts[0] >= maxT1 - EPS) {
        // Never beyond the member at a corner end (a corner module must stay the end member there).
        if (l.run.corners?.[fixedSideOf(l.run) === 'start' ? 'end' : 'start'] !== undefined) {
          result.skipped.push({ runId, u: e.u, reason: 'corner' });
          continue;
        }
        pending.push({ t0: ts[0], t1: ts[1], height, at: 'far', u: e.u });
        continue;
      }
      // A mid-run gap edge: the free space to the next member on that side.
      const dirT = e.side === 'end' ? frame.sigma : -frame.sigma;
      const edgeT = frame.sigma * (hit.edge - frame.fixedAlong);
      const next = l.members
        .filter((m) => m !== hit.m && (dirT > 0 ? m.t0 >= edgeT - EPS : m.t1 <= edgeT + EPS))
        .map((m) => (dirT > 0 ? m.t0 - edgeT : edgeT - m.t1))
        .sort((x, y) => x - y)[0];
      pending.push({ t0: ts[0], t1: ts[1], height, at: 'gap', u: e.u, gap: next ?? Infinity });
    }
    if (shift) {
      result.insets.set(runId, round4(l.run.inset - shift));
      for (const m of l.members) result.offsets.set(m.item.id, round4(m.t0 + shift));
    }
    for (const p of pending) {
      const fixed = p.fixed === true;
      const t0 = fixed ? 0 : p.t0 + shift;
      if (p.at === 'gap' && !(p.gap! - 2 * panelT >= -EPS)) {
        result.skipped.push({ runId, u: p.u, reason: 'gap' });
        continue;
      }
      if (!fixed) {
        // Checked in the layout's own (unshifted) t: the world does not move.
        const [w0, w1] = alongInterval(frame, p.t0, p.t1);
        if (w0 < -RUN_EPS || w1 > frame.wallLength + RUN_EPS || !panelInside(room, frame.wall, w0, w1)) {
          result.skipped.push({ runId, u: p.u, reason: 'wall' });
          continue;
        }
        if (meetsBlocking(obstacles, p.t0, p.t1, p.height) || hitsFrame(room, frame.wall, w0, w1, p.height)) {
          result.skipped.push({ runId, u: p.u, reason: 'obstacle' });
          continue;
        }
        if (l.members.some((m) => overlaps(m.t0, m.t1, p.t0, p.t1, RUN_EPS))) {
          result.skipped.push({ runId, u: p.u, reason: 'occupied' });
          continue;
        }
      }
      result.panels.push({ runId, runOffset: round4(t0), height: p.height, at: fixed ? 'fixed' : p.at });
    }
  }
  return result;
}

/** The panel's plan box (0.60 deep, shrunk by 1 mm) lies inside the room (an acute wall end leaves no room for it). */
function panelInside(room: Pick<RoomDocument, 'floorPolygon'>, wall: WallSegment, a0: number, a1: number): boolean {
  const e = 0.001;
  const box = [at(wall, a0 + e, e), at(wall, a1 - e, e), at(wall, a1 - e, 0.6 - e), at(wall, a0 + e, 0.6 - e)];
  return footprintInsidePolygon(box, ensureCounterClockwise(room.floorPolygon));
}

/** The panel box against every room opening's frame and sill volumes (`OPENING_FRAME_COLLISION`) and door swings. */
function hitsFrame(room: Pick<RoomDocument, 'floorPolygon' | 'openings'>, wall: WallSegment, a0: number, a1: number, height: number): boolean {
  const box = [at(wall, a0, 0), at(wall, a1, 0), at(wall, a1, 0.6), at(wall, a0, 0.6)];
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  if (room.openings.some((o) => o.type === 'DOOR' && (() => { const arc = doorSwingPolygon(polygon, o); return !!arc && convexPolygonsOverlap(box, arc); })())) return true;
  return room.openings.some((o) => {
    const w = walls[o.wallIndex];
    return !!w && openingCollisionVolumes(w, o).some((v) => Math.min(height, v.vMax) - Math.max(0, v.vMin) > 1e-4 && convexPolygonsOverlap(box, v.corners));
  });
}

const meetsBlocking = (obstacles: readonly RunObstacle[], t0: number, t1: number, height: number) =>
  obstacles.some((o) => o.blocks && (!o.tallOnly || height > 0.86 + EPS) && overlaps(o.t0, o.t1, t0, t1));

function legBPanel(layout: RunsLayout, e: { u: number; w: number; memberId: string }, panelT: number, height: number, result: EndPanelPlan): void {
  const corner = layout.corners.find((c) => c.checked && c.type === 'L' && c.ownerItemId === e.memberId);
  if (!corner) return;
  const joiner = layout.runs.get(corner.joiner);
  if (!joiner?.frame) {
    result.skipped.push({ runId: corner.owner, u: e.u, reason: 'occupied' });
    return;
  }
  const f = joiner.frame;
  const atStart = corner.runs[1] === corner.joiner; // the joiner is Q: the vertex is its wall start
  const [a0, a1] = atStart ? [e.w, e.w + panelT] : [f.wallLength - e.w - panelT, f.wallLength - e.w];
  const ts = [f.sigma * (a0 - f.fixedAlong), f.sigma * (a1 - f.fixedAlong)].sort((x, y) => x - y) as [number, number];
  if (ts[0] < -EPS || joiner.members.some((m) => overlaps(m.t0, m.t1, ts[0], ts[1], RUN_EPS))) {
    result.skipped.push({ runId: joiner.run.id, u: e.u, reason: 'occupied' });
    return;
  }
  result.panels.push({ runId: joiner.run.id, runOffset: round4(ts[0]), height, at: 'legB' });
}

// ───────────────────────────── aisle (R4) ─────────────────────────────

export interface RunAisle {
  runId: string;
  /** The shortest front-to-obstacle distance of the run's three probes, metres. */
  distance: number;
  to: 'wall' | 'structure' | 'run';
  otherRunId?: string;
}

/**
 * R4 `runAisle`: from three points on each BASE run's front (envelope depth + the worktop overhang; corner modules
 * left out) along the inward normal to the room walls, the structures, or another BASE run's front facing it.
 */
export function runAisle(room: Pick<RoomDocument, 'floorPolygon' | 'structures'>, layout: RunsLayout): RunAisle[] {
  const fronts: { runId: string; p: Vec2; q: Vec2; n: Vec2 }[] = [];
  const probes: { runId: string; o: Vec2; n: Vec2 }[] = [];
  for (const l of layout.runs.values()) {
    if (!l.frame || l.run.kind !== 'BASE') continue;
    const { wall } = l.frame;
    const plain = l.members.filter((m) => !isCornerModule(m));
    if (!plain.length) continue;
    const spans = plain.map((m) => ({ m, a: alongInterval(l.frame!, m.t0, m.t1) }));
    for (const { m, a } of spans) {
      const d = m.depth + WORKTOP_FRONT_OVERHANG;
      fronts.push({ runId: l.run.id, p: at(wall, a[0], d), q: at(wall, a[1], d), n: wall.inwardNormal });
    }
    const lo = Math.min(...spans.map((s) => s.a[0])), hi = Math.max(...spans.map((s) => s.a[1]));
    const points = hi - lo > 0.1 ? [lo + 0.05, (lo + hi) / 2, hi - 0.05] : [(lo + hi) / 2];
    for (const u of points) {
      const cover = spans.filter((s) => s.a[0] <= u + EPS && s.a[1] >= u - EPS);
      const d = Math.max(0, ...cover.map((s) => s.m.depth)) + WORKTOP_FRONT_OVERHANG;
      probes.push({ runId: l.run.id, o: at(wall, u, d), n: wall.inwardNormal });
    }
  }
  const edges: [Vec2, Vec2][] = [];
  const poly = room.floorPolygon;
  for (let i = 0; i < poly.length; i++) edges.push([poly[i]!, poly[(i + 1) % poly.length]!]);
  const structureEdges: [Vec2, Vec2][] = [];
  for (const s of room.structures ?? []) {
    const c = structureCorners(s);
    for (let i = 0; i < c.length; i++) structureEdges.push([c[i]!, c[(i + 1) % c.length]!]);
  }
  const best = new Map<string, RunAisle>();
  for (const pr of probes) {
    let hit: RunAisle = { runId: pr.runId, distance: Infinity, to: 'wall' };
    for (const [a, b] of edges) {
      const t = ray(pr.o, pr.n, a, b);
      if (t < hit.distance) hit = { runId: pr.runId, distance: t, to: 'wall' };
    }
    for (const [a, b] of structureEdges) {
      const t = ray(pr.o, pr.n, a, b);
      if (t < hit.distance) hit = { runId: pr.runId, distance: t, to: 'structure' };
    }
    for (const f of fronts) {
      if (f.runId === pr.runId || pr.n[0] * f.n[0] + pr.n[1] * f.n[1] >= -1e-6) continue;
      const t = ray(pr.o, pr.n, f.p, f.q);
      if (t < hit.distance) hit = { runId: pr.runId, distance: t, to: 'run', otherRunId: f.runId };
    }
    const prev = best.get(pr.runId);
    if (Number.isFinite(hit.distance) && (!prev || hit.distance < prev.distance)) best.set(pr.runId, hit);
  }
  return [...best.values()].map((a) => ({ ...a, distance: round4(a.distance) }));
}

const at = (w: WallSegment, u: number, d: number): Vec2 => [w.start[0] + w.dir[0] * u + w.inwardNormal[0] * d, w.start[1] + w.dir[1] * u + w.inwardNormal[1] * d];

/** The ray `o + t·r` (t > 0) against the segment `a..b`: `t`, or Infinity. */
function ray(o: Vec2, r: Vec2, a: Vec2, b: Vec2): number {
  const sx = b[0] - a[0], sz = b[1] - a[1];
  const denom = r[0] * sz - r[1] * sx;
  if (Math.abs(denom) < 1e-12) return Infinity;
  const ax = a[0] - o[0], az = a[1] - o[1];
  const t = (ax * sz - az * sx) / denom;
  const s = (ax * r[1] - az * r[0]) / denom;
  return t > 1e-6 && s >= -1e-9 && s <= 1 + 1e-9 ? t : Infinity;
}

// ───────────────────────────── editing limits (§4.2) ─────────────────────────────

/**
 * §4.2 `editLimits`: the corner limits of `runId` for an edit, in its `t`. L and blind corners keep the engine's
 * limits. At a plain corner the run's limit is the owner minimum when the partner's end already clears the joiner
 * reserve, else the joiner reserve (r4). An empty partner means no limit. `moving` stands in for the run's own end
 * module when the edited member was taken out (the drag layout).
 */
export function editLimits(layout: RunsLayout, runId: string, moving?: CornerLeg): { fixed?: number; free?: number } {
  const l = layout.runs.get(runId);
  if (!l?.frame) return {};
  const out: { fixed?: number; free?: number } = {};
  const set = (side: 'start' | 'end', minimum: number) => {
    if (!Number.isFinite(minimum)) return;
    if (side === fixedSideOf(l.run)) out.fixed = Math.max(out.fixed ?? -Infinity, minimum - l.run.inset);
    else out.free = Math.min(out.free ?? Infinity, l.frame!.wallLength - l.run.inset - minimum);
  };
  for (const c of layout.corners) {
    if (!c.runs.includes(runId) || (c.status !== 'ok' && c.status !== 'angle')) continue;
    const isQ = c.runs[1] === runId;
    const side = isQ ? 'start' : 'end';
    if (c.type !== 'NONE') {
      if (c.checked) set(side, c.owner === runId ? c.ownerOffsetMin : c.joinerReserve);
      continue;
    }
    const partner = layout.runs.get(isQ ? c.runs[0] : c.runs[1]);
    const pEnd = partner ? endOf(partner, isQ ? 'end' : 'start') : null;
    if (!partner?.frame || !pEnd) continue;
    const own = endOf(l, side);
    const mine: CornerLeg | undefined = own ? { width: own.member.width, depth: own.member.depth } : moving;
    if (!mine) continue;
    const theirs: CornerLeg = { width: pEnd.member.width, depth: pEnd.member.depth };
    const P = isQ ? partner.frame.wall : l.frame.wall;
    const Q = isQ ? l.frame.wall : partner.frame.wall;
    const v = Q.start;
    // This run as the owner: the partner joins and must clear the reserve.
    const asOwner = cornerOffsets(v, P, Q, isQ, 'NONE', mine, theirs);
    const asJoiner = cornerOffsets(v, P, Q, !isQ, 'NONE', theirs, mine);
    set(side, pEnd.distance >= asOwner.joinerReserve - RUN_EPS ? asOwner.ownerOffsetMin : asJoiner.joinerReserve);
  }
  return out;
}

function endOf(l: RunLayout, side: 'start' | 'end'): { member: RunLayout['members'][number]; distance: number } | null {
  const frame = l.frame;
  if (!frame) return null;
  let best: { member: RunLayout['members'][number]; distance: number } | null = null;
  for (const member of l.members) {
    const [a0, a1] = alongInterval(frame, member.t0, member.t1);
    const distance = side === 'start' ? a0 : frame.wallLength - a1;
    if (!best || distance < best.distance) best = { member, distance };
  }
  return best;
}
