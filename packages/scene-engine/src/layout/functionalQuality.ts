import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '../capturedEdits';
import { convexPolygonsOverlap, footprintCorners, placedItemRotationY, polygonDistance, segmentHitsConvex } from '../geometry';
import { itemDims } from '../itemDims';
import { structureCorners } from '../structures';
import { footprintOf, isCapturedFloorObstacle, productKind, validateScene, type ProductDims, type ValidationResult } from '../validation';
import { BEDROOM_BED, evaluateBedroomLayout } from './bedroomScoring';
import { DESIGN_STANDARDS as DS, tvPreferredDistanceM, type Range } from './designStandards';
import { chairPulloutM } from './diningArchetypes';
import { PAIR_OFFSETS, preferredFacingAngle } from './effective';
import { detectGroups, type LayoutGroup } from './groups';
import type { LayoutRelation } from './relations';
import { angleError } from './scoring';
import { layoutUnreachableOpenings } from './solve';
import type { LayoutInput } from './types';

/**
 * AI-32 Phase 1 (design D2): the universal FUNCTIONAL quality gate. A pure pass/fail layer over a finished (or candidate) layout: every rule is
 * generic over `detectGroups` and the kind tables, every threshold comes from `DESIGN_STANDARDS`, and several violations are reported at once.
 * It never reads the environment: the API decides (`qualityGateMode`) whether a result is only traced (shadow) or routes decisions (active).
 *
 *   geometric   the hard check (validation BLOCK issues, unreachable openings): copied from the caller's solver result when given.
 *   functional  designer rules (seating.*, dining.*, zones.*, support.*, bed.*), each violation with its severity tier:
 *                 floor     the minimum a committed layout must meet (functional.ok = no counted floor violation)
 *                 comfort   the preferred band (reported, never blocking)
 *                 aesthetic a mild preference (reported only)
 *
 * Scope (design D2 section 4): a violation counts only when one of its items is in `context.scope`. 'full': an in-scope violation counts unless
 * every one of its items stands exactly at its baseline pose (the at-input exemption). 'targeted' / 'place': it counts only when it is new or
 * worse than in the baseline layout (matching key: rule + group anchor / item; pairwise rules: the sorted anchor pair).
 *
 * Gate parameters that are NOT design standards (local on purpose): the worse-than-baseline epsilons (5 cm, 5 deg), the focal search radius
 * (6 m) and the floor-excess normalisation (0.5 m, 30 deg).
 */
export type QualityMode = 'full' | 'targeted' | 'place';
export type QualitySeverity = 'floor' | 'comfort' | 'aesthetic';
export const QUALITY_RULE_IDS = [
  'seating.focalFacing', 'seating.focalDistance', 'seating.sightLine', 'seating.seatFacesAway', 'seating.coffeeGap',
  'dining.chairFacing', 'dining.chairTucked', 'dining.chairPullout',
  'zones.separation', 'support.surface', 'bed.sideAccess', 'bed.nightstand',
] as const;
export type QualityRuleId = (typeof QUALITY_RULE_IDS)[number];
export type QualityUnit = 'm' | 'deg' | 'count' | 'bool';

export interface QualityViolation {
  ruleId: QualityRuleId;
  severity: QualitySeverity;
  /** The first id is the group anchor (or the item) the rule is about; the rest are sorted. Pairwise rules start with the sorted anchor pair. */
  itemIds: string[];
  /** `limit` is the tier's limit that was missed: a number (a maximum, or a minimum) or a range. */
  evidence: { measured: number; limit: number | Range; unit: QualityUnit };
  /** targeted / place: compared with the baseline. full: 'preexisting' = at-input exemption. Any mode: 'outOfScope'. */
  status?: 'new' | 'worse' | 'preexisting' | 'outOfScope';
  /** English, debug only (`captureSafe` redacts `message` keys in traces). */
  message?: string;
}

