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
import { FLOOR_TALL_MIN_HEIGHT } from '../carcass/constants';
import { ceilingElevationAt } from '../ceilingAreas';
import { allowedFinishIds, resolveConfig, type ConfigRejection } from '../config';
import { ensureCounterClockwise, pointInPolygon, wallsOf, type WallSegment } from '../polygon';
import { floorElevationAt, footprintTouchesBothLevels, raisedAreaCorners } from '../raisedAreas';
import { structureCorners, wallAttachmentOf } from '../structures';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { convexPolygonsOverlap, distancePointToSegment, doorSwingPolygon, footprintInsidePolygon, openingCollisionVolumes } from '../geometry';
import { resolveWall } from '../wallIds';
import { CORNER_ANGLE_TOL, FILLER_RANGE, RUN_EPS, WORKTOP_CORNER_REACH, WORKTOP_FRONT_OVERHANG } from './constants';
import { PLANNED_CORNER_LEGS, cornerOffsets, cornerVertex, isCornerModule, planCorner, wallEndClearance, type CornerChoice, type CornerLeg } from './corners';
import { fillSegment } from './fill';
import { alongInterval, fixedSideOf, freeSideOf } from './frame';
import { applyRunPoses, deriveRuns, layoutRuns } from './layout';
import { bandExtent, isTallMember, runObstacleIndex, runObstaclesIn, runWallKey, type RunObstacle, type RunObstacleKind } from './obstacles';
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
  | 'baseFill' | 'sinkBase' | 'drawerBase' | 'baseFiller' | 'tallFiller' | 'cornerL' | 'cornerBlind' | 'wallFill' | 'wallFiller'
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
  /** D13: the full-height filler ("Boy dolgu") beside tall units. */
  tallFiller?: KitchenRoleEntry;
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
      // D13: a filler taller than the tall threshold is the tall filler; the base filler fits under the worktop.
      case 'FILLER': set(payload.params.height.max > FLOOR_TALL_MIN_HEIGHT + EPS ? 'tallFiller' : 'baseFiller'); break;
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

/** P8: a wall unit is lifted onto its rail, so its top stays this far below the lowest ceiling. */
export const WALL_UNIT_CEILING_GAP = 0.02;
/** P8: under this ceiling the summary asks to check the measurement (a scan or a sloped ceiling). */
export const CEILING_CHECK_BELOW = 2.2;

/**
 * OD5/R6/P8: the wall-unit height for a lowest ceiling `c` (or the user's 0.72 / 0.90): 0.90 when `c ≥ 2.45`, else
 * 0.72, stepping down through 0.54 to the 0.36 short unit. The top is the layout's (I5) `min(wallUnitBottom + h, c)`;
 * a height is taken when that top stays `WALL_UNIT_CEILING_GAP` below the ceiling and the bottom is at least 1.40.
 * None fits → null (`wallTooLow`).
 */
