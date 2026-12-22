import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../../effectiveRoom';
import { itemDims } from '../../itemDims';
import { polygonArea } from '../../polygon';
import type { ProductDims } from '../../validation';
import { analyzeFunctionalZoning } from '../functional-zoning/analysis';
import { buildFunctionalHierarchy, type FunctionalHierarchy, type FunctionalZoneGroup } from '../functional-zoning/hierarchy';
import { buildPieces, type Piece } from '../graph/measures';
import { hashOf } from '../graph/hash';
import { roleEntryOf } from '../graph/registry';
import { poseHashOf } from '../graph/select';
import type { RelationGraph, Role } from '../graph/types';
import { densityCells } from '../quality';
import { appearanceAvailability, appearanceHash, type AppearanceInput } from './appearance';
import { describeObservation, type Explanation, type Measurement, type ObservationReason, type ObservationStatus } from './explanation';
import { VISUAL_KNOWLEDGE_V1 as K, type EvidenceStatus, type VisualConfidence, type VisualDimension, type VisualRuleId } from './knowledge';
import {
  alignmentOf, bearingSeparationDeg, bodiesOf, cohesionOf, focalOf, mirrorOf, negativeSpaceOf, proportionOf, rhythmOf, sideOfAnchor, wallAxisRad, weightOf,
  type Body,
} from './measures';

export type BalanceIntent = 'symmetric' | 'asymmetric' | 'any';
/** Caller preference context. Without it no taste judgement is made: only objective measurements are reported. */
export interface VisualPreferences {
  /** Per functional group id. */
  readonly balance?: Readonly<Record<string, BalanceIntent>>;
  /** 'centred': weight should sit near each group's axis. */
  readonly weight?: 'centred';
  /** 'regular': repeated items should be evenly spaced. */
  readonly rhythm?: 'regular';
}
export interface VisualCompositionInput {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly appearance?: AppearanceInput;
  readonly preferences?: VisualPreferences;
}
export interface VisualObservation {
  readonly id: VisualRuleId;
  readonly version: typeof K.version;
  readonly dimension: VisualDimension;
  readonly scope: { readonly roomId: string; readonly zoneIds: readonly string[]; readonly groupIds: readonly string[] };
  readonly itemIds: readonly string[];
  readonly roles: readonly Role[];
  readonly status: ObservationStatus;
  readonly measurements: readonly Measurement[];
  readonly reference?: { readonly kind: 'standard' | 'internal_policy' | 'renoda_provisional' | 'caller_context'; readonly path: string; readonly value?: number };
  readonly preference?: { readonly intent: string; readonly basis: 'role_pattern' | 'caller' };
  readonly evidenceStatus: EvidenceStatus;
  readonly confidence: VisualConfidence;
  readonly reason?: ObservationReason;
  readonly band?: 'inside' | 'outside';
  readonly limitations: readonly string[];
  readonly explanation: Explanation;
}
export interface VisualCompositionReport {
  readonly version: typeof K.version;
  readonly knowledgeHash: string;
  readonly baseHash: string;
  readonly spatialHash: string;
  readonly graphHash: string;
  readonly poseHash: string;
  readonly observations: readonly VisualObservation[];
  readonly byDimension: Readonly<Partial<Record<VisualDimension, Readonly<Record<ObservationStatus, number>>>>>;
  readonly missingDimensionIds: readonly string[];
}
export interface SpatialEvidence {
  readonly spatialViolations: number;
  readonly spatialUnmeasurable: number;
  readonly rasterFreeFraction: number | undefined;
}
export interface CacheCounters { stage1Count: number; stage2Count: number; cacheHits: number }

interface RoomGeometry { readonly axisRad: number; readonly areaM2: number }
/**
 * Immutable room facts are keyed by the floor polygon alone. Everything that depends on furniture, structures or captured obstacles is
 * keyed by pose hash + graph hash + knowledge hash (+ appearance and preference hashes), so a moved item never reuses an old result.
 */
