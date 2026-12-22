/**
 * CV3-09 §4.7 and §4.11 — fitting a storage module under the ceiling (`fitToCeiling`) and the auto-fill plan (`planStorage`,
 * below). Pure; the plan reuses the kitchen planner's chain, span and corner helpers from `runs/plan.ts` (R7), never a copy.
 */
import {
  CONFIG_MODULE_ANCHOR,
  isStorageModuleType,
  type AnchorType,
  type ConfigModuleType,
  type ConfigRevisionPayloadAny,
  type ConfigStorageInteriorDeclaration,
  type KitchenRun,
  type KitchenRunWallRef,
  type PlacedItemConfig,
  type RoomDocument,
  type SceneDocument,
  type StorageInterior,
} from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig } from '../config';
import { localCeilingOver } from '../ceilingFit';
import { footprintCorners, footprintInsidePolygon } from '../geometry';
import { ensureCounterClockwise } from '../polygon';
import { floorElevationAt, raisedAreaCorners } from '../raisedAreas';
import { fitInterior, storageClearOf } from './interior';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { FILLER_RANGE, RUN_EPS } from '../runs/constants';
import { planCorner, cornerVertex, wallEndClearance, endMember, type CornerLeg } from '../runs/corners';
import { layoutRuns } from '../runs/layout';
import type { RunLayout } from '../runs/types';
import { runObstacleHit } from '../runs/drag';
import { isDoorLike } from '../runs/openings';
import { bandExtent, runObstacleIndex, runObstaclesIn, type RunObstacle } from '../runs/obstacles';
import {
  defaultIds, kitchenChain, subtract, wallEndKind,
  type KitchenChain, type KitchenChainRefusal, type KitchenChainWall,
} from '../runs/plan';

/** §4.7: the module top stands this far under the lowest ceiling over its footprint (the validation tolerates 1 µm). */
export const CEILING_FIT_GAP = 0.004;

export type CeilingFitRefusal = 'not-storage' | 'revision' | 'height-range' | 'top-box';

/** What `fitToCeiling` reads of a template. */
export type FitEntry = Pick<TemplateCatalogEntry, 'moduleType' | 'revisions' | 'lineCarcass' | 'lineOptions'>;

const round4 = (m: number) => Math.round(m * 10000) / 10000 + 0;
const EPS = 1e-6;

/**
 * §4.7: `config` with its height set to `headroom - CEILING_FIT_GAP`, on the template's step (the next lower step), and, when
 * the door (or sliding panel) of that height would exceed its maximum, the smallest declared `topBox` that brings it within
 * (the config's own top box is kept when it already works); the interior is fitted to the new clear height (`fitInterior`).
 * Every candidate must pass `resolveConfig`, so the result is always a buildable config. Refusal when the template has no such
 * revision (`revision`), the module is not a storage module (`not-storage`), the height leaves the template's range
 * (`height-range`: too low a ceiling, or a template that cannot reach it) or no declared top box makes the config buildable (`top-box`).
 * `headroom` is the lowest clear height over the module footprint (`localCeilingOver` less the floor under it).
 */
export function fitToCeiling(
  entry: FitEntry,
  config: PlacedItemConfig,
  headroom: number,
): { config: PlacedItemConfig } | { refusal: CeilingFitRefusal } {
  if (!isStorageModuleType(entry.moduleType)) return { refusal: 'not-storage' };
  const payload = entry.revisions.get(config.templateRev);
  if (!payload) return { refusal: 'revision' };
  const range = payload.params.height;
  const target = headroom - CEILING_FIT_GAP;
  if (!Number.isFinite(target)) return { refusal: 'height-range' };
  const step = range.step !== undefined && range.step > 0 ? range.step : 0.001;
  const height = round4(range.min + Math.floor((target - range.min) / step + 1e-9) * step);
  if (height < range.min - EPS || height > range.max + EPS) return { refusal: 'height-range' };

  const declared: ConfigStorageInteriorDeclaration | undefined = 'interior' in payload ? payload.interior : undefined;
  const topBoxDecl = Object.hasOwn(payload.options, 'topBox') ? payload.options.topBox : undefined;
  const topBoxValues = (topBoxDecl && 'values' in topBoxDecl ? topBoxDecl.values : [0]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
  const current = typeof config.options.topBox === 'number' ? config.options.topBox : typeof topBoxDecl?.default === 'number' ? topBoxDecl.default : 0;
  const candidates = [current, ...topBoxValues.filter((v) => v !== current)];
  const finishes = allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: true });
  const carries = declared !== undefined && entry.moduleType !== 'STORAGE_FILLER' && entry.moduleType !== 'STORAGE_END_PANEL';
  const from = storageClearOf(config, entry.lineCarcass, current);
  const productId = 'fit';

  for (const topBox of candidates) {
    const options = topBoxDecl ? { ...config.options, topBox } : config.options;
    const next: PlacedItemConfig = { ...config, height, options };
    if (carries) {
      const to = storageClearOf(next, entry.lineCarcass, topBox);
      next.interior = fitInterior(config.interior ?? declared.default, { clearW: from.clearW, clearH: from.clearH }, { clearW: to.clearW, clearH: to.clearH }, declared);
    }
    const resolved = resolveConfig(
      { productId, rev: config.templateRev, payload, finishes, carcass: { moduleType: entry.moduleType, line: entry.lineCarcass } },
      next,
      productId,
    );
    if (resolved.ok) return { config: resolved.config };
  }
  return { refusal: 'top-box' };
}