export function wallUnitPlan(
  ceiling: number,
  wallUnitBottom: number,
  override?: number,
): { height: number; bottom: number; top: number } | null {
  const first = override ?? (ceiling >= WALL_UNIT_TALL_CEILING - EPS ? 0.9 : 0.72);
  for (const h of [first, ...[0.72, 0.54, 0.36].filter((x) => x < first - EPS)]) {
    const top = Math.min(wallUnitBottom + h, ceiling);
    const bottom = top - h;
    if (top <= ceiling - WALL_UNIT_CEILING_GAP + EPS && bottom >= WALL_UNIT_MIN_BOTTOM - EPS) return { height: h, bottom: round4(bottom), top: round4(top) };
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
    const seg = resolveWall(room, ref)?.segment ?? null;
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

export function subtract(pieces: [number, number][], spans: readonly (readonly [number, number])[]): [number, number][] {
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
  | { code: 'tallTooHigh'; role: KitchenRole }
  | { code: 'tallScribe'; wallKey: string }
  | { code: 'ceilingCheck'; wallKey: string; ceiling: number }
  | { code: 'cornerLeftEmpty'; vertex: number }
  | { code: 'noSink' }
  | { code: 'noCookingZone' }
  | { code: 'noGo'; category: string; itemId: string; kind: 'BASE' | 'WALL'; note?: 'petekMove' }
  | { code: 'panelSkipped'; runId: string; reason: EndPanelSkipReason };

export interface KitchenCornerOptions {
  vertex: number;
  angleDeg: number;
  status: 'ok' | 'angle';
  allowL: boolean;
  /** R9 `corner.lBlocked`: what is within 0.90 m of the vertex (or the angle). */
  lBlocked?: { what: RunObstacleKind | 'wallEnd' | 'angle' | 'run' | 'step'; id?: string };
  /** The owners a 1.00 blind corner fits for (its owner leg 1.055 free, the joiner leg 0.60). */
  blindOwners: ('P' | 'Q')[];
  /** The owners a plain corner may have: its joiner leg is clear for the owner module's depth (both when neither is). */
  noneOwners: ('P' | 'Q')[];
  /** "Devam eden duvar": the longer wall, Q on a tie. */
  defaultOwner: 'P' | 'Q';
  preselect: CornerChoice;
  /** What the plan built there (null: left unlinked, `cornerLeftEmpty`). Only in a plan's summary. */
  planned?: CornerChoice | null;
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

export interface Span { u0: number; u1: number; kind: RunObstacleKind | 'run' | 'fridge' | 'step'; id: string; blocks: boolean; tallOnly?: boolean }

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
  /** P7: the end lined up with the base run over a fridge gap; a fill rest never goes there. */
  alignEnd?: Side;
  /** The stretch length before the fridge (the "longest run" of §4.3/§4.4). */
  len0: number;
  /** 05a1b: a run of the scene (its members are already in `ctx.scene`, never added provisionally again). */
  existing?: boolean;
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
  /** `shapeModules`' feasibility of custom widths, memoised per plan. */
  widthOk: Map<string, boolean>;
}

/**
 * Whether a module `[u0, u1]` meets a span. A step split (MJ1) is a cut line: a module may touch it from either side,
 * only crossing it counts.
 */
function meetsSpan(s: Span, u0: number, u1: number): boolean {
  if (s.kind === 'step' && s.u1 - s.u0 < 0.002) {
    const x = (s.u0 + s.u1) / 2;
    return u0 < x - EPS && u1 > x + EPS;
  }
  return overlaps(s.u0, s.u1, u0, u1);
}

/** P4/MJ2: doors, other runs, structures and no-go items split a wall into separate runs (windows and steps do not). */
const isSplitter = (s: Span) => (s.kind === 'door' || s.kind === 'run' || s.kind === 'structure' || s.kind === 'noGo') && !s.tallOnly;
const sideAt = (r: PRun, side: Side) => (side === 'lo' ? r.s0 : r.s1);
const overlaps = (a0: number, a1: number, b0: number, b1: number, eps = 1e-6) => Math.min(a1, b1) - Math.max(a0, b0) > eps;

// ───────────────────────────── per-wall obstacles ─────────────────────────────

export function wallEndKind(room: PlanRoom, cw: KitchenChainWall, side: Side): 'wall' | 'open' {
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
  return runObstaclesIn(l, runObstacleIndex(layout, scene, ctx.dims, ctx.room), opts);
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
    // The highest floor along the wall's band (a raised floor lifts its modules toward a window sill): conservative.
    let floor = 0;
    for (let k = 0, steps = Math.max(2, Math.ceil(L / 0.1)); k <= steps; k++)
      for (const d of [0.05, 0.3, 0.55]) {
        const [x, z] = at(cw.wall, (L * k) / steps, d);
        floor = Math.max(floor, floorElevationAt(ctx.room, x, z));
      }
    const baseTop = floor + baseH;
    const ceiling = lowestCeiling(ctx.room, cw.wall, 0, L, 0.35);
    const wallUnit = wallUnitPlan(ceiling, ctx.wub, ctx.req.wallHeight);
    const tallH = Math.min(tallHeightFor(ctx.wub, wallUnit?.height ?? (ceiling >= WALL_UNIT_TALL_CEILING ? 0.9 : 0.72)), Math.floor(ceiling * 100 + 1e-6) / 100);
    const obstacles = wallObstacles(ctx, layout, ids[i]!, scene, { planning: true, baseTop, tallTop: tallH, room: ctx.room }).map(toSpan);
    const openings = layout.runs.get(ids[i]!)?.openings ?? [];
    const windows: Span[] = openings.filter((o) => o.type !== 'DOOR' && !(o.type === 'OPENING' && o.sill <= 0.02)).map((o) => ({ u0: o.t0, u1: o.t1, kind: 'window', id: o.openingId, blocks: false }));
    const base = [
      ...obstacles,
      ...stepSpans(ctx.room, cw.wall, L),
      ...cw.occupied.BASE.map(([a, b]): Span => ({ u0: a, u1: b, kind: 'run', id: 'run', blocks: true })),
    ].sort((a, b) => a.u0 - b.u0);
    const raw = { lo: wallEndKind(ctx.room, cw, 'lo'), hi: wallEndKind(ctx.room, cw, 'hi') };
    // R2: a wall-closed end at an acute vertex keeps the module box clear of the adjacent wall (the shared clearance).
    const endMin = (side: Side, depth: number) =>
      raw[side] !== 'wall' || cw.roomWallIndex === null
        ? 0
        : Math.ceil(wallEndClearance(ctx.room.floorPolygon, cw.roomWallIndex, side === 'lo' ? 'start' : 'end', depth) * 1000 - 1e-6) / 1000;
    return {
      endMin: { BASE: { lo: endMin('lo', 0.6), hi: endMin('hi', 0.6) }, WALL: { lo: endMin('lo', 0.35), hi: endMin('hi', 0.35) } },
      occ, wallOcc: { ...occ },
      deadCorner: [],
      i, cw, L, raw,
      base, windows, ceiling, wallUnit, tallH, baseTop,
    };
  });
}

/**
 * MJ1: the raised-area edges across a wall's base band (planner only). An area that covers the whole band depth gives
 * a 1 mm split point at each of its along-wall edges (a run may cross the step between modules, CV3-04 banding); one
 * that covers the band only partly blocks its whole extent (a module there would stand on both levels).
 */
export function stepSpans(room: PlanRoom, wall: WallSegment, L: number, depth = 0.6 + WORKTOP_FRONT_OVERHANG): Span[] {
  const out: Span[] = [];
  for (const area of room.raisedAreas ?? []) {
    const poly = raisedAreaCorners(area);
    const e = bandExtent(poly, wall, depth);
    if (!e) continue;
    const midA = (e[0] + e[1]) / 2;
    const inside = (w: number) => pointInPolygon(at(wall, midA, w), poly);
    if (inside(0.002) && inside(depth - 0.002)) {
      for (const x of e) if (x > 0.001 && x < L - 0.001) out.push({ u0: x - 0.0005, u1: x + 0.0005, kind: 'step', id: area.id, blocks: true });
    } else out.push({ u0: e[0] - 0.001, u1: e[1] + 0.001, kind: 'step', id: area.id, blocks: true });
  }
  return out;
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
      const pc = cornerPlan(ctx, c.vertex, 'BASE', { type: 'BLIND', owner });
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
    const pc = cornerPlan(ctx, c.vertex, 'BASE', choice);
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

interface Interval { a: number; b: number; ends: Record<Side, EndKind | 'fixed'>; steps?: Partial<Record<Side, true>> }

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
  const blocks: { u0: number; u1: number; kind: EndKind | 'fixed'; step?: boolean }[] = [
    ...mods.map((m) => ({ u0: m.u0, u1: m.u1, kind: (m.corner ? 'corner' : 'fixed') as EndKind | 'fixed' })),
    ...r.obs.filter((s) => !s.tallOnly).map((s) => {
      const cut = s.kind === 'step' && s.u1 - s.u0 < 0.002;
      const x = (s.u0 + s.u1) / 2;
      return { u0: cut ? x : s.u0, u1: cut ? x : s.u1, kind: (s.kind === 'step' ? 'fixed' : 'open') as EndKind | 'fixed', step: s.kind === 'step' };
    }),
  ]
    .filter((c) => c.u1 > A - EPS && c.u0 < B + EPS)
    .sort((x, y) => x.u0 - y.u0 || KIND_RANK[y.kind] - KIND_RANK[x.kind]);
  const out: Interval[] = [];
  let cursor = A;
  let kind: EndKind | 'fixed' = r.ends.lo;
  let step = false;
  const steps = (lo: boolean, hi: boolean) => (lo || hi ? { steps: { ...(lo ? { lo: true as const } : {}), ...(hi ? { hi: true as const } : {}) } } : {});
  for (const c of blocks) {
    if (c.u0 > cursor + EPS) {
      out.push({ a: cursor, b: Math.min(c.u0, B), ends: { lo: kind, hi: c.kind }, ...steps(step, !!c.step) });
      cursor = c.u1;
      kind = c.kind;
      step = !!c.step;
    } else if (c.u1 > cursor + EPS) {
      cursor = c.u1;
      kind = c.kind;
      step = !!c.step;
    } else if (c.u1 >= cursor - EPS && KIND_RANK[c.kind] > KIND_RANK[kind]) {
      kind = c.kind;
      step = !!c.step;
    }
    if (cursor >= B - EPS) break;
  }
  if (cursor < B - EPS) out.push({ a: cursor, b: B, ends: { lo: kind, hi: r.ends.hi }, ...steps(step, false) });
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
  const hasOpen = iv.ends.lo === 'open' || iv.ends.hi === 'open';
  // P5: the optional corner filler only where the interval has no open end (a rest at an open end stays free).
  const optional = (noWall && !hasOpen && (iv.ends.lo === 'corner' || iv.ends.hi === 'corner')) || (final && closedBy(iv.ends.lo) && closedBy(iv.ends.hi));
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

/**
 * P2: how badly a run's intervals would fill around `mods`: a 30 away from a wall end, or narrow modules (< 0.50) left
 * side by side after the merge, each count. The sink and marker search prefers positions without them.
 */
function fragmentation(ctx: Ctx, r: PRun, mods: readonly PMod[]): number {
  let bad = 0;
  const height = r.kind === 'BASE' ? 0.86 : (r.w.wallUnit?.height ?? 0.72);
  for (const iv of intervalsOf(r, mods)) {
    const fill = fillOf(ctx, r, fillPlanOf(ctx, r, iv, true));
    if (!fill.modules.length) {
      // A filler-only gap between two modules (not a wall scribe) is a poor joint.
      if (scribeOnly(iv) && iv.ends.lo !== 'wall' && iv.ends.hi !== 'wall') bad++;
      continue;
    }
    const atWall = iv.ends.lo === 'wall' || iv.ends.hi === 'wall';
    const shaped = shapeModules(ctx, r, fill.modules, atWall, 0, height).modules;
    if (!atWall && shaped.includes(30)) bad++;
    if (shaped.filter((m) => m < 50).length > 1) bad++;
  }
  return bad;
}

/**
 * An interval a lone filler may close: 3–15 cm between a module and another module or a wall-closed end (it stands
 * next to a module, R3b).
 */
function scribeOnly(iv: Interval): boolean {
  const len = iv.b - iv.a;
  const mod = (k: EndKind | 'fixed') => k === 'fixed' || k === 'corner';
  const end = (k: EndKind | 'fixed') => mod(k) || k === 'wall';
  return (mod(iv.ends.lo) || mod(iv.ends.hi)) && end(iv.ends.lo) && end(iv.ends.hi) && len >= FILLER_RANGE[0] - EPS && len <= FILLER_RANGE[1] + 0.01 - EPS;
}

/** §4.4 sink/marker rule: internal and wall intervals fill to under 1 cm, an interval with an open end to under 5 cm. */
function intervalsFeasible(ctx: Ctx, r: PRun, mods: readonly PMod[]): boolean {
  for (const iv of intervalsOf(r, mods)) {
    const plan = fillPlanOf(ctx, r, iv);
    const fill = fillOf(ctx, r, plan);
    // Without a module the open ends' panels still close the neighbouring fixed module, so only Λ is left.
    const anchored = iv.ends.lo === 'fixed' || iv.ends.lo === 'corner' || iv.ends.hi === 'fixed' || iv.ends.hi === 'corner';
    if (!fill.modules.length && scribeOnly(iv)) continue;
    const rest = fill.modules.length ? fill.rest : anchored ? Math.max(0, plan.lambda) : iv.b - iv.a;
    const open = iv.ends.lo === 'open' || iv.ends.hi === 'open';
    if (!(rest < (open ? 0.05 : 0.01) - 1e-9)) return false;
  }
  return true;
}

// ───────────────────────────── the planner (§4.3, §4.4) ─────────────────────────────

export const defaultIds = (scene: SceneDocument) => {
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
    // mn3: a field passed as `undefined` keeps its default.
    req: {
      ...request,
      wallUnits: request.wallUnits ?? true,
      ceilingClose: request.ceilingClose ?? false,
      autoFill: request.autoFill ?? true,
      endPanels: request.endPanels ?? true,
    },
    look: { ...DEFAULT_KITCHEN_LOOK, ...request.look },
    dims: options.dims ?? null,
    polygon: ensureCounterClockwise(room.floorPolygon),
    panelT: line.panelT,
    wub: line.wallUnitBottom,
    warnings: [],
    free: [],
    widthOk: new Map(),
  };
  const newId = options.newId ?? defaultIds(scene);
  const walls = planWalls(ctx, chain);
  reserveNeighbourCorners(ctx, chain, walls);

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
        w.L - occupiedLength(w.occ[side === 'lo' ? 'hi' : 'lo']) >= cornerPlan(ctx, c.vertex, 'BASE', { type: 'NONE', owner }).joinerReserve - EPS;
      const pCan = canJoin(P, 'hi', 'Q'), qCan = canJoin(Q, 'lo', 'P');
      if (!pCan && !qCan) return { refused: 'corner', vertex: c.vertex };
      const pShort = pCan && (!qCan || freeLeg(P, 'hi') <= freeLeg(Q, 'lo'));
      const reserve = cornerPlan(ctx, c.vertex, 'BASE', { type: 'NONE', owner: pShort ? 'Q' : 'P' }).joinerReserve;
      const span: Span = pShort
        ? { u0: P.L - reserve, u1: P.L + 1, kind: 'run', id: 'corner', blocks: true }
        : { u0: -1, u1: reserve, kind: 'run', id: 'corner', blocks: true };
      (pShort ? P : Q).base.push(span);
      (pShort ? P : Q).deadCorner.push(pShort ? 'hi' : 'lo');
      continue;
    }
    const pc = cornerPlan(ctx, c.vertex, 'BASE', choice);
    const width = choice.type === 'L' ? (roles.cornerL?.payload.params.width.min ?? 0.9) : choice.type === 'BLIND' ? (roles.cornerBlind?.payload.params.width.min ?? 1) : 0;
    const [ow, os, jw, js] = choice.owner === 'Q' ? [Q, 'lo', P, 'hi'] as const : [P, 'hi', Q, 'lo'] as const;
    ow.occ = { ...ow.occ, [os]: { d: pc.ownerOffsetMin + width, module: width > 0 } };
    jw.occ = { ...jw.occ, [js]: { d: pc.joinerReserve, module: false } };
  }

  // BASE stretches: the wall minus doors and existing runs; corners need a stretch on both legs at the vertex.
  const splitters = (w: PlanWall) => w.base.filter(isSplitter).map((s) => [s.u0, s.u1] as [number, number]);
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
        obs: w.base.filter((s) => !isSplitter(s) && overlaps(s.u0, s.u1, p[0], p[1])),
        fixedEnd: 'START', id: '', ...(isChosen ? {} : { doorSegment: true }), wallEnded: false, len0: 0,
      });
      const added = runs[runs.length - 1]!;
      if (added.ends.lo === 'wall') added.s0 += w.endMin.BASE.lo;
      if (added.ends.hi === 'wall') added.s1 -= w.endMin.BASE.hi;
      // An open end at the wall end (an obtuse or reflex vertex) keeps 1 mm off it: no corner exactly on the boundary.
      if (added.ends.lo === 'open' && p[0] <= EPS) added.s0 += 0.001;
      if (added.ends.hi === 'open' && p[1] >= w.L - EPS) added.s1 -= 0.001;
      added.wallEnded = added.ends.lo === 'wall' || added.ends.hi === 'wall';
      added.len0 = p[1] - p[0];
    }
  });
  if (!runs.length) return { refused: 'nothing' };
  for (const w of walls)
    if (runs.some((r) => r.w === w))
      for (const s of w.base) if (s.kind === 'noGo') noteNoGo(ctx, s.id, 'BASE');
  for (const w of walls)
    if (runs.some((r) => r.w === w) && w.ceiling < CEILING_CHECK_BELOW - EPS) ctx.warnings.push({ code: 'ceilingCheck', wallKey: w.cw.key, ceiling: round4(w.ceiling) });

  // Corner modules and reserves (§4.2).
  const runAt = (k: number, side: Side) => runs.find((r) => r.w.i === k && r.ends[side] === 'corner');
  chain.corners.forEach((c, ci) => {
    if (!liveCorners[ci]) return;
    const P = runAt(c.p, 'hi');
    const Q = runAt(c.q, 'lo');
    if (!P || !Q) return;
    const choice = choices[ci]!;
    const pc = cornerPlan(ctx, c.vertex, 'BASE', choice);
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
      ({ sink, cooking } = placeSinkAndZone(ctx, baseRuns, chain));
      if (!sink) ctx.warnings.push({ code: 'noSink' });
    }
    if (roles.drawerBase && roles.sinkBase && !cooking) ctx.warnings.push({ code: 'noCookingZone' });
    for (const r of baseRuns) fillRun(ctx, r);
  } else for (const r of baseRuns) startEmpty(ctx, r);
  for (const r of baseRuns) closeStackRest(r);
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
  // corner: unlink it, so each run simply ends there (note 11: named in the summary).
  const unlinked = new Set<number>();
  chain.corners.forEach((c, ci) => { if (!choices[ci]) unlinked.add(c.vertex); });
  const all0 = [...baseRuns, ...wallRuns];
  for (const r of [...baseRuns, ...wallRuns])
    for (const side of ['lo', 'hi'] as const) {
      const c = r.corner[side];
      if (!c || c.type !== 'NONE') continue;
      const near = (x: PRun, xs: Side, min: number) =>
        x.mods.some((m) => (xs === 'lo' ? m.u0 - x.s0 : x.s1 - m.u1) <= min + WORKTOP_CORNER_REACH + EPS);
      const partnerSide: Side = c.partner.corner.lo?.partner === r ? 'lo' : 'hi';
      const pc = c.partner.corner[partnerSide];
      if (!pc) continue;
      const nearR = near(r, side, c.min), nearP = near(c.partner, partnerSide, pc.min);
      if (!nearR || !nearP) {
        const partner = c.partner;
        delete r.corner[side];
        delete partner.corner[partnerSide];
        unlinked.add(c.vertex);
        // P4: the run that reaches the vertex ends at a plain room corner (a wall-closed end with its scribe filler,
        // refilled); the other keeps clear of its modules' overhang and simply ends.
        for (const [x, xs, reaches] of [[r, side, nearR], [partner, partnerSide, nearP]] as const) {
          if (reaches) refillAsWallEnd(ctx, x, xs, all0);
          else {
            x.ends[xs] = 'open';
            const isQ = xs === 'lo';
            const keep = cornerPlan(ctx, c.vertex, x.kind, { type: 'NONE', owner: isQ ? 'P' : 'Q' }).joinerReserve + WORKTOP_FRONT_OVERHANG;
            x.obs.push(xs === 'lo' ? { u0: -1, u1: keep, kind: 'run', id: 'corner', blocks: true } : { u0: x.w.L - keep, u1: x.w.L + 1, kind: 'run', id: 'corner', blocks: true });
          }
        }
      }
    }
  for (const v of unlinked) ctx.warnings.push({ code: 'cornerLeftEmpty', vertex: v });
  const all = [...baseRuns.filter((r) => r.mods.length || needsRun(r)), ...wallRuns.filter((r) => r.mods.length || needsRun(r))];
  // mn2: nothing could be placed.
  if (!all.some((r) => r.mods.length)) return { refused: 'nothing' };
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
      // Note 11/P4: what was actually planned at each vertex (null: left unlinked).
      corners: cornerOpts.map((o) => {
        const r = all.find((x) => x.kind === 'BASE' && (x.corner.lo?.vertex === o.vertex || x.corner.hi?.vertex === o.vertex));
        const c = r && (r.corner.lo?.vertex === o.vertex ? r.corner.lo : r.corner.hi);
        const ownerQ = c ? (c.role === 'owner') === (r!.corner.lo?.vertex === o.vertex) : false;
        return { ...o, planned: c ? { type: c.type, owner: ownerQ ? 'Q' : 'P' } as CornerChoice : null };
      }),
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