export class VisualCompositionCache {
  readonly counters: CacheCounters = { stage1Count: 0, stage2Count: 0, cacheHits: 0 };
  private readonly rooms = new Map<string, RoomGeometry>();
  private readonly stage1 = new Map<string, VisualCompositionReport>();
  private readonly stage2 = new Map<string, SpatialEvidence>();
  roomGeometry(floor: readonly Vec2[]): RoomGeometry {
    const key = hashOf(floor);
    const hit = this.rooms.get(key);
    if (hit) { this.counters.cacheHits++; return hit; }
    const value = { axisRad: wallAxisRad(floor), areaM2: polygonArea(floor) };
    this.rooms.set(key, value);
    return value;
  }
  getStage1(key: string): VisualCompositionReport | undefined { const v = this.stage1.get(key); if (v) this.counters.cacheHits++; return v; }
  setStage1(key: string, value: VisualCompositionReport): void { this.stage1.set(key, value); }
  getStage2(key: string): SpatialEvidence | undefined { const v = this.stage2.get(key); if (v) this.counters.cacheHits++; return v; }
  setStage2(key: string, value: SpatialEvidence): void { this.stage2.set(key, value); }
}

const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/**
 * Everything a result can depend on: pose, graph, knowledge, the whole room (polygon, openings, structures, captured objects, raised
 * areas), every scene field except the items (design zones, finishes), and per item the resolved size, params, config and variant.
 */
const sceneKey = (input: VisualCompositionInput, extra = ''): string => {
  const { items, ...sceneRest } = input.scene;
  return hashOf([poseHashOf(input.scene), input.graph.hash, K.hash, extra, input.room, sceneRest,
    items.map((i) => { const d = itemDims(i, input.products); return [i.id, d ? [d.width, d.depth, d.height, d.categorySlug ?? null, d.anchorType] : null, i.params ?? null, i.config ?? null, i.variantId ?? null]; })]);
};
const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); }
  return value;
};

type Draft = Pick<VisualObservation, 'id' | 'status' | 'measurements' | 'evidenceStatus'> & Partial<Omit<VisualObservation, 'version' | 'dimension' | 'explanation' | 'scope'>> & {
  zoneIds?: readonly string[]; groupIds?: readonly string[];
};