export interface QualityContext {
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  mode: QualityMode;
  /** Ids the proposal may change (moved + new). Absent = every item. */
  scope?: ReadonlySet<string>;
  /** The scene before the proposal. Needed by 'targeted' / 'place'; gives the at-input exemption in 'full'. */
  baseline?: SceneDocument;
  /** The baseline evaluated once (any mode, no scope); reused instead of re-evaluating `baseline` per candidate. */
  baselineReport?: LayoutQualityReport;
  /** Kept solver relations: focal / side members join a group only through an edge. */
  relations?: readonly LayoutRelation[];
  seatingIntent?: 'tv' | 'conversation';
  /** The hard check of `scene` the caller already has (LayoutResult.validation / unreachableOpeningIds); `false` skips it (reported ok). */
  geometric?: { validation: ValidationResult; unreachableOpeningIds: readonly string[] } | false;
}

export interface LayoutQualityReport {
  geometric: { ok: boolean; issues: { code: string; itemIds: string[] }[] };
  /** ok = no counted violation of severity 'floor'. `violations` = the counted ones (every severity); `ignored` = preexisting / out of scope. */
  functional: { ok: boolean; violations: QualityViolation[]; ignored: QualityViolation[] };
  metrics: { floorCount: number; comfortCount: number; aestheticCount: number; floorExcess: number; groups: number; ms?: number };
}

const FOCAL_SEARCH_M = 6;
const WORSE_EPS: Record<QualityUnit, number> = { m: 0.05, deg: 5, count: 0, bool: Infinity };
const EXCESS_UNIT: Record<QualityUnit, number> = { m: 0.5, deg: 30, count: 1, bool: 1 };
const RANK: Record<QualitySeverity, number> = { aesthetic: 1, comfort: 2, floor: 3 };
const POSE_EPS = 1e-6, EPS = 1e-6;
const TV_UNIT = 'tv-unitesi', TV = 'televizyon';
const now = () => globalThis.performance?.now?.() ?? Date.now();
const deg = (rad: number) => (rad * 180) / Math.PI;
const outside = (v: number, [lo, hi]: Range) => v < lo - EPS || v > hi + EPS;

interface Piece {
  item: PlacedItem; dims: ProductDims; slug: string; floor: boolean; rug: boolean;
  shape: Vec2[]; rot: number; face: Vec2; c: Vec2;
}

/** How far a violation's measure lies beyond its limit (a number limit is met on the other side, so the distance is the excess). */
function excessOf(v: QualityViolation): number {
  const { measured, limit, unit } = v.evidence;
  if (unit === 'bool') return 1;
  if (typeof limit === 'number') return Math.abs(measured - limit);
  return Math.max(0, limit[0] - measured, measured - limit[1]);
}
/** Baseline matching key: rule + anchor / item; a pairwise rule uses the sorted anchor pair (its first two ids). */
const keyOf = (v: QualityViolation) => `${v.ruleId}|${v.ruleId === 'zones.separation' ? v.itemIds.slice(0, 2).join(',') : v.itemIds[0]}`;

function geometricOf(scene: SceneDocument, ctx: QualityContext): LayoutQualityReport['geometric'] {
  if (ctx.geometric === false) return { ok: true, issues: [] };
  const validation = ctx.geometric?.validation ?? validateScene(ctx.room, scene, ctx.products);
  const unreachable = ctx.geometric?.unreachableOpeningIds ?? layoutUnreachableOpenings({ room: ctx.room, products: ctx.products }, scene);
  const issues = [
    ...validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => ({ code: i.code, itemIds: [...i.itemIds] })),
    ...unreachable.map((id) => ({ code: 'UNREACHABLE_OPENING', itemIds: [id] })),
  ];
  return { ok: issues.length === 0, issues };
}

