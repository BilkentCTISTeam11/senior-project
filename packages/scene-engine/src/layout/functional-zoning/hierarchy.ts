import {
  DESIGN_ID_PREFIX, isDesignZoneOfKind, type RoomDocument, type RoomZone, type SceneDocument, type Vec2,
} from '@keyif/scene-schema';
import type { DesignZoneIssue } from '../../designZones';
import { designOf, effectiveRoom, type DesignRoom } from '../../effectiveRoom';
import { validatePolygon } from '../../polygon';
import type { ProductDims } from '../../validation';
import { resolveZones, zoneAt } from '../../zones';
import { buildPieces, type Piece } from '../graph/measures';
import { roleEntryOf } from '../graph/registry';
import type { GraphGroup, RelationGraph, Role, RoleAssignment } from '../graph/types';
import { buildUseRegions, type ItemFootprint, type UnavailableRegion, type UseRegion } from './use-regions';

export type { ItemFootprint, UnavailableRegion, UseRegion, UseRegionKind } from './use-regions';

export type Activity = GraphGroup['kind'] | 'tv' | 'conversation' | 'storage';

export type ActivityProvenance =
  | { readonly source: 'graph_group'; readonly groupId: string }
  | { readonly source: 'graph_intent'; readonly groupId: string; readonly intent: 'conversation' }
  | { readonly source: 'graph_focal'; readonly groupId: string; readonly focalId: string }
  | { readonly source: 'graph_role'; readonly itemId: string; readonly role: 'storage' };

export interface ActivityZone {
  readonly id: string;
  readonly activity: Activity;
  readonly itemIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly roomZoneIds: readonly string[];
  readonly provenance: ActivityProvenance;
  readonly confidence: 'explicit' | 'registry' | 'heuristic';
  readonly extent: { readonly footprintIds: readonly string[]; readonly useRegionIds: readonly string[] };
}

export interface FunctionalZoneGroup {
  readonly id: string;
  readonly kind: GraphGroup['kind'];
  readonly anchorIds: readonly string[];
  readonly memberIds: readonly string[];
  readonly roles: readonly Readonly<RoleAssignment>[];
  readonly zoneIds: readonly string[];
  readonly focalId?: string;
}

export interface ExplicitRoomZone {
  readonly id: string;
  readonly sourceId: string;
  readonly name: string;
  readonly roomType: RoomZone['roomType'];
  readonly provenance: RoomZone['source'];
  readonly polygon: readonly Vec2[] | null;
  readonly resolutionStatus: 'stored_geometry' | 'resolved' | 'unresolved';
  readonly resolutionReason?: string;
  readonly itemIds: readonly string[];
}

export interface DesignZoneAnnotation {
  readonly id: string;
  readonly sourceId: string;
  readonly kind: string;
  readonly name?: string;
  readonly provenance: 'design_layer';
  readonly polygon: readonly Vec2[] | null;
  readonly holes: readonly (readonly Vec2[])[];
  readonly issues: readonly DesignZoneIssue['code'][];
}

export interface UnassignedItem {
  readonly itemId: string;
  readonly role: Role | null;
  readonly reason: 'unknown_role' | 'ungrouped' | 'missing_graph_role';
  readonly assignment?: Readonly<RoleAssignment>;
}

export interface FunctionalHierarchy {
  readonly room: { readonly id: string; readonly floorPolygon: readonly Vec2[] };
  readonly graphHash: string;
  readonly activityZones: readonly ActivityZone[];
  readonly groups: readonly FunctionalZoneGroup[];
  readonly roomZones: readonly ExplicitRoomZone[];
  readonly designZones: readonly DesignZoneAnnotation[];
  readonly unassigned: readonly UnassignedItem[];
  readonly footprints: readonly ItemFootprint[];
  readonly useRegions: readonly UseRegion[];
  readonly unavailable: readonly UnavailableRegion[];
}

export interface FunctionalHierarchyInput {
  readonly room: RoomDocument;
  readonly scene: SceneDocument;
  readonly products: ReadonlyMap<string, ProductDims>;
  readonly graph: RelationGraph;
}

