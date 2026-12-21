/**
 * AI-33 Phase 2, agent A (design 3.2, 3.4, 5.1-5.3): the graph evaluator. Measures how ONE candidate scene satisfies every bound
 * intended edge of a `RelationGraph`. It never mutates or rebinds the graph: groups, members, focals, seat tables and hosts are read from
 * the graph; only the measured values (and the per-scene choices FQ itself makes per scene: the viewer seat, the primary group of a
 * shared focal) come from the scene. INTENDED (the graph's edges) and SATISFIED (the returned `EdgeResult`s) stay separate.
 *
 * Algorithm:
 *   1. pieces of the scene (graph/measures.ts `buildPieces`, dims via itemDims; every scene item is a physical obstacle, also one the
 *      graph does not know: those are counted in `unknownItems` and get no edge);
 *   2. per group, the scene context the templates share (anchor, seats, coffee, focal, primary flag, viewer), all derived from the
 *      graph's bound edges and group records;
 *   3. for each bound edge (template registry order, then source, target): resolve its measure (`MEASURES` by template), classify it
 *      against the template tiers (graph/tiers.ts, computed bands from the scene geometry) and produce an `EdgeResult`
 *      (`unplaced` when an end is absent from the scene, `na` when the template does not apply here);
 *   4. legacy-mapped edges: per (ruleId, head id, target) the non-ok result with the lowest `legacy.chain` wins (FQ's else-if chains;
 *      one edge per nightstand collapses to FQ's one bed.nightstand per bed); graph-only templates go to `extras` (trace only);
 *   5. the report: FQ's own `reportOf` (applyScope + geometric + metrics), so scope / baseline / floorExcess semantics are identical.
 *      In 'targeted' / 'place' without a `baselineReport` the baseline is the GRAPH evaluation of `ctx.baseline` (full, no scope).
 *
 * Options (`graph.options`, overridable by `ctx.options` for the two evaluation-time ones): `chairFacing` (legacyMin = FQ's D5 min
 * measure, sideNormal = the bound side's normal only) and `supportStrict` (legacy flags every SURFACE-catalogued item on FLOOR).
 * A floor-tier breach on an edge with a heuristic-confidence node is reported as comfort (design 1.3, diff reason HEURISTIC_ROLE).
 * The one documented exception to "never rebinds": `graph.focalBinding === 'deferred'` (legacyBestView without baseline poses) picks
 * the focal per scene, exactly as FQ, through per-scene virtual edges (same ids as bound ones would have; the graph is not touched).
 * No catalogue lookup by product id here: every dims read goes through `itemDims` (itemDims.guard.test.ts).
 */
import type { SceneDocument, Vec2 } from '@keyif/scene-schema';
import { polygonDistance } from '../../geometry';
import { BEDROOM_BED } from '../bedroomScoring';
import { DESIGN_STANDARDS as DS } from '../designStandards';
import { chairAtTable, seatSideOf, tableFrameOf } from '../diningMeasure';
import { reportOf, type QualityContext } from '../functionalQuality';
import { tvAvailableDepthM } from '../seatingArchetypes';
import type { LayoutInput } from '../types';
import { edgeIdOf } from './graph';
import {
  bedMetrics, bestViewFocal, buildPieces, chairFacingDeg, closestSolids, coffeeAlong, coffeeAlongBreached, coffeeLateral, EPS, EXCESS_UNIT,
  excessOf, pickViewer, pulloutOf, screenOf, screenPieceOf, sightLineBlockers, stationaryShapes, towardsDeg, tvFocals, tvWidthOf, viewAngle,
  type Piece, type TvSlugs, type View,
} from './measures';
import { ROLE_REGISTRY } from './roles';
import { TEMPLATE_INDEX, templateById } from './templates';
import { classify, type TierGeometry } from './tiers';
import {
  DEFAULT_GRAPH_OPTIONS, type AnyGraphViolation, type EdgeResult, type GraphEvalContext, type GraphEvaluation, type GraphExtraViolation, type GraphGroup,
  type GraphOptions, type GraphViolation,
  type IntendedEdge, type RelationGraph, type RelationTemplate, type TierOutcome,
} from './types';