/** Every rule on `scene`, before scope and baseline (all items judged). */
function rawViolations(scene: SceneDocument, ctx: QualityContext): { violations: QualityViolation[]; groups: number } {
  const polygon = ctx.room.floorPolygon;
  const out: QualityViolation[] = [];
  const add = (ruleId: QualityRuleId, severity: QualitySeverity, first: string[], rest: string[], measured: number, limit: number | Range, unit: QualityUnit, message?: string) => {
    const head = [...new Set(first)];
    const tail = [...new Set(rest)].filter((id) => !head.includes(id)).sort();
    out.push({ ruleId, severity, itemIds: [...head, ...tail], evidence: { measured, limit, unit }, ...(message ? { message } : {}) });
  };
  const pieces = new Map<string, Piece>();
  for (const item of scene.items) {
    const dims = itemDims(item, ctx.products);
    if (!dims) continue;
    const rot = placedItemRotationY(item, polygon);
    pieces.set(item.id, {
      item, dims, slug: dims.categorySlug ?? '', floor: item.anchor === 'FLOOR' && !item.parentItemId,
      rug: item.anchor === 'FLOOR' && productKind(dims, 'FLOOR') === 'rug',
      shape: footprintCorners(footprintOf(item, dims, polygon)), rot, face: [Math.sin(rot), Math.cos(rot)], c: [item.position.x, item.position.z],
    });
  }
  const all = [...pieces.values()];
  const towards = (p: Piece, target: Vec2) => deg(angleError(p.rot, Math.atan2(target[0] - p.c[0], target[1] - p.c[1])));
  const frontOf = (p: Piece): Vec2 => [p.c[0] + (p.face[0] * p.dims.depth) / 2, p.c[1] + (p.face[1] * p.dims.depth) / 2];
  const groups = detectGroups(scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), ctx.products, ctx.relations ?? []);
  const groupOf = new Map<string, LayoutGroup>();
  for (const g of groups) { groupOf.set(g.anchor, g); for (const m of g.members) groupOf.set(m.id, g); }
  const floorMembers = (g: LayoutGroup) => [g.anchor, ...g.members.map((m) => m.id)].map((id) => pieces.get(id)).filter((p): p is Piece => !!p && p.floor);
  const role = (g: LayoutGroup, r: string) => g.members.filter((m) => m.role === r).map((m) => pieces.get(m.id)).filter((p): p is Piece => !!p && p.floor);

  // ---- seating -------------------------------------------------------------------------------------------------------------------------
  // TV focals: a FLOOR TV unit; a TV standing on a TV unit resolves to the unit; any other TV (on the wall, a sideboard or the floor) is one.
  const tvFocals = all.filter((p) => (p.slug === TV_UNIT && p.floor)
    || (p.slug === TV && !(p.item.parentItemId && pieces.get(p.item.parentItemId)?.slug === TV_UNIT)));
  const screenOf = (f: Piece): Vec2 => frontOf(f);
  const tvWidthOf = (f: Piece) => f.slug === TV ? f.dims.width : all.find((p) => p.slug === TV && p.item.parentItemId === f.item.id)?.dims.width;
  const seating = groups.filter((g) => g.type === 'seating' && pieces.get(g.anchor)?.floor);
  const seatsOf = (g: LayoutGroup) => [pieces.get(g.anchor)!, ...role(g, 'armchair')];
  // A group without an edge-joined focal takes the TV its anchor looks at best (within the search radius). Several groups sharing one TV:
  // the group with the best-facing seat is its primary group; the others keep the per-seat comfort view only (an L-shaped second sofa is
  // not a failed TV group).
  const focalOf = new Map<LayoutGroup, { focal: Piece; edge: boolean }>();
  for (const g of seating) {
    const anchor = pieces.get(g.anchor)!;
    const member = role(g, 'focal')[0];
    if (member) { focalOf.set(g, { focal: member, edge: true }); continue; }
    const best = tvFocals
      .filter((f) => Math.hypot(f.c[0] - anchor.c[0], f.c[1] - anchor.c[1]) <= FOCAL_SEARCH_M + EPS)
      .map((f) => ({ f, a: towards(anchor, screenOf(f)) }))
      .sort((x, y) => x.a - y.a || (x.f.item.id < y.f.item.id ? -1 : 1))[0];
    if (best) focalOf.set(g, { focal: best.f, edge: false });
  }
  const viewAngle = (s: Piece, f: Piece) => {
    const front = frontOf(s), screen = screenOf(f), to: Vec2 = [screen[0] - front[0], screen[1] - front[1]];
    const distance = Math.hypot(to[0], to[1]);
    const off = deg(Math.acos(Math.max(-1, Math.min(1, (to[0] * s.face[0] + to[1] * s.face[1]) / (distance || 1)))));
    return { front, screen, to, distance, off };
  };
  const primary = new Set<LayoutGroup>();
  for (const f of new Set([...focalOf.values()].map((x) => x.focal))) {
    const claim = seating.filter((g) => focalOf.get(g)?.focal === f);
    const edge = claim.filter((g) => focalOf.get(g)!.edge);
    if (edge.length) { edge.forEach((g) => primary.add(g)); continue; }
    const best = claim.map((g) => ({ g, a: Math.min(...seatsOf(g).map((s) => viewAngle(s, f).off)) })).sort((x, y) => x.a - y.a)[0];
    if (best) primary.add(best.g);
  }
  const A = DS.tvViewing.angleDeg;
  for (const g of seating) {
    const anchor = pieces.get(g.anchor)!;
    const seats = seatsOf(g);
    const coffee = role(g, 'coffee')[0];
    const focal = focalOf.get(g)?.focal;
    const intent = ctx.seatingIntent ?? 'tv';
    const own = new Set(floorMembers(g).map((p) => p.item.id));
    if (focal) {
      const views = new Map(seats.map((s) => [s, viewAngle(s, focal)]));
      if (primary.has(g)) {
        const anchorView = views.get(anchor)!;
        if (intent === 'conversation') {
          if (anchorView.off > A.conversationFloor + EPS) add('seating.focalFacing', 'floor', [anchor.item.id], [focal.item.id], anchorView.off, A.conversationFloor, 'deg', 'main seat turned away from the TV');
        } else {
          // The viewer: the anchor when it watches within the cone, else the best-facing seat (generator `mainView`).
          const viewer = anchorView.off <= A.floor + EPS ? anchor
            : [...seats].sort((a, b) => views.get(a)!.off - views.get(b)!.off || b.dims.width * b.dims.depth - a.dims.width * a.dims.depth)[0]!;
          const v = views.get(viewer)!;
          if (v.off > A.floor + EPS) add('seating.focalFacing', 'floor', [viewer.item.id], [focal.item.id], v.off, A.floor, 'deg', 'no seat faces the TV');
          for (const s of seats) {
            const off = views.get(s)!.off;
            if (s !== viewer && off > A.floor + EPS) add('seating.focalFacing', 'comfort', [s.item.id], [focal.item.id], off, A.floor, 'deg', 'seat does not face the TV');
          }
          if (outside(v.distance, DS.tvViewing.distanceM.floor)) add('seating.focalDistance', 'floor', [viewer.item.id], [focal.item.id], v.distance, DS.tvViewing.distanceM.floor, 'm');
          else {
            const band = tvPreferredDistanceM(tvWidthOf(focal)), pref = DS.tvViewing.distanceM.preferred;
            const lo = Math.max(band[0], pref[0]), hi = Math.min(band[1], pref[1]);
            const comfort: Range = lo <= hi ? [lo, hi] : pref;
            if (outside(v.distance, comfort)) add('seating.focalDistance', 'comfort', [viewer.item.id], [focal.item.id], v.distance, comfort, 'm');
          }
          // A member of another group (never a rug) or a tall ungrouped item between the viewer and the screen.
          const blockers = all.filter((p) => p.floor && !p.rug && !own.has(p.item.id) && p !== focal
            && (groupOf.has(p.item.id) || p.dims.height >= DS.tvViewing.sightLineBlockerMinHeightM)
            && segmentHitsConvex(v.front, v.screen, p.shape));
          if (blockers.length) add('seating.sightLine', 'floor', [viewer.item.id], [focal.item.id, ...blockers.map((p) => p.item.id)], 1, 0, 'bool', 'sight line to the TV blocked');
        }
      } else if (intent === 'tv') {
        for (const s of seats) {
          const off = views.get(s)!.off;
          if (off > A.floor + EPS) add('seating.focalFacing', 'comfort', [s.item.id], [focal.item.id], off, A.floor, 'deg', 'seat does not face the TV');
        }
      }
    }
    // Every seat faces its coffee table or its focal (n/a with neither, e.g. a lone sofa or a conversation pair).
    if (coffee || focal) {
      for (const s of seats) {
        const toTable = coffee ? towards(s, coffee.c) : Infinity, toFocal = focal ? towards(s, screenOf(focal)) : Infinity;
        const worst = Math.min(toTable, toFocal);
        if (worst > A.facesAwayDeg + EPS) add('seating.seatFacesAway', 'floor', [s.item.id], [], worst, A.facesAwayDeg, 'deg', 'seat faces neither its table nor the TV');
      }
    }
    if (coffee) {
      const gapM = DS.coffeeTable.gapM;
      for (const s of seats) {
        if (s !== anchor && towards(s, coffee.c) > A.facesAwayDeg + EPS) continue;
        const gap = polygonDistance(s.shape, coffee.shape);
        let along: { value: number; limit: Range } | undefined;
        if (s === anchor && focal) {
          // Living floor (living-guard.ts): the coffee centre lies in front of the sofa front edge and short of the screen, along the sofa axis.
          const front = frontOf(s), screen = screenOf(focal);
          const value = (coffee.c[0] - front[0]) * s.face[0] + (coffee.c[1] - front[1]) * s.face[1];
          const screenAlong = (screen[0] - front[0]) * s.face[0] + (screen[1] - front[1]) * s.face[1];
          if (value <= 0 || value >= screenAlong) along = { value, limit: [0, screenAlong] };
        }
        if (outside(gap, gapM.floor)) add('seating.coffeeGap', 'floor', [s.item.id], [coffee.item.id], gap, gapM.floor, 'm');
        else if (along) add('seating.coffeeGap', 'floor', [s.item.id], [coffee.item.id], along.value, along.limit, 'm', 'coffee table not between the sofa and the TV');
        else if (outside(gap, gapM.preferred)) add('seating.coffeeGap', 'comfort', [s.item.id], [coffee.item.id], gap, gapM.preferred, 'm');
        else if (s === anchor) {
          const rel: Vec2 = [coffee.c[0] - s.c[0], coffee.c[1] - s.c[1]];
          const lateral = Math.abs(rel[0] * s.face[1] - rel[1] * s.face[0]);
          if (lateral > DS.coffeeTable.lateralFreeM + EPS) add('seating.coffeeGap', 'aesthetic', [s.item.id], [coffee.item.id], lateral, DS.coffeeTable.lateralFreeM, 'm', 'coffee table off the sofa axis');
        }
      }
    }
  }

  // ---- dining / desk ---------------------------------------------------------------------------------------------------------------------
  let stationary: Vec2[][] | undefined;
  const stationaryShapes = () => stationary ??= [
    ...effectiveCapturedObjects(ctx.room, scene).filter(isCapturedFloorObstacle)
      .map((c) => footprintCorners({ cx: c.position.x, cz: c.position.z, width: c.width, depth: c.depth, rotationY: c.rotationY })),
    ...(ctx.room.structures ?? []).map(structureCorners),
  ];
  const engineInput = { room: ctx.room, scene, products: ctx.products } as LayoutInput;
  const D = DS.dining;
  const preferredCosDeg = deg(Math.acos(D.chairFacing.preferredMinCos));
  for (const g of groups.filter((x) => (x.type === 'dining' || x.type === 'desk') && pieces.get(x.anchor)?.floor)) {
    const table = pieces.get(g.anchor)!;
    for (const s of role(g, 'seat')) {
      // Cohesion measure (cohesion.ts): min(angle to the table centre, angle to the table side's normal), so a 3+3 table's outer chairs pass.
      const tucks = productKind(s.dims, 'FLOOR') === 'chair' && productKind(table.dims, 'FLOOR') === 'table';
      const pair = { rule: 'seat' as const, target: table.item.id, offsetM: tucks ? PAIR_OFFSETS.tuck : s.dims.depth / 2 + PAIR_OFFSETS.solidSeatGap };
      const preferred = preferredFacingAngle(engineInput, scene, { facing: table.item.id, pair }, s.dims, s.c);
      const facing = Math.min(towards(s, table.c), preferred === undefined ? Infinity : deg(angleError(s.rot, preferred)));
      if (facing > D.chairFacing.floorDeg + EPS) add('dining.chairFacing', 'floor', [s.item.id], [table.item.id], facing, D.chairFacing.floorDeg, 'deg');
      else if (facing > preferredCosDeg + EPS) add('dining.chairFacing', 'comfort', [s.item.id], [table.item.id], facing, preferredCosDeg, 'deg');
      const gap = polygonDistance(s.shape, table.shape);
      if (gap > D.chairEdgeGapM.floorMax + EPS) add('dining.chairTucked', 'floor', [s.item.id], [table.item.id], gap, D.chairEdgeGapM.floorMax, 'm');
      else if (gap > D.chairEdgeGapM.preferredMax + EPS) add('dining.chairTucked', 'comfort', [s.item.id], [table.item.id], gap, D.chairEdgeGapM.preferredMax, 'm');
      else if (convexPolygonsOverlap(s.shape, table.shape)) add('dining.chairTucked', 'comfort', [s.item.id], [table.item.id], 1, 0, 'bool', 'chair overlaps the table');
      if (g.type !== 'dining') continue;
      const blockers = [...stationaryShapes(), ...all.filter((p) => p.floor && !p.rug && p !== s).map((p) => p.shape)];
      const pullout = chairPulloutM(s.item, s.dims, polygon, blockers);
      if (pullout < D.pulloutM.hard - EPS) add('dining.chairPullout', 'floor', [s.item.id], [table.item.id], pullout, D.pulloutM.hard, 'm');
      else if (pullout < D.pulloutM.preferred - EPS) add('dining.chairPullout', 'comfort', [s.item.id], [table.item.id], pullout, D.pulloutM.preferred, 'm');
    }
  }

  // ---- zones ---------------------------------------------------------------------------------------------------------------------------
  const solids = new Map(groups.map((g) => [g, floorMembers(g).filter((p) => !p.rug)]));
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const a = groups[i]!, b = groups[j]!;
      if (a.type === b.type) continue;
      let best = { gap: Infinity, ids: [] as string[] };
      for (const p of solids.get(a)!) for (const q of solids.get(b)!) {
        const gap = polygonDistance(p.shape, q.shape);
        if (gap < best.gap) best = { gap, ids: [p.item.id, q.item.id] };
      }
      if (!Number.isFinite(best.gap)) continue;
      const pair = [a.anchor, b.anchor].sort();
      const sep = DS.zones.separationM;
      if (best.gap < sep.floor - EPS) add('zones.separation', 'floor', pair, best.ids, best.gap, sep.floor, 'm', `${a.type} and ${b.type} too close`);
      else if (best.gap < sep.preferred - EPS) add('zones.separation', 'comfort', pair, best.ids, best.gap, sep.preferred, 'm', `${a.type} and ${b.type} closer than the comfortable walkway`);
    }
  }

  // ---- support -------------------------------------------------------------------------------------------------------------------------
  for (const p of all) {
    if (ctx.products.get(p.item.productId)?.anchorType !== 'SURFACE') continue;
    if (p.item.anchor === 'FLOOR') add('support.surface', 'floor', [p.item.id], [], 1, 0, 'bool', 'a surface item stands on the floor');
    else if (p.item.anchor === 'SURFACE' && !p.item.parentItemId) add('support.surface', 'floor', [p.item.id], [], 1, 0, 'bool', 'a surface item has no supporting item');
  }

  // ---- bed (exactly one bed, in scope) ---------------------------------------------------------------------------------------------------
  const beds = all.filter((p) => p.slug === BEDROOM_BED);
  if (beds.length === 1 && (!ctx.scope || ctx.scope.has(beds[0]!.item.id))) {
    const bed = beds[0]!;
    const evaluation = evaluateBedroomLayout({ ...engineInput, fixtures: new Map(), requests: [], relations: { items: [] } }, scene.items);
    if (evaluation) {
      // Counts of free bed sides (definitional, not standards): at least one is the floor, both the comfort tier.
      const open = evaluation.metrics.sideOpen ?? 0;
      if (open < 1) add('bed.sideAccess', 'floor', [bed.item.id], [], open, 1, 'count', 'no free side beside the bed');
      else if (open < 2) add('bed.sideAccess', 'comfort', [bed.item.id], [], open, 2, 'count', 'only one free side beside the bed');
      const gap = evaluation.metrics.nightstandGapM ?? -1;
      if (gap >= 0 && gap > DS.bed.nightstandGapM.preferredMax + EPS) add('bed.nightstand', 'comfort', [bed.item.id], [], gap, DS.bed.nightstandGapM.preferredMax, 'm');
    }
  }
  return { violations: out, groups: groups.length };
}