/** n1: `planCorner` with the end-module sizes of the line's role templates (the pinned sizes when a role is missing). */
function cornerPlan(ctx: Ctx, vertex: number, kind: 'BASE' | 'WALL', choice: CornerChoice) {
  const size = (r: KitchenRoleEntry | undefined, fallback: CornerLeg): CornerLeg =>
    r ? { width: r.payload.params.width.min, depth: r.payload.params.depth.min } : fallback;
  const legs = PLANNED_CORNER_LEGS[kind];
  // Off 90° the sweep depends on the plain end module's width too: take the widest fill module (1.20) there.
  const wide = 1.2;
  const owner = kind === 'BASE'
    ? choice.type === 'L' ? size(ctx.roles.cornerL, legs.L) : choice.type === 'BLIND' ? size(ctx.roles.cornerBlind, legs.BLIND) : { width: wide, depth: size(ctx.roles.baseFill, legs.NONE).depth }
    : choice.type === 'L' ? size(ctx.roles.wallCorner, legs.L) : { width: wide, depth: size(wallFillFor(ctx.roles, 0.72), legs.NONE).depth };
  const joiner = kind === 'BASE' ? { width: wide, depth: size(ctx.roles.baseFill, legs.joiner).depth } : { width: wide, depth: size(wallFillFor(ctx.roles, 0.72), legs.joiner).depth };
  // Rounded up to the millimetre, so the stored 0.1 mm offsets never undercut a minimum (an acute vertex).
  const pc = planCorner(ctx.room, vertex, kind, choice, { owner, joiner });
  const up = (m: number) => Math.ceil(m * 1000 - 1e-6) / 1000;
  return { ...pc, ownerOffsetMin: up(pc.ownerOffsetMin), joinerReserve: up(pc.joinerReserve) };
}

/** R5/P9: one summary line per no-go item and run kind; a radiator gets the "move it and replan" note. */
function noteNoGo(ctx: Ctx, itemId: string, kind: 'BASE' | 'WALL'): void {
  if (ctx.warnings.some((w) => w.code === 'noGo' && w.itemId === itemId && w.kind === kind)) return;
  const category = categoryOf(ctx, itemId);
  ctx.warnings.push({ code: 'noGo', category, itemId, kind, ...(category === 'petek' ? { note: 'petekMove' as const } : {}) });
}

/**
 * P4: a run end that lost its corner becomes a wall-closed end (raw end class, the acute clearance) and the run's free
 * modules are planned again, so the scribe filler sits against the wall.
 */
function refillAsWallEnd(ctx: Ctx, r: PRun, side: Side, all: readonly PRun[]): void {
  r.ends[side] = r.w.raw[side];
  if (r.ends[side] === 'wall') {
    const atVertex = side === 'lo' ? r.s0 <= EPS : r.s1 >= r.w.L - EPS;
    if (atVertex) {
      const m = r.w.endMin[r.kind][side];
      if (side === 'lo') r.s0 += m;
      else r.s1 -= m;
    }
  }
  r.wallEnded = r.wallEnded || r.ends[side] === 'wall';
  r.mods = r.mods.filter((m) => m.fixed);
  r.fixedEnd = fixedEndOf(r);
  if (ctx.req.autoFill) fillRun(ctx, r);
  else startEmpty(ctx, r);
  assignHinges(ctx, r, all);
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
  const wanted: KitchenRoleEntry[] = [
    ...(fridge.kind === 'BUILT_IN' && roles.fridgeTall ? [roles.fridgeTall] : []),
    ...(req.extras?.ovenTall && roles.ovenTall ? [roles.ovenTall] : []),
    ...(req.extras?.pantry && roles.tall ? [roles.tall] : []),
  ];
  // mn1: a tall unit needs its template's minimum height under the ceiling of some picked wall.
  const bases = runs.filter((r) => r.kind === 'BASE');
  const talls = wanted.filter((t) => {
    const ok = bases.some((r) => r.w.tallH >= t.payload.params.height.min - EPS);
    if (!ok) ctx.warnings.push({ code: 'tallTooHigh', role: roleOfTall(ctx, t) });
    return ok;
  });
  const builtIn = talls.some((t) => t === roles.fridgeTall);
  if (fridge.kind !== 'SOLO' && !talls.length) return { placed: false };
  const solo = fridge.kind === 'SOLO' ? FRIDGE_WALL_CLEARANCE + fridge.width : 0;
  const tallWidth = (t: KitchenRoleEntry) => (inRange(0.6, t.payload.params.width) ? 0.6 : t.payload.params.width.min);
  const tallW = talls.reduce((s, t) => s + tallWidth(t), 0);
  // D13: a full-height "Boy dolgu" scribes a tall stack to its wall (never a base filler beside a tall unit, R3). A
  // line without one keeps the R3 interim: the tall stands at the wall, scribed on site (`tallScribe`).
  const panel = solo && talls.length && req.endPanels ? ctx.panelT : 0;
  const tallFiller = !solo && talls.length ? roles.tallFiller : undefined;
  const scribeAt = (r: PRun, side: Side) => (tallFiller && r.ends[side] === 'wall' ? FRIDGE_SCRIBE : 0);

  const fits = (r: PRun, side: Side) => {
    if (r.kind !== 'BASE' || r.ends[side] === 'corner' || r.corner[side]) return false;
    if (talls.some((t) => r.w.tallH < t.payload.params.height.min - EPS)) return false;
    const total = solo + panel + tallW + scribeAt(r, side);
    const [a, b] = side === 'lo' ? [r.s0, r.s0 + total] : [r.s1 - total, r.s1];
    const [A, B] = bounds(r);
    if (a < A - EPS || b > B + EPS) return false;
    if (r.mods.some((m) => overlaps(m.u0, m.u1, a, b))) return false;
    if (r.obs.some((s) => meetsSpan(s, a, b))) return false;
    // OD6: never under a window; talls also clear every frame above the worktop (tall-only spans).
    if (r.w.windows.some((s) => overlaps(s.u0, s.u1, a, b))) return false;
    if (talls.length && r.w.base.some((s) => s.tallOnly && overlaps(s.u0, s.u1, a, b))) return false;
    return true;
  };
  const order = (sides: Side[]) =>
    bases
      .map((r, i) => ({ r, i }))
      .sort((x, y) => y.r.len0 - x.r.len0 || x.i - y.i)
      .flatMap(({ r }) => sides.map((side) => ({ r, side })));
  let pick = order(['lo', 'hi']).find(({ r, side }) => r.ends[side] === 'wall' && fits(r, side));
  if (!pick) {
    pick = order(['hi', 'lo']).find(({ r, side }) => r.ends[side] === 'open' && fits(r, side));
    if (pick) ctx.warnings.push({ code: 'fridgeNoWall' });
  }
  if (!pick) {
    ctx.warnings.push({ code: 'fridgeNoSpace' });
    return { placed: false };
  }
  const { r, side } = pick;
  const atWall = r.ends[side] === 'wall';
  const dir = side === 'lo' ? 1 : -1;
  let at = sideAt(r, side);
  const span = (w: number): [number, number] => {
    const a = at, b = at + dir * w;
    at = b;
    return a <= b ? [a, b] : [b, a];
  };
  if (solo) {
    const gap = span(solo);
    r.fridgeGap = gap;
    if (side === 'lo') r.s0 = gap[1];
    else r.s1 = gap[0];
    r.ends[side] = 'open';
    if (panel) span(panel);
  } else if (atWall && tallFiller) {
    const [u0, u1] = span(FRIDGE_SCRIBE);
    r.mods.push({ u0, u1, role: 'tallFiller', height: clampHeight(r.w.tallH, tallFiller), options: {}, fixed: true, tall: true });
  } else if (atWall) ctx.warnings.push({ code: 'tallScribe', wallKey: r.w.cw.key });
  talls.forEach((t, k) => {
    const [u0, u1] = span(tallWidth(t));
    const role = roleOfTall(ctx, t);
    const options: Options = {};
    // R11: the integrated fridge hinges on the side away from the worktop (its wall side).
    if (role === 'fridgeTall' && k === 0 && Object.hasOwn(t.payload.options, 'hinge')) options.hinge = hingeTowards(r.w, side === 'lo' ? -1 : 1);
    r.mods.push({ u0, u1, role, height: clampHeight(r.w.tallH, t), options, fixed: true, tall: true, fridge: role === 'fridgeTall' });
  });
  // A leftover under 0.30 m between the tall stack and the next module (nothing fits there) is closed: a solo fridge
  // gap takes it; otherwise up to 5 cm goes to the wall as the tall's scribe.
  if (talls.length) {
    const stack = r.mods.filter((m) => m.tall);
    const [A, B] = bounds(r);
    const others = r.mods.filter((m) => !m.tall);
    const next = dir > 0
      ? Math.min(B, ...others.filter((m) => m.u0 >= at - EPS).map((m) => m.u0), ...r.w.base.filter((o) => o.u0 >= at - EPS).map((o) => o.u0))
      : Math.max(A, ...others.filter((m) => m.u1 <= at + EPS).map((m) => m.u1), ...r.w.base.filter((o) => o.u1 <= at + EPS).map((o) => o.u1));
    const left = Math.abs(next - at);
    // Re-check Q2: the tall filler stays a 3–5 cm scribe; a leftover goes to the base modules, never to the filler.
    const filler = stack.find((m) => m.role === 'tallFiller');
    if (!filler && left > EPS && left < (solo ? 0.3 : FRIDGE_SCRIBE + EPS) - EPS) {
      for (const m of stack) {
        m.u0 += dir * left;
        m.u1 += dir * left;
      }
      at += dir * left;
      if (solo) {
        if (side === 'lo') r.s0 += left;
        else r.s1 -= left;
        r.fridgeGap = side === 'lo' ? [r.fridgeGap![0], r.fridgeGap![1] + left] : [r.fridgeGap![0] - left, r.fridgeGap![1]];
      }
    }
  }
  const lo = Math.min(at, sideAt(r, side)), hi = Math.max(at, sideAt(r, side));
  r.w.fridgeZone = r.fridgeGap ? [Math.min(r.fridgeGap[0], lo), Math.max(r.fridgeGap[1], hi)] : [lo, hi];
  return { placed: fridge.kind === 'SOLO' || builtIn, wallKey: r.w.cw.key, side: side === 'lo' ? 'start' : 'end' };
}