const compareId = (a: { readonly id: string }, b: { readonly id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const roomZoneId = (id: string): string => `room-zone:${id}`;

function annotations(room: DesignRoom, scene: SceneDocument): DesignZoneAnnotation[] {
  const design = designOf(room);
  return (scene.designZones ?? []).map((zone): DesignZoneAnnotation => {
    const issues = design.conflicts.filter((issue) => issue.zoneId === zone.id).map((issue) => issue.code).sort();
    const floor = design.floorFinishes.find(({ zoneId }) => zoneId === zone.id);
    const ceiling = design.ceilingZones.find(({ zoneId }) => zoneId === zone.id);
    const rise = room.raisedAreas.find(({ id }) => id === `${DESIGN_ID_PREFIX}${zone.id}`);
    const aperture = design.ceilingOpenings.find(({ id }) => id === zone.id);
    const obstacle = design.obstacles.find(({ zoneId }) => zoneId === zone.id);
    const floorAnnotation = isDesignZoneOfKind(zone, 'FLOOR_ZONE') && !issues.length ? zone : undefined;
    const area = floor ?? ceiling ?? rise ?? floorAnnotation;
    return {
      id: `design-zone:${zone.id}`, sourceId: zone.id, kind: zone.kind,
      ...(typeof zone.name === 'string' ? { name: zone.name } : {}),
      provenance: 'design_layer', polygon: area?.polygon ?? aperture?.polygon ?? obstacle?.footprint ?? null,
      holes: area?.holes ?? [], issues,
    };
  }).sort(compareId);
}

function groupActivities(graph: RelationGraph, group: GraphGroup, roles: readonly RoleAssignment[]): ActivityProvenance[] {
  if (group.kind !== 'seating') return [{ source: 'graph_group', groupId: group.id }];
  const activities: ActivityProvenance[] = [];
  const focal = group.focalId === undefined ? undefined : graph.nodes.find((node) => node.id === group.focalId);
  if (focal && roleEntryOf(focal.slug)?.focalKind === 'tv') {
    activities.push({ source: 'graph_focal', groupId: group.id, focalId: focal.id });
  }
  if (graph.intent.seatingIntent === 'conversation' && roles.some(({ role }) => role === 'conversationSeat')) {
    activities.push({ source: 'graph_intent', groupId: group.id, intent: 'conversation' });
  }
  return activities.length ? activities : [{ source: 'graph_group', groupId: group.id }];
}

function activityOf(provenance: ActivityProvenance, group: GraphGroup): Activity {
  switch (provenance.source) {
    case 'graph_group': return group.kind;
    case 'graph_intent': return provenance.intent;
    case 'graph_focal': return 'tv';
    case 'graph_role': return provenance.role;
  }
}

function authoredRoomZones(room: DesignRoom, scene: SceneDocument): ExplicitRoomZone[] {
  const authored = room.zones ?? [];
  const floor = room.floorPolygon;
  const resolved = resolveZones(floor, authored);
  return authored.map((zone, index): ExplicitRoomZone => {
    // Later invalid proposals do not hide a split that already resolves from its own prefix.
    const prefix = !resolved.ok && zone.split ? resolveZones(floor, authored.slice(0, index + 1)) : resolved;
    const effective = prefix.ok ? prefix.zones[index] : undefined;
    const usableProposal = !zone.split && zone.polygon.every((point) => point.every(Number.isFinite))
      && !validatePolygon(zone.polygon).length;
    const measured = effective ?? (usableProposal ? zone : undefined);
    const itemIds = measured ? scene.items.filter(({ position }) =>
      Number.isFinite(position.x) && Number.isFinite(position.z)
      && zoneAt(floor, [measured], [position.x, position.z]) !== null,
    ).map(({ id }) => id).sort() : [];
    return {
      id: roomZoneId(zone.id), sourceId: zone.id, name: measured?.name ?? zone.name, roomType: zone.roomType,
      provenance: zone.source, polygon: measured?.polygon ?? null, itemIds,
      resolutionStatus: effective ? 'resolved' : measured ? 'stored_geometry' : 'unresolved',
      ...(resolved.ok ? {} : { resolutionReason: prefix.ok ? resolved.reason : prefix.reason }),
    };
  }).sort(compareId);
}

/** Copy output data before freezing, including polygons originating in the caller's room and scene. */
function frozenCopy<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const copy = Array.isArray(value) ? value.map(frozenCopy)
    : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, frozenCopy(child)]));
  return Object.freeze(copy) as T;
}