/**
 * The functional quality report of `scene` (design D2). Pure; geometry only, plus one `validateScene` when `context.geometric` is absent and
 * one bedroom evaluation when exactly one bed is in scope. Several violations are reported at once; nothing is clamped or repaired.
 */
export function evaluateLayoutQuality(scene: SceneDocument, context: QualityContext): LayoutQualityReport {
  const t0 = now();
  const { violations: raw, groups } = rawViolations(scene, context);
  const inScope = (v: QualityViolation) => !context.scope || v.itemIds.some((id) => context.scope!.has(id));
  const counted: QualityViolation[] = [], ignored: QualityViolation[] = [];
  if (context.mode === 'full') {
    const before = new Map((context.baseline?.items ?? []).map((i) => [i.id, i]));
    const atInput = (v: QualityViolation) => !!context.baseline && v.itemIds.every((id) => {
      const a = before.get(id), b = scene.items.find((i) => i.id === id);
      return !!a && !!b && Math.abs(a.position.x - b.position.x) < POSE_EPS && Math.abs(a.position.z - b.position.z) < POSE_EPS && Math.abs(a.rotationY - b.rotationY) < POSE_EPS;
    });
    for (const v of raw) {
      if (!inScope(v)) ignored.push({ ...v, status: 'outOfScope' });
      else if (atInput(v)) ignored.push({ ...v, status: 'preexisting' });
      else counted.push(v);
    }
  } else {
    const base = context.baselineReport ?? (context.baseline ? baselineQuality(context.baseline, context) : undefined);
    const previous = new Map<string, QualityViolation>();
    for (const b of base ? [...base.functional.violations, ...base.functional.ignored] : []) {
      const k = keyOf(b), had = previous.get(k);
      if (!had || RANK[b.severity] > RANK[had.severity] || (b.severity === had.severity && excessOf(b) > excessOf(had))) previous.set(k, b);
    }
    for (const v of raw) {
      if (!inScope(v)) { ignored.push({ ...v, status: 'outOfScope' }); continue; }
      const b = previous.get(keyOf(v));
      if (!b) counted.push({ ...v, status: 'new' });
      else if (RANK[v.severity] > RANK[b.severity] || excessOf(v) > excessOf(b) + WORSE_EPS[v.evidence.unit]) counted.push({ ...v, status: 'worse' });
      else ignored.push({ ...v, status: 'preexisting' });
    }
  }
  const floors = counted.filter((v) => v.severity === 'floor');
  const report: LayoutQualityReport = {
    geometric: geometricOf(scene, context),
    functional: { ok: floors.length === 0, violations: counted, ignored },
    metrics: {
      floorCount: floors.length,
      comfortCount: counted.filter((v) => v.severity === 'comfort').length,
      aestheticCount: counted.filter((v) => v.severity === 'aesthetic').length,
      floorExcess: floors.reduce((sum, v) => sum + excessOf(v) / EXCESS_UNIT[v.evidence.unit], 0),
      groups,
    },
  };
  report.metrics.ms = Math.round((now() - t0) * 1000) / 1000;
  return report;
}