/**
 * The clear height over a floor module's footprint (`localCeilingOver`, review R11: the footprint minimum, slopes and steps
 * included) above the floor under it: `room` ceilings and the module's pose give `headroom` for `fitToCeiling`.
 */
export function storageHeadroom(
  room: Parameters<typeof localCeilingOver>[0],
  pose: { position: { x: number; y: number; z: number }; rotationY: number },
  size: { width: number; depth: number },
): number {
  return localCeilingOver(room, { position: pose.position, rotationY: pose.rotationY, anchor: 'FLOOR' }, size) - pose.position.y;
}

// ───────────────────────────── planStorage (§4.11) ─────────────────────────────

export type StoragePreset = 'HINGED' | 'SLIDING' | 'TV';
/** Product ids of the templates of one preset (the tool maps the preset's seed keys to them). */
export interface StorageTemplates {
  main: string;
  filler?: string;
  /** The L corner (`STORAGE_CORNER`); without it a corner is a plain butt joint. */
  corner?: string;
}
export interface StorageLook { frontFinish: string; handle: string; carcass: string }
export const DEFAULT_STORAGE_LOOK: Readonly<StorageLook> = { frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white' };

export interface StoragePlanRequest {
  preset: StoragePreset;
  templates: StorageTemplates;
  /** One to three adjacent room walls, or one interior-wall face (the kitchen chain rules). */
  picks: KitchenRunWallRef[];
  /** The target height in metres; `'ceiling'` fits each module to the lowest ceiling over its footprint; absent: the template minimum. */
  height?: number | 'ceiling';
  look?: Partial<StorageLook>;
  /**
   * CV3-09w: cover only `span.width` of a single picked wall, at `span.align` (the free stretch it fits, doors and windows respected),
   * with no filler (the width is built exactly). Absent: the whole free wall, as before. Ignored for two or three walls (L and U fill
   * their walls: the corner modules need both legs). A width the template cannot build, or the wall cannot hold, is refused with the
   * nearest buildable one (`{ refused: 'span', nearest }`).
   */
  span?: StorageSpan;
}
/** Where a run of a chosen width stands on its wall, seen from inside the room facing that wall. */
export type StorageAlign = 'left' | 'center' | 'right';
/** A chosen width (metres, whole centimetres) and its alignment: the run covers this much of the free wall, not all of it. */
export interface StorageSpan {
  width: number;
  align: StorageAlign;
  /** Bölüm count: build this many modules of equal width (see `storageFeasibleCounts`); absent = the fewest the template maximum allows (the default). */
  count?: number;
}
export type StorageRole = 'main' | 'filler' | 'corner';
export interface StoragePlannedMember {
  id: string;
  runId: string;
  productId: string;
  role: StorageRole;
  anchor: AnchorType;
  runOffset: number;
  config: PlacedItemConfig;
}
export type StoragePlanWarning =
  | { code: 'ceilingLow'; wallKey: string }
  | { code: 'cornerPlain'; vertex: number }
  | { code: 'nothingFits'; wallKey: string };
export interface StoragePlan {
  runs: KitchenRun[];
  members: StoragePlannedMember[];
  warnings: StoragePlanWarning[];
  /** CV3-09w: for one picked wall, the longest free stretch of it (metres): the widest run it can hold, whatever width was asked. */
  free?: number;
}
export type StoragePlanRefusal =
  | { refused: KitchenChainRefusal | 'unavailable' | 'refuse.config' | 'nothing' | 'limit.runs' | 'limit.modules' }
  | { refused: 'span'; /** The nearest width (metres) that can be built on this wall, or null when none can. */ nearest: number | null };
export interface StoragePlanOptions {
  dims?: ReadonlyMap<string, ProductDims> | null;
  newId?: (kind: 'run' | 'item') => string;
  maxRuns?: number;
  maxMembers?: number;
}

type Tpl = { productId: string; entry: TemplateCatalogEntry; payload: ConfigRevisionPayloadAny };
type Range = { min: number; max: number; step?: number };

const tplOf = (catalog: TemplateCatalog, productId: string | undefined): Tpl | undefined => {
  const entry = productId === undefined ? undefined : catalog.get(productId);
  const payload = entry?.revisions.get(entry.currentRev);
  return entry && payload && isStorageModuleType(entry.moduleType) ? { productId: productId!, entry, payload } : undefined;
};
const PANEL_W = 0.9;
const floorGrid = (r: Range, x: number) => round4(r.min + Math.floor((x - r.min) / (r.step && r.step > 0 ? r.step : 0.001) + 1e-9) * (r.step && r.step > 0 ? r.step : 0.001));
const up = (m: number) => Math.ceil(m * 1000 - 1e-6) / 1000;
const floor4 = (m: number) => Math.floor(m * 10000 + 1e-6) / 10000 + 0;
const ceil4 = (m: number) => Math.ceil(m * 10000 - 1e-6) / 10000 + 0;

/** `n` bays from a default interior: its first bay repeated (fixed widths dropped), or the default itself when it already has `n`. */
function interiorWithBays(base: StorageInterior, n: number): StorageInterior {
  if (base.bays.length === n) return base;
  const { w: _w, ...first } = base.bays[0]!;
  return { bays: Array.from({ length: n }, () => ({ ...first, zones: first.zones.map((z) => ({ ...z })) })) };
}

/** Modules of one free part: equal widths on the template step (the smallest module count that leaves nothing, or a filler-sized remainder), then the filler. */
function splitPart(len: number, range: Range, wmax: number, filler: Range | null, count?: number): { widths: number[]; filler: number; gap: number } | null {
  const hi = Math.min(range.max, wmax);
  const step = range.step && range.step > 0 ? range.step : 0.001;
  const fit = (rem: number) => {
    if (!filler || rem < FILLER_RANGE[0] - 1e-9 || rem > FILLER_RANGE[1] + 1e-9) return 0;
    const w = Math.min(floorGrid(filler, rem), filler.max);
    return w >= filler.min - 1e-9 ? w : 0;
  };
  let best: { widths: number[]; filler: number; gap: number } | null = null;
  // CV3-09 bölüm count: a chosen count tries only that many modules (never fewer than the maximum width needs, never more than the minimum allows).
  const nLo = Math.max(1, Math.ceil(len / hi - 1e-9)), nHi = Math.floor(len / range.min + 1e-9);
  for (let n = count === undefined ? nLo : Math.max(nLo, count); n <= (count === undefined ? nHi : Math.min(nHi, count)); n++) {
    const w = Math.min(floorGrid(range, len / n), floorGrid(range, hi));
    if (w < range.min - 1e-9) continue;
    const widths = Array.from({ length: n }, () => w);
    // Not rounded: a remainder rounded up would let the widened modules reach past the part.
    let rem = len - n * w;
    // The remainder is spread over the modules in whole steps, as far as the template maximum allows.
    for (let moved = true; moved && rem >= step - 1e-9; ) {
      moved = false;
      for (let k = 0; k < n && rem >= step - 1e-9; k++)
        if (widths[k]! + step <= hi + 1e-9) {
          widths[k] = round4(widths[k]! + step);
          rem -= step;
          moved = true;
        }
    }
    const f = fit(rem);
    const cand = { widths, filler: f, gap: Math.max(0, rem - f) };
    if (cand.gap < FILLER_RANGE[0] - 1e-9) return cand;
    if (!best || cand.gap < best.gap) best = cand;
  }
  if (best) return best;
  const f = fit(len);
  return f > 0 ? { widths: [], filler: f, gap: Math.max(0, len - f) } : null;
}

/** The longest module run of one template: a TV unit is one low module (at most 2.4 m), a sliding wardrobe up to 3.6 m a module. */
const widthCap = (preset: StoragePreset, range: Range) => (preset === 'TV' ? Math.min(range.max, 2.4) : Infinity);

/** Whether `width` metres (no filler) can be built exactly from `range`: the engine's own split leaves less than a step over. */
function widthBuildable(preset: StoragePreset, range: Range, width: number): boolean {
  if (preset === 'TV') return width >= range.min - 1e-9 && width <= widthCap(preset, range) + 1e-9;
  const step = range.step && range.step > 0 ? range.step : 0.001;
  const split = splitPart(width, range, preset === 'SLIDING' ? 3.6 : Infinity, null);
  return !!split && split.widths.length > 0 && split.gap < step - 1e-9;
}

/**
 * CV3-09 bölüm count: the numbers of bölüm (equal widths on the template step) a run of exactly `width` metres can be built from, ascending,
 * each with the width of its widest bölüm. Empty for a TV unit (one module) and for a width that cannot be built. The first entry is not
 * necessarily the default: the default is what `planStorage` builds without `span.count` (the fewest modules the maximum width allows).
 */
export function storageFeasibleCounts(catalog: TemplateCatalog, preset: StoragePreset, mainProductId: string, width: number): { count: number; width: number }[] {
  const main = tplOf(catalog, mainProductId);
  if (!main || preset === 'TV') return [];
  const range = main.payload.params.width;
  const step = range.step && range.step > 0 ? range.step : 0.001;
  const out: { count: number; width: number }[] = [];
  for (let n = 1; n <= Math.floor(width / range.min + 1e-9); n++) {
    const split = splitPart(width, range, preset === 'SLIDING' ? 3.6 : Infinity, null, n);
    if (split && split.widths.length === n && split.gap < step - 1e-9) out.push({ count: n, width: Math.max(...split.widths) });
  }
  return out;
}

/**
 * CV3-09w: the widths (metres, on the template step) a run of the template can be built at on a wall stretch of up to `maxLen`
 * metres, ascending: the choices of the creation flow's width stepper. A preset's two templates (a sliding wardrobe's wide one) are
 * passed as separate entries; the caller merges the lists.
 */
export function storageFeasibleWidths(catalog: TemplateCatalog, preset: StoragePreset, mainProductId: string, maxLen: number): number[] {
  const main = tplOf(catalog, mainProductId);
  if (!main) return [];
  const range = main.payload.params.width;
  const step = range.step && range.step > 0 ? range.step : 0.01;
  const out: number[] = [];
  const hi = Math.min(maxLen, preset === 'TV' ? widthCap(preset, range) : 12);
  for (let w = range.min; w <= hi + 1e-9; w = round4(w + step)) if (widthBuildable(preset, range, round4(w))) out.push(round4(w));
  return out;
}

interface Placed { role: StorageRole; tpl: Tpl; u0: number; u1: number; config: PlacedItemConfig }

/**
 * §4.11 `planStorage`: the runs and members of storage on the picked walls, or why not. The kitchen planner's chain, obstacle,
 * span and corner helpers are reused (R7): `kitchenChain`, `runObstaclesIn` with `runObstacleHit`, `subtract`, `stepSpans`,
 * `planCorner`. Every storage run is a floor run on its wall (`kind: 'BASE'`, plinth, no worktop).
 * - HINGED (hinged wardrobe, bookcase, vestiyer: the template decides): `n = ceil(span / maxW)` modules of equal width on the template
 *   step, two bays above 0.60 m; a remainder of 0.03-0.15 m is a `STORAGE_FILLER` at the wall end.
 * - SLIDING: one module up to 3.6 m with `panels = clamp(round(W / 0.9), 2, 4)`; a longer span gets equal modules.
 * - TV: one low module centred on the longest free span, at most 2.4 m.
 * - L and U: a `STORAGE_CORNER` at each linked vertex within the angle tolerance when both legs are free, else a plain corner.
 * Heights: the target (or the template minimum), never above the lowest ceiling over the module (`fitToCeiling`, the top box included).
 */
export function planStorage(
  room: RoomDocument,
  scene: SceneDocument,
  catalog: TemplateCatalog,
  request: StoragePlanRequest,
  options: StoragePlanOptions = {},
): StoragePlan | StoragePlanRefusal {
  const main = tplOf(catalog, request.templates.main);
  const fillerTpl = tplOf(catalog, request.templates.filler);
  const cornerTpl = tplOf(catalog, request.templates.corner);
  if (!main || !main.entry.lineCarcassKnown || main.entry.moduleType === 'STORAGE_CORNER') return { refused: 'unavailable' };
  if (request.preset === 'SLIDING' ? main.entry.moduleType !== 'STORAGE_SLIDING' : main.entry.moduleType !== 'STORAGE') return { refused: 'unavailable' };
  const chain = kitchenChain(room, request.picks, scene, catalog);
  if ('refused' in chain) return chain;
  const look: StorageLook = { ...DEFAULT_STORAGE_LOOK, ...request.look };
  const dims = options.dims ?? null;
  const line = main.entry.lineCarcass;
  const mainRange = main.payload.params.width;
  const fillerRange: Range | null = fillerTpl ? fillerTpl.payload.params.width : null;
  const depth = main.payload.params.depth.min;
  const heightRange = main.payload.params.height;
  const target = request.height === undefined ? heightRange.min : request.height;
  const hGuess = target === 'ceiling' ? heightRange.max : Math.min(Math.max(target, heightRange.min), heightRange.max);
  const warnings: StoragePlanWarning[] = [];

  // Obstacles of a provisional run per chain wall (so `t` is `u`), judged at the module height (R7: the kitchen planner's predicates).
  const ids = chain.walls.map((_, i) => `__plan_s${i}`);
  const provisional: SceneDocument = {
    ...scene,
    kitchenRuns: [...(scene.kitchenRuns ?? []), ...chain.walls.map((cw, i): KitchenRun => ({ id: ids[i]!, kind: 'BASE', wall: cw.ref, fixedEnd: 'START', inset: 0 }))],
  };
  const layout = layoutRuns(room, provisional, dims, catalog);
  const index = runObstacleIndex(layout, provisional, dims, room);
  const existing = scene.kitchenRuns?.length ? layoutRuns(room, scene, dims, catalog) : null;
  const ccw = ensureCounterClockwise(room.floorPolygon);
  const bandDepth = Math.max(depth, cornerTpl ? cornerTpl.payload.params.depth.min : 0);
  const cornerDepth = cornerTpl ? cornerTpl.payload.params.depth.min : 0;
  /** The spans a module of `d` deep cannot stand in (obstacles judged at the module height, a raised floor's band, runs already there). */
  const blockingOf = (cw: KitchenChainWall, l: RunLayout | undefined, d: number): { obstacles: RunObstacle[]; blocking: [number, number][] } => {
    const obstacles = l?.frame ? runObstaclesIn(l, index, { planning: true, baseTop: hGuess, tallTop: hGuess, depth: d, room }) : [];
    return {
      obstacles,
      blocking: [
        ...obstacles.filter((o) => o.blocks && runObstacleHit([o], { moduleType: 'STORAGE', height: hGuess }, o.t0, o.t1)).map((o): [number, number] => [o.t0, o.t1]),
        // A raised floor: no module touches its band (conservative: the whole extent of the area along the wall, at the deepest module).
        ...(room.raisedAreas ?? []).flatMap((area): [number, number][] => {
          const e = bandExtent(raisedAreaCorners(area), cw.wall, bandDepth);
          return e ? [[e[0] - 0.001, e[1] + 0.001]] : [];
        }),
        ...cw.occupied.BASE,
      ],
    };
  };
  const walls = chain.walls.map((cw, i) => {
    const l = layout.runs.get(ids[i]!);
    const doors = (l?.openings ?? []).filter(isDoorLike).map((o): [number, number] => [o.t0, o.t1]);
    const main = blockingOf(cw, l, depth);
    // A corner module is deeper than the others: its legs are checked against the obstacles at its own depth.
    const deep = cornerTpl ? blockingOf(cw, l, cornerDepth) : main;
    return { cw, i, L: cw.length, obstacles: main.obstacles, deepObstacles: deep.obstacles, doors, blocking: main.blocking, deepBlocking: deep.blocking, raw: { lo: wallEndKind(room, cw, 'lo'), hi: wallEndKind(room, cw, 'hi') } };
  });
  const free = (wallIndex: number, a: number, b: number) => !walls[wallIndex]!.deepBlocking.some(([x, y]) => Math.min(b, y) - Math.max(a, x) > 1e-6);

  const cornerSize = cornerTpl ? { width: cornerTpl.payload.params.width.min, depth: cornerTpl.payload.params.depth.min } : null;
  const WIDE = 1.2;
  const cornerLeg = (width: number, d: number): CornerLeg => ({ width, depth: d });
  /** Offsets of a chain corner for a choice, rounded up to the millimetre (as the stored 0.1 mm offsets never undercut a minimum). */
  const offsetsOf = (vertex: number, type: 'L' | 'NONE', owner: 'P' | 'Q') => {
    const pc = planCorner(room, vertex, 'BASE', { type, owner }, {
      owner: type === 'L' && cornerSize ? cornerLeg(cornerSize.width, cornerSize.depth) : cornerLeg(WIDE, depth),
      joiner: cornerLeg(WIDE, depth),
    });
    return { ownerMin: up(pc.ownerOffsetMin), reserve: up(pc.joinerReserve) };
  };

  type Choice = { type: 'L' | 'NONE'; owner: 'P' | 'Q'; ownerMin: number; reserve: number };
  const choiceOf = (c: KitchenChain['corners'][number], type: 'L' | 'NONE'): Choice => {
    const P = walls[c.p]!, Q = walls[c.q]!;
    const owner: 'P' | 'Q' = type === 'L' ? 'Q' : P.L > Q.L + 1e-9 ? 'P' : 'Q';
    return { type, owner, ...offsetsOf(c.vertex, type, owner) };
  };

  // CV3-09w: a chosen width on a single wall (corners need both legs, so two or more walls keep filling).
  const span = request.span && walls.length === 1 && Number.isFinite(request.span.width) && request.span.width > 0 ? request.span : null;
  /** The longest free stretch the last attempt found (the width the wall can take at most). */
  let reach = 0;
  /** `lo` / `hi` in wall coordinates for the span's side as seen from inside the room (the wall's `u` may run either way). */
  const spanSide = (w: (typeof walls)[number]): 'lo' | 'center' | 'hi' => {
    if (!span || span.align === 'center') return 'center';
    const { dir, inwardNormal: n } = w.cw.wall;
    // Facing the wall (looking along -n, y up) the right-hand side is (n.z, -n.x): `u` grows to the right when dir has a positive part on it.
    const rightIsHigh = dir[0] * n[1] - dir[1] * n[0] > 0;
    return (span.align === 'left') === rightIsHigh ? 'lo' : 'hi';
  };

  /** One attempt for the given corner types; `fail` names an L corner that could not be kept. */
  const attempt = (types: ReadonlyMap<number, 'L' | 'NONE'>): { ok: true; placed: Placed[][]; links: Map<number, Choice> } | { ok: false; fail: number } => {
    const choices = new Map<number, Choice>();
    for (const c of chain.corners) choices.set(c.vertex, choiceOf(c, types.get(c.vertex) ?? 'NONE'));
    const placed: Placed[][] = walls.map(() => []);
    for (const w of walls) {
      const lo = chain.corners.find((c) => c.q === w.i);
      const hi = chain.corners.find((c) => c.p === w.i);
      const loCh = lo && choices.get(lo.vertex)!;
      const hiCh = hi && choices.get(hi.vertex)!;
      // Distance each end keeps from its vertex: the corner offsets, an acute vertex's clearance, a neighbour run's reserve.
      const endMin = (side: 'lo' | 'hi'): number => {
        if (w.raw[side] !== 'wall' || w.cw.roomWallIndex === null) return 0;
        return Math.ceil(wallEndClearance(room.floorPolygon, w.cw.roomWallIndex, side === 'lo' ? 'start' : 'end', depth) * 1000 - 1e-6) / 1000;
      };
      const neighbour = (side: 'lo' | 'hi'): number => {
        const k = w.cw.roomWallIndex;
        if (!existing || k === null || (side === 'lo' ? lo : hi)) return 0;
        const n = room.floorPolygon.length;
        const vertex = side === 'lo' ? k : (k + 1) % n;
        if (cornerVertex(room.floorPolygon, vertex).status === 'reflex') return 0;
        let reserve = 0;
        for (const l of existing.runs.values()) {
          if (l.run.kind !== 'BASE' || !l.frame || l.frame.roomWallIndex !== (side === 'lo' ? (k - 1 + n) % n : (k + 1) % n)) continue;
          const em = endMember(l, side === 'lo' ? 'end' : 'start');
          if (!em || em.distance > 1.5) continue;
          for (const owner of ['P', 'Q'] as const) {
            const pc = planCorner(room, vertex, 'BASE', { type: 'NONE', owner }, { owner: cornerLeg(em.member.width, em.member.depth), joiner: cornerLeg(WIDE, depth) });
            reserve = Math.max(reserve, up(pc.joinerReserve) + 0.005);
          }
        }
        return reserve;
      };
      const offset = (side: 'lo' | 'hi'): number => {
        const c = side === 'lo' ? lo : hi;
        const ch = side === 'lo' ? loCh : hiCh;
        return c && ch ? (ch.owner === (side === 'lo' ? 'Q' : 'P') ? ch.ownerMin : ch.reserve) : Math.max(endMin(side), neighbour(side));
      };
      let a = offset('lo');
      const b = w.L - offset('hi');
      // An L corner: leg A is the module itself, at the start of its owner wall.
      let cornerModule: Placed | null = null;
      if (lo && loCh?.type === 'L') {
        if (!cornerTpl || !cornerSize) return { ok: false, fail: lo.vertex };
        const u1 = a + cornerSize.width;
        // Both legs free, and leg A inside the wall up to its other end's corner offset.
        if (u1 > b + 1e-9 || !free(w.i, a, u1) || !free(lo.p, walls[lo.p]!.L - loCh.reserve, walls[lo.p]!.L)) return { ok: false, fail: lo.vertex };
        cornerModule = { role: 'corner', tpl: cornerTpl, u0: a, u1, config: undefined as never };
        a = u1;
      }
      let parts = subtract([[a, b]], w.blocking).filter(([x, y]) => y - x >= FILLER_RANGE[0] - 1e-9);
      const out: Placed[] = cornerModule ? [cornerModule] : [];
      // CV3-09w: the window of the chosen width inside the free stretch that holds it at the chosen side (else the longest stretch, clamped).
      const side = spanSide(w);
      if (walls.length === 1) reach = Math.max(0, ...parts.map(([x, y]) => y - x));
      if (span) {
        const holds = parts.filter(([x, y]) => y - x >= span.width - 1e-6);
        const pool = holds.length ? holds : [...parts].sort((p, q) => q[1] - q[0] - (p[1] - p[0])).slice(0, 1);
        const mid = (a + b) / 2;
        const part = side === 'lo' ? pool[0] : side === 'hi' ? pool[pool.length - 1] : [...pool].sort((p, q) => Math.abs((p[0] + p[1]) / 2 - mid) - Math.abs((q[0] + q[1]) / 2 - mid))[0];
        if (part) {
          const win = Math.min(span.width, part[1] - part[0]);
          const x0 = side === 'lo' ? part[0] : side === 'hi' ? part[1] - win : Math.min(Math.max(mid - win / 2, part[0]), part[1] - win);
          parts = [[x0, x0 + win]];
        } else parts = [];
      }
      const lengths = request.preset === 'TV' ? [...parts].sort((x, y) => y[1] - y[0] - (x[1] - x[0])).slice(0, 1) : parts;
      for (const [x, y] of lengths) {
        const atLo = x <= a + 1e-6, atHi = y >= b - 1e-6;
        const loCorner = atLo && !!lo, hiCorner = atHi && !!hi;
        const loWall = atLo && !lo && w.raw.lo === 'wall', hiWall = atHi && !hi && w.raw.hi === 'wall';
        const gapSide: 'lo' | 'hi' = loCorner !== hiCorner ? (loCorner ? 'hi' : 'lo') : loWall !== hiWall ? (loWall ? 'lo' : 'hi') : 'hi';
        const len = y - x;
        if (request.preset === 'TV') {
          const wTv = Math.min(floorGrid(mainRange, Math.min(len, 2.4)), floorGrid(mainRange, mainRange.max));
          if (wTv >= mainRange.min - 1e-9) {
            const lead = span ? (side === 'lo' ? 0 : side === 'hi' ? len - wTv : (len - wTv) / 2) : (len - wTv) / 2;
            const u0 = Math.min(Math.max(ceil4(x), round4(x + lead)), floor4(y - wTv));
            out.push({ role: 'main', tpl: main, u0, u1: round4(u0 + wTv), config: undefined as never });
          }
          continue;
        }
        const split = splitPart(len, mainRange, request.preset === 'SLIDING' ? 3.6 : Infinity, span ? null : fillerRange, span?.count);
        if (!split) continue;
        const items: { role: StorageRole; tpl: Tpl; width: number }[] = split.widths.map((width) => ({ role: 'main' as const, tpl: main, width }));
        if (split.filler > 0 && fillerTpl) items.splice(gapSide === 'lo' ? 0 : items.length, 0, { role: 'filler', tpl: fillerTpl, width: split.filler });
        // Rounded inward to the stored 0.1 mm grid, so no module reaches past the free part (the wall or a corner offset).
        const total = items.reduce((s, it) => s + it.width, 0);
        let cursor = span
          ? Math.min(ceil4(side === 'hi' ? y - total : side === 'lo' ? x : x + (len - total) / 2), floor4(y - total))
          : gapSide === 'lo' ? floor4(y - total) : Math.min(ceil4(x), floor4(y - total));
        for (const it of items) {
          out.push({ role: it.role, tpl: it.tpl, u0: round4(cursor), u1: round4(cursor + it.width), config: undefined as never });
          cursor += it.width;
        }
      }
      placed[w.i] = out.sort((p, q) => p.u0 - q.u0);
    }
    // A corner module must not be the end member of its own wall when the chain goes on there: it would meet the next run as a
    // second corner module (CORNER_CONFLICT) or stand at an unlinked vertex (CORNER_MISMATCH).
    for (const w of walls) {
      const last = placed[w.i]!.at(-1);
      const lo = chain.corners.find((c) => c.q === w.i);
      if (last?.role === 'corner' && lo && w.i + 1 < walls.length) return { ok: false, fail: lo.vertex };
    }
    return { ok: true, placed, links: choices };
  };

  // Corner types: L where an L corner is offered and the vertex is within tolerance, then downgraded one at a time when a leg or a link fails.
  const types = new Map<number, 'L' | 'NONE'>(chain.corners.map((c) => [c.vertex, cornerTpl && cornerSize && c.status === 'ok' && request.preset !== 'TV' ? 'L' : 'NONE'] as const));
  // Configs: the height from the ceiling over the module, the bays from its width, the panels from the sliding rule.
  const pose = (w: (typeof walls)[number], u0: number, u1: number, d: number) => {
    const n = w.cw.wall.inwardNormal;
    const cx = w.cw.wall.start[0] + w.cw.wall.dir[0] * ((u0 + u1) / 2) + n[0] * (d / 2);
    const cz = w.cw.wall.start[1] + w.cw.wall.dir[1] * ((u0 + u1) / 2) + n[1] * (d / 2);
    return { position: { x: cx, y: floorElevationAt(room, cx, cz), z: cz }, rotationY: Math.atan2(n[0], n[1]) + 0 };
  };
  const declaredOf = (t: Tpl): ConfigStorageInteriorDeclaration | undefined => ('interior' in t.payload ? t.payload.interior : undefined);
  const make = (w: (typeof walls)[number], p: Placed): PlacedItemConfig | null => {
    const { tpl } = p;
    const width = round4(p.u1 - p.u0);
    const corner = p.role === 'corner';
    const d = corner ? cornerSize!.depth : tpl.payload.params.depth.min;
    const headroom = storageHeadroom(room, pose(w, p.u0, p.u1, d), { width, depth: d });
    const range = tpl.payload.params.height;
    const want = request.height === 'ceiling' ? range.max : Math.min(Math.max(target as number, range.min), range.max);
    const defaults: Record<string, string | number | boolean> = {};
    for (const [k, o] of Object.entries(tpl.payload.options)) {
      const v = o.default ?? ('values' in o ? o.values[0] : o.min);
      if (v !== undefined) defaults[k] = v;
    }
    const base = (extra: Record<string, string | number | boolean> = {}, bays?: number): PlacedItemConfig => {
      const config: PlacedItemConfig = { templateRev: tpl.entry.currentRev, width, height: range.min, depth: d, options: { ...defaults, ...extra } };
      for (const kind of ['frontFinish', 'handle', 'carcass'] as const) if (tpl.payload.finishKinds.includes(kind)) config[kind] = look[kind];
      const declared = declaredOf(tpl);
      if (bays !== undefined && declared) config.interior = interiorWithBays(declared.default, Math.min(Math.max(bays, declared.bays.min), declared.bays.max));
      return config;
    };
    const settle = (config: PlacedItemConfig) => {
      const fitted = fitToCeiling(tpl.entry, config, Math.min(headroom, want + CEILING_FIT_GAP));
      return 'config' in fitted ? fitted.config : null;
    };
    if (tpl.entry.moduleType === 'STORAGE_SLIDING') {
      const preferred = Math.min(Math.max(Math.round(width / PANEL_W), 2), 4);
      for (const panels of [preferred, preferred - 1, preferred + 1].filter((n) => n >= 2 && n <= 4)) {
        const fitted = settle(base({ panels }));
        if (fitted) return fitted;
      }
      return null;
    }
    return settle(base({}, tpl.entry.moduleType === 'STORAGE' && request.preset !== 'TV' ? (width > 0.6 + 1e-9 ? 2 : 1) : undefined));
  };

  const finish = (result: Extract<ReturnType<typeof attempt>, { ok: true }>): StoragePlan | StoragePlanRefusal | { fail: number } => {
    const newId = options.newId ?? defaultIds(scene);
    const runs: KitchenRun[] = [];
    const members: StoragePlannedMember[] = [];
    const segmentsOf = new Map<number, { id: string; u0: number; u1: number }[]>();
    const corners = result.links;
    for (const w of walls) {
      const kept: Placed[] = [];
      for (const p of result.placed[w.i]!) {
        const config = make(w, p);
        if (!config) {
          if (p.role === 'corner') return { fail: chain.corners.find((c) => c.q === w.i)!.vertex };
          continue;
        }
        // A module the engine's own obstacle predicate refuses at its final height is never placed.
        if (runObstacleHit(p.role === 'corner' ? w.deepObstacles : w.obstacles, { moduleType: p.tpl.entry.moduleType, height: config.height }, p.u0, p.u1)) continue;
        // Nor one that would stand outside the room (a face run beside a slanted wall): ROOM_BOUNDARY is the validation's BLOCK for it.
      const at = pose(w, p.u0, p.u1, config.depth);
      if (!footprintInsidePolygon(footprintCorners({ cx: at.position.x, cz: at.position.z, width: config.width, depth: config.depth, rotationY: at.rotationY }), ccw)) {
        if (p.role === 'corner') return { fail: chain.corners.find((c) => c.q === w.i)!.vertex };
        continue;
      }
      kept.push({ ...p, config });
      }
      if (!kept.length) {
        warnings.push({ code: result.placed[w.i]!.length ? 'ceilingLow' : 'nothingFits', wallKey: w.cw.key });
        segmentsOf.set(w.i, []);
        continue;
      }
      // One run per stretch between doors (a run never crosses a door).
      const groups: Placed[][] = [[]];
      for (const p of kept) {
        const last = groups[groups.length - 1]!;
        const prev = last[last.length - 1];
        if (prev && w.doors.some(([a, b]) => a < p.u0 + RUN_EPS && b > prev.u1 - RUN_EPS)) groups.push([]);
        groups[groups.length - 1]!.push(p);
      }
      const segs: { id: string; u0: number; u1: number }[] = [];
      for (const g of groups) {
        const id = newId('run');
        segs.push({ id, u0: g[0]!.u0, u1: g[g.length - 1]!.u1 });
            for (const p of g) members.push({ id: newId('item'), runId: id, productId: p.tpl.productId, role: p.role, anchor: CONFIG_MODULE_ANCHOR[p.tpl.entry.moduleType as ConfigModuleType], runOffset: p.u0, config: p.config });
      }
      segmentsOf.set(w.i, segs);
    }
    if (!members.length) return { refused: 'nothing' };

    // A corner module must not be the end member of its own wall when the chain goes on there (a second corner module at the next
    // vertex is CORNER_CONFLICT, a corner module at an unlinked vertex CORNER_MISMATCH): checked on what was really placed.
    for (const w of walls) {
      const lo = chain.corners.find((c) => c.q === w.i);
      const mine = members.filter((m) => (segmentsOf.get(w.i) ?? []).some((sg) => sg.id === m.runId));
      const last = mine.reduce<StoragePlannedMember | undefined>((a, m) => (!a || m.runOffset >= a.runOffset ? m : a), undefined);
      if (lo && last?.role === 'corner' && w.i + 1 < walls.length) return { fail: lo.vertex };
    }

    // Corner links: the run holding the member nearest the vertex on each wall, when both are within reach of the corner offsets.
    const linkOf = new Map<string, { start?: string; end?: string }>();
    for (const c of chain.corners) {
      const ch = corners.get(c.vertex)!;
      const P = walls[c.p]!;
      const pRun = (segmentsOf.get(c.p) ?? []).at(-1);
      const qRun = (segmentsOf.get(c.q) ?? [])[0];
      const pNear = pRun && P.L - pRun.u1 <= (ch.owner === 'P' ? ch.ownerMin : ch.reserve) + 0.05;
      const qNear = qRun && qRun.u0 <= (ch.owner === 'Q' ? ch.ownerMin : ch.reserve) + 0.05;
      if (pRun && qRun && pNear && qNear) {
        linkOf.set(pRun.id, { ...linkOf.get(pRun.id), end: qRun.id });
        linkOf.set(qRun.id, { ...linkOf.get(qRun.id), start: pRun.id });
      } else if (ch.type === 'L') return { fail: c.vertex };
      else warnings.push({ code: 'cornerPlain', vertex: c.vertex });
    }
    for (const w of walls)
      for (const seg of segmentsOf.get(w.i) ?? []) {
        const link = linkOf.get(seg.id) ?? {};
        const loWall = !link.start && seg.u0 <= 0.5 && w.raw.lo === 'wall' && w.cw.roomWallIndex !== null && seg.u0 < 0.5;
        const hiWall = !link.end && w.L - seg.u1 <= 0.5 && w.raw.hi === 'wall' && w.cw.roomWallIndex !== null;
        const fixedEnd: 'START' | 'END' = link.start && link.end ? 'START' : link.start ? 'START' : link.end ? 'END' : loWall !== hiWall ? (loWall ? 'START' : 'END') : 'START';
        const fixedLink = fixedEnd === 'START' ? link.start : link.end;
        // Rounded down to the stored 0.1 mm (with `runOffset` rounded down too): a member then stays between the wall ends, however the run is fixed.
        const inset = fixedLink ? 0 : Math.max(0, floor4(fixedEnd === 'START' ? seg.u0 : w.L - seg.u1));
        const run: KitchenRun = {
          id: seg.id, kind: 'BASE', wall: w.cw.ref, fixedEnd, inset,
          ...(link.start || link.end ? { corners: { ...(link.start ? { start: link.start } : {}), ...(link.end ? { end: link.end } : {}) } } : {}),
          plinth: { height: line.plinthH, recess: line.toeRecess, finish: look.frontFinish },
        };
        runs.push(run);
        for (const m of members.filter((x) => x.runId === seg.id)) {
          const width = m.config.width;
          const t0 = fixedEnd === 'START' ? m.runOffset - inset : w.L - inset - (m.runOffset + width);
          m.runOffset = Math.max(0, Math.floor(t0 * 10000 + 1e-6) / 10000) + 0;
        }
      }
    if ((scene.kitchenRuns?.length ?? 0) + runs.length > (options.maxRuns ?? 8)) return { refused: 'limit.runs' };
    if (scene.items.filter((i) => i.runId !== undefined && i.slot === undefined).length + members.length > (options.maxMembers ?? 60)) return { refused: 'limit.modules' };
    return { runs, members, warnings, ...(walls.length === 1 ? { free: round4(reach) } : {}) };
  };

  /** A chosen width the plan did not build is a refusal that names the nearest width the wall and the template can build. */
  const checkSpan = (done: StoragePlan | StoragePlanRefusal): StoragePlan | StoragePlanRefusal => {
    const want = span!.width;
    if ('refused' in done && done.refused !== 'nothing') return done;
    const built = 'refused' in done ? 0 : done.members.reduce((sum, m) => sum + m.config.width, 0);
    if (!('refused' in done) && built >= want - 0.0099) return done;
    // No free stretch at all keeps the plain "nothing" refusal.
    if (reach < FILLER_RANGE[0]) return done;
    const feasible = storageFeasibleWidths(catalog, request.preset, main.productId, reach);
    const nearest = feasible.reduce<number | null>((best, w) => (best === null || Math.abs(w - want) < Math.abs(best - want) ? w : best), null);
    return { refused: 'span', nearest };
  };

  for (let guard = 0; guard <= chain.corners.length + 1; guard++) {
    const attempted = attempt(types);
    if (!attempted.ok) {
      types.set(attempted.fail, 'NONE');
      continue;
    }
    const done = finish(attempted);
    if (!('fail' in done)) return span ? checkSpan(done) : done;
    types.set(done.fail, 'NONE');
  }
  return { refused: 'nothing' };
}