/** The TV slugs from the role registry (focalKind 'tv': the one with supportClass 'unit' is the unit). Never FQ's literal (risk 2). */
export const GRAPH_TV_SLUGS: TvSlugs = (() => {
  const rows = Object.entries(ROLE_REGISTRY).filter(([, e]) => e.focalKind === 'tv');
  return { unit: rows.find(([, e]) => e.supportClass === 'unit')?.[0] ?? '', tv: rows.find(([, e]) => e.supportClass === undefined)?.[0] ?? '' };
})();

const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isGroupId = (id: string) => id.startsWith('g:');
const NON_NODE = new Set(['room', 'wall']);

/** One measured edge before classification. `override` = a tier decided by the measure itself (coffee-in-front: strict, scene bound). */
type Measured =
  | { kind: 'na' }
  | { kind: 'unplaced' }
  | { kind: 'value'; value: number; head: string[]; tail: string[]; geo?: TierGeometry; override?: TierOutcome;
      exclusiveBand?: readonly [number, number]; inferredScreenWidth?: true; demotedFloor?: true };

/** Optional explanation evidence from the same classified measurement. Kept outside the graph result and ranking contracts. */
export type GraphMeasurement = Readonly<Measured>;
type MeasurementObserver = (edge: IntendedEdge, result: Readonly<EdgeResult>, measurement: GraphMeasurement) => void;

interface GroupCtx {
  g: GraphGroup;
  index: number;
  anchor?: Piece;
  /** Floor seats in FQ order (anchor first, then members in group order). */
  seats: Piece[];
  coffee?: Piece;
  focal?: Piece;
  /** The focal is joined as a group member (legacy: through an edge; matching: one-to-one primary binding) and stands on the floor. */
  focalJoined: boolean;
  primary: boolean;
  views?: Map<Piece, View>;
  viewer?: Piece;
  /** Ids of the group's floor pieces (anchor + members). */
  own: Set<string>;
  solids: Piece[];
}

/** Narrows a graph violation: true for a graph-only extra (`kind: 'graph'`, `templateId`, no legacy `ruleId`). */
export const isGraphExtra = (v: AnyGraphViolation): v is GraphExtraViolation => (v as { kind?: unknown }).kind === 'graph';

/** Evaluates `scene` against the bound edges of `graph` (pure; the graph is never mutated or rebound). */
export function evaluateRelationGraph(graph: RelationGraph, scene: SceneDocument, ctx: GraphEvalContext, observe?: MeasurementObserver): GraphEvaluation {
  const options: GraphOptions = { ...DEFAULT_GRAPH_OPTIONS, ...graph.options, ...definedOf(ctx.options ?? {}) };
  const run = evaluateRaw(graph, scene, ctx, options, observe);
  const { options: _ignored, ...quality } = ctx;
  const qctx: QualityContext = { ...quality };
  if (ctx.mode !== 'full' && !ctx.baselineReport && ctx.baseline) {
    const base = evaluateRaw(graph, ctx.baseline, { room: ctx.room, products: ctx.products, ...(ctx.seatingIntent ? { seatingIntent: ctx.seatingIntent } : {}) }, options);
    qctx.baselineReport = reportOf(ctx.baseline, { room: ctx.room, products: ctx.products, mode: 'full', geometric: false }, base.legacy, base.groups);
  }
  return { edges: run.edges, report: reportOf(scene, qctx, run.legacy, run.groups), extras: run.extras, unknownItems: run.unknownItems };
}

function definedOf<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

interface RawRun { edges: EdgeResult[]; legacy: GraphViolation[]; extras: GraphExtraViolation[]; unknownItems: number; groups: number }