const roleOfTall = (ctx: Ctx, t: KitchenRoleEntry): KitchenRole => (t === ctx.roles.fridgeTall ? 'fridgeTall' : t === ctx.roles.ovenTall ? 'ovenTall' : 'tall');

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
  // mn4: the grid starts at the fixed-side bound, so the intervals from there are whole centimetres (no mm gaps).
  for (let k = 0, d = dMin; d <= dMax + EPS; k++, d = dMin + k * GRID) {
    const u0 = r.fixedEnd === 'START' ? d : L - d - width;
    out.push({ u0, d, off: Math.abs(u0 + width / 2 - ideal) });
  }
  return out.sort((x, y) => (Math.abs(x.off - y.off) > 1e-9 ? x.off - y.off : x.d - y.d));
}

/** Free of modules and obstacles, and (with end panels) leaving a panel's room at an open run end or gap edge. */
function clear(ctx: Ctx, r: PRun, u0: number, u1: number, mods: readonly PMod[]): boolean {
  if (mods.some((m) => overlaps(m.u0, m.u1, u0, u1)) || r.obs.some((s) => !s.tallOnly && meetsSpan(s, u0, u1))) return false;
  // R2: a fixed module keeps a scribe's room (≥ 3 cm) from a wall-closed end; it never stands flush against the wall.
  const [A, B] = bounds(r);
  if (r.ends.lo === 'wall' && u0 - A < FILLER_RANGE[0] - EPS) return false;
  if (r.ends.hi === 'wall' && B - u1 < FILLER_RANGE[0] - EPS) return false;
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

/** The widest window over a BASE run whose sill clears the worktop and that is not a no-go span (R7). */
function sinkWindow(runs: readonly PRun[]): { run: PRun; centre: number } | null {
  let ideal: { run: PRun; centre: number } | null = null;
  let widest = 0;
  for (const r of runs)
    for (const win of r.w.windows) {
      const span = r.w.base.find((s) => s.id === win.id && s.kind === 'window');
      if (!span || !span.tallOnly) continue; // base-blocking (sill below the worktop) or unknown
      if (!overlaps(win.u0, win.u1, r.s0, r.s1)) continue;
      if (r.w.base.some((s) => s.kind === 'noGo' && overlaps(s.u0, s.u1, win.u0, win.u1))) continue;
      const width = win.u1 - win.u0;
      if (width > widest + EPS) {
        widest = width;
        ideal = { run: r, centre: (win.u0 + win.u1) / 2 };
      }
    }
  return ideal;
}

/**
 * Feasible sink positions of a run in preference order (widths 0.80 / 0.90 / 0.60): under a window, within 0.10 m of
 * its centre with the least fragmentation (P2), then the nearest; otherwise nearest the free centre on a 5 cm stride.
 */
function sinkCandidates(ctx: Ctx, r: PRun, centre: number, limit: number, window: boolean): PMod[] {
  const role = ctx.roles.sinkBase!;
  const out: { mod: PMod; rank: number }[] = [];
  for (const width of SINK_WIDTHS.filter((w) => inRange(w, role.payload.params.width))) {
    const all = candidates(r, width, centre);
    const dMin = Math.min(...all.map((c) => c.d));
    for (const c of all) {
      if (window ? c.off > SINK_WINDOW_REACH + EPS && out.length : !window && Math.abs(((c.d - dMin) / 0.05) - Math.round((c.d - dMin) / 0.05)) > 1e-6 && c.off > 0.025) continue;
      const u1 = c.u0 + width;
      if (!clear(ctx, r, c.u0, u1, r.mods)) continue;
      const mod: PMod = { u0: c.u0, u1, role: 'sinkBase', height: role.payload.params.height.min, options: {}, fixed: true };
      if (!intervalsFeasible(ctx, r, [...r.mods, mod])) continue;
      // Under a window: off-centre within 0.10 is free, up to 0.25 costs 0.5; fragmentation costs 1 per joint.
      out.push({ mod, rank: window ? fragmentation(ctx, r, [...r.mods, mod]) + c.off + (c.off > SINK_WINDOW_TOLERANCE + EPS ? 0.5 : 0) : 0 });
      if (out.length >= limit) break;
    }
    if (out.length) break;
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.mod);
}

/** P2: a sink may sit this far off the window centre so the intervals beside it fill with whole modules. */
export const SINK_WINDOW_TOLERANCE = 0.1;
/** P2: the farthest a sink moves off its window's centre to avoid a poor joint (at a cost in the ranking). */
export const SINK_WINDOW_REACH = 0.25;

/**
 * R7 and P1/P6 (interior planner review): the sink and the cooking-zone marker. With a sink window the sink goes under
 * it and the marker is scored around it. Without one they are placed together: the preferred run first (a U's back
 * wall, else the longest stretch), the sink positions nearest its free centre, each with its best-scored marker.
 */
function placeSinkAndZone(ctx: Ctx, runs: PRun[], chain: KitchenChain): { sink: { run: PRun; mod: PMod } | null; cooking: boolean } {
  const window = sinkWindow(runs);
  const backWall = chain.shape === 'U' ? chain.corners[0]!.q : -1;
  const byPreference = [...runs].sort((a, b) => Number(b.w.i === backWall) - Number(a.w.i === backWall) || b.len0 - a.len0);
  const order = window ? [window.run, ...byPreference.filter((r) => r !== window.run)] : byPreference;
  const markers = !!ctx.roles.drawerBase && inRange(COOKING_ZONE_WIDTH, ctx.roles.drawerBase.payload.params.width);
  for (const r of order) {
    const centre = window && window.run === r ? window.centre : (largestFreeCentre(ctx, r) ?? (r.s0 + r.s1) / 2);
    // With a window the first feasible sink wins; without one up to 30 positions compete on the marker's score.
    const underWindow = !!window && window.run === r;
    const sinks = sinkCandidates(ctx, r, centre, underWindow ? 51 : markers ? 40 : 1, underWindow);
    if (!sinks.length) continue;
    let best: { sink: PMod; marker: { r: PRun; mod: PMod; score: number } | null; rank: number; total: number } | null = null;
    sinks.forEach((sink, rank) => {
      r.mods.push(sink);
      const marker = markers ? bestMarker(ctx, runs, { run: r, mod: sink }) : null;
      // The sink's own run counts too when the marker is on another run (its score already holds its own run).
      const own = marker && marker.r === r ? 0 : 0.5 * fragmentation(ctx, r, r.mods);
      r.mods.pop();
      const total = (marker ? marker.score : 10) + rank * 0.01 + own;
      if (!best || total < best.total - EPS) best = { sink, marker, rank, total };
    });
    const chosen = best as { sink: PMod; marker: { r: PRun; mod: PMod; score: number } | null; rank: number; total: number } | null;
    if (!chosen) continue;
    r.mods.push(chosen.sink);
    if (chosen.marker) chosen.marker.r.mods.push(chosen.marker.mod);
    return { sink: { run: r, mod: chosen.sink }, cooking: !!chosen.marker };
  }
  return { sink: null, cooking: false };
}

/** The distance of a module's near edge from a run's vertex end. */
const fromVertex = (r: PRun, side: Side, m: { u0: number; u1: number }) => (side === 'lo' ? m.u0 - r.s0 : r.s1 - m.u1);

/** P1: the worktop the cooking zone wants: at least 0.40 to the sink, ideally 0.60–1.20, at most 2.00 (round corners). */
export const COOKING_ZONE_WORKTOP: readonly [number, number] = [0.4, 2.0];
/** Re-check Q1: across an aisle, the sink–cooking-zone leg of the work triangle may be at most this long. */
export const COOKING_ZONE_FACING_LEG = 2.7;
/** P1: worktop landing on each side of the cooking zone (to a side wall: `COOKING_ZONE_WALL`). */
export const COOKING_ZONE_LANDING = 0.3;

/**
 * P1: the best-scored cooking-zone position on the sink's run or a run linked to it at a corner. Allowed next to an L
 * corner module (its corner worktop is landing), not next to a blind corner, a tall unit or the fridge gap, not under
 * a window, with landing on both sides. Score: the distance from the 0.90 ideal, plus 1 outside 0.60–1.20.
 */
function bestMarker(ctx: Ctx, runs: readonly PRun[], sink: { run: PRun; mod: PMod }): { r: PRun; mod: PMod; score: number } | null {
  const role = ctx.roles.drawerBase!;
  const width = COOKING_ZONE_WIDTH;
  const depth = 0.6 + WORKTOP_FRONT_OVERHANG;
  const along = (dd: number) =>
    dd < COOKING_ZONE_WORKTOP[0] - EPS || dd > COOKING_ZONE_WORKTOP[1] + EPS
      ? null
      : Math.abs(dd - COOKING_ZONE_IDEAL) + (dd < COOKING_ZONE_SINK[0] - EPS || dd > COOKING_ZONE_SINK[1] + EPS ? 1 : 0);
  const targets: { r: PRun; score: (u0: number) => number | null }[] = [
    { r: sink.run, score: (u0) => along(Math.max(u0 - sink.mod.u1, sink.mod.u0 - (u0 + width))) },
  ];
  for (const side of ['lo', 'hi'] as const) {
    const c = sink.run.corner[side];
    if (!c || !runs.includes(c.partner)) continue;
    const other = c.partner;
    const oSide: Side = other.corner.lo?.partner === sink.run ? 'lo' : 'hi';
    const ds = fromVertex(sink.run, side, sink.mod);
    // Measured along the worktop fronts round the corner.
    targets.push({ r: other, score: (u0) => along(Math.max(0, ds - depth) + Math.max(0, fromVertex(other, oSide, { u0, u1: u0 + width }) - depth)) });
  }
  // Re-check Q1: a run facing the sink's (a U's other leg, a galley) is measured straight across, front to front:
  // the aisle at least 0.90 and the sink–hob triangle leg at most 2.70.
  const sw = sink.run.w.cw.wall;
  const sinkFront = at(sw, (sink.mod.u0 + sink.mod.u1) / 2, depth);
  for (const r of runs) {
    if (r === sink.run || targets.some((x) => x.r === r)) continue;
    const ow = r.w.cw.wall;
    if (sw.inwardNormal[0] * ow.inwardNormal[0] + sw.inwardNormal[1] * ow.inwardNormal[1] > -Math.cos((10 * Math.PI) / 180)) continue;
    targets.push({
      r,
      score: (u0) => {
        const front = at(ow, u0 + width / 2, depth);
        const dx = front[0] - sinkFront[0], dz = front[1] - sinkFront[1];
        const aisle = Math.abs(dx * sw.inwardNormal[0] + dz * sw.inwardNormal[1]);
        const leg = Math.hypot(dx, dz);
        if (aisle < AISLE_REFUSE - EPS || leg > COOKING_ZONE_FACING_LEG + EPS) return null;
        // After every along-the-worktop place in the preferred range, before the out-of-range ones.
        return 1 + 0.5 * Math.max(0, leg - aisle);
      },
    });
  }
  let best: { r: PRun; mod: PMod; score: number; d: number } | null = null;
  for (const { r, score: scoreOf } of targets) {
    // Stoppers end the landing; blind corners, talls and the fridge gap may not even be adjacent.
    const blind: [number, number][] = [
      ...r.mods.filter((m) => (m.corner && m.role !== 'cornerL') || m.tall).map((m) => [m.u0, m.u1] as [number, number]),
      ...(r.fridgeGap ? [r.fridgeGap] : []),
    ];
    for (const side of ['lo', 'hi'] as const) {
      const c = r.corner[side];
      if (c?.zone && c.type === 'BLIND') blind.push(side === 'lo' ? [r.s0, r.s0 + c.min] : [r.s1 - c.min, r.s1]);
    }
    const stops: number[] = [
      ...r.obs.filter((o) => !o.tallOnly).flatMap((o) => [o.u0, o.u1]),
      ...blind.flat(),
      ...(r.ends.lo === 'open' ? [r.s0] : []),
      ...(r.ends.hi === 'open' ? [r.s1] : []),
    ];
    const walls: number[] = [];
    if (r.ends.lo === 'wall') walls.push(0);
    if (r.ends.hi === 'wall') walls.push(r.w.L);
    for (const c of candidates(r, width, (r.s0 + r.s1) / 2)) {
      const u1 = c.u0 + width;
      const score = scoreOf(c.u0);
      if (score === null) continue;
      if (best && (score > best.score + EPS || (Math.abs(score - best.score) <= EPS && c.d >= best.d))) continue;
      if (!clear(ctx, r, c.u0, u1, r.mods)) continue;
      if (r.w.windows.some((s) => overlaps(s.u0, s.u1, c.u0, u1))) continue;
      if (blind.some(([a, b]) => Math.max(a - u1, c.u0 - b) < COOKING_ZONE_ADJACENT - EPS)) continue;
      if (stops.some((x) => (x <= c.u0 + EPS ? c.u0 - x : x >= u1 - EPS ? x - u1 : 0) < COOKING_ZONE_LANDING - EPS)) continue;
      if (walls.some((x) => Math.min(Math.abs(c.u0 - x), Math.abs(u1 - x)) < COOKING_ZONE_WALL - EPS)) continue;
      const mod: PMod = { u0: c.u0, u1, role: 'drawerBase', height: role.payload.params.height.min, options: {}, fixed: true };
      if (!intervalsFeasible(ctx, r, [...r.mods, mod])) continue;
      const total = score + 0.5 * fragmentation(ctx, r, [...r.mods, mod]);
      if (best && (total > best.score + EPS || (Math.abs(total - best.score) <= EPS && c.d >= best.d))) continue;
      best = { r, mod, score: total, d: c.d };
    }
  }
  return best ? { r: best.r, mod: best.mod, score: best.score } : null;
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
      // Re-review: a 3–15 cm gap between two modules gets a filler (it stands next to modules, R3b), not a warning.
      const len = iv.b - iv.a;
      if (fillerRole && scribeOnly(iv)) {
        const w = Math.min(FILLER_RANGE[1], Math.floor(len * 100 + 1e-6) / 100);
        // Against the wall when there is one (the rest stays at the wall, scribe), else from the fixed end.
        const u0 = iv.ends.lo === 'wall' ? iv.b - w : iv.ends.hi === 'wall' ? iv.a : fixedLo ? iv.a : iv.b - w;
        r.mods.push({ u0, u1: u0 + w, role: r.kind === 'BASE' ? 'baseFiller' : 'wallFiller', height, options: {}, fixed: false });
        continue;
      }
      if (len >= 0.05 - EPS) ctx.free.push({ wallKey: r.w.cw.key, u0: round4(iv.a), u1: round4(iv.b) });
      continue;
    }
    const usePanels = plan.panels > 0;
    const wallLo = iv.ends.lo === 'wall', wallHi = iv.ends.hi === 'wall';
    const fillers = fill.fillers.slice(0, fill.forcedCount);
    let optional = fill.fillers.slice(fill.forcedCount);
    // P2/P5: no two narrow modules side by side, one 30 at most and only at a wall end; an internal rest widens a
    // module rather than adding a filler (custom widths, when the template allows them).
    const internal = iv.ends.lo !== 'open' && iv.ends.hi !== 'open' && !wallLo && !wallHi;
    const betweenModules = internal && iv.ends.lo === 'fixed' && iv.ends.hi === 'fixed';
    const shaped = shapeModules(ctx, r, fill.modules, wallLo || wallHi, betweenModules && optional.length ? optional.reduce((a, b) => a + b, 0) : 0, height);
    if (shaped.absorbed) optional = [];
    const fillModules = shaped.modules;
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
    const covered = fillModules.reduce((a, b) => a + b, 0) + fillers.reduce((a, b) => a + b, 0) + optional.reduce((a, b) => a + b, 0);
    const rest = Math.max(0, iv.b - iv.a - panelLo - panelHi - covered / 100);
    // The rest: at a wall end (scribe), else at an open end, else at the far side.
    // P7: the rest moves off the aligned end only to an open end (an obstacle explains it there).
    const alignLo = r.alignEnd === 'lo' && Math.abs(iv.a - r.s0) < EPS && iv.ends.hi === 'open';
    const alignHi = r.alignEnd === 'hi' && Math.abs(iv.b - r.s1) < EPS && iv.ends.lo === 'open';
    // A floor step closes its side: the modules meet it, the rest goes to the other end.
    const stepLo = !!iv.steps?.lo, stepHi = !!iv.steps?.hi;
    const restLo = stepLo !== stepHi && !(wallLo && wallHi) ? stepHi
      : wallLo && wallHi ? fixedLo : wallLo ? true : wallHi ? false
      : alignLo ? false : alignHi ? true
      : iv.ends.lo === 'open' && iv.ends.hi !== 'open' ? true : iv.ends.hi === 'open' && iv.ends.lo !== 'open' ? false : !fixedLo;
    // Modules largest first from the run's fixed end; a 30 stands next to its wall.
    let ordered = [...fillModules];
    const thirty = ordered.indexOf(30);
    if (thirty >= 0 && (wallLo || wallHi)) {
      ordered.splice(thirty, 1);
      const towardWallLo = wallLo && (!wallHi || fixedLo);
      ordered = fixedLo === towardWallLo ? [30, ...ordered] : [...ordered, 30];
    }
    const modules = fixedLo ? ordered : ordered.reverse();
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
 * mn4: a sub-centimetre rest between a tall stack at a run end and the next module (the fill works in whole cm) moves
 * behind the stack: into the solo fridge gap, or to the wall as the tall's scribe. No millimetre gap stays in the run.
 */
function closeStackRest(r: PRun): void {
  const stack = r.mods.filter((m) => m.tall).sort((a, b) => a.u0 - b.u0);
  if (!stack.length) return;
  const lo = stack[0]!.u0, hi = stack[stack.length - 1]!.u1;
  const others = r.mods.filter((m) => !m.tall);
  const atLo = r.fridgeGap ? Math.abs(r.fridgeGap[1] - r.s0) < EPS && r.fridgeGap[1] <= lo + 0.05 : lo - r.s0 < 0.06;
  const next = atLo ? Math.min(Infinity, ...others.filter((m) => m.u0 >= hi - EPS).map((m) => m.u0)) : Math.max(-Infinity, ...others.filter((m) => m.u1 <= lo + EPS).map((m) => m.u1));
  const gap = atLo ? next - hi : lo - next;
  if (!(gap > EPS && gap < 0.01)) return;
  const dir = atLo ? 1 : -1;
  // Never across a step split or any other obstacle.
  if (stack.some((m) => r.w.base.some((o) => meetsSpan(o, m.u0 + dir * gap, m.u1 + dir * gap)))) return;
  for (const m of stack) {
    m.u0 += dir * gap;
    m.u1 += dir * gap;
  }
  if (r.fridgeGap) {
    if (atLo) {
      r.fridgeGap = [r.fridgeGap[0], r.fridgeGap[1] + gap];
      r.s0 += gap;
    } else {
      r.fridgeGap = [r.fridgeGap[0] - gap, r.fridgeGap[1]];
      r.s1 -= gap;
    }
  }
  const z0 = Math.min(...stack.map((m) => m.u0), ...(r.fridgeGap ?? [Infinity]));
  const z1 = Math.max(...stack.map((m) => m.u1), ...(r.fridgeGap ?? [-Infinity]));
  r.w.fridgeZone = [z0, z1];
}

/**
 * P2/P5 (interior planner review) on one interval's DP result (cm): merge the two narrowest modules while both are under
 * 50 (one custom width up to the template maximum), fold a 30 that is not at a wall end into its smallest neighbour,
 * and let `absorb` cm of an internal rest widen the largest module. Every new width must pass `newModuleConfig`.
 */
function shapeModules(ctx: Ctx, r: PRun, input: readonly number[], atWall: boolean, absorb: number, height: number): { modules: number[]; absorbed: boolean } {
  const role = fillRole(ctx, r);
  const ok = (cm: number) => {
    if (!role || !inRange(cm / 100, role.payload.params.width)) return false;
    const key = `${role.productId}:${cm}:${height}`;
    let v = ctx.widthOk.get(key);
    if (v === undefined) ctx.widthOk.set(key, (v = newModuleConfig(role, { width: cm / 100, height }, ctx.look).ok));
    return v;
  };
  const mods = [...input].sort((a, b) => b - a);
  for (;;) {
    const n = mods.length;
    if (n < 2 || mods[n - 1]! >= 50 || mods[n - 2]! >= 50) break;
    const sum = mods[n - 1]! + mods[n - 2]!;
    if (!ok(sum)) break;
    mods.splice(n - 2, 2, sum);
    mods.sort((a, b) => b - a);
  }
  const t = mods.lastIndexOf(30);
  if (t >= 0 && !atWall && mods.length > 1) {
    const smallest = mods.length - 1 === t ? mods.length - 2 : mods.length - 1;
    if (ok(mods[smallest]! + 30)) {
      mods[smallest] = mods[smallest]! + 30;
      mods.splice(t, 1);
      mods.sort((a, b) => b - a);
    }
  }
  let absorbed = false;
  if (absorb > 0 && mods.length && ok(mods[0]! + absorb)) {
    mods[0] = mods[0]! + absorb;
    absorbed = true;
  }
  return { modules: mods, absorbed };
}

/**
 * OD2 "Boş başla": the corner modules and the fridge stay; one standard 60 goes into every run without a plain module,
 * next to its fixed end (so a corner module never stands alone at both ends of its run).
 */
function startEmpty(ctx: Ctx, r: PRun): void {
  if (r.mods.some((m) => !m.corner && !m.tall && m.role !== 'baseFiller')) return;
  const ivs = intervalsOf(r, r.mods);
  const height = r.kind === 'BASE' ? 0.86 : (r.w.wallUnit?.height ?? 0.72);
  // mn2: the intervals from the fixed end, until one takes a module (the standard 60, or the largest that fits).
  for (const iv of r.fixedEnd === 'START' ? ivs : [...ivs].reverse()) {
    const plan = fillPlanOf(ctx, r, iv);
    const width = (iv.b - iv.a >= 0.6 - EPS ? 60 : fillOf(ctx, r, { ...plan, forced: 0, optional: false }).modules[0] ?? 0) / 100;
    if (!width) continue;
    const u0 = r.fixedEnd === 'START' ? iv.a : iv.b - width;
    r.mods.push({ u0, u1: u0 + width, role: r.kind === 'BASE' ? 'baseFill' : 'wallFill', height, options: {}, fixed: false });
    r.mods.sort((a, b) => a.u0 - b.u0);
    return;
  }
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
    const obstacles = wallObstacles(ctx, layout, ids[i]!, scene, { planning: true, wallBand: [w.wallUnit.bottom, w.wallUnit.top], room: ctx.room }).map(toSpan);
    return [
      ...obstacles,
      ...w.cw.occupied.WALL.map(([a, b]): Span => ({ u0: a, u1: b, kind: 'run', id: 'run', blocks: true })),
      ...(w.fridgeZone ? [{ ...wallFridgeZone(ctx, w, baseRuns), kind: 'fridge', id: 'fridge', blocks: true } as Span] : []),
    ].sort((a, b) => a.u0 - b.u0);
  });
  walls.forEach((w, k) => {
    if (!baseRuns.some((r) => r.w === w)) return;
    if (!w.wallUnit || !fillEntry(w)) {
      if (!w.wallUnit) ctx.warnings.push({ code: 'wallTooLow', wallKey: w.cw.key, ceiling: round4(w.ceiling) });
      return;
    }
    for (const s of obsByWall[k]!) if (s.kind === 'noGo') noteNoGo(ctx, s.id, 'WALL');
    const splitters = obsByWall[k]!.filter((s) => isSplitter(s) || s.kind === 'fridge' || s.kind === 'tall');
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
      const fridge = splitters.find((x) => x.kind === 'fridge');
      if (fridge) added.alignEnd = Math.abs(fridge.u1 - p[0]) < EPS ? 'lo' : Math.abs(fridge.u0 - p[1]) < EPS ? 'hi' : undefined;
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
      const reserve = cornerPlan(ctx, c.vertex, 'WALL', { type: 'NONE', owner: pShort ? 'Q' : 'P' }).joinerReserve + 0.005;
      if (pShort) { P.s1 -= reserve; P.ends.hi = 'open'; } else { Q.s0 += reserve; Q.ends.lo = 'open'; }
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
        // No plain corner fits either: the shorter piece stops a joiner reserve short of the vertex, unlinked.
        const pShort = P.s1 - P.s0 <= Q.s1 - Q.s0;
        const reserve = cornerPlan(ctx, c.vertex, 'WALL', { type: 'NONE', owner: pShort ? 'Q' : 'P' }).joinerReserve + 0.005;
        if (pShort) { P.s1 -= reserve; P.ends.hi = 'open'; } else { Q.s0 += reserve; Q.ends.lo = 'open'; }
        return;
      }
      noneOwnerQ = !noneOwnerQ;
    }
    const choice: CornerChoice = useCorner ? { type: 'L', owner: 'Q' } : { type: 'NONE', owner: noneOwnerQ ? 'Q' : 'P' };
    const pc = cornerPlan(ctx, c.vertex, 'WALL', choice);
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
    if (r.ends.lo === 'open' && r.s0 <= EPS) r.s0 += 0.001;
    if (r.ends.hi === 'open' && r.s1 >= r.w.L - EPS) r.s1 -= 0.001;
    r.fixedEnd = fixedEndOf(r);
    if (ctx.req.autoFill) fillRun(ctx, r);
    else startEmpty(ctx, r);
    assignHinges(ctx, r, all);
  }
  return out;
}