/** Deterministic, read-only advice on composition. Existing placement, scoring and authorization paths never call this. */
export function assessVisualComposition(input: VisualCompositionInput, cache?: VisualCompositionCache): VisualCompositionReport {
  const appearanceKey = appearanceHash(input.scene.items.map((i) => i.id), input.appearance);
  const key = sceneKey(input, hashOf([appearanceKey, input.preferences ?? null]));
  const cached = cache?.getStage1(key);
  if (cached) return cached;
  if (cache) cache.counters.stage1Count++;

  const room = effectiveRoom(input.room, input.scene);
  const geometry = cache ? cache.roomGeometry(room.floorPolygon) : { axisRad: wallAxisRad(room.floorPolygon), areaM2: polygonArea(room.floorPolygon) };
  const pieces = buildPieces(input.scene, room, input.products);
  const hierarchy: FunctionalHierarchy = buildFunctionalHierarchy({ room, scene: input.scene, products: input.products, graph: input.graph }, pieces);
  const bodies = bodiesOf(pieces);
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const missing = input.scene.items.filter((i) => !byId.has(i.id)).map((i) => i.id).sort(lex);
  const prefs = input.preferences;
  const unresolvedIds = new Set(input.graph.unresolved.flatMap((u) => u.nodeIds));
  const out: VisualObservation[] = [];
  const roomId = hierarchy.room.id;

  const push = (d: Draft): void => {
    const rule = K.rules[d.id];
    const row = {
      id: d.id, version: K.version, dimension: rule.dimension,
      scope: { roomId, zoneIds: [...(d.zoneIds ?? [])].sort(lex), groupIds: [...(d.groupIds ?? [])].sort(lex) },
      itemIds: [...(d.itemIds ?? [])].sort(lex), roles: d.roles ?? [], status: d.status, measurements: d.measurements,
      ...(d.reference ? { reference: d.reference } : {}), ...(d.preference ? { preference: d.preference } : {}),
      evidenceStatus: d.evidenceStatus, confidence: d.confidence ?? rule.confidence, ...(d.reason ? { reason: d.reason } : {}),
      ...(d.band ? { band: d.band } : {}), limitations: [...(d.limitations ?? [])].sort(lex),
    };
    out.push({ ...row, explanation: describeObservation({ id: d.id, status: d.status, measurements: d.measurements, ...(d.reason ? { reason: d.reason } : {}),
      ...(d.band ? { band: d.band } : {}), ...(d.preference ? { preference: d.preference.intent, preferenceBasis: d.preference.basis } : {}),
      evidenceStatus: d.evidenceStatus, ...(d.reference ? { referenceKind: d.reference.kind } : {}) }) });
  };

  const zonesOf = (g: FunctionalZoneGroup) => hierarchy.activityZones.filter((z) => z.groupIds.includes(g.id));
  const confidenceOf = (g: FunctionalZoneGroup): VisualConfidence =>
    [...g.anchorIds, ...g.memberIds].some((id) => unresolvedIds.has(id)) ? 'low' : zonesOf(g).some((z) => z.confidence === 'heuristic') ? 'medium' : 'high';
  const rolesOf = (g: FunctionalZoneGroup): Role[] => [...new Set(g.roles.map((r) => r.role))].sort(lex) as Role[];

  // ---- room level -------------------------------------------------------------------------------------------------------------
  const al = alignmentOf(bodies, geometry.axisRad);
  if (al.count < 2) push({ id: 'vc:alignment.axes', status: 'not_applicable', measurements: [], evidenceStatus: 'unavailable', reason: 'not_applicable' });
  else {
    const ids = [...al.alignedIds, ...al.nearMissIds, ...al.deliberateIds];
    const divergent = al.nearMissIds.length > 0;
    push({ id: 'vc:alignment.axes', status: divergent ? 'divergent' : 'consistent', itemIds: ids,
      measurements: [{ name: 'alignedCount', value: al.alignedIds.length, unit: 'count' }, { name: 'nearMissCount', value: al.nearMissIds.length, unit: 'count' },
        { name: 'deliberateAngleCount', value: al.deliberateIds.length, unit: 'count' }, { name: 'maxNearMissDeg', value: al.maxNearMissDeg, unit: 'deg' },
        { name: 'sharedLinePairs', value: al.sharedLinePairs, unit: 'count' }],
      evidenceStatus: divergent ? 'provisional-recommendation' : 'objective', band: divergent ? 'outside' : 'inside',
      reference: { kind: 'standard', path: K.references.axisSnapDeg.path, value: K.references.axisSnapDeg.value },
      limitations: ['axis_is_longest_wall', ...(missing.length ? ['items_without_geometry_skipped'] : [])] });
  }

  const ns = negativeSpaceOf(bodies, room.floorPolygon);
  if (!ns) push({ id: 'vc:space.negative', status: 'not_applicable', measurements: [], evidenceStatus: 'unavailable', reason: 'not_applicable' });
  else {
    const over = ns.occupancy > K.provisional.occupancyMax.value;
    push({ id: 'vc:space.negative', status: over ? 'divergent' : 'observed', itemIds: bodies.filter((b) => b.floor && !b.rug).map((b) => b.id),
      measurements: [{ name: 'occupancy', value: ns.occupancy, unit: 'ratio' }, { name: 'occupiedM2', value: ns.occupiedM2, unit: 'm2' },
        { name: 'quadrantMaxShare', value: ns.quadrantMaxShare, unit: 'ratio' }],
      evidenceStatus: over ? 'provisional-recommendation' : 'objective', band: over ? 'outside' : 'inside',
      reference: { kind: 'renoda_provisional', path: 'visual-v1.provisional.occupancyMax', value: K.provisional.occupancyMax.value },
      limitations: ['footprint_overlaps_not_subtracted', 'no_free_space_raster_in_stage_1'] });
  }

  // ---- group level ------------------------------------------------------------------------------------------------------------
  const groups = [...hierarchy.groups].sort((a, b) => lex(a.id, b.id));
  const focalGroups: { g: FunctionalZoneGroup; focal: Piece }[] = [];
  for (const g of groups) {
    const anchors = g.anchorIds.flatMap((id) => byId.get(id) ?? []);
    const members = g.memberIds.flatMap((id) => byId.get(id) ?? []);
    const common = { groupIds: [g.id], zoneIds: zonesOf(g).map((z) => z.id), roles: rolesOf(g), confidence: confidenceOf(g) };
    const all = [...anchors, ...members];
    const anchor = anchors[0];
    const focalPiece = g.focalId ? pieces.get(g.focalId) : undefined;
    const focalBody = g.focalId ? byId.get(g.focalId) : undefined;
    const lacking = [...g.anchorIds, ...g.memberIds].filter((id) => missing.includes(id));
    if (lacking.length) {
      const ids = [...g.anchorIds, ...g.memberIds];
      const rules: VisualRuleId[] = ['vc:cohesion.group', 'vc:weight.distribution', 'vc:proportion.scale', ...(g.kind === 'sleeping' || prefs?.balance?.[g.id] ? ['vc:balance.symmetry' as const] : [])];
      for (const id of rules) push({ ...common, id, status: 'unmeasurable', itemIds: ids, measurements: [], evidenceStatus: 'unavailable', reason: 'missing_dimensions',
        confidence: 'low', limitations: ['group_member_without_geometry'] });
      continue;
    }
    if (!anchor || all.length < 2) continue;

    const co = cohesionOf(anchors, members);
    if (co) {
      const low = co.compactness < K.provisional.compactnessMin.value;
      const divergent = co.detachedIds.length > 0 || low;
      push({ ...common, id: 'vc:cohesion.group', status: divergent ? 'divergent' : 'consistent', itemIds: all.map((b) => b.id),
        measurements: [{ name: 'compactness', value: co.compactness, unit: 'ratio' }, { name: 'maxGapM', value: co.maxGapM, unit: 'm' },
          { name: 'detachedCount', value: co.detachedIds.length, unit: 'count' }],
        evidenceStatus: divergent ? 'provisional-recommendation' : 'objective', band: divergent ? 'outside' : 'inside',
        reference: { kind: 'internal_policy', path: K.references.relatedGapM.path, value: K.references.relatedGapM.value },
        limitations: ['rugs_excluded'] });
    }

    const w = weightOf(all, anchor, focalBody);
    if (w) {
      const centred = prefs?.weight === 'centred';
      const outside = centred && w.lateralFraction > K.provisional.centredLateralMax.value;
      const measurements: Measurement[] = [{ name: 'footprintM2', value: w.footprintM2, unit: 'm2' },
        ...(w.volumeM3 !== undefined ? [{ name: 'volumeM3', value: w.volumeM3, unit: 'm3' as const }] : []),
        { name: 'lateralOffsetM', value: w.lateralOffsetM, unit: 'm' }, { name: 'lateralFraction', value: w.lateralFraction, unit: 'ratio' }];
      push({ ...common, id: 'vc:weight.distribution', status: outside ? 'divergent' : 'observed', itemIds: all.filter((b) => !b.rug).map((b) => b.id), measurements,
        evidenceStatus: outside ? 'subjective-preference' : 'objective',
        ...(centred ? { preference: { intent: 'centred', basis: 'caller' as const }, band: outside ? 'outside' as const : 'inside' as const,
          reference: { kind: 'renoda_provisional' as const, path: 'visual-v1.provisional.centredLateralMax', value: K.provisional.centredLateralMax.value } } : {}),
        ...(w.volumeM3 === undefined ? { reason: 'volume_unmeasurable' as const, confidence: 'low' as const } : {}),
        limitations: ['proxy_not_mass', 'axis_is_anchor_facing', ...(w.volumeM3 === undefined ? ['volume_unmeasurable'] : []), ...(focalBody ? [] : ['no_focal_axis_origin_is_anchor'])] });
    }

    const prop = proportionOf(anchor, members);
    if (prop.length) push({ ...common, id: 'vc:proportion.scale', status: 'observed', itemIds: all.map((b) => b.id), evidenceStatus: 'objective',
      measurements: prop.flatMap((p) => [{ name: `lengthRatio:${p.id}`, value: p.lengthRatio, unit: 'ratio' as const }, { name: `areaRatio:${p.id}`, value: p.areaRatio, unit: 'ratio' as const }]),
      limitations: ['no_standard_limit'] });

    if (focalPiece && g.kind === 'seating') focalGroups.push({ g, focal: focalPiece });

    // balance
    const preference = prefs?.balance?.[g.id];
    const side = new Map<string, -1 | 0 | 1>(members.map((m) => [m.id, sideOfAnchor(anchor, m)]));
    // Role-pattern symmetry is the registry bedside pattern only (sleeping group with bedside supports); any other mirror pair needs a caller preference.
    const bedsidePattern = g.kind === 'sleeping';
    const callerSymmetric = preference === 'symmetric';
    const eligible = (a: Body, b: Body) => (bedsidePattern && bedside(a) && bedside(b)) || (callerSymmetric && (a.slug === b.slug || (bedside(a) && bedside(b))));
    const cands = members.filter((m) => !m.rug && side.get(m.id) !== 0);
    const options = cands.filter((a) => side.get(a.id) === -1).flatMap((a) => cands.filter((b) => side.get(b.id) === 1 && eligible(a, b)).map((b) => ({ a, b, r: mirrorOf(anchor, a, b) })))
      .sort((x, y) => x.r.positionResidualM - y.r.positionResidualM || lex(x.a.id, y.a.id) || lex(x.b.id, y.b.id));
    const pairs: [Body, Body][] = [];
    const used = new Set<string>();
    for (const o of options) if (!used.has(o.a.id) && !used.has(o.b.id)) { pairs.push([o.a, o.b]); used.add(o.a.id); used.add(o.b.id); }
    pairs.sort((x, y) => lex(x[0].id, y[0].id));
    const implied = pairs.length > 0;
    if (preference === 'asymmetric') {
      push({ ...common, id: 'vc:balance.symmetry', status: 'observed', itemIds: all.map((b) => b.id), measurements: [], evidenceStatus: 'subjective-preference',
        preference: { intent: 'asymmetric', basis: 'caller' }, limitations: ['asymmetry_requested_not_judged'] });
    } else if (!implied && preference !== 'symmetric') {
      push({ ...common, id: 'vc:balance.symmetry', status: 'not_applicable', itemIds: all.map((b) => b.id), measurements: [], evidenceStatus: 'unavailable', reason: 'no_symmetry_intent' });
    } else if (!implied) {
      push({ ...common, id: 'vc:balance.symmetry', status: 'unmeasurable', itemIds: all.map((b) => b.id), measurements: [], evidenceStatus: 'unavailable', reason: 'no_pair',
        preference: { intent: 'symmetric', basis: 'caller' } });
    } else {
      for (const [a, b] of pairs) {
        const m = mirrorOf(anchor, a, b);
        const bad = m.positionResidualM > K.provisional.symmetryPositionM.value || m.sizeResidualRatio > K.provisional.symmetrySizeRatio.value
          || m.facingResidualDeg > K.references.orientationDeg.value;
        push({ ...common, id: 'vc:balance.symmetry', status: bad ? 'divergent' : 'consistent', itemIds: [anchor.id, a.id, b.id],
          measurements: [{ name: 'positionResidualM', value: m.positionResidualM, unit: 'm' }, { name: 'sizeResidualRatio', value: m.sizeResidualRatio, unit: 'ratio' },
            { name: 'facingResidualDeg', value: m.facingResidualDeg, unit: 'deg' }],
          evidenceStatus: bad ? 'provisional-recommendation' : 'objective', band: bad ? 'outside' : 'inside',
          preference: { intent: 'symmetric', basis: callerSymmetric ? 'caller' : 'role_pattern' },
          reference: { kind: 'renoda_provisional', path: 'visual-v1.provisional.symmetryPositionM', value: K.provisional.symmetryPositionM.value },
          limitations: ['mirror_about_anchor_axis'] });
      }
    }
  }

  // focal
  if (!focalGroups.length) push({ id: 'vc:focal.organisation', status: 'unmeasurable', measurements: [], evidenceStatus: 'unavailable', reason: 'no_focal',
    limitations: ['registry_knows_tv_focals_only'] });
  for (const { g, focal } of focalGroups) {
    const seats = g.roles.filter((r) => r.role === 'viewerSeat' || r.role === 'conversationSeat').flatMap((r) => pieces.get(r.nodeId) ?? []);
    const f = focalOf(seats, focal);
    const common = { groupIds: [g.id], zoneIds: zonesOf(g).map((z) => z.id), roles: rolesOf(g), confidence: confidenceOf(g) };
    if (!f) { push({ ...common, id: 'vc:focal.organisation', status: 'unmeasurable', measurements: [], evidenceStatus: 'unavailable', reason: 'no_group' }); continue; }
    const others = focalGroups.filter((o) => o.focal.item.id !== focal.item.id);
    const seps = others.map((o) => bearingSeparationDeg(seats[0]!.c, focal.c, o.focal.c));
    const competing = seps.some((s) => s <= K.references.focalConeDeg.value);
    push({ ...common, id: 'vc:focal.organisation', status: competing ? 'divergent' : 'observed', itemIds: [focal.item.id, ...f.seatIds],
      measurements: [{ name: 'maxSeatAngleDeg', value: f.maxSeatAngleDeg, unit: 'deg' }, { name: 'seatSpreadDeg', value: f.seatSpreadDeg, unit: 'deg' },
        { name: 'focalCount', value: others.length + 1, unit: 'count' }, ...(seps.length ? [{ name: 'minFocalSeparationDeg', value: Math.min(...seps), unit: 'deg' as const }] : [])],
      evidenceStatus: competing ? 'provisional-recommendation' : 'objective', band: competing ? 'outside' : 'inside',
      reference: { kind: 'standard', path: K.references.focalConeDeg.path, value: K.references.focalConeDeg.value }, limitations: ['tv_focals_only'] });
  }

  // rhythm
  const rhythms = rhythmOf(bodies);
  if (!rhythms.length) push({ id: 'vc:rhythm.repetition', status: 'not_applicable', measurements: [], evidenceStatus: 'unavailable', reason: 'not_applicable' });
  for (const r of rhythms) {
    const regular = prefs?.rhythm === 'regular';
    const bad = regular && r.gapCv > K.provisional.rhythmGapCvMax.value;
    push({ id: 'vc:rhythm.repetition', status: bad ? 'divergent' : 'observed', itemIds: r.itemIds,
      measurements: [{ name: 'gapCv', value: r.gapCv, unit: 'ratio' }, { name: 'meanSpacingM', value: r.meanSpacingM, unit: 'm' }, { name: 'repeatCount', value: r.itemIds.length, unit: 'count' }],
      evidenceStatus: bad ? 'subjective-preference' : 'objective',
      ...(regular ? { preference: { intent: 'regular', basis: 'caller' as const }, band: bad ? 'outside' as const : 'inside' as const,
        reference: { kind: 'renoda_provisional' as const, path: 'visual-v1.provisional.rhythmGapCvMax', value: K.provisional.rhythmGapCvMax.value } } : {}),
      limitations: ['category_slug_grouping'] });
  }

  // appearance availability (tags only)
  const ids = input.scene.items.map((i) => i.id).sort(lex);
  const av = appearanceAvailability(ids, input.appearance);
  if (av.withAny === 0) push({ id: 'vc:appearance.availability', status: 'unmeasurable', measurements: [{ name: 'itemsWithTags', value: 0, unit: 'count' }],
    evidenceStatus: 'unavailable', reason: 'no_appearance_data', itemIds: [], limitations: ['catalogue_tags_unverified', 'no_colour_texture_lighting_data'] });
  else push({ id: 'vc:appearance.availability', status: 'observed', itemIds: av.itemIdsWithTags, evidenceStatus: 'objective',
    measurements: [{ name: 'itemsWithTags', value: av.withAny, unit: 'count' }, { name: 'itemsTotal', value: av.itemCount, unit: 'count' },
      { name: 'withMaterials', value: av.byField.materials, unit: 'count' }, { name: 'withColours', value: av.byField.colours, unit: 'count' },
      { name: 'withStyleTags', value: av.byField.styleTags, unit: 'count' }, { name: 'sharedTagValues', value: av.sharedTags.materials.length + av.sharedTags.colours.length + av.sharedTags.styleTags.length, unit: 'count' }],
    limitations: ['catalogue_tags_unverified', 'no_harmony_or_style_compatibility_inference'] });

  const byDimension: Partial<Record<VisualDimension, Record<ObservationStatus, number>>> = {};
  for (const o of out) {
    const row = byDimension[o.dimension] ??= { observed: 0, consistent: 0, divergent: 0, not_applicable: 0, unmeasurable: 0 };
    row[o.status]++;
  }
  const report: VisualCompositionReport = { version: K.version, knowledgeHash: K.hash, baseHash: K.baseHash, spatialHash: K.spatialHash,
    graphHash: input.graph.hash, poseHash: poseHashOf(input.scene), observations: out, byDimension, missingDimensionIds: missing };
  if (cache) { deepFreeze(report); cache.setStage1(key, report); }
  return report;
}