function evaluateRaw(graph: RelationGraph, scene: SceneDocument, ctx: Pick<GraphEvalContext, 'room' | 'products' | 'scope' | 'seatingIntent' | 'intendedSubjects'>, options: GraphOptions, observe?: MeasurementObserver): RawRun {
  const polygon = ctx.room.floorPolygon;
  const pieces = buildPieces(scene, ctx.room, ctx.products);
  const all = [...pieces.values()];
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const unknownItems = scene.items.filter((i) => !nodeById.has(i.id)).length;
  const intent = graph.intent.seatingIntent ?? ctx.seatingIntent ?? 'tv';
  const engineInput = { room: ctx.room, scene, products: ctx.products } as LayoutInput;
  const A = DS.tvViewing.angleDeg;
  const floorPiece = (id: string | undefined) => { const p = id === undefined ? undefined : pieces.get(id); return p?.floor ? p : undefined; };

  // ---- edges: bound ones, plus per-scene virtual focal edges when the focal binding is deferred ------------------------------------
  const bound = graph.edges.filter((e) => e.status === 'bound');
  const edges: IntendedEdge[] = [...bound];
  const grouped = new Set<string>();
  for (const g of graph.groups) { for (const id of g.anchorIds) grouped.add(id); for (const m of g.members) grouped.add(m.nodeId); }
  const sceneFocals = tvFocals(all, pieces, GRAPH_TV_SLUGS);

  // ---- 2. group contexts (from the graph's records and bound edges; measured only) ---------------------------------------------------
  const byGroup = new Map<string, IntendedEdge[]>();
  for (const e of bound) if (e.groupId) (byGroup.get(e.groupId) ?? byGroup.set(e.groupId, []).get(e.groupId)!).push(e);
  const gctx = new Map<string, GroupCtx>();
  graph.groups.forEach((g, index) => {
    const ge = byGroup.get(g.id) ?? [];
    const order = new Map<string, number>([[g.anchorIds[0]!, -1], ...g.members.map((m, i) => [m.nodeId, i] as [string, number])]);
    const ordered = (ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || lexical(a, b));
    const anchor = floorPiece(g.anchorIds[0]);
    const members = [...g.anchorIds, ...g.members.map((m) => m.nodeId)].map((id) => floorPiece(id)).filter((p): p is Piece => !!p);
    const c: GroupCtx = { g, index, ...(anchor ? { anchor } : {}), seats: [], focalJoined: false, primary: false, own: new Set(members.map((p) => p.item.id)),
      solids: members.filter((p) => !p.rug) };
    if (g.kind === 'seating' && anchor) {
      const seatIds = ge.filter((e) => SEAT_SOURCE.has(e.templateId)).map((e) => e.source);
      c.seats = ordered([anchor.item.id, ...seatIds]).map((id) => floorPiece(id)).filter((p): p is Piece => !!p);
      const coffeeId = ge.find((e) => COFFEE_TARGET.has(e.templateId))?.target;
      const coffee = floorPiece(coffeeId);
      if (coffee) c.coffee = coffee;
      let focalId = g.focalId;
      if (!ctx.intendedSubjects && focalId === undefined && graph.focalBinding === 'deferred') {
        const best = bestViewFocal(anchor, sceneFocals);
        if (best) { focalId = best.item.id; edges.push(...virtualFocalEdges(g, best.item.id, c.seats.map((s) => s.item.id), coffeeId)); }
      }
      const focal = focalId === undefined ? undefined : pieces.get(focalId);
      if (focal) {
        c.focal = focal;
        c.focalJoined = focal.floor && g.members.some((m) => m.nodeId === focal.item.id && m.role === 'focal');
      }
    } else if ((g.kind === 'dining' || g.kind === 'work') && anchor) {
      const seatIds = ge.filter((e) => e.templateId === 'faces:diningSeat>table' || e.templateId === 'faces:workSeat>desk').map((e) => e.source);
      c.seats = ordered(seatIds).map((id) => floorPiece(id)).filter((p): p is Piece => !!p);
    }
    gctx.set(g.id, c);
  });
  // Primary group of each focal (FQ): the groups that joined it, else the group with the best-facing seat (first in group order on a tie).
  const seatingCtx = [...gctx.values()].filter((c) => c.g.kind === 'seating' && c.anchor);
  for (const f of new Set(seatingCtx.map((c) => c.focal).filter((f): f is Piece => !!f))) {
    const claim = seatingCtx.filter((c) => c.focal === f);
    if (ctx.intendedSubjects) {
      // Group membership and focalId come from the reference hypothesis, independent of current viewing angles.
      for (const c of claim) c.primary = true;
      continue;
    }
    const joined = claim.filter((c) => c.focalJoined);
    if (joined.length) { joined.forEach((c) => (c.primary = true)); continue; }
    const best = claim.map((c) => ({ c, a: Math.min(...c.seats.map((s) => viewAngle(s, f).off)) })).sort((x, y) => x.a - y.a)[0];
    if (best) best.c.primary = true;
  }
  for (const c of seatingCtx) {
    if (!c.focal) continue;
    c.views = new Map(c.seats.map((s) => [s, viewAngle(s, c.focal!)]));
    if (c.primary && intent !== 'conversation') c.viewer = ctx.intendedSubjects ? c.anchor : pickViewer(c.anchor!, c.seats, c.views, A.floor);
  }

  // ---- 3. measures ---------------------------------------------------------------------------------------------------------------
  let stationary: Vec2[][] | undefined;
  const bedsInScene = all.filter((p) => p.slug === BEDROOM_BED);
  const theBed = bedsInScene.length === 1 && (!ctx.scope || ctx.scope.has(bedsInScene[0]!.item.id)) ? bedsInScene[0] : undefined;
  let bedEval: { v: ReturnType<typeof bedMetrics> } | undefined;
  const bed = () => (bedEval ??= { v: bedMetrics(engineInput, scene.items) }).v;
  const value = (v: number, head: string[], tail: string[] = [], extra: Partial<Extract<Measured, { kind: 'value' }>> = {}): Measured => ({ kind: 'value', value: v, head, tail, ...extra });
  const NA: Measured = { kind: 'na' };

  const measure = (e: IntendedEdge, t: RelationTemplate): Measured => {
    const c = e.groupId ? gctx.get(e.groupId) : undefined;
    const src = isGroupId(e.source) ? undefined : pieces.get(e.source);
    const tgt = isGroupId(e.target) || NON_NODE.has(e.target) ? undefined : pieces.get(e.target);
    switch (t.id) {
      case 'faces:viewer>focal': case 'faces:anchor>focal.conv': case 'faces:seat>focal.comfort': case 'distanceBand:viewer>focal': case 'sightLine:viewer>focal': {
        if (!c?.anchor || !c.focal || !c.views) return { kind: 'unplaced' };
        const tv = intent !== 'conversation';
        if (t.id === 'faces:seat>focal.comfort') {
          const s = src && c.seats.includes(src) ? src : undefined;
          if (!s || !tv || (c.primary && s === c.viewer)) return NA;
          return value(c.views.get(s)!.off, [s.item.id], [c.focal.item.id]);
        }
        if (!c.primary) return NA;
        if (t.id === 'faces:anchor>focal.conv') return tv ? NA : value(c.views.get(c.anchor)!.off, [c.anchor.item.id], [c.focal.item.id]);
        if (!tv || !c.viewer) return NA;
        const v = c.views.get(c.viewer)!;
        if (t.id === 'faces:viewer>focal') return value(v.off, [c.viewer.item.id], [c.focal.item.id]);
        if (t.id === 'distanceBand:viewer>focal') {
          const sourcedWidth = observe ? screenPieceOf(c.focal, all, GRAPH_TV_SLUGS)?.dims.width : undefined;
          return value(v.distance, [c.viewer.item.id], [c.focal.item.id], { geo: { tv: {
            screenWidthM: tvWidthOf(c.focal, all, GRAPH_TV_SLUGS),
            availableDepthM: tvAvailableDepthM(polygon as Vec2[], v.screen, c.focal.face, c.focal.dims.depth, c.viewer.dims.depth),
          } }, ...(observe && (sourcedWidth === undefined || !Number.isFinite(sourcedWidth) || sourcedWidth <= 0)
            ? { inferredScreenWidth: true } : {}) });
        }
        const blockers = sightLineBlockers(all, c.own, c.focal, v.front, v.screen, (id) => grouped.has(id));
        return value(blockers.length ? 1 : 0, [c.viewer.item.id], [c.focal.item.id, ...blockers.map((p) => p.item.id)]);
      }
      case 'faces:seat>groupTarget': {
        if (!c?.anchor) return { kind: 'unplaced' };
        const s = src && c.seats.includes(src) ? src : undefined;
        if (!s) return src ? NA : { kind: 'unplaced' };
        if (!c.coffee && !c.focal) return NA;
        const toTable = c.coffee ? towardsDeg(s, c.coffee.c) : Infinity, toFocal = c.focal ? towardsDeg(s, screenOf(c.focal)) : Infinity;
        return value(Math.min(toTable, toFocal), [s.item.id]);
      }
      case 'distanceBand:seat>coffee': case 'distanceBand:seat>coffee.comfort': case 'inFrontOf:anchor>coffee': case 'aligned:anchor>coffee': {
        if (!c?.anchor || !src || !tgt) return { kind: 'unplaced' };
        if (!c.seats.includes(src) || tgt !== c.coffee) return NA;
        if (src !== c.anchor && towardsDeg(src, tgt.c) > A.facesAwayDeg + EPS) return NA;
        if (t.id === 'inFrontOf:anchor>coffee') {
          if (src !== c.anchor || !c.focal) return NA;
          const a = coffeeAlong(src, tgt, c.focal);
          return value(a.value, [src.item.id], [tgt.item.id], {
            override: coffeeAlongBreached(a) ? { tier: 'floor', limit: [0, a.screenAlong] } : { tier: 'ok' },
            ...(observe ? { exclusiveBand: [0, a.screenAlong] } : {}),
          });
        }
        if (t.id === 'aligned:anchor>coffee') return src === c.anchor ? value(coffeeLateral(src, tgt), [src.item.id], [tgt.item.id]) : NA;
        return value(polygonDistance(src.shape, tgt.shape), [src.item.id], [tgt.item.id]);
      }
      case 'faces:diningSeat>table': case 'faces:workSeat>desk':
      case 'distanceBand:diningSeat>table': case 'distanceBand:workSeat>desk':
      case 'near:diningSeat>table.overTuck': case 'near:workSeat>desk.overTuck':
      case 'clearance:diningSeat.back': case 'clearance:workSeat.back': {
        if (!c?.anchor || !src) return { kind: 'unplaced' };
        if (!c.seats.includes(src)) return NA;
        const table = c.anchor;
        if (t.measure === 'chairFacingDeg') return value(chairFacingDeg(engineInput, scene, src, table, options.chairFacing), [src.item.id], [table.item.id]);
        const at = chairAtTable(src.item, src.dims, tableFrameOf(table.item, table.dims, polygon), table.dims, polygon);
        if (t.measure === 'chairPullout') {
          return value(pulloutOf(src, all, stationary ??= stationaryShapes(ctx.room, scene), polygon, at.travelM), [src.item.id], [table.item.id]);
        }
        return value(at.offsetM, [src.item.id], [table.item.id], { geo: { tuck: at.geometry } });
      }
      case 'separation:group<>group': {
        const a = gctx.get(e.source), b = gctx.get(e.target);
        if (!a || !b) return NA;
        const [first, second] = a.index <= b.index ? [a, b] : [b, a];
        const best = closestSolids(first.solids, second.solids);
        if (!Number.isFinite(best.gap)) return { kind: 'unplaced' };
        return value(best.gap, [first.g.anchorIds[0]!, second.g.anchorIds[0]!].sort(), best.ids);
      }
      case 'supportedBy:guest>host': {
        if (!src) return { kind: 'unplaced' };
        if (src.dims.anchorType !== 'SURFACE') return NA;
        const onFloorOk = !options.supportStrict && (src.dims.allowedAnchors ?? [src.dims.anchorType]).includes('FLOOR');
        const breach = src.item.anchor === 'FLOOR' ? !onFloorOk : src.item.anchor === 'SURFACE' && !src.item.parentItemId;
        return value(breach ? 1 : 0, [src.item.id]);
      }
      case 'clearance:bed.sides': case 'beside:bedside>bed': case 'symmetry:bedside': {
        const bedId = t.id === 'beside:bedside>bed' ? e.target : e.source;
        if (!pieces.has(bedId)) return { kind: 'unplaced' };
        // FQ: exactly one bed (slug yatak, BEDROOM_BED) in the scene and in scope; other sleeping anchors (ranza, besik, ...) are n/a in Phase 2.
        if (theBed?.item.id !== bedId) return NA;
        const ev = bed();
        if (!ev) return NA;
        if (t.id === 'clearance:bed.sides') return value(ev.metrics.sideOpen ?? 0, [bedId]);
        if (t.id === 'beside:bedside>bed') {
          if (!src) return { kind: 'unplaced' };
          const gap = ev.metrics.nightstandGapM ?? -1;
          return gap >= 0 ? value(gap, [bedId]) : NA;
        }
        const stands = (c?.g.members ?? []).filter((m) => m.role === 'supportSurface').map((m) => pieces.get(m.nodeId)).filter((p): p is Piece => !!p);
        if (stands.length !== 2) return NA;
        const bp = pieces.get(bedId)!;
        const [g1, g2] = stands.map((p) => polygonDistance(p.shape, bp.shape));
        return value(Math.abs(g1! - g2!), [bedId], stands.map((p) => p.item.id));
      }
      case 'around:seats>table': {
        if (!c?.anchor) return { kind: 'unplaced' };
        return value(seatsPerSideExcess(c, polygon), [c.anchor.item.id]);
      }
      case 'clearance:storage.front': {
        if (!src) return { kind: 'unplaced' };
        return src.floor ? value(frontClearM(src, all, polygon), [src.item.id]) : NA;
      }
      case 'againstWall:storage': case 'againstWall:bed': {
        if (!src) return { kind: 'unplaced' };
        return src.floor ? value(rayToBoundary(backPoint(src), [-src.face[0], -src.face[1]], polygon), [src.item.id]) : NA;
      }
      default: {
        // Edge-gap templates (near:*, centeredOn:*): node -> node edge gap; a group target measures to the group's anchor.
        if (!src) return { kind: 'unplaced' };
        const target = tgt ?? (isGroupId(e.target) ? gctx.get(e.target)?.anchor : undefined);
        if (!target) return isGroupId(e.target) || !NON_NODE.has(e.target) ? { kind: 'unplaced' } : NA;
        return value(polygonDistance(src.shape, target.shape), [src.item.id], [target.item.id]);
      }
    }
  };

  // ---- 3b. classify ---------------------------------------------------------------------------------------------------------------
  const results: EdgeResult[] = [];
  const emit = (edge: IntendedEdge, result: EdgeResult, measurement: Measured) => {
    results.push(result);
    observe?.(edge, result, measurement);
  };
  const candidates: { v: GraphViolation; key: string; chain: number }[] = [];
  const extras: GraphExtraViolation[] = [];
  const ordered = edges.map((e, i) => ({ e, i })).sort((x, y) => (TEMPLATE_INDEX.get(x.e.templateId) ?? 1e9) - (TEMPLATE_INDEX.get(y.e.templateId) ?? 1e9)
    || lexical(x.e.source, y.e.source) || lexical(x.e.target, y.e.target) || x.i - y.i).map((x) => x.e);
  for (const e of ordered) {
    const t = templateById(e.templateId);
    const ends = [e.source, e.target].filter((id) => !isGroupId(id) && !NON_NODE.has(id));
    const absent = ends.some((id) => !pieces.has(id));
    const m: Measured = absent ? { kind: 'unplaced' } : measure(e, t);
    // Phase 3 (design phase3 2.1): `head` = the measured head (per-scene viewer for `pick: 'viewer'`), `chainKey` = the key the legacy
    // else-if chains collapse on below (graph-only extras: the edge id). Additive and optional: the report and parity are unchanged.
    if (m.kind !== 'value') {
      emit(e, { edgeId: e.id, tier: m.kind, unit: t.unit, magnitude: 0, standard: t.standard, chainKey: chainKeyOf(t, e, e.source) }, m);
      continue;
    }
    const measuredHead = m.head[0] ?? e.source;
    const subject = { head: measuredHead, chainKey: chainKeyOf(t, e, measuredHead) };
    let outcome = m.override ?? classify(m.value, t.tiers, m.geo);
    if (outcome.tier === 'floor' && [...ends, ...m.head].some((id) => nodeById.get(id)?.confidence === 'heuristic')) {
      outcome = { ...outcome, tier: 'comfort' };
      if (observe) m.demotedFloor = true;
    }
    if (outcome.tier === 'ok') { emit(e, { edgeId: e.id, tier: 'ok', measured: m.value, unit: t.unit, magnitude: 0, standard: t.standard, ...subject }, m); continue; }
    const limit = outcome.limit ?? 0;
    const head = [...new Set(m.head)];
    const tail = [...new Set(m.tail)].filter((id) => !head.includes(id)).sort();
    const core = { severity: outcome.tier, itemIds: [...head, ...tail], evidence: { measured: m.value, limit, unit: t.unit } };
    const magnitude = Math.max(0, excessOf(core) / EXCESS_UNIT[t.unit]);
    const graphFields = { templateId: t.id, ...(e.groupId ? { groupId: e.groupId } : {}), provenance: e.provenance,
      ...(t.standard !== null ? { standard: t.standard } : {}), magnitude, edgeId: e.id };
    emit(e, { edgeId: e.id, tier: outcome.tier, measured: m.value, limit, unit: t.unit, magnitude, standard: t.standard, ...subject }, m);
    // Phase 3 owner decision 1: only a legacy-mapped template carries a (real) `ruleId`; a graph-only template is a `GraphExtraViolation`
    // identified by `templateId` (its id is never cast into the closed QualityRuleId union).
    if (t.legacy) {
      const v: GraphViolation = { ruleId: t.legacy.ruleId, ...core, ...graphFields };
      candidates.push({ v, key: `${t.legacy.ruleId}|${head[0]}|${e.target}`, chain: t.legacy.chain ?? 0 });
    } else extras.push({ kind: 'graph', ...core, ...graphFields });
  }
  // ---- 4. legacy chains: per key the lowest chain position wins (first one on a tie) ---------------------------------------------
  const winners = new Map<string, { v: GraphViolation; chain: number }>();
  for (const c of candidates) {
    const had = winners.get(c.key);
    if (!had || c.chain < had.chain) winners.set(c.key, c);
  }
  return {
    edges: results, legacy: [...winners.values()].map((w) => w.v), extras, unknownItems,
    groups: graph.groups.filter((g) => g.legacyType !== undefined).length,
  };
}

