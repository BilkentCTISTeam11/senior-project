import type { RoomZone, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { zoneOverlapArea } from '../../zones';
import { bedSideAccessStrip } from '../bedroomScoring';
import { DESIGN_STANDARDS } from '../designStandards';
import { chairPulloutStripOf } from '../diningArchetypes';
import { chairAtTable, tableFrameOf } from '../diningMeasure';
import { diningAt, item, living, scene } from '../graph/kit.fixture';
import { graphOf, PRODUCTS, room } from '../graph/testKit';
import { buildFunctionalHierarchy } from './hierarchy';

const authored = (id: string, polygon: Vec2[]): RoomZone =>
  ({ id, name: id, source: 'USER', roomType: null, polygon });

describe('functional zoning hierarchy', () => {
  it('uses separate stable activity IDs for distinct groups of the same kind', () => {
    const items = [...diningAt('left-', 1.5, 2.5, 1), ...diningAt('right-', 4.5, 2.5, 1)];
    const graph = graphOf({ items });
    const base = { room: room(), scene: scene(items), products: PRODUCTS, graph };
    const hierarchy = buildFunctionalHierarchy(base);
    expect(hierarchy.activityZones).toHaveLength(2);
    for (const group of graph.groups) {
      const zone = hierarchy.activityZones.find(({ groupIds }) => groupIds.includes(group.id));
      expect(zone).toMatchObject({ activity: 'dining', confidence: 'registry', id: `activity:${group.id}:dining` });
      expect(zone?.itemIds).toEqual([...group.anchorIds, ...group.members.map(({ nodeId }) => nodeId)].sort());
      expect(zone?.extent.footprintIds).toEqual(zone?.itemIds.map((id) => `footprint:${id}`));
      expect(zone?.extent.useRegionIds.length).toBeGreaterThan(0);
    }
    expect(buildFunctionalHierarchy({ ...base, scene: scene([...items].reverse()) })).toStrictEqual(hierarchy);
  });

  it('shares a graph group and its region ids across evidenced activities', () => {
    const items = [...living(), item('guest', 'armchair', 4.05, 3.15, -Math.PI / 2)];
    const graph = graphOf({ items, intent: { seatingIntent: 'conversation' } });
    const hierarchy = buildFunctionalHierarchy({ room: room(), scene: scene(items), products: PRODUCTS, graph });
    const group = hierarchy.groups.find(({ kind }) => kind === 'seating')!;
    const zones = hierarchy.activityZones.filter(({ groupIds }) => groupIds.includes(group.id));
    expect(zones.map(({ activity, confidence }) => [activity, confidence])).toEqual([['conversation', 'explicit'], ['tv', 'registry']]);
    expect(zones[0]?.itemIds).toEqual(zones[1]?.itemIds);
    expect(zones[0]?.extent).toEqual(zones[1]?.extent);
    expect(group.roles).toEqual(graph.roles.filter((assignment) => assignment.groupId === group.id));
    expect(hierarchy.useRegions.find(({ itemId }) => itemId === 'sofa')?.zoneIds).toEqual(group.zoneIds);
  });

  it('keeps room zones, overlapping stored geometry and design annotations distinct', () => {
    const left = authored('left', [[0, 0], [4, 0], [4, 5], [0, 5]]);
    const right = authored('right', [[2, 0], [6, 0], [6, 5], [2, 5]]);
    const split: RoomZone = { ...authored('split', left.polygon), split: { a: [3, 0], b: [3, 5], side: 1 } };
    const items = [item('sofa', 'sofa', 3, 3)];
    const graph = graphOf({ items });
    const floor = room();
    const layer = { id: left.id, kind: 'FLOOR_ZONE' as const, polygon: left.polygon, elevation: 0.1 };
    const layout = { ...scene(items), designZones: [layer] };
    const hierarchy = buildFunctionalHierarchy({ room: { ...floor, zones: [left, right, split] }, scene: layout, products: PRODUCTS, graph });
    const [a, b, unresolved] = hierarchy.roomZones;
    expect(a).toMatchObject({ id: 'room-zone:left', sourceId: 'left', itemIds: ['sofa'], polygon: left.polygon, resolutionStatus: 'stored_geometry' });
    expect(b).toMatchObject({ id: 'room-zone:right', itemIds: ['sofa'], polygon: right.polygon, resolutionStatus: 'stored_geometry' });
    expect(a?.resolutionReason).toEqual(expect.any(String));
    expect(buildFunctionalHierarchy({
      room: { ...floor, zones: [left, right] }, scene: layout, products: PRODUCTS, graph,
    }).roomZones[0]?.resolutionReason).toBe('Zones overlap.');
    expect(zoneOverlapArea(a!.polygon!, b!.polygon!)).toBeGreaterThan(0);
    expect(unresolved).toMatchObject({ sourceId: 'split', resolutionStatus: 'unresolved', polygon: null, itemIds: [] });
    expect(hierarchy.designZones).toMatchObject([{ id: 'design-zone:left', sourceId: 'left', provenance: 'design_layer' }]);
    expect(hierarchy.activityZones[0]?.roomZoneIds).toEqual(['room-zone:left', 'room-zone:right']);
    expect(hierarchy.activityZones[0]?.activity).toBe('seating');
  });

  it('preserves unknown and unassigned items without inferring storage from footprint or proximity', () => {
    const items = [
      item('cabinet', 'wardrobe', 1, 1), item('loose-chair', 'chair', 2, 2), item('unknown', 'kids', 3, 3),
    ];
    const graph = graphOf({ items });
    const layout = scene([...items, item('scene-only', 'wardrobe', 4, 4)]);
    const hierarchy = buildFunctionalHierarchy({ room: room(), scene: layout, products: PRODUCTS, graph });
    expect(hierarchy.activityZones).toMatchObject([{ activity: 'storage', groupIds: [], itemIds: ['cabinet'] }]);
    expect(hierarchy.unassigned).toMatchObject([
      { itemId: 'loose-chair', reason: 'ungrouped' }, { itemId: 'scene-only', reason: 'missing_graph_role' },
      { itemId: 'unknown', role: 'unknown', reason: 'unknown_role' },
    ]);
    expect(hierarchy.footprints.find(({ itemId }) => itemId === 'scene-only')?.zoneIds).toEqual([]);
  });
});

describe('read-only functional geometry', () => {
  it('shares exact chair and bedside polygons while keeping separately measured footprints', () => {
    const [table, chair] = diningAt('d-', 2, 2, 1);
    const bed = item('bed', 'bed', 4, 3, Math.PI / 4);
    const items = [table!, chair!, bed];
    const graph = graphOf({ items });
    const plan = room();
    const layout = buildFunctionalHierarchy({ room: plan, scene: scene(items), products: PRODUCTS, graph });
    const tableDims = PRODUCTS.get(table!.productId)!;
    const chairDims = PRODUCTS.get(chair!.productId)!;
    const at = chairAtTable(chair!, chairDims, tableFrameOf(table!, tableDims, plan.floorPolygon), tableDims, plan.floorPolygon);
    expect(layout.useRegions.find(({ kind }) => kind === 'chair_pullout')).toMatchObject({
      itemId: chair!.id, provenance: 'chairPulloutM',
      polygon: chairPulloutStripOf(chair!, chairDims, at.travelM)(DESIGN_STANDARDS.dining.pulloutM.hard),
    });
    const sin = Math.sin(bed.rotationY), cos = Math.cos(bed.rotationY);
    expect(layout.useRegions.filter(({ kind }) => kind === 'bed_access').map(({ polygon }) => polygon)).toEqual(
      [-1, 1].map((sign) => bedSideAccessStrip([4, 3], bed.rotationY, PRODUCTS.get('bed')!, [cos, -sin], [sin, cos], sign)),
    );
    expect(layout.footprints).toHaveLength(3);
    expect(layout.unavailable).toContainEqual(expect.objectContaining({
      itemId: chair!.id, geometry: 'metadata', reason: 'unverified_chair_and_table_geometry',
    }));
  });

  it('exposes missing, zero-size and unplaced geometry and freezes only its own output', () => {
    const items = [item('sofa', 'sofa', 3, 3), item('bed', 'bed', 4, 4), item('rug', 'rug', 2, 2)];
    const graph = graphOf({ items });
    const products = new Map(PRODUCTS);
    products.set('sofa', { ...products.get('sofa')!, width: 0 });
    products.delete('rug');
    const plan = room();
    const hierarchy = buildFunctionalHierarchy({ room: plan, scene: scene([items[0]!, items[2]!]), products, graph });
    expect(hierarchy.footprints).toEqual([]);
    expect(hierarchy.useRegions).toEqual([]);
    expect(hierarchy.unavailable).toMatchObject([
      { itemId: 'bed', reason: 'unplaced' }, { itemId: 'rug', reason: 'missing_dimensions' },
      { itemId: 'sofa', reason: 'invalid_geometry' },
    ]);
    expect(Object.isFrozen(hierarchy)).toBe(true);
    expect(Object.isFrozen(hierarchy.room.floorPolygon[0])).toBe(true);
    expect(Object.isFrozen(hierarchy.groups[0]?.roles[0]?.evidence)).toBe(true);
    expect(Object.isFrozen(plan.floorPolygon[0])).toBe(false);
  });
});