/**
 * P7: the wall units over a solo fridge gap stop at the base run's outer face (its end panel included), so the upper
 * and lower runs end in one line.
 */
function wallFridgeZone(ctx: Ctx, w: PlanWall, baseRuns: readonly PRun[]): { u0: number; u1: number } {
  const [z0, z1] = w.fridgeZone!;
  const r = baseRuns.find((x) => x.w === w && x.fridgeGap);
  if (!r || !r.mods.length) return { u0: z0, u1: z1 };
  const panel = ctx.req.endPanels ? ctx.panelT : 0;
  if (Math.abs(r.fridgeGap![0] - z0) < EPS && r.fridgeGap![1] <= r.s0 + EPS) return { u0: z0, u1: Math.max(z1, Math.min(...r.mods.map((m) => m.u0)) - panel) };
  return { u0: Math.min(z0, Math.max(...r.mods.map((m) => m.u1)) + panel), u1: z1 };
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
    // Rounded inward (up) to the stored 0.1 mm, so no member moves out past the wall end.
    inset = Math.max(0, Math.ceil(inset * 10000 - 1e-6) / 10000);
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
        // Rounded down (with `inset` rounded up): the stored member never moves past either wall end.
        anchor: CONFIG_MODULE_ANCHOR[entry.entry.moduleType as ConfigModuleType], runOffset: Math.max(0, Math.floor(t0 * 10000 + 1e-6) / 10000) + 0, config: made.config,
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
    if (r.existing) return;
    const id = `__plan_base${i}`;
    kitchenRuns.push({ id, kind: 'BASE', wall: r.w.cw.ref, fixedEnd: 'START', inset: 0 });
    const rotationY = Math.atan2(r.w.cw.wall.inwardNormal[0], r.w.cw.wall.inwardNormal[1]) + 0;
    r.mods.forEach((m, k) => {
      const entry = roleEntryOf(ctx, m.role, r);
      if (!entry) return;
      items.push(plannedItem({
        id: `${id}_${k}`, runId: id, productId: entry.productId, role: m.role, anchor: 'FLOOR', runOffset: m.u0,
        config: { templateRev: entry.entry.currentRev, width: m.u1 - m.u0, height: m.height, depth: entry.payload.params.depth.min, options: {} },
      }, rotationY));
    });
  });
  return { ...ctx.scene, items, kitchenRuns: [...(ctx.scene.kitchenRuns ?? []), ...kitchenRuns] };
}