/** Phase 3: the de-duplication key of an edge's subject (`${legacy.ruleId}|${head}|${target}` as the chain collapse below; extras: edge id). */
const chainKeyOf = (t: RelationTemplate, e: IntendedEdge, head: string): string => (t.legacy ? `${t.legacy.ruleId}|${head}|${e.target}` : e.id);

/** Templates whose source is a seat of a seating group (the anchor is a seat too). */
const SEAT_SOURCE = new Set(['faces:seat>focal.comfort', 'faces:seat>groupTarget', 'distanceBand:seat>coffee', 'distanceBand:seat>coffee.comfort', 'near:member>anchor']);
/** Templates whose target is the seating group's coffee table. */
const COFFEE_TARGET = new Set(['distanceBand:seat>coffee', 'distanceBand:seat>coffee.comfort', 'inFrontOf:anchor>coffee', 'aligned:anchor>coffee']);

/** Per-scene virtual edges of a deferred focal (legacyBestView without baseline poses): what graph.ts would bind with that focal. */
function virtualFocalEdges(g: GraphGroup, focalId: string, seatIds: readonly string[], coffeeId: string | undefined): IntendedEdge[] {
  const anchor = g.anchorIds[0]!;
  const mk = (templateId: string, source: string, target: string): IntendedEdge => ({
    id: edgeIdOf(templateId, source, target), templateId, source, target, groupId: g.id, crossGroup: false, provenance: 'sceneContext',
    evidence: ['BASELINE_VIEW'], status: 'bound',
  });
  const out = [
    mk('faces:viewer>focal', anchor, focalId), mk('faces:anchor>focal.conv', anchor, focalId),
    ...seatIds.map((s) => mk('faces:seat>focal.comfort', s, focalId)),
    mk('distanceBand:viewer>focal', anchor, focalId), mk('sightLine:viewer>focal', anchor, focalId),
  ];
  if (coffeeId) out.push(mk('inFrontOf:anchor>coffee', anchor, coffeeId));
  else out.push(...seatIds.map((s) => mk('faces:seat>groupTarget', s, g.id)));
  return out;
}

