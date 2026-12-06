import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../../../effectiveRoom';
import { itemDims } from '../../../itemDims';
import { roomOpenings } from '../../../openingProducts';
import { polygonArea } from '../../../polygon';
import type { ProductDims } from '../../../validation';
import { buildFunctionalHierarchy, type FunctionalZoneGroup } from '../../functional-zoning/hierarchy';
import { hashOf } from '../../graph/hash';
import { buildPieces, type Piece } from '../../graph/measures';
import { roleEntryOf } from '../../graph/registry';
import { poseHashOf } from '../../graph/select';
import type { RelationGraph } from '../../graph/types';
import type { EvidenceStatus } from '../knowledge';
import { bodiesOf, cohesionOf, rhythmOf, sideOfAnchor, wallAxisRad, weightOf, type Body } from '../measures';
import { VISUAL_KNOWLEDGE_V2 as K, type MeasureId, type MeasureOrientation, type MeasureTier, type MeasureUnit } from './knowledge-v2';
import {
  axisNearMissOf, centrelineOf, conversationOf, freeSpaceOf, gapExcessOf, lateralWeightOf, pairResidualOf, proportionContextOf, resolveFocal, seatFocalOf,
  type FocalDeclaration, type ResolvedFocal, type SymmetryDeclaration,
} from './measures-v2';

export type MeasureBasis = 'rule' | 'role_pattern' | 'declared' | 'profile';
export interface V2Measure {
  readonly id: MeasureId;
  readonly dimension: string;
  /** Identifies WHAT was measured (rule + scope). Two candidates are compared on a dimension only when they measured the same scope keys. */
  readonly scopeKey: string;
  readonly groupId?: string;
  readonly groupKind?: string;
  readonly itemIds: readonly string[];
  readonly value: number;
  readonly unit: MeasureUnit;
  readonly orientation: MeasureOrientation;
  readonly tier: MeasureTier;
  readonly evidence: EvidenceStatus;
  readonly tolerance: number;
  readonly basis: MeasureBasis;
  readonly detail: Readonly<Record<string, number | string>>;
}
export interface V2Unavailable { readonly id: MeasureId; readonly reason: string; readonly scopeKey?: string }
export interface V2Report {
  readonly version: typeof K.version;
  readonly knowledgeHash: string;
  readonly poseHash: string;
  readonly graphHash: string;
  readonly stage: 1 | 2;
  readonly measures: readonly V2Measure[];
  readonly unavailable: readonly V2Unavailable[];
}
export interface V2Input {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly focals?: readonly FocalDeclaration[];
  readonly symmetryPairs?: readonly SymmetryDeclaration[];
  /** The profile (or caller) wants symmetry: like pieces on opposite sides of an anchor are measured as pairs too. Never set by default. */
  readonly symmetricIntent?: boolean;
}
export interface V2Counters { stage1Count: number; stage2Count: number; cacheHits: number; verifyCount: number; resultHits: number }

/**
 * Keyed by everything a result can depend on (full scene, room, resolved item sizes, graph, knowledge, focals, declared pairs, intents).
 * Reports are deep-frozen. Immutable room facts are not shared across scenes here: the raster depends on furniture.
 */
export class VisualV2Cache {
  readonly counters: V2Counters = { stage1Count: 0, stage2Count: 0, cacheHits: 0, verifyCount: 0, resultHits: 0 };
  private readonly maps = new Map<string, Map<string, unknown>>();
  get<T>(ns: string, key: string): T | undefined { const v = this.maps.get(ns)?.get(key) as T | undefined; if (v !== undefined) this.counters.cacheHits++; return v; }
  set<T>(ns: string, key: string, value: T): T { let m = this.maps.get(ns); if (!m) this.maps.set(ns, m = new Map()); m.set(key, value); return value; }
}
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); }
  return value;
}
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function sceneKeyOf(input: Pick<V2Input, 'room' | 'scene' | 'products' | 'graph'>, extra: unknown = null): string {
  const { items, ...rest } = input.scene;
  return hashOf([poseHashOf(input.scene), input.graph.hash, K.hash, extra, input.room, rest,
    items.map((i) => { const d = itemDims(i, input.products); return [i.id, d ? [d.width, d.depth, d.height, d.categorySlug ?? null, d.anchorType] : null, i.params ?? null, i.config ?? null, i.variantId ?? null]; })]);
}
const bedside = (b: Body) => roleEntryOf(b.slug)?.supportClass === 'bedside';
const SEAT_ROLES = new Set(['viewerSeat', 'conversationSeat']);