/** Derives a room view from existing graph bindings and the current scene geometry. */
export function buildFunctionalHierarchy(input: FunctionalHierarchyInput, observedPieces?: ReadonlyMap<string, Piece>): FunctionalHierarchy {
  const { scene, products, graph } = input;
  const room = effectiveRoom(input.room, scene);
  const pieces = observedPieces ?? buildPieces(scene, room, products);
  const roomZones = authoredRoomZones(room, scene);
  const roomsFor = (ids: readonly string[]): string[] =>
    roomZones.filter((zone) => ids.some((id) => zone.itemIds.includes(id))).map(({ id }) => id);

  const assignments = new Map(graph.roles.map((role) => [role.nodeId, role]));
  const groupOf = new Map<string, GraphGroup>();
  const zones: Omit<ActivityZone, 'extent'>[] = [];
  const groups = [...graph.groups].sort(compareId).map((group): FunctionalZoneGroup => {
    const itemIds = [...new Set([...group.anchorIds, ...group.members.map((member) => member.nodeId)])].sort();
    for (const itemId of itemIds) groupOf.set(itemId, group);
    const roles = itemIds.flatMap((itemId) => {
      const assignment = assignments.get(itemId);
      return assignment ? [assignment] : [];
    });
    const roomZoneIds = roomsFor(group.anchorIds);
    const zoneIds = groupActivities(graph, group, roles).map((provenance) => {
      const activity = activityOf(provenance, group);
      const id = `activity:${group.id}:${activity}`;
      const confidence = provenance.source === 'graph_intent' ? 'explicit'
        : group.anchorIds.length && group.anchorIds.every((anchor) => assignments.get(anchor)?.confidence === 'registry')
          ? 'registry' : 'heuristic';
      zones.push({ id, activity, itemIds, groupIds: [group.id], roomZoneIds, provenance, confidence });
      return id;
    }).sort();
    return {
      id: group.id, kind: group.kind, anchorIds: group.anchorIds, memberIds: group.members.map((member) => member.nodeId),
      roles, zoneIds, ...(group.focalId === undefined ? {} : { focalId: group.focalId }),
    };
  });

  const placedIds = new Set(scene.items.map((item) => item.id));
  const itemIds = [...new Set([...placedIds, ...graph.nodes.map((node) => node.id)])].sort();
  const unassigned: UnassignedItem[] = [];
  for (const itemId of itemIds) {
    if (groupOf.has(itemId)) continue;
    const assignment = assignments.get(itemId);
    if (assignment?.role === 'storage' && assignment.groupId === undefined) {
      zones.push({
        id: `activity:item:${itemId}:storage`, activity: 'storage', itemIds: [itemId], groupIds: [],
        roomZoneIds: roomsFor([itemId]), provenance: { source: 'graph_role', itemId, role: 'storage' },
        confidence: assignment.confidence,
      });
      continue;
    }
    unassigned.push({
      itemId, role: assignment?.role ?? null,
      reason: assignment ? (assignment.role === 'unknown' ? 'unknown_role' : 'ungrouped') : 'missing_graph_role',
      ...(assignment ? { assignment } : {}),
    });
  }

  zones.sort(compareId);
  const zoneIdsOf = new Map<string, string[]>();
  for (const zone of zones) for (const itemId of zone.itemIds) {
    const ids = zoneIdsOf.get(itemId);
    if (ids) ids.push(zone.id);
    else zoneIdsOf.set(itemId, [zone.id]);
  }

  const geometry = buildUseRegions({
    room, placedIds, pieces, itemIds, zoneIdsOf, groupOf,
    roleOf: new Map(graph.roles.map(({ nodeId, role }) => [nodeId, role])),
  });
  const extentIds = (regions: readonly (ItemFootprint | UseRegion)[], zoneId: string): string[] =>
    regions.filter(({ zoneIds }) => zoneIds.includes(zoneId)).map(({ id }) => id);
  const activityZones = zones.map((zone): ActivityZone => ({
    ...zone,
    extent: { footprintIds: extentIds(geometry.footprints, zone.id), useRegionIds: extentIds(geometry.useRegions, zone.id) },
  }));
  return frozenCopy({
    room: { id: scene.roomId, floorPolygon: room.floorPolygon },
    graphHash: graph.hash, activityZones, groups, roomZones, designZones: annotations(room, scene), unassigned,
    ...geometry,
  });
}