/** The baseline layout judged on its own (every item, 'full', no geometric check): the reference of 'targeted' / 'place'. */
export function baselineQuality(baseline: SceneDocument, context: Omit<QualityContext, 'mode' | 'baseline' | 'baselineReport' | 'scope' | 'geometric'>): LayoutQualityReport {
  return evaluateLayoutQuality(baseline, { room: context.room, products: context.products, mode: 'full', geometric: false,
    ...(context.relations ? { relations: context.relations } : {}), ...(context.seatingIntent ? { seatingIntent: context.seatingIntent } : {}) });
}

/** Lexicographic: geometric.ok, then fewer floor violations, then smaller normalised floor excess, then fewer comfort ones. < 0 = `a` better. */
export function compareLayoutQuality(a: LayoutQualityReport, b: LayoutQualityReport): number {
  if (a.geometric.ok !== b.geometric.ok) return a.geometric.ok ? -1 : 1;
  if (a.metrics.floorCount !== b.metrics.floorCount) return a.metrics.floorCount - b.metrics.floorCount;
  const excess = a.metrics.floorExcess - b.metrics.floorExcess;
  if (Math.abs(excess) > 1e-9) return excess < 0 ? -1 : 1;
  return a.metrics.comfortCount - b.metrics.comfortCount;
}
