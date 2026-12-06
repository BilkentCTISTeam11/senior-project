import type { RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../../effectiveRoom';
import { intersectMulti, multiArea, unionMulti, type MultiPoly2 } from '../../offsetRing';
import { polygonArea } from '../../polygon';
import { polygonIntersectionArea } from '../../stairOverlap';
import type { ProductDims } from '../../validation';
import type { IntendedEdge, RelationGraph } from '../graph/types';
import { USE_ZONE_LIMITS } from '../useZones';
import { measureCirculation, type CirculationOptions, type CirculationReport, type RoutePort } from './circulation';
import { measureConversation, type ConversationEvidence, type ConversationOptions } from './conversation';
import { spatialGeometry, type SpatialGeometry } from './geometry';
import { buildFunctionalHierarchy, type FunctionalHierarchy } from './hierarchy';
import { SPATIAL_KNOWLEDGE_V1 as K, spatialFinding, type SpatialFinding, type SpatialMeasure } from './knowledge';

export interface ZoneUseContext {
  readonly zoneIds: readonly [string, string];
  readonly timing: 'simultaneous' | 'alternating';
  readonly maxSharedAreaM2?: number;
}
export interface FunctionalZoningOptions {
  readonly circulation?: CirculationOptions;
  readonly conversation?: ConversationOptions;
  readonly zoneUse?: readonly ZoneUseContext[];
}
export interface FunctionalZoningInput {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
  readonly options?: FunctionalZoningOptions;
}
export interface UseIntrusion {
  readonly regionId: string;
  readonly blockers: readonly { readonly id: string; readonly areaM2: number }[];
  readonly outsideAreaM2: number;
  readonly finding: SpatialFinding;
}
export interface ZoneOverlap {
  readonly zoneIds: readonly [string, string];
  readonly timing: ZoneUseContext['timing'] | 'unknown';
  readonly basis: 'declared_regions' | 'activity_use';
  readonly sharedItemIds: readonly string[];
  readonly finding: SpatialFinding;
}
export interface SpatialSuggestionEvidence {
  readonly kind: 'design_suggestion';
  readonly knowledgeVersion: typeof K.version;
  readonly knowledgeHash: string;
  readonly graphHash: string;
  readonly ruleId: SpatialFinding['ruleId'];
  readonly itemIds: readonly string[];
  readonly zoneIds: readonly string[];
  readonly openingIds: readonly string[];
  readonly measurement: SpatialMeasure;
  readonly source: string;
  readonly limit?: SpatialFinding['limit'];
  readonly requiresApproval: true;
}
export interface FunctionalZoningReport {
  readonly knowledgeVersion: typeof K.version;
  readonly knowledgeHash: string;
  readonly hierarchy: FunctionalHierarchy;
  readonly relationships: readonly IntendedEdge[];
  readonly unresolvedAssignments: RelationGraph['unresolved'];
  readonly circulation: CirculationReport;
  readonly conversation: readonly ConversationEvidence[];
  readonly useIntrusions: readonly UseIntrusion[];
  readonly overlaps: readonly ZoneOverlap[];
  readonly issues: readonly SpatialFinding[];
  readonly suggestionEvidence: readonly SpatialSuggestionEvidence[];
}

const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const EPS_AREA = 1e-6;

function zoneOverlap(hierarchy: FunctionalHierarchy, contexts: readonly ZoneUseContext[]): ZoneOverlap[] {
  const region = (polygon: readonly Vec2[]): MultiPoly2 => [[polygon.map(([x, z]): Vec2 => [x, z])]];
  const regions = new Map<string, MultiPoly2 | null>(hierarchy.roomZones.map((zone) => [zone.id, zone.polygon ? region(zone.polygon) : null]));
  const inferred = new Set(hierarchy.activityZones.map(({ id }) => id));
  const items = new Map(hierarchy.activityZones.map(({ id, itemIds }) => [id, itemIds]));
  for (const zone of hierarchy.activityZones) {
    const strips = hierarchy.useRegions.filter(({ zoneIds }) => zoneIds.includes(zone.id));
    try {
      regions.set(zone.id, strips.length ? unionMulti(strips.map(({ polygon }) => region(polygon))) : null);
    } catch {
      regions.set(zone.id, null);
    }
  }
  const aliases = new Map(hierarchy.roomZones.map((zone) => [zone.sourceId, zone.id]));
  const canonical = (id: string) => aliases.get(id) ?? id;
  const pairs = new Map<string, { ids: [string, string]; context?: ZoneUseContext }>();
  const remember = (ids: [string, string], context?: ZoneUseContext) => {
    ids.sort(order);
    if (ids[0] === ids[1]) return;
    pairs.set(JSON.stringify(ids), { ids, context });
  };
  for (const source of [hierarchy.roomZones, hierarchy.activityZones]) source.forEach((zone, index) => {
    for (const other of source.slice(index + 1)) remember([zone.id, other.id]);
  });
  for (const context of contexts) remember([canonical(context.zoneIds[0]), canonical(context.zoneIds[1])], context);
  return [...pairs.values()].flatMap(({ ids, context }) => {
    const [a, b] = ids.map((id) => regions.get(id));
    const timing = context?.timing ?? 'unknown';
    const basis = ids.some((id) => inferred.has(id)) ? 'activity_use' : 'declared_regions';
    const sharedItemIds = (items.get(ids[0]) ?? []).filter((id) => items.get(ids[1])?.includes(id));
    const info = { zoneIds: ids, timing, basis, sharedItemIds } as const;
    const max = context?.maxSharedAreaM2;
    if (max !== undefined && (!Number.isFinite(max) || max < 0)) throw new RangeError('Invalid shared-area limit');
    let area: number | undefined;
    if (a && b) {
      try { area = multiArea(intersectMulti(a, b)); } catch { /* unresolved geometry */ }
    }
    if (area === undefined) return context ? [{ ...info, finding: spatialFinding({
      ruleId: 'zone:overlap', zoneIds: ids, itemIds: sharedItemIds, status: 'unmeasurable', evidence: 'missing', reason: 'no_region',
    }) }] : [];
    if (area <= EPS_AREA && !context) return [];
    const judged = timing === 'simultaneous' && max !== undefined;
    return [{ ...info, finding: spatialFinding({ ruleId: 'zone:overlap', zoneIds: ids, itemIds: sharedItemIds,
      status: timing === 'alternating' ? 'satisfied' : judged ? area > max + EPS_AREA ? 'violated' : 'satisfied' : 'observed',
      evidence: context ? 'caller_context' : 'geometry', measurement: { unit: 'm²', value: area },
      ...(judged ? { limit: { kind: 'max', value: max } } : {}),
      ...(timing === 'unknown' ? { reason: 'timing_unknown' } : {}) }) }];
  });
}

function useIntrusions(hierarchy: FunctionalHierarchy, geometry: SpatialGeometry): UseIntrusion[] {
  const groupsOf = new Map<string, string>();
  for (const group of hierarchy.groups) for (const itemId of [...group.anchorIds, ...group.memberIds]) groupsOf.set(itemId, group.id);
  const floorSolids = geometry.solids.filter(({ floorObstacle }) => floorObstacle);
  const polygon = hierarchy.room.floorPolygon;
  return hierarchy.useRegions.map((region) => {
    const group = groupsOf.get(region.itemId);
    const nearby = floorSolids.filter(({ id }) => id !== region.itemId &&
      (region.kind === 'chair_pullout' || group === undefined || groupsOf.get(id) !== group));
    const blockers = nearby.map((solid) => ({ id: solid.id, areaM2: polygonIntersectionArea(region.polygon, solid.polygon) }))
      .filter(({ areaM2 }) => areaM2 > EPS_AREA);
    const outsideAreaM2 = Math.max(0, polygonArea(region.polygon) - polygonIntersectionArea(region.polygon, polygon));
    // Largest independently measured intrusion, rather than a sum that double counts overlapping boxes.
    const peak = Math.max(outsideAreaM2, ...blockers.map(({ areaM2 }) => areaM2));
    const certain = geometry.missingFloorIds.length === 0;
    const finding = spatialFinding({ ruleId: 'use:intrusion', zoneIds: region.zoneIds,
      itemIds: [region.itemId, ...nearby.filter((solid) => solid.item && blockers.some((blocker) => blocker.id === solid.id)).map((solid) => solid.id)],
      evidence: certain ? 'renoda_provisional' : 'missing',
      status: certain ? peak > USE_ZONE_LIMITS.pairAreaM2 + EPS_AREA ? 'violated' : 'satisfied' : 'unmeasurable',
      ...(certain ? { measurement: { unit: 'm²', value: peak }, limit: { kind: 'max', value: USE_ZONE_LIMITS.pairAreaM2 } }
        : { reason: 'missing_geometry' }),
    });
    return { regionId: region.id, blockers, outsideAreaM2, finding };
  });
}

export function analyzeFunctionalZoning({ room: inputRoom, scene, products, graph, options = {} }: FunctionalZoningInput): FunctionalZoningReport {
  const room = effectiveRoom(inputRoom, scene);
  const geometry = spatialGeometry(room, scene, products);
  const hierarchy = buildFunctionalHierarchy({ room, scene, products, graph }, geometry.pieces);
  const activityPorts: RoutePort[] = [
    ...hierarchy.roomZones.map((zone): RoutePort => ({ id: zone.id, kind: 'activity', regions: zone.polygon ? [zone.polygon] : [],
      zoneIds: [zone.id], ...(zone.polygon ? {} : { unresolved: true }) })),
    ...hierarchy.activityZones.map((zone): RoutePort => ({
      id: zone.id, kind: 'activity', zoneIds: [zone.id], itemIds: zone.itemIds,
      regions: hierarchy.useRegions.filter((region) => region.zoneIds.includes(zone.id)).map((region) => region.polygon),
    })),
  ];
  const usePorts = hierarchy.useRegions.map((region): RoutePort => ({ ...region, kind: 'useRegion', regions: [region.polygon], itemIds: [region.itemId] }));
  const circulation = measureCirculation(room, scene, products, geometry, activityPorts, usePorts, options.circulation);
  const presentIds = new Set(scene.items.map(({ id }) => id));
  const conversation = hierarchy.activityZones.filter(({ activity }) => activity === 'conversation').map((zone) => {
    const ids = hierarchy.groups.filter((group) => zone.groupIds.includes(group.id))
      .flatMap((group) => group.roles.filter(({ role }) => role === 'conversationSeat').map(({ nodeId }) => nodeId));
    return measureConversation(zone.id, ids, geometry.pieces, presentIds, options.conversation ?? {});
  });
  const overlaps = zoneOverlap(hierarchy, options.zoneUse ?? []);
  const use = useIntrusions(hierarchy, geometry);
  const priority = { physical_observation: 0, functional: 1, ergonomic: 2, user_preference: 3 } as const;
  const issues = [
    ...circulation.openings.flatMap(({ checks }) => checks),
    ...circulation.connections.map(({ finding }) => finding),
    ...conversation.flatMap(({ checks }) => checks),
    ...overlaps.map(({ finding }) => finding),
    ...use.map(({ finding }) => finding),
  ].filter(({ status }) => status === 'violated' || status === 'unmeasurable')
    .sort((a, b) => Number(a.status === 'unmeasurable') - Number(b.status === 'unmeasurable')
      || priority[a.tier] - priority[b.tier] || order(a.ruleId, b.ruleId));
  const suggestionEvidence: SpatialSuggestionEvidence[] = issues.flatMap((issue) => issue.status === 'violated' && issue.measurement
    ? [{ kind: 'design_suggestion', knowledgeVersion: K.version, knowledgeHash: K.hash, graphHash: graph.hash, ruleId: issue.ruleId,
      itemIds: issue.itemIds, zoneIds: issue.zoneIds, openingIds: issue.openingIds, measurement: issue.measurement, source: issue.source,
      ...(issue.limit ? { limit: issue.limit } : {}), requiresApproval: true }]
    : []);
  return { knowledgeVersion: K.version, knowledgeHash: K.hash, hierarchy,
    relationships: graph.edges.filter(({ status }) => status === 'bound'), unresolvedAssignments: graph.unresolved,
    circulation, conversation, useIntrusions: use, overlaps, issues, suggestionEvidence };
}