export function assessV2Stage1(input: V2Input, cache?: VisualV2Cache): V2Report {
  const key = sceneKeyOf(input, ['s1', input.focals ?? null, input.symmetryPairs ?? null, input.symmetricIntent === true]);
  const hit = cache?.get<V2Report>('stage1', key);
  if (hit) return hit;
  if (cache) cache.counters.stage1Count++;
  const room = effectiveRoom(input.room, input.scene);
  const pieces = buildPieces(input.scene, room, input.products);
  const hierarchy = buildFunctionalHierarchy({ room, scene: input.scene, products: input.products, graph: input.graph }, pieces);
  const bodies = bodiesOf(pieces);
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const roomM2 = polygonArea(room.floorPolygon);
  const out: V2Measure[] = [];
  const unavailable: V2Unavailable[] = [];
  const push = (id: MeasureId, scopeKey: string, value: number, itemIds: readonly string[], extra: { groupId?: string; groupKind?: string; basis?: MeasureBasis;
    detail?: Record<string, number | string>; orientation?: MeasureOrientation; evidence?: EvidenceStatus } = {}) => {
    const d = K.measures[id];
    if (!Number.isFinite(value)) { unavailable.push({ id, reason: 'non_finite', scopeKey }); return; }
    out.push({ id, dimension: d.dimension, scopeKey, ...(extra.groupId ? { groupId: extra.groupId } : {}), ...(extra.groupKind ? { groupKind: extra.groupKind } : {}),
      itemIds: [...itemIds].sort(lex), value, unit: d.unit, orientation: extra.orientation ?? d.orientation, tier: d.tier, evidence: extra.evidence ?? d.evidence,
      tolerance: d.tolerance, basis: extra.basis ?? 'rule', detail: extra.detail ?? {} });
  };

  const axis = axisNearMissOf(bodies, wallAxisRad(room.floorPolygon));
  if (axis) push('vc2:align.axis', 'room', axis.value, bodies.filter((b) => b.floor && !b.rug).map((b) => b.id), { detail: { nearMiss: axis.nearMiss, deliberate: axis.deliberate, floorItems: axis.count } });
  else unavailable.push({ id: 'vc2:align.axis', reason: 'not_applicable' });
  const floorBodies = bodies.filter((b) => b.floor && !b.rug);
  if (floorBodies.length) push('vc2:space.occupancy', 'room', Math.round((floorBodies.reduce((s, b) => s + b.areaM2, 0) / roomM2) * 1e6) / 1e6, floorBodies.map((b) => b.id));

  const groups = [...hierarchy.groups].sort((a, b) => lex(a.id, b.id));
  const seatsOf = (g: FunctionalZoneGroup): Piece[] => {
    const ids = new Set(g.roles.filter((r) => SEAT_ROLES.has(r.role)).map((r) => r.nodeId));
    return [...ids].sort(lex).flatMap((id) => pieces.get(id) ?? []);
  };
  const sceneFocals: FocalDeclaration[] = [];
  for (const g of groups) if (g.focalId && pieces.has(g.focalId)) sceneFocals.push({ id: `scene:${g.focalId}`, itemId: g.focalId, kind: 'tv', source: 'scene' });
  const declared = input.focals ?? [];
  const resolved = new Map<string, ResolvedFocal>();
  for (const f of [...sceneFocals, ...declared]) {
    const r = resolveFocal(f, pieces);
    if (!r) { unavailable.push({ id: 'vc2:focal.coneBreach', reason: 'focal_not_locatable', scopeKey: f.id }); continue; }
    if (!resolved.has(f.id) && ![...resolved.values()].some((o) => o.pieceId !== undefined && o.pieceId === r.pieceId)) resolved.set(f.id, r);
  }
  const focals = [...resolved.values()].sort((a, b) => lex(a.id, b.id));

  const usedPairs = new Set<string>();
  for (const g of groups) {
    const anchors = g.anchorIds.flatMap((id) => byId.get(id) ?? []);
    const members = g.memberIds.flatMap((id) => byId.get(id) ?? []);
    const all = [...anchors, ...members];
    const anchor = anchors[0];
    const common = { groupId: g.id, groupKind: g.kind };
    if ([...g.anchorIds, ...g.memberIds].some((id) => !byId.has(id))) {
      for (const id of ['vc2:align.centreline', 'vc2:cohesion.gap', 'vc2:cohesion.compact', 'vc2:weight.lateral'] as const) unavailable.push({ id, reason: 'group_member_without_geometry', scopeKey: g.id });
      continue;
    }
    if (!anchor || all.length < 2) continue;
    const ids = all.map((b) => b.id);

    const cl = centrelineOf(all, anchor);
    if (cl) push('vc2:align.centreline', `group:${g.id}`, cl.value, ids, { ...common, detail: { nearMissPairs: cl.nearMissPairs, alignedPairs: cl.alignedPairs, intentionalPairs: cl.intentionalPairs, sumOffsetM: cl.sumOffsetM, groupSizeM: cl.groupSizeM } });
    const gap = gapExcessOf(anchors, members);
    if (gap) push('vc2:cohesion.gap', `group:${g.id}`, gap.value, ids, { ...common, detail: { maxGapM: gap.maxGapM, members: gap.members, relatedGapM: K.references.relatedGapM.value } });
    const co = cohesionOf(anchors, members);
    if (co) push('vc2:cohesion.compact', `group:${g.id}`, co.compactness, ids, { ...common, detail: { footprintM2: co.footprintM2, hullM2: co.hullM2 } });
    const focalBody = g.focalId ? byId.get(g.focalId) : undefined;
    const w = weightOf(all, anchor, focalBody);
    if (w) { const l = lateralWeightOf(w); push('vc2:weight.lateral', `group:${g.id}`, l.value, all.filter((b) => !b.rug).map((b) => b.id), { ...common, detail: { basis: l.basis, lateralOffsetM: w.lateralOffsetM, footprintM2: w.footprintM2 } }); }
    const pc = proportionContextOf(anchor, members, roomM2);
    if (pc) push('vc2:proportion.context', `group:${g.id}`, pc.groupAreaOverRoom, ids, { ...common, detail: { anchorLengthM: pc.anchorLengthM, ...Object.fromEntries(pc.memberLengthRatios.map(([id, r]) => [`lengthRatio:${id}`, r])) } });

    // seating: focals (declared or registry), seat angle, conversation
    if (g.kind === 'seating') {
      const seats = seatsOf(g);
      const sf = seatFocalOf(seats, focals);
      if (sf) {
        const allTv = focals.every((f) => f.kind === 'tv');
        push('vc2:focal.coneBreach', `group:${g.id}`, sf.breachShare, [...sf.seatIds, ...focals.flatMap((f) => f.pieceId ?? [])], { ...common,
          evidence: allTv ? 'objective' : 'provisional-recommendation', detail: { maxAngleDeg: sf.maxAngleDeg, coneDeg: K.references.focalConeDeg.value, focalKinds: [...new Set(focals.map((f) => f.kind))].sort(lex).join(',') } });
        push('vc2:focal.seatAngle', `group:${g.id}`, sf.meanAngleDeg, sf.seatIds, { ...common, detail: { maxAngleDeg: sf.maxAngleDeg, focalCount: sf.focalCount } });
        if (sf.focalCount > 1) push('vc2:focal.ambiguity', `group:${g.id}`, sf.focalCount, sf.seatIds, { ...common, detail: { minSeparationDeg: sf.minSeparationDeg ?? -1 } });
      } else if (!focals.length) unavailable.push({ id: 'vc2:focal.coneBreach', reason: 'no_focal_declared_or_registered', scopeKey: g.id });
      const conv = conversationOf(seats);
      if (conv !== undefined) push('vc2:focal.conversation', `group:${g.id}`, conv, seats.map((s) => s.item.id), common);
    }

    // balance pairs: declared first, then role pattern (bedside) and the profile intent by minimum residual
    const roleBasis = g.kind === 'sleeping';
    const sideOf = new Map(members.map((m) => [m.id, sideOfAnchor(anchor, m)]));
    const decl = (input.symmetryPairs ?? []).filter((p) => (p.aboutItemId ? p.aboutItemId === anchor.id : p.pair.every((id) => all.some((b) => b.id === id))));
    for (const d of decl) {
      const [a, b] = d.pair.map((id) => byId.get(id)) as [Body | undefined, Body | undefined];
      if (!a || !b) { unavailable.push({ id: 'vc2:balance.pair', reason: 'declared_pair_without_geometry', scopeKey: d.pair.join('+') }); continue; }
      const [p, q] = lex(a.id, b.id) <= 0 ? [a, b] : [b, a];
      const k = `${p.id}+${q.id}`;
      if (usedPairs.has(k)) continue;
      usedPairs.add(k);
      const m = pairResidualOf(anchor, p, q);
      push('vc2:balance.pair', `pair:${g.id}:${k}`, m.value, [anchor.id, p.id, q.id], { ...common, basis: 'declared', detail: { positionResidualM: m.positionResidualM, spanM: m.spanM, sizeResidualRatio: m.sizeResidualRatio, facingResidualDeg: m.facingResidualDeg } });
    }
    const eligible = (a: Body, b: Body): MeasureBasis | undefined => roleBasis && bedside(a) && bedside(b) ? 'role_pattern'
      : input.symmetricIntent && (a.slug === b.slug || (bedside(a) && bedside(b))) ? 'profile' : undefined;
    const cands = members.filter((m) => !m.rug && sideOf.get(m.id) !== 0);
    const options = cands.filter((a) => sideOf.get(a.id) === -1).flatMap((a) => cands.filter((b) => sideOf.get(b.id) === 1 && eligible(a, b)).map((b) => ({ a, b, basis: eligible(a, b)!, r: pairResidualOf(anchor, a, b) })))
      .sort((x, y) => x.r.positionResidualM - y.r.positionResidualM || lex(x.a.id, y.a.id) || lex(x.b.id, y.b.id));
    const used = new Set([...usedPairs].flatMap((k) => k.split('+')));
    for (const o of options) {
      if (used.has(o.a.id) || used.has(o.b.id)) continue;
      used.add(o.a.id); used.add(o.b.id);
      const [p, q] = lex(o.a.id, o.b.id) <= 0 ? [o.a, o.b] : [o.b, o.a];
      push('vc2:balance.pair', `pair:${g.id}:${p.id}+${q.id}`, o.r.value, [anchor.id, o.a.id, o.b.id], { ...common, basis: o.basis, detail: { positionResidualM: o.r.positionResidualM, spanM: o.r.spanM, sizeResidualRatio: o.r.sizeResidualRatio, facingResidualDeg: o.r.facingResidualDeg } });
    }
  }
  for (const r of rhythmOf(bodies)) push('vc2:rhythm.spacing', `rhythm:${r.slug}`, r.gapCv, r.itemIds, { detail: { meanSpacingM: r.meanSpacingM, repeatCount: r.itemIds.length } });

  out.sort((a, b) => lex(a.id, b.id) || lex(a.scopeKey, b.scopeKey));
  const report: V2Report = { version: K.version, knowledgeHash: K.hash, poseHash: poseHashOf(input.scene), graphHash: input.graph.hash, stage: 1, measures: out,
    unavailable: unavailable.sort((a, b) => lex(a.id, b.id) || lex(a.scopeKey ?? '', b.scopeKey ?? '')) };
  if (cache) { deepFreeze(report); cache.set('stage1', key, report); }
  return report;
}