/** around:seats>table (graph-only): seats beyond floor(side length / dining.seatPitchM) on the fullest side, or long-side imbalance > 1. */
function seatsPerSideExcess(c: GroupCtx, polygon: readonly Vec2[]): number {
  const table = c.anchor!;
  const frame = tableFrameOf(table.item, table.dims, polygon);
  const sides = new Map<string, { count: number; half: number; long: boolean }>();
  for (const s of c.seats) {
    const side = seatSideOf(frame, s.c);
    const k = `${Math.round(side.normal[0] * 1e6)},${Math.round(side.normal[1] * 1e6)}`;
    const row = sides.get(k) ?? { count: 0, half: side.sideHalf, long: side.sideHalf >= Math.max(frame.a, frame.b) - 1e-9 };
    row.count++;
    sides.set(k, row);
  }
  let excess = 0;
  for (const row of sides.values()) excess = Math.max(excess, row.count - Math.max(1, Math.floor((2 * row.half) / DS.dining.seatPitchM + 1e-9)));
  const longs = [...sides.values()].filter((r) => r.long).map((r) => r.count);
  if (frame.a !== frame.b) while (longs.length < 2) longs.push(0);
  const imbalance = longs.length >= 2 ? Math.max(...longs) - Math.min(...longs) : 0;
  return Math.max(excess, imbalance - 1, 0);
}