/**
 * MJ3: the rotation a member of `run` has (I5: it faces the run's wall or face), or 0 when the wall does not resolve.
 * The store's `buildRunMember` (05a1b) writes the same, so a new member on an interior-wall face never reads as
 * `face-swapped` in a layout without a memory.
 */
export function runMemberRotation(room: Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>, run: Pick<KitchenRun, 'wall'>): number {
  const w = resolveWall(room, run.wall);
  return w ? Math.atan2(w.segment.inwardNormal[0], w.segment.inwardNormal[1]) + 0 : 0;
}

/**
 * A planned member as a placed item with a provisional position (`applyRunPoses` writes the real pose) and the run's
 * facing (`runMemberRotation`). The store's `buildRunMember` (05a1b) adds the product's asset version.
 */
export function plannedItem(m: Omit<PlannedMember, 'role'> & { role?: KitchenRole }, rotationY = 0): PlacedItem {
  return {
    id: m.id, productId: m.productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY,
    anchor: m.anchor, origin: 'MANUAL', runId: m.runId, runOffset: m.runOffset, config: m.config,
  };
}

/** The scene with a plan's runs and members added and their poses derived. */
export function sceneWithPlan(
  room: PlanRoom,
  scene: SceneDocument,
  runs: readonly KitchenRun[],
  members: readonly (Omit<PlannedMember, 'role'> & { role?: KitchenRole })[],
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
): SceneDocument {
  const facing = new Map(runs.map((r) => [r.id, runMemberRotation(room, r)] as const));
  const next: SceneDocument = {
    ...scene,
    items: [...scene.items, ...members.map((m) => plannedItem(m, facing.get(m.runId) ?? 0))],
    kitchenRuns: [...(scene.kitchenRuns ?? []), ...runs],
  };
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
  const index = runObstacleIndex(derived.layout, derived.scene, dims, room);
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
        else if (!panelInside(room, frame.wall, a0, a1)) result.skipped.push({ runId, u: e.u, reason: 'wall' });
        else if (intoCorner(derived.layout, runId, a0, a1)) result.skipped.push({ runId, u: e.u, reason: 'corner' });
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
        if (intoCorner(derived.layout, runId, w0, w1)) {
          result.skipped.push({ runId, u: p.u, reason: 'corner' });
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

/**
 * The panel box against every room opening's frame and sill volumes (`OPENING_FRAME_COLLISION`), door swings, and a
 * raised-floor edge (`STEP_STRADDLE`).
 */
function hitsFrame(room: Pick<RoomDocument, 'floorPolygon' | 'openings' | 'raisedAreas'>, wall: WallSegment, a0: number, a1: number, height: number): boolean {
  const box = [at(wall, a0, 0), at(wall, a1, 0), at(wall, a1, 0.6), at(wall, a0, 0.6)];
  const centre = at(wall, (a0 + a1) / 2, 0.3);
  const footprint = { cx: centre[0], cz: centre[1], width: a1 - a0, depth: 0.6, rotationY: Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]) };
  if (room.raisedAreas?.length && footprintTouchesBothLevels(room, footprint)) return true;
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const walls = wallsOf(polygon);
  if (room.openings.some((o) => o.type === 'DOOR' && (() => { const arc = doorSwingPolygon(polygon, o); return !!arc && convexPolygonsOverlap(box, arc); })())) return true;
  return room.openings.some((o) => {
    const w = walls[o.wallIndex];
    return !!w && openingCollisionVolumes(w, o).some((v) => Math.min(height, v.vMax) - Math.max(0, v.vMin) > 1e-4 && convexPolygonsOverlap(box, v.corners));
  });
}