/** Stage 2: bounded free-space raster. Call for shortlisted finalists only; it never reads the profile or the focals. */
export function assessV2Stage2(input: Pick<V2Input, 'room' | 'scene' | 'products' | 'graph'>, cache?: VisualV2Cache): V2Report {
  const key = sceneKeyOf(input, 's2');
  const hit = cache?.get<V2Report>('stage2', key);
  if (hit) return hit;
  if (cache) cache.counters.stage2Count++;
  const room = effectiveRoom(input.room, input.scene);
  const pieces = buildPieces(input.scene, room, input.products);
  const blockers = [...pieces.values()].filter((p) => p.floor && !p.rug).map((p) => p.shape);
  const doors: Vec2[] = [];
  const poly = room.floorPolygon;
  for (const o of roomOpenings(room)) {
    if (o.type !== 'DOOR' || !('wallIndex' in o)) continue;
    const a = poly[o.wallIndex % poly.length], b = poly[(o.wallIndex + 1) % poly.length];
    if (!a || !b) continue;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(len > 0)) continue;
    const t = (o.offset + o.width / 2) / len;
    const mid: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const n: Vec2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
    // The probe sits 0.45 m inside the room; the side is the one whose probe lies inside the floor.
    const p1: Vec2 = [mid[0] + n[0] * 0.45, mid[1] + n[1] * 0.45], p2: Vec2 = [mid[0] - n[0] * 0.45, mid[1] - n[1] * 0.45];
    const cross = (p: Vec2) => { let inside = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const pi = poly[i]!, pj = poly[j]!;
      if ((pi[1] > p[1]) !== (pj[1] > p[1]) && p[0] < ((pj[0] - pi[0]) * (p[1] - pi[1])) / (pj[1] - pi[1]) + pi[0]) inside = !inside; } return inside; };
    doors.push(cross(p1) ? p1 : p2);
  }
  const fs = freeSpaceOf(poly, blockers, doors);
  const measures: V2Measure[] = [];
  const unavailable: V2Unavailable[] = [];
  const add = (id: MeasureId, value: number | undefined, detail: Record<string, number | string>) => {
    if (value === undefined) { unavailable.push({ id, reason: 'not_applicable' }); return; }
    const d = K.measures[id];
    measures.push({ id, dimension: d.dimension, scopeKey: 'room', itemIds: [], value, unit: d.unit, orientation: d.orientation, tier: d.tier, evidence: d.evidence, tolerance: d.tolerance, basis: 'rule', detail });
  };
  if (fs) {
    const detail = { cellM: fs.cellM, cells: fs.cells, components: fs.components, freeM2: fs.freeM2 };
    add('vc2:space.fragmentation', fs.fragmentation, detail);
    add('vc2:space.largestFree', fs.largestFreeShare, detail);
    add('vc2:space.doorOpenness', fs.doorOpenness, { ...detail, doors: doors.length });
  } else for (const id of ['vc2:space.fragmentation', 'vc2:space.largestFree', 'vc2:space.doorOpenness'] as const) unavailable.push({ id, reason: 'no_room_area' });
  const report: V2Report = { version: K.version, knowledgeHash: K.hash, poseHash: poseHashOf(input.scene), graphHash: input.graph.hash, stage: 2, measures, unavailable };
  if (cache) { deepFreeze(report); cache.set('stage2', key, report); }
  return report;
}