const backPoint = (p: Piece): Vec2 => [p.c[0] - (p.face[0] * p.dims.depth) / 2, p.c[1] - (p.face[1] * p.dims.depth) / 2];

/** Distance from `o` along unit direction `d` to the room boundary (Infinity when it never hits). */
function rayToBoundary(o: Vec2, d: Vec2, polygon: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const den = d[0] * ez - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - o[0]) * ez - (a[1] - o[1]) * ex) / den;
    const u = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / den;
    if (t >= -1e-9 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, Math.max(0, t));
  }
  return best;
}

/** clearance:storage.front (graph-only): free depth in front of the item (room boundary along its facing, or the nearest floor solid in its front corridor). */
function frontClearM(p: Piece, all: readonly Piece[], polygon: readonly Vec2[]): number {
  const right: Vec2 = [p.face[1], -p.face[0]], hw = p.dims.width / 2;
  const front: Vec2 = [p.c[0] + (p.face[0] * p.dims.depth) / 2, p.c[1] + (p.face[1] * p.dims.depth) / 2];
  const at = (k: number): Vec2 => [front[0] + right[0] * hw * k, front[1] + right[1] * hw * k];
  let best = Math.min(...[-0.98, 0, 0.98].map((k) => rayToBoundary(at(k), p.face, polygon)));
  const depth = 2;
  const corridor: Vec2[] = [at(-1), at(1), [at(1)[0] + p.face[0] * depth, at(1)[1] + p.face[1] * depth], [at(-1)[0] + p.face[0] * depth, at(-1)[1] + p.face[1] * depth]];
  for (const q of all) {
    if (q === p || !q.floor || q.rug || polygonDistance(corridor, q.shape) > 1e-9) continue;
    best = Math.min(best, polygonDistance(p.shape, q.shape));
  }
  return best;
}