function bedside(b: Body): boolean { return roleEntryOf(b.slug)?.supportClass === 'bedside'; }

/**
 * Stage 2: the existing spatial analysis and the 10 cm free-cell raster. Costly (tens to hundreds of ms), so callers use it on a few
 * finalists only. Keyed by scene, never reused across a pose change.
 */
export function spatialEvidenceOf(input: VisualCompositionInput, cache?: VisualCompositionCache): SpatialEvidence {
  const key = sceneKey(input, 'stage2');
  const hit = cache?.getStage2(key);
  if (hit) return hit;
  if (cache) cache.counters.stage2Count++;
  const room = effectiveRoom(input.room, input.scene);
  const report = analyzeFunctionalZoning({ room, scene: input.scene, products: input.products, graph: input.graph });
  const cells = densityCells(room, input.scene, input.products);
  const total = cells.free + cells.used;
  const value: SpatialEvidence = {
    spatialViolations: report.issues.filter((i) => i.status === 'violated').length,
    spatialUnmeasurable: report.issues.filter((i) => i.status === 'unmeasurable').length,
    rasterFreeFraction: total > 0 ? Math.round((cells.free / total) * 1e6) / 1e6 : undefined,
  };
  if (cache) cache.setStage2(key, Object.freeze(value));
  return value;
}