/** A panel nearer a (linked or implicit) corner's vertex than the run's minimum there would collide at the corner. */
function intoCorner(layout: RunsLayout, runId: string, a0: number, a1: number): boolean {
  const l = layout.runs.get(runId)!;
  return layout.corners.some((c) => {
    if (!c.checked || !c.runs.includes(runId)) return false;
    const dist = c.runs[1] === runId ? a0 : l.frame!.wallLength - a1;
    return dist < (c.owner === runId ? c.ownerOffsetMin : c.joinerReserve) - RUN_EPS;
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
  // Off 90° the joiner's reserve can lie beyond the leg end: the panel never comes nearer the vertex than the reserve.
  const d = Math.max(e.w, Math.ceil(corner.joinerReserve * 10000 - 1e-6) / 10000);
  const [a0, a1] = atStart ? [d, d + panelT] : [f.wallLength - d - panelT, f.wallLength - d];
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
export function editLimits(layout: RunsLayout, runId: string, moving?: CornerLeg, preferMoving = false): { fixed?: number; free?: number } {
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
    // `preferMoving` (a run drag): the moving module is the one that would stand at the end, not the member now nearest.
    const mine: CornerLeg | undefined = preferMoving && moving ? moving : own ? { width: own.member.width, depth: own.member.depth } : moving;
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

// ───────────────────────────── existing runs (05a1b store helpers) ─────────────────────────────

/** The options of the planner helpers the store calls on runs that already exist. */
export interface RunPlanOptions {
  lineId: string;
  look?: Partial<KitchenLook>;
  dims?: ReadonlyMap<string, ProductDims> | null;
  newId?: (kind: 'run' | 'item') => string;
}

function existingCtx(room: PlanRoom, scene: SceneDocument, catalog: TemplateCatalog, roles: KitchenRoles, req: Partial<KitchenPlanRequest>, opts: RunPlanOptions): Ctx {
  const line = roles.baseFill!.entry.lineCarcass;
  return {
    room, scene, catalog, roles,
    req: {
      lineId: opts.lineId, picks: [], fridge: { kind: 'NONE' }, ...req,
      wallUnits: req.wallUnits ?? true, ceilingClose: req.ceilingClose ?? false, autoFill: req.autoFill ?? true, endPanels: req.endPanels ?? false,
    },
    look: { ...DEFAULT_KITCHEN_LOOK, ...opts.look },
    dims: opts.dims ?? null,
    polygon: ensureCounterClockwise(room.floorPolygon),
    panelT: line.panelT,
    wub: line.wallUnitBottom,
    warnings: [],
    free: [],
    widthOk: new Map(),
  };
}

const sortedAlong = (frame: NonNullable<RunLayout['frame']>, t0: number, t1: number): [number, number] => {
  const [a, b] = alongInterval(frame, t0, t1);
  return a <= b ? [a, b] : [b, a];
};

/** The role a stored member plays for the planner's own rules (hinges, tall stacks); only fixed modules use it. */
function roleOfMember(m: RunLayout['members'][number]): KitchenRole {
  switch (m.moduleType) {
    case 'BASE_SINK': return 'sinkBase';
    case 'BASE_DRAWER': return 'drawerBase';
    case 'FILLER': return m.height > FLOOR_TALL_MIN_HEIGHT + EPS ? 'tallFiller' : 'baseFiller';
    case 'BASE_CORNER_L': return 'cornerL';
    case 'BASE_CORNER_BLIND': return 'cornerBlind';
    case 'WALL': return 'wallFill';
    case 'WALL_CORNER': return 'wallCorner';
    case 'TALL_APPLIANCE': return 'fridgeTall';
    case 'TALL': return 'tall';
    case 'END_PANEL': return 'endPanel';
    default: return 'baseFill';
  }
}

/** A stored run's members as fixed planner modules, in wall `u`. */
function existingMods(l: RunLayout): PMod[] {
  return l.members
    .map((m): PMod => {
      const [u0, u1] = sortedAlong(l.frame!, m.t0, m.t1);
      return { u0, u1, role: roleOfMember(m), height: m.height, options: {}, fixed: true, ...(isCornerModule(m) ? { corner: true } : {}), ...(isTallMember(m) ? { tall: true } : {}) };
    })
    .sort((a, b) => a.u0 - b.u0);
}

/** A planned module of a stored run as a member (its `runOffset` in the run's own `t`). */
function memberOfMod(ctx: Ctx, r: PRun, l: RunLayout, m: PMod, newId: (kind: 'run' | 'item') => string): PlannedMember | { refused: 'refuse.config'; role: KitchenRole } {
  const entry = roleEntryOf(ctx, m.role, r);
  if (!entry) return { refused: 'refuse.config', role: m.role };
  const made = newModuleConfig(entry, { width: m.u1 - m.u0, height: m.height }, ctx.look, m.options);
  if (!made.ok) return { refused: 'refuse.config', role: m.role };
  const f = l.frame!;
  const t0 = f.sigma === 1 ? m.u0 - f.fixedAlong : f.fixedAlong - m.u1;
  return {
    id: newId('item'), runId: l.run.id, productId: entry.productId, role: m.role,
    anchor: CONFIG_MODULE_ANCHOR[entry.entry.moduleType as ConfigModuleType], runOffset: Math.max(0, Math.round(t0 * 10000) / 10000) + 0, config: made.config,
  };
}

export interface RunFillPlan {
  members: PlannedMember[];
  /** Free stretches (run `t`) the fill left: nothing fits there. */
  free: { t0: number; t1: number }[];
}
export type RunPlanRefusal = KitchenPlanRefusal | { refused: 'detached' } | { refused: 'wallTooLow' };

/**
 * §5.2 `fillRun` (05a1b): the planner's own fill (§4.4 with P2/P5, scribe fillers, hinges) of a stored run's free
 * intervals; the members stay where they are (fixed modules). The intervals are the gaps between members and obstacles
 * from the run's fixed end (its corner limit, else `t = 0`) to its last member, or to its free-end corner limit when a
 * corner closes that end. An open far end never grows (a solo fridge gap lies beyond it). An empty run takes its whole
 * stretch. `spans` restricts the fill to the intervals that meet them (`setCorner`'s freed spans). No end-panel room is
 * reserved: `addEndPanels` adds panels where there is space.
 */
export function planRunFill(
  room: PlanRoom,
  scene: SceneDocument,
  catalog: TemplateCatalog,
  runId: string,
  options: RunPlanOptions & { spans?: readonly { t0: number; t1: number }[] },
): RunFillPlan | RunPlanRefusal {
  const roles = kitchenRoles(catalog, options.lineId);
  if (!kitchenAvailable(roles)) return { refused: 'unavailable' };
  const layout = layoutRuns(room, scene, options.dims, catalog);
  const l = layout.runs.get(runId);
  if (!l?.frame) return { refused: 'detached' };
  const frame = l.frame;
  const chain = kitchenChain(room, [l.run.wall]);
  if ('refused' in chain) return { refused: 'detached' };
  const ctx = existingCtx(room, scene, catalog, roles, {}, options);
  const [w0] = planWalls(ctx, chain);
  const L = frame.wallLength;
  // A WALL run fills at its members' height (they are top-aligned), else at the ceiling's wall-unit height.
  const wallH = l.run.kind === 'WALL' && l.members.length ? Math.max(...l.members.filter((m) => m.moduleType === 'WALL').map((m) => m.height), 0) : 0;
  const w: PlanWall = wallH > 0 ? { ...w0!, wallUnit: { ...(w0!.wallUnit ?? { bottom: 0, top: 0 }), height: wallH } } : w0!;
  const kind = l.run.kind;
  const limits = editLimits(layout, runId);
  const cornerAt = (side: 'start' | 'end') =>
    l.run.corners?.[side] !== undefined ||
    layout.corners.some((c) => c.checked && c.runs.includes(runId) && (c.runs[1] === runId ? 'start' : 'end') === side);
  const T0 = Math.max(0, limits.fixed ?? 0);
  const far = Math.min(L - l.run.inset, limits.free ?? Infinity);
  const maxT1 = Math.max(0, ...l.members.map((m) => m.t1));
  const T1 = !l.members.length || cornerAt(freeSideOf(l.run)) ? far : maxT1;
  if (!(T1 - T0 >= FILLER_RANGE[0] - EPS)) return { members: [], free: [] };
  const [a, b] = sortedAlong(frame, T0, T1);
  const endKind = (side: Side, u: number): EndKind => {
    if (cornerAt(side === 'lo' ? 'start' : 'end')) return 'corner';
    const atWallEnd = side === 'lo' ? u <= w.endMin[kind].lo + 0.002 : u >= L - w.endMin[kind].hi - 0.002;
    return atWallEnd && w.raw[side] === 'wall' ? 'wall' : 'open';
  };
  const index = runObstacleIndex(layout, scene, ctx.dims, room);
  const obs: Span[] = runObstaclesIn(l, index, { room }).map((o) => {
    const [u0, u1] = sortedAlong(frame, o.t0, o.t1);
    return { ...toSpan(o), u0, u1 };
  });
  if (kind === 'BASE') obs.push(...stepSpans(room, frame.wall, L));
  const r: PRun = {
    kind, w, s0: a, s1: b, ends: { lo: endKind('lo', a), hi: endKind('hi', b) }, corner: {}, mods: existingMods(l),
    obs: obs.sort((x, y) => x.u0 - y.u0), fixedEnd: l.run.fixedEnd ?? 'START', id: runId, wallEnded: false, len0: b - a, existing: true,
  };
  r.wallEnded = r.ends.lo === 'wall' || r.ends.hi === 'wall';
  const before = new Set(r.mods);
  fillRun(ctx, r);
  assignHinges(ctx, r, [r]);
  const toT = (u0: number, u1: number) => {
    const x = frame.sigma * (u0 - frame.fixedAlong), y = frame.sigma * (u1 - frame.fixedAlong);
    return x <= y ? { t0: round4(x), t1: round4(y) } : { t0: round4(y), t1: round4(x) };
  };
  const wanted = (u0: number, u1: number) => {
    if (!options.spans) return true;
    const t = toT(u0, u1);
    return options.spans.some((s) => Math.min(t.t1, s.t1) - Math.max(t.t0, s.t0) > EPS);
  };
  const newId = options.newId ?? defaultIds(scene);
  const members: PlannedMember[] = [];
  for (const m of r.mods) {
    if (before.has(m) || !wanted(m.u0, m.u1)) continue;
    const made = memberOfMod(ctx, r, l, m, newId);
    if ('refused' in made) return made;
    members.push(made);
  }
  return { members, free: ctx.free.filter((f) => wanted(f.u0, f.u1)).map((f) => toT(f.u0, f.u1)) };
}

export interface WallRunPlan {
  runs: KitchenRun[];
  members: PlannedMember[];
  warnings: KitchenPlanWarning[];
}

/**
 * §5.2 `addWallRun` (05a1b): the planner's WALL runs (§4.3 heights, OD5 corners, P7, fill and hinges) over a stored
 * BASE run and the BASE runs linked to it by corners that have no wall units yet (the same chain). The wall units stay
 * over the base runs' extents (never over a solo fridge gap beyond them), and keep a plain-corner reserve from a WALL
 * run already on a neighbouring wall. `hasRun` when wall units already stand over the base run.
 */
export function planWallRunsFor(
  room: PlanRoom,
  scene: SceneDocument,
  catalog: TemplateCatalog,
  baseRunId: string,
  request: Pick<KitchenPlanRequest, 'wallHeight' | 'ceilingClose' | 'autoFill'>,
  options: RunPlanOptions & Pick<KitchenPlanOptions, 'maxRuns' | 'maxMembers'>,
): WallRunPlan | RunPlanRefusal {
  const roles = kitchenRoles(catalog, options.lineId);
  if (!kitchenAvailable(roles)) return { refused: 'unavailable' };
  const layout = layoutRuns(room, scene, options.dims, catalog);
  const base = layout.runs.get(baseRunId);
  if (!base?.frame || base.run.kind !== 'BASE') return { refused: 'detached' };
  if (!base.members.length) return { refused: 'nothing' };
  const extentOf = (l: RunLayout): [number, number] => {
    const spans = l.members.map((m) => sortedAlong(l.frame!, m.t0, m.t1));
    return [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
  };
  const covered = (l: RunLayout) => {
    const [a, b] = extentOf(l);
    return [...layout.runs.values()].some((x) => x.run.kind === 'WALL' && x.frame && x.members.length && runWallKey(x) === runWallKey(l) && overlaps(...extentOf(x), a, b));
  };
  if (covered(base)) return { refused: 'hasRun' };
  // The chain: the corner-linked BASE runs without wall units.
  const set = new Map<string, RunLayout>([[baseRunId, base]]);
  for (const queue = [base]; queue.length; ) {
    const l = queue.pop()!;
    for (const id of Object.values(l.run.corners ?? {})) {
      const p = id === undefined ? undefined : layout.runs.get(id);
      if (!p?.frame || p.run.kind !== 'BASE' || !p.members.length || set.has(p.run.id) || covered(p)) continue;
      set.set(p.run.id, p);
      queue.push(p);
    }
  }
  let bases = [...set.values()];
  let chain = kitchenChain(room, bases.map((l) => l.run.wall));
  if ('refused' in chain) {
    bases = [base];
    chain = kitchenChain(room, [base.run.wall]);
    if ('refused' in chain) return chain;
  }
  for (const l of layout.runs.values()) {
    if (!l.frame || !l.members.length) continue;
    const cw = chain.walls.find((x) => x.key === runWallKey(l));
    if (cw) cw.occupied[l.run.kind].push(alongInterval(l.frame, l.extent[0], l.extent[1]));
  }
  const ctx = existingCtx(room, scene, catalog, roles, { ...request, wallUnits: true, endPanels: true }, options);
  const walls = planWalls(ctx, chain);
  const byId = new Map<string, PRun>();
  const baseRuns: PRun[] = bases.map((l) => {
    const w = walls[chain.walls.findIndex((x) => x.key === runWallKey(l))]!;
    const [s0, s1] = extentOf(l);
    const r: PRun = {
      kind: 'BASE', w, s0, s1, ends: { lo: s0 <= w.endMin.BASE.lo + 0.002 ? w.raw.lo : 'open', hi: s1 >= w.L - w.endMin.BASE.hi - 0.002 ? w.raw.hi : 'open' },
      corner: {}, mods: existingMods(l), obs: [], fixedEnd: l.run.fixedEnd ?? 'START', id: l.run.id, wallEnded: false, len0: s1 - s0, existing: true,
    };
    r.wallEnded = r.ends.lo === 'wall' || r.ends.hi === 'wall';
    byId.set(l.run.id, r);
    return r;
  });
  for (const c of layout.corners) {
    const P = byId.get(c.runs[0]), Q = byId.get(c.runs[1]);
    if (!c.linked || !P || !Q || (c.status !== 'ok' && c.status !== 'angle')) continue;
    const pOwner = c.owner === P.id;
    P.corner.hi = { vertex: c.vertex, role: pOwner ? 'owner' : 'joiner', type: c.type, min: pOwner ? c.ownerOffsetMin : c.joinerReserve, partner: Q, zone: !pOwner && c.type !== 'NONE' };
    Q.corner.lo = { vertex: c.vertex, role: pOwner ? 'joiner' : 'owner', type: c.type, min: pOwner ? c.joinerReserve : c.ownerOffsetMin, partner: P, zone: pOwner && c.type !== 'NONE' };
    P.ends.hi = 'corner';
    P.s1 = P.w.L;
    Q.ends.lo = 'corner';
    Q.s0 = 0;
  }
  // The wall units stay over the base runs: the rest of each chain wall is taken (a solo fridge gap, a free stretch).
  walls.forEach((w) => {
    const spans = baseRuns.filter((r) => r.w === w).map((r) => [r.s0, r.s1] as [number, number]);
    for (const [u0, u1] of subtract([[0, w.L]], spans)) if (u1 - u0 > FILLER_RANGE[0]) w.cw.occupied.WALL.push([u0, u1]);
  });
  // A WALL run already on the neighbouring room wall at a chain end: keep its plain-corner reserve.
  const n = room.floorPolygon.length;
  const ringWalls = wallsOf(ctx.polygon);
  const wallRunAt = (wallIndex: number, side: 'start' | 'end') =>
    [...layout.runs.values()].some((x) => {
      if (x.run.kind !== 'WALL' || !x.frame || !x.members.length || x.frame.roomWallIndex !== wallIndex) return false;
      const [a, b] = extentOf(x);
      return side === 'start' ? a < 0.6 : b > ringWalls[wallIndex]!.length - 0.6;
    });
  for (const [k, side] of [[0, 'lo'], [walls.length - 1, 'hi']] as const) {
    const w = walls[k]!;
    if (w.cw.roomWallIndex === null) continue;
    const vertex = side === 'lo' ? w.cw.roomWallIndex : (w.cw.roomWallIndex + 1) % n;
    if (chain.corners.some((c) => c.vertex === vertex) || cornerVertex(room.floorPolygon, vertex).status === 'reflex') continue;
    const neighbour = side === 'lo' ? (w.cw.roomWallIndex - 1 + n) % n : (w.cw.roomWallIndex + 1) % n;
    if (!wallRunAt(neighbour, side === 'lo' ? 'end' : 'start')) continue;
    const reserve = cornerPlan(ctx, vertex, 'WALL', { type: 'NONE', owner: side === 'lo' ? 'P' : 'Q' }).joinerReserve + 0.005;
    w.cw.occupied.WALL.push(side === 'lo' ? [-1, reserve] : [w.L - reserve, w.L + 1]);
  }
  const wallRuns = planWallRuns(ctx, chain, walls, baseRuns, baseRuns).filter((r) => r.mods.length);
  if (!wallRuns.length) return ctx.warnings.some((x) => x.code === 'wallTooLow') ? { refused: 'wallTooLow' } : { refused: 'nothing' };
  const newId = options.newId ?? defaultIds(scene);
  for (const r of wallRuns) r.id = newId('run');
  const kept = new Set(wallRuns);
  for (const r of wallRuns) {
    for (const side of ['lo', 'hi'] as const) if (r.corner[side] && !kept.has(r.corner[side]!.partner)) delete r.corner[side];
    r.fixedEnd = fixedEndOf(r);
  }
  const out = assemble(ctx, wallRuns, newId);
  if ('refused' in out) return out;
  if ((scene.kitchenRuns?.length ?? 0) + out.kitchenRuns.length > (options.maxRuns ?? 8)) return { refused: 'limit.runs' };
  if (scene.items.filter((i) => i.runId !== undefined && i.slot === undefined).length + out.members.length > (options.maxMembers ?? 60)) return { refused: 'limit.modules' };
  return { runs: out.kitchenRuns, members: out.members, warnings: ctx.warnings };
}

/**
 * 05a2: a chain end at a room vertex where the neighbouring wall (outside the chain) already holds a run of the same
 * kind reaching that vertex. The engine pairs the two runs implicitly there, so the new run stops a plain-corner joiner
 * reserve short (as `planWallRunsFor` does for wall units): two straight kitchens meeting at a vertex never collide.
 */
function reserveNeighbourCorners(ctx: Ctx, chain: KitchenChain, walls: PlanWall[]): void {
  if (!ctx.scene.kitchenRuns?.length || !walls.length) return;
  const n = ctx.room.floorPolygon.length;
  const layout = layoutRuns(ctx.room, ctx.scene, ctx.dims, ctx.catalog);
  const ring = wallsOf(ctx.polygon);
  const reaches = (wallIndex: number, side: 'start' | 'end', kind: 'BASE' | 'WALL') =>
    [...layout.runs.values()].some((x) => {
      if (x.run.kind !== kind || !x.frame || !x.members.length || x.frame.roomWallIndex !== wallIndex) return false;
      const spans = x.members.map((m) => alongInterval(x.frame!, m.t0, m.t1));
      const a = Math.min(...spans.map((sp) => sp[0])), b = Math.max(...spans.map((sp) => sp[1]));
      const reach = kind === 'BASE' ? 0.6 + WORKTOP_FRONT_OVERHANG : 0.35;
      return side === 'start' ? a < reach + EPS : b > ring[wallIndex]!.length - reach - EPS;
    });
  for (const [k, side] of [[0, 'lo'], [walls.length - 1, 'hi']] as const) {
    const w = walls[k]!;
    if (w.cw.roomWallIndex === null) continue;
    const vertex = side === 'lo' ? w.cw.roomWallIndex : (w.cw.roomWallIndex + 1) % n;
    if (chain.corners.some((c) => c.vertex === vertex) || cornerVertex(ctx.room.floorPolygon, vertex).status === 'reflex') continue;
    const neighbour = side === 'lo' ? (w.cw.roomWallIndex - 1 + n) % n : (w.cw.roomWallIndex + 1) % n;
    if (chain.walls.some((x) => x.roomWallIndex === neighbour)) continue;
    const at = side === 'lo' ? 'end' : 'start';
    // This wall is the joiner: the neighbour's run owns the corner.
    const owner = side === 'lo' ? 'P' : 'Q';
    if (reaches(neighbour, at, 'BASE')) {
      const reserve = cornerPlan(ctx, vertex, 'BASE', { type: 'NONE', owner }).joinerReserve + WORKTOP_FRONT_OVERHANG + 0.005;
      w.base.push(side === 'lo' ? { u0: -1, u1: reserve, kind: 'run', id: 'corner', blocks: true } : { u0: w.L - reserve, u1: w.L + 1, kind: 'run', id: 'corner', blocks: true });
      w.base.sort((a, b) => a.u0 - b.u0);
    }
    if (reaches(neighbour, at, 'WALL')) {
      const reserve = cornerPlan(ctx, vertex, 'WALL', { type: 'NONE', owner }).joinerReserve + 0.005;
      w.cw.occupied.WALL.push(side === 'lo' ? [-1, reserve] : [w.L - reserve, w.L + 1]);
    }
  }
}
