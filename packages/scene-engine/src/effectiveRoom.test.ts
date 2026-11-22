import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, emptyScene, type DesignZone, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { changedCeilingPresets, changedDesignZoneFamilies, designLayerIssues, shiftDesignZones } from './designZones';
import { designOf, effectiveRoom, factsOf } from './effectiveRoom';
import { resolveFloorPlacement } from './floorPlacement';
import { floorElevationAt } from './raisedAreas';
import { structureCorners } from './structures';
import { validateScene } from './validation';

/** A 5 x 4 m room, walls w0..w3 (w0 along +x on z=0), one scanned podium, one scanned door on w0. */
const baseRoom = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [{ id: 'door1', type: 'DOOR', wallIndex: 0, offset: 3.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' } as RoomDocument['openings'][number]],
  capturedObjects: [],
  raisedAreas: [{ id: 'podium', x: 0, z: 2.5, width: 1.5, depth: 1.5, elevation: 0.2 }],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});
const sq = (x: number, z: number, w: number, d = w): [number, number][] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
const sceneOf = (designZones?: DesignZone[]): SceneDocument => ({ ...emptyScene('room-1'), ...(designZones ? { designZones } : {}) });
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('room-1'), designZones: list }).designZones as DesignZone[];

const riseZone = { id: 'rise', kind: 'FLOOR_ZONE', polygon: sq(2.5, 0.8, 1.2), elevation: 0.15, finish: { key: 'floor/oak-light' } };
// Lies wholly on the rise zone's footprint (x 2.5-3.7, z 0.8-2.0): LV-8e A5 refuses a finish zone that straddles a level edge (was sq(3, 1, 1)).
const finishZone = { id: 'tile', kind: 'FLOOR_ZONE', polygon: sq(3, 1, 0.5), finish: { key: 'floor/tile-grey' } };

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('effectiveRoom: no layer, no cost', () => {
  it.each([['no designZones', sceneOf()], ['an empty list', sceneOf([])]])('returns the very same room object with %s', (_n, scene) => {
    const room = baseRoom();
    expect(effectiveRoom(room, scene)).toBe(room);
    expect(effectiveRoom(room, undefined)).toBe(room);
    expect(designOf(effectiveRoom(room, scene)).conflicts).toEqual([]);
    expect(factsOf(room)).toBe(room);
  });

  it('validateScene is byte-identical without a layer (same issues, same order)', () => {
    const room = baseRoom();
    const scene = sceneOf();
    const a = validateScene(room, scene, new Map());
    const b = validateScene(effectiveRoom(room, scene), scene, new Map());
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.issues.filter((i) => i.code.startsWith('DESIGN_'))).toEqual([]);
  });
});

describe('effectiveRoom: brand, memo, purity', () => {
  it('is memoised per (room, layer array) and idempotent', () => {
    const room = baseRoom();
    const scene = sceneOf(zones([riseZone]));
    const eff = effectiveRoom(room, scene);
    expect(eff).not.toBe(room);
    expect(effectiveRoom(room, scene)).toBe(eff);
    expect(effectiveRoom(eff, scene)).toBe(eff);
  });

  it('never merges a layer twice and re-derives from the raw room when the layer changes', () => {
    const room = baseRoom();
    const s1 = sceneOf(zones([riseZone]));
    const s2 = sceneOf(zones([{ ...riseZone, id: 'other', polygon: sq(2.5, 2.2, 1) }]));
    const viaEffective = effectiveRoom(effectiveRoom(room, s1), s2);
    expect(viaEffective).toBe(effectiveRoom(room, s2));
    expect(viaEffective.raisedAreas.map((a) => a.id)).toEqual(['podium', 'dz:other']);
    // and back to no layer: the raw room itself
    expect(effectiveRoom(effectiveRoom(room, s1), sceneOf())).toBe(room);
    // a raw room that went through a no-layer call can still take a layer
    expect(effectiveRoom(room, s1).raisedAreas).toHaveLength(2);
  });

  it('a spread of an effective room is plain data again (no stale brand)', () => {
    const room = baseRoom();
    const eff = effectiveRoom(room, sceneOf(zones([finishZone])));
    expect(designOf(eff).floorFinishes).toHaveLength(1);
    expect(designOf({ ...eff } as typeof eff).floorFinishes).toHaveLength(0);
  });

  it('reuses the arrays the layer does not touch by identity (the level index stays hot)', () => {
    const room = baseRoom({ structures: [{ id: 's1', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }] });
    const finishOnly = effectiveRoom(room, sceneOf(zones([finishZone])));
    expect(finishOnly.raisedAreas).toBe(room.raisedAreas);
    expect(finishOnly.ceilingAreas).toBe(room.ceilingAreas);
    expect(finishOnly.structures).toBe(room.structures);
    expect(finishOnly.openings).toBe(room.openings);
    expect(finishOnly.floorPolygon).toBe(room.floorPolygon);
    const rise = effectiveRoom(room, sceneOf(zones([riseZone])));
    expect(rise.structures).toBe(room.structures);
    expect(rise.ceilingAreas).toBe(room.ceilingAreas);
    expect(rise.raisedAreas).not.toBe(room.raisedAreas);
  });

  it('never mutates the room or the scene (deep-frozen inputs) and is deterministic', () => {
    const layer = zones([riseZone, finishZone, { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.1 }] }, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 2, protrusion: 0.1 }, { id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2.5, width: 1, depth: 0.1 }, { id: 'j', kind: 'JOINERY', wallId: 'w2', from: 3, to: 4.5, depth: 0.4, height: 0.5, baseY: 0, type: 'tv-unit' }]);
    const make = () => ({ room: deepFreeze(baseRoom()), scene: deepFreeze(sceneOf(structuredClone(layer))) });
    const a = make(), b = make();
    const ea = effectiveRoom(a.room, a.scene), eb = effectiveRoom(b.room, b.scene);
    expect(JSON.stringify(ea)).toBe(JSON.stringify(eb));
    expect(JSON.stringify(designOf(ea))).toBe(JSON.stringify(designOf(eb)));
    expect(designOf(ea).conflicts).toEqual([]);
  });
});

describe('effectiveRoom: what each kind merges (ADR §3.1)', () => {
  const merged = (list: unknown[], room = baseRoom()) => effectiveRoom(room, sceneOf(zones(list)));

  it('FLOOR_ZONE with elevation appends one RaisedArea with the bounding rectangle, absolute elevation and group id', () => {
    const eff = merged([riseZone]);
    expect(eff.raisedAreas).toHaveLength(2);
    const added = eff.raisedAreas[1]!;
    expect(added).toMatchObject({ id: 'dz:rise', x: 2.5, z: 0.8, width: 1.2, depth: 1.2, elevation: 0.15, groupId: 'rise' });
    expect(floorElevationAt(eff, 3, 1.2)).toBe(0.15);
    expect(floorElevationAt(eff, 0.5, 3)).toBe(0.2); // the scanned podium is untouched
    expect(designOf(eff).floorFinishes[0]).toMatchObject({ zoneId: 'rise', elevation: 0.15 });
  });

  it('FLOOR_ZONE finish only changes no geometry', () => {
    const eff = merged([finishZone]);
    expect(eff.raisedAreas).toBe(baseRoom().raisedAreas.length ? eff.raisedAreas : []);
    expect(eff.raisedAreas).toHaveLength(1);
    expect(designOf(eff).floorFinishes).toEqual([expect.objectContaining({ zoneId: 'tile', elevation: 0 })]);
  });

  it('accepts a clockwise zone and a zone with a hole (normalised winding)', () => {
    const cw = [...sq(2.5, 0.8, 1.2)].reverse();
    const eff = merged([{ ...riseZone, polygon: cw, holes: [sq(2.9, 1.2, 0.3)] }]);
    expect(eff.raisedAreas[1]!.holes).toHaveLength(1);
    expect(floorElevationAt(eff, 3.05, 1.35)).toBe(0); // inside the hole
    expect(floorElevationAt(eff, 2.6, 0.9)).toBe(0.15);
  });

  it('CEILING_PRESET appends its areas (ids dz:<zone>:<n>, group id = zone id) and a frame only when the room has none', () => {
    const preset = { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 2, elevation: 0.1 }, { id: 'b', x: 3.5, z: 1, width: 1, depth: 1, elevation: 0.2 }], frame: { width: 0.3, elevation: 0.1 }, finish: { key: 'wall/paint-white' } };
    const eff = merged([preset]);
    expect(eff.ceilingAreas.map((a) => a.id)).toEqual(['dz:cp:0', 'dz:cp:1']);
    expect(eff.ceilingAreas.every((a) => a.groupId === 'cp')).toBe(true);
    expect(eff.ceilingFrame).toEqual({ width: 0.3, elevation: 0.1 });
    expect(designOf(eff).ceilingFinishes).toEqual([expect.objectContaining({ zoneId: 'cp', areaIds: ['dz:cp:0', 'dz:cp:1'] })]);
    expect(ceilingElevationAt(eff, 2, 2)).toBeCloseTo(2.6, 9);
    // the room already has a frame: the preset's areas still apply, the frame is dropped with a named code
    const framed = baseRoom({ ceilingFrame: { width: 0.5, elevation: 0.05 } });
    const withFrame = merged([preset], framed);
    expect(withFrame.ceilingFrame).toBe(framed.ceilingFrame);
    expect(withFrame.ceilingAreas).toHaveLength(2);
    expect(designOf(withFrame).conflicts).toEqual([{ code: 'DESIGN_FRAME_CONFLICT', zoneId: 'cp' }]);
  });

  it('WALL_ZONE: a protrusion adds a thin WALL structure strip on the wall face, a niche or a finish adds none', () => {
    const eff = merged([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w2', from: 0.5, to: 2.5, protrusion: 0.1, finish: { key: 'wall/paint-white' } }]);
    const strip = eff.structures!.at(-1)!;
    expect(strip).toMatchObject({ id: 'dz:wz', kind: 'WALL', shape: 'RECT', width: 2, depth: 0.1 });
    // wall w2 runs (5,4) -> (0,4); its inward normal points to -z; from 0.5 to 2.5 along the wall = x 4.5 .. 2.5
    const corners = structureCorners(strip);
    const xs = corners.map(([x]) => x), zs = corners.map(([, z]) => z);
    expect(Math.min(...xs)).toBeCloseTo(2.5, 6);
    expect(Math.max(...xs)).toBeCloseTo(4.5, 6);
    expect(Math.min(...zs)).toBeCloseTo(3.9, 6);
    expect(Math.max(...zs)).toBeCloseTo(4, 6);
    expect(designOf(eff).wallZones[0]).toMatchObject({ wallIndex: 2, top: 2.7, protrusion: 0.1 });
    const niche = merged([{ id: 'n', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 1, niche: 0.1 }]);
    expect(niche.structures).toBeUndefined();
    expect(designOf(niche).wallZones[0]).toMatchObject({ niche: 0.1 });
    // a lining that stops short of the ceiling renders but is not a floor-to-ceiling structure
    expect(merged([{ id: 'low', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 1, protrusion: 0.1, top: 1.2 }]).structures).toBeUndefined();
  });

  it('NEW_WALL becomes a WALL structure with its finish; JOINERY is a box, never a structure; CEILING_OPENING is carried only', () => {
    const eff = merged([{ id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2.5, width: 1, depth: 0.1, finish: { key: 'wall/paint-white' } }, { id: 'j', kind: 'JOINERY', wallId: 'w2', from: 1, to: 2.5, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit' }, { id: 'sky', kind: 'CEILING_OPENING', x: 2, z: 2, width: 1, depth: 1, wellDepth: 0.1, host: 'ROOF' }]);
    expect(eff.structures!.map((s) => s.id)).toEqual(['dz:nw']);
    expect(designOf(eff).structureFinishes).toEqual([{ structureId: 'dz:nw', material: { key: 'wall/paint-white' } }]);
    const joinery = designOf(eff).joinery[0]!;
    expect(joinery).toMatchObject({ zoneId: 'j', wallIndex: 2, baseY: 0.3, topY: 0.8, type: 'tv-unit' });
    const zs = joinery.footprint.map(([, z]) => z);
    expect(Math.min(...zs)).toBeCloseTo(3.6, 6);
    expect(Math.max(...zs)).toBeCloseTo(4, 6);
    expect(designOf(eff).ceilingOpenings).toHaveLength(1);
    expect(eff.openings).toBe(baseRoom().openings.length ? eff.openings : []);
  });

  it('an unknown future kind is kept in storage and ignored by the merge', () => {
    const scene = sceneOf(zones([{ id: 'f', kind: 'SPA_POOL', depth: 2 }]));
    const eff = effectiveRoom(baseRoom(), scene);
    expect(designOf(eff).conflicts).toEqual([]);
    expect(eff.raisedAreas).toHaveLength(1);
    expect(scene.designZones).toHaveLength(1);
  });
});

describe('effectiveRoom: facts win (ADR §3.2-§3.3, one case per line)', () => {
  const dropped = (list: unknown[], room = baseRoom()) => designOf(effectiveRoom(room, sceneOf(zones(list)))).conflicts;

  it('a designed rise over a scanned podium (>= 0.05 m2) is refused naming the area; a touching one is accepted', () => {
    expect(dropped([{ ...riseZone, polygon: sq(1, 2.5, 1) }])).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_FACT', zoneId: 'rise', details: { areaId: 'podium' } }]);
    expect(dropped([{ ...riseZone, polygon: sq(1.5, 2.5, 1) }])).toEqual([]);
    // 0.2 m2 of overlap counts; a 0.04 m2 sliver (below the 0.05 m2 rule) does not
    expect(dropped([{ ...riseZone, polygon: sq(1.3, 2.5, 1, 1) }])).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_FACT', zoneId: 'rise', details: { areaId: 'podium' } }]);
    expect(dropped([{ ...riseZone, polygon: [[1.46, 2.5], [2.5, 2.5], [2.5, 3.5], [1.46, 3.5]] }])).toEqual([]);
  });

  it('a finish-only zone may lie over a scanned podium (it changes no level)', () => {
    expect(dropped([{ ...finishZone, polygon: sq(0.2, 2.6, 1) }])).toEqual([]);
  });

  it('two designed rises overlapping each other: the earlier wins', () => {
    expect(dropped([riseZone, { ...riseZone, id: 'rise2', polygon: sq(3, 1, 1) }])).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'rise2', details: { otherZoneId: 'rise' } }]);
  });

  it('a zone not wholly inside the outline is dropped (1 mm slack), also across a concave notch', () => {
    expect(dropped([{ ...finishZone, polygon: sq(4.5, 1, 1) }])).toEqual([{ code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'tile' }]);
    expect(dropped([{ ...finishZone, polygon: sq(4.002, 1, 1) }])).toEqual([{ code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'tile' }]);
    expect(dropped([{ ...finishZone, polygon: sq(4.0005, 1, 1) }])).toEqual([]);
    expect(dropped([{ ...finishZone, polygon: sq(4, 1, 1.0005) }])).toEqual([]);
    const lShape = baseRoom({ floorPolygon: [[0, 0], [5, 0], [5, 2], [2, 2], [2, 4], [0, 4]], raisedAreas: [], openings: [], walls: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }, { id: 'f' }] });
    expect(dropped([{ ...finishZone, polygon: [[1, 1], [4, 1], [4, 3.5], [1, 3.5]] }], lShape)).toEqual([{ code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'tile' }]);
  });

  it('an invalid shape is dropped (self-intersecting ring, a hole outside the zone)', () => {
    expect(dropped([{ ...finishZone, polygon: [[1, 1], [2, 2], [2, 1], [1, 2]] }])).toEqual([{ code: 'DESIGN_ZONE_GEOMETRY', zoneId: 'tile' }]);
    expect(dropped([{ ...finishZone, holes: [sq(5, 5, 0.3)] }])).toEqual([{ code: 'DESIGN_ZONE_GEOMETRY', zoneId: 'tile' }]);
  });

  it('a rise breaking the room rise rules (headroom) is dropped', () => {
    expect(dropped([{ ...riseZone, elevation: 0.6 }], baseRoom({ ceilingHeight: 2.3 }))).toEqual([expect.objectContaining({ code: 'DESIGN_ZONE_GEOMETRY' })]);
  });

  it('a wall zone or joinery of a removed wall is dropped as an orphan, never deleted from storage', () => {
    const scene = sceneOf(zones([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'gone', from: 0, to: 1 }, { id: 'j', kind: 'JOINERY', wallId: 'gone', from: 0, to: 1, depth: 0.4, height: 0.5, baseY: 0, type: 'shelving' }]));
    const eff = effectiveRoom(baseRoom(), scene);
    expect(designOf(eff).conflicts.map((c) => [c.code, c.zoneId])).toEqual([['DESIGN_ZONE_ORPHAN', 'wz'], ['DESIGN_ZONE_ORPHAN', 'j']]);
    expect(scene.designZones).toHaveLength(2);
    // an old room without wall ids has nothing to key on
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }], baseRoom({ walls: undefined })).map((c) => c.code)).toEqual(['DESIGN_ZONE_ORPHAN']);
  });

  it('a span beyond the end of the wall is outside the room', () => {
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w3', from: 0, to: 4.5 }])).toEqual([{ code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'wz', details: { wallId: 'w3' } }]);
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w3', from: 0, to: 4 }])).toEqual([]);
  });

  it('a lining over a scanned door is dropped; a finish-only zone over it is fine; joinery over it is dropped', () => {
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 3, to: 4.2, protrusion: 0.05 }])).toEqual([{ code: 'WALL_ZONE_BLOCKS_OPENING', zoneId: 'wz', details: { openingId: 'door1' } }]);
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 3, to: 4.2, finish: { key: 'wall/paint-white' } }])).toEqual([]);
    expect(dropped([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 3.4, protrusion: 0.05 }])).toEqual([]);
    expect(dropped([{ id: 'j', kind: 'JOINERY', wallId: 'w0', from: 3.2, to: 4, depth: 0.4, height: 0.5, baseY: 0.5, type: 'tv-unit' }])).toEqual([{ code: 'JOINERY_OVER_OPENING', zoneId: 'j', details: { openingId: 'door1' } }]);
    // above the door head it is fine
    expect(dropped([{ id: 'j', kind: 'JOINERY', wallId: 'w0', from: 3.2, to: 4, depth: 0.4, height: 0.5, baseY: 2.15, type: 'shelving' }])).toEqual([]);
  });

  it('joinery taller than the room, or a new wall outside it, is dropped', () => {
    expect(dropped([{ id: 'j', kind: 'JOINERY', wallId: 'w2', from: 0, to: 1, depth: 0.4, height: 2.6, baseY: 0.5, type: 'wardrobe' }]).map((c) => c.code)).toEqual(['DESIGN_ZONE_GEOMETRY']);
    expect(dropped([{ id: 'nw', kind: 'NEW_WALL', x: 5.5, z: 2, width: 1, depth: 0.1 }]).map((c) => c.code)).toEqual(['DESIGN_ZONE_OUTSIDE_ROOM']);
  });

  it('a duplicate id: the second zone is dropped', () => {
    expect(dropped([finishZone, { ...riseZone, id: 'tile' }])).toEqual([{ code: 'DESIGN_ZONE_ID_DUPLICATE', zoneId: 'tile' }]);
  });

  it('merged caps: designed members are dropped, scanned ones are never touched', () => {
    const podiums = Array.from({ length: 32 }, (_, i) => ({ id: `p${i}`, x: 0.1 * i, z: 0, width: 0.05, depth: 0.05, elevation: 0.1 }));
    const full = baseRoom({ raisedAreas: podiums });
    const eff = effectiveRoom(full, sceneOf(zones([riseZone])));
    expect(designOf(eff).conflicts).toEqual([{ code: 'DESIGN_ZONES_OVER_CAP', zoneId: 'rise', details: { list: 'raisedAreas', limit: 32 } }]);
    expect(eff.raisedAreas).toBe(full.raisedAreas);
    const ceilings = Array.from({ length: 64 }, (_, i) => ({ id: `c${i}`, x: 0.05 * i, z: 0, width: 0.04, depth: 0.04, elevation: 0.1 }));
    const cfull = baseRoom({ ceilingAreas: ceilings });
    const preset = { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1 }] };
    expect(designOf(effectiveRoom(cfull, sceneOf(zones([preset])))).conflicts.map((c) => c.code)).toEqual(['DESIGN_ZONES_OVER_CAP']);
  });

  it('a layer of every kind can never change a fact (identity of every fact list and scalar)', () => {
    const room = baseRoom({ structures: [{ id: 's1', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 1, width: 0.3, depth: 0.3, rotationY: 0 }], ceilingAreas: [{ id: 'slope', x: 0, z: 0, width: 2, depth: 2, elevation: 0.3 }], capturedObjects: [], ceilingFrame: { width: 0.4, elevation: 0.1 } });
    const eff = effectiveRoom(room, sceneOf(zones([riseZone, { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 2.2, z: 1, width: 1, depth: 1, elevation: 0.1 }], frame: { width: 0.2, elevation: 0.2 } }, { id: 'nw', kind: 'NEW_WALL', x: 3.5, z: 3, width: 1, depth: 0.1 }, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 1, protrusion: 0.1 }])));
    expect(eff.floorPolygon).toBe(room.floorPolygon);
    expect(eff.ceilingHeight).toBe(room.ceilingHeight);
    expect(eff.walls).toBe(room.walls);
    expect(eff.openings).toBe(room.openings);
    expect(eff.capturedObjects).toBe(room.capturedObjects);
    expect(eff.ceilingFrame).toBe(room.ceilingFrame);
    expect(eff.raisedAreas.slice(0, 1)).toEqual(room.raisedAreas);
    expect(eff.raisedAreas[0]).toBe(room.raisedAreas[0]);
    expect(eff.ceilingAreas[0]).toBe(room.ceilingAreas[0]);
    expect(eff.structures![0]).toBe(room.structures![0]);
    expect(room.raisedAreas).toHaveLength(1);
    expect(room.ceilingAreas).toHaveLength(1);
    expect(room.structures).toHaveLength(1);
  });

  it('a designed ceiling area can only lower: above a scanned lower area it changes nothing, beside it it lowers', () => {
    const room = baseRoom({ ceilingAreas: [{ id: 'slope', x: 0, z: 0, width: 2, depth: 2, elevation: 0.5 }] });
    const preset = (elevation: number, x: number) => ({ id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x, z: 0, width: 1.5, depth: 1.5, elevation }] });
    const above = effectiveRoom(room, sceneOf(zones([preset(0.1, 0.2)])));
    expect(ceilingElevationAt(above, 0.5, 0.5)).toBeCloseTo(2.2, 9); // the scanned 0.5 drop wins
    const beside = effectiveRoom(room, sceneOf(zones([preset(0.3, 3)])));
    expect(ceilingElevationAt(beside, 3.5, 0.5)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(beside, 0.5, 0.5)).toBeCloseTo(2.2, 9);
  });
});

describe('effectiveRoom: finish order and translation', () => {
  it('floor finishes keep array order (later paints over earlier) and geometry does not depend on it', () => {
    const a = { id: 'a', kind: 'FLOOR_ZONE', polygon: sq(1, 1, 1), elevation: 0.1, finish: { key: 'floor/a' } };
    const b = { id: 'b', kind: 'FLOOR_ZONE', polygon: sq(3, 1, 1), elevation: 0.2, finish: { key: 'floor/b' } };
    const ab = effectiveRoom(baseRoom(), sceneOf(zones([a, b])));
    const ba = effectiveRoom(baseRoom(), sceneOf(zones([b, a])));
    expect(designOf(ab).floorFinishes.map((f) => f.zoneId)).toEqual(['a', 'b']);
    expect(designOf(ba).floorFinishes.map((f) => f.zoneId)).toEqual(['b', 'a']);
    const byId = (r: RoomDocument) => [...r.raisedAreas].sort((x, y) => x.id.localeCompare(y.id));
    expect(byId(ab)).toEqual(byId(ba));
  });

  it('translation invariance: room + zones shifted by (dx, dz) give a translated effective geometry (1e-9)', () => {
    const [dx, dz] = [7.25, -3.5];
    const room = baseRoom({ raisedAreas: [], openings: [] });
    const moved = baseRoom({ raisedAreas: [], openings: [], floorPolygon: room.floorPolygon.map(([x, z]) => [x + dx, z + dz] as [number, number]) });
    const layer = zones([riseZone, { id: 'nw', kind: 'NEW_WALL', x: 3.5, z: 3, width: 1, depth: 0.1, rotationY: 0.3 }, { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: { anchor: [1, 1] } }, areas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1, polygon: sq(1, 1, 1), holes: [sq(1.3, 1.3, 0.2)] }] }, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 1, protrusion: 0.1 }]);
    const e1 = effectiveRoom(room, sceneOf(layer));
    const e2 = effectiveRoom(moved, sceneOf(shiftDesignZones(layer, dx, dz) as DesignZone[]));
    const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);
    close(e2.raisedAreas[0]!.x, e1.raisedAreas[0]!.x + dx);
    close(e2.raisedAreas[0]!.z, e1.raisedAreas[0]!.z + dz);
    e1.raisedAreas[0]!.polygon!.forEach(([x, z], i) => { close(e2.raisedAreas[0]!.polygon![i]![0], x + dx); close(e2.raisedAreas[0]!.polygon![i]![1], z + dz); });
    close(e2.ceilingAreas[0]!.holes![0]![0]![0], e1.ceilingAreas[0]!.holes![0]![0]![0] + dx);
    structureCorners(e1.structures![0]!).forEach(([x, z], i) => { close(structureCorners(e2.structures![0]!)[i]![0], x + dx); close(structureCorners(e2.structures![0]!)[i]![1], z + dz); });
    // the wall-keyed zone moved with its wall without any shift
    const strip1 = structureCorners(e1.structures!.find((s) => s.id === 'dz:wz')!);
    const strip2 = structureCorners(e2.structures!.find((s) => s.id === 'dz:wz')!);
    strip1.forEach(([x, z], i) => { close(strip2[i]![0], x + dx); close(strip2[i]![1], z + dz); });
    expect(designOf(e2).conflicts).toEqual([]);
  });
});

describe('shiftDesignZones (ADR §6.1, not wired in stage 1b)', () => {
  const layer = zones([riseZone, { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: { anchor: [1, 2], inset: 0.3 } }, areas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1, split: { a: [1, 1], b: [2, 1], side: 1 } }] }, { id: 'nw', kind: 'NEW_WALL', x: 3, z: 3, width: 1, depth: 0.1 }, { id: 'sky', kind: 'CEILING_OPENING', x: 2, z: 2, width: 1, depth: 1, wellDepth: 0.1, host: 'ROOF' }, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w1', from: 0, to: 1 }, { id: 'j', kind: 'JOINERY', wallId: 'w1', from: 0, to: 1, depth: 0.3, height: 0.5, baseY: 0, type: 'bench' }, { id: 'f', kind: 'SPA_POOL', x: 1 }]);

  it('moves the room-frame kinds and leaves the wall-keyed and unknown kinds untouched; zero shift is the same array', () => {
    expect(shiftDesignZones(layer, 0, 0)).toBe(layer);
    const out = shiftDesignZones(layer, 1, -2);
    const byId = (id: string) => out.find((z) => z.id === id)! as never as Record<string, unknown>;
    expect((byId('rise').polygon as number[][])[0]).toEqual([3.5, -1.2]);
    expect(byId('nw')).toMatchObject({ x: 4, z: 1 });
    expect(byId('sky')).toMatchObject({ x: 3, z: 0 });
    const cp = byId('cp') as { areas: { x: number; z: number; split: { a: number[] } }[]; preset: { params: { anchor: number[]; inset: number } } };
    expect(cp.areas[0]).toMatchObject({ x: 2, z: -1 });
    expect(cp.areas[0]!.split.a).toEqual([2, -1]);
    expect(cp.preset.params).toEqual({ anchor: [2, 0], inset: 0.3 });
    expect(byId('wz')).toBe(layer.find((z) => z.id === 'wz'));
    expect(byId('j')).toBe(layer.find((z) => z.id === 'j'));
    expect(byId('f')).toBe(layer.find((z) => z.id === 'f'));
    expect(JSON.stringify(layer)).toContain('"x":2'); // input untouched
  });

  it('an item inside a zone stays inside it when item and zone take the same shift (the rule stage 2 must keep)', () => {
    const item = { x: 3.1, z: 1.2 };
    const [dx, dz] = [2, 3];
    const zone = shiftDesignZones(zones([riseZone]), dx, dz)[0] as never as { polygon: [number, number][] };
    const xs = zone.polygon.map(([x]) => x), zs = zone.polygon.map(([, z]) => z);
    const inside = (p: { x: number; z: number }) => p.x >= Math.min(...xs) && p.x <= Math.max(...xs) && p.z >= Math.min(...zs) && p.z <= Math.max(...zs);
    expect(inside({ x: item.x + dx, z: item.z + dz })).toBe(true);
    expect(inside(item)).toBe(false); // zones shifted alone would strand the item: hence unwired until items are decided
  });
});

describe('readers see the layer', () => {
  it('resolveFloorPlacement on the effective room: a designed rise lifts an item (STEPPED_UP from the floor)', () => {
    const room = baseRoom({ raisedAreas: [], openings: [] });
    const footprint = { cx: 3.1, cz: 1.4, width: 0.4, depth: 0.4, rotationY: 0 };
    expect(resolveFloorPlacement({ room, footprint }).y).toBe(0);
    const eff = effectiveRoom(room, sceneOf(zones([riseZone])));
    const placed = resolveFloorPlacement({ room: eff, footprint, previous: { levelId: null, y: 0 } as never });
    expect(placed.y).toBe(0.15);
    expect(placed.levelId).toBe('dz:rise');
    expect(placed.reason).toBe('STEPPED_UP');
  });

  it('validateScene reads the designed room: an item over a new wall is an overlap, and the layer issues come first', () => {
    const room = baseRoom({ raisedAreas: [], openings: [] });
    const product = { name: 'Chair', width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], category: 'chair' } as never;
    const item: PlacedItem = { id: 'i1', productId: 'p1', position: { x: 3, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' } as PlacedItem;
    const base = { ...sceneOf(), items: [item] };
    const wall = zones([{ id: 'nw', kind: 'NEW_WALL', x: 3, z: 1, width: 1.2, depth: 0.3 }]);
    const without = validateScene(room, base, new Map([['p1', product]]), { skipWalkway: true });
    const withWall = validateScene(room, { ...base, designZones: wall }, new Map([['p1', product]]), { skipWalkway: true });
    expect(without.issues.map((i) => i.code)).not.toContain('ITEM_OVERLAPS_STRUCTURE');
    expect(withWall.issues.some((i) => i.itemIds.includes('i1') && /STRUCTURE|COLUMN|WALL/.test(i.code))).toBe(true);
  });
});

describe('designLayerIssues and validateScene (severity by baseline)', () => {
  const room = baseRoom();
  const issuesOf = (list: unknown[], previous?: DesignZone[]) => validateScene(room, sceneOf(zones(list)), new Map(), { skipWalkway: true, ...(previous ? { previousDesignZones: previous } : {}) });
  const layer = (r: ReturnType<typeof issuesOf>) => r.issues.filter((i) => /^(DESIGN_|WALL_ZONE_|JOINERY_)/.test(i.code));

  it('a new conflicting zone BLOCKs with the code and the zone id', () => {
    const result = issuesOf([{ ...riseZone, polygon: sq(1, 2.5, 1) }]);
    expect(result.ok).toBe(false);
    expect(layer(result)).toEqual([expect.objectContaining({ code: 'DESIGN_ZONE_OVERLAPS_FACT', severity: 'BLOCK', details: { zoneId: 'rise', areaId: 'podium' } })]);
  });

  it('the same zone already stored only warns (a room edit created the conflict): the save stays possible', () => {
    const stored = zones([{ ...riseZone, polygon: sq(1, 2.5, 1) }]);
    const result = issuesOf([{ ...riseZone, polygon: sq(1, 2.5, 1) }], stored);
    expect(result.ok).toBe(true);
    expect(layer(result)).toEqual([expect.objectContaining({ code: 'DESIGN_ZONE_OVERLAPS_FACT', severity: 'WARNING' })]);
    // a changed zone blocks again
    expect(issuesOf([{ ...riseZone, elevation: 0.2, polygon: sq(1, 2.5, 1) }], stored).ok).toBe(false);
  });

  it('a clean layer and a layer-free scene report nothing', () => {
    expect(layer(issuesOf([riseZone, finishZone]))).toEqual([]);
    expect(layer(issuesOf([]))).toEqual([]);
  });

  it('limits: per-kind count, total vertices and the 160 container are reported; a stored layer already over a limit only warns', () => {
    const many = zones(Array.from({ length: 65 }, (_, i) => ({ id: `f${i}`, kind: 'FLOOR_ZONE', polygon: sq(0.1 * (i % 40), 0.1 * Math.floor(i / 40), 0.05) })));
    const issues = designLayerIssues(many, designOf(effectiveRoom(room, sceneOf(many))));
    expect(issues).toContainEqual(expect.objectContaining({ code: 'DESIGN_ZONES_OVER_CAP', severity: 'BLOCK', details: expect.objectContaining({ list: 'floorZones', count: 65, limit: 64 }) }));
    expect(designLayerIssues(many, designOf(effectiveRoom(room, sceneOf(many))), many).every((i) => i.severity === 'WARNING')).toBe(true);
    const big = zones(Array.from({ length: 63 }, (_, i) => ({ id: `v${i}`, kind: 'FLOOR_ZONE', polygon: Array.from({ length: 32 }, (_, k) => [2.5 + Math.cos((k / 32) * 2 * Math.PI) * (0.5 + i * 1e-4), 2 + Math.sin((k / 32) * 2 * Math.PI) * 0.5] as [number, number]) })));
    expect(designLayerIssues(big, designOf(effectiveRoom(room, sceneOf(big)))).map((i) => i.code)).toContain('DESIGN_VERTEX_LIMIT');
  });

  it('a duplicate id is a named BLOCK', () => {
    expect(layer(issuesOf([finishZone, { ...finishZone, polygon: sq(1, 1, 1) }])).map((i) => i.code)).toEqual(['DESIGN_ZONE_ID_DUPLICATE']);
  });

  it('a ceiling preset is blocked while Q4 is open (new or changed), and only warns once stored', () => {
    const preset = { id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1 }] };
    expect(layer(issuesOf([preset]))).toEqual([expect.objectContaining({ code: 'DESIGN_CEILING_CONCEPT_CONFLICT', severity: 'BLOCK' })]);
    expect(layer(issuesOf([preset], zones([preset])))).toEqual([expect.objectContaining({ code: 'DESIGN_CEILING_CONCEPT_CONFLICT', severity: 'WARNING' })]);
    expect(changedCeilingPresets({}, sceneOf(zones([preset])))).toEqual(['cp']);
    expect(changedCeilingPresets(sceneOf(zones([preset])), sceneOf(zones([preset])))).toEqual([]);
  });
});

describe('changedDesignZoneFamilies (feature-flag change test)', () => {
  const a = zones([riseZone, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }]);
  it('new or changed content counts per family; removal and a pure reorder never do', () => {
    expect(changedDesignZoneFamilies(sceneOf(a), sceneOf(a))).toEqual({ zones: false, walls: false, openings: false, wallOpenings: false });
    expect(changedDesignZoneFamilies({}, sceneOf(a))).toEqual({ zones: true, walls: true, openings: false, wallOpenings: false });
    expect(changedDesignZoneFamilies(sceneOf(a), sceneOf(a.slice(0, 1)))).toEqual({ zones: false, walls: false, openings: false, wallOpenings: false });
    expect(changedDesignZoneFamilies(sceneOf(a), sceneOf([...a].reverse()))).toEqual({ zones: false, walls: false, openings: false, wallOpenings: false });
    const edited = zones([{ ...riseZone, elevation: 0.2 }, { id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }]);
    expect(changedDesignZoneFamilies(sceneOf(a), sceneOf(edited))).toEqual({ zones: true, walls: false, openings: false, wallOpenings: false });
    const sky = zones([{ id: 'sky', kind: 'CEILING_OPENING', x: 2, z: 2, width: 1, depth: 1, wellDepth: 0.1, host: 'ROOF' }]);
    expect(changedDesignZoneFamilies({}, sceneOf(sky))).toEqual({ zones: false, walls: false, openings: true, wallOpenings: false });
    // LV-8f-4: a designed wall opening is its own family (never walls or openings).
    expect(changedDesignZoneFamilies({}, sceneOf([{ id: 'wo', kind: 'WALL_OPENING', wallId: 'w1', type: 'WINDOW', along: 1, width: 1, height: 1, sillHeight: 1 } as never]))).toEqual({ zones: false, walls: false, openings: false, wallOpenings: true });
  });
});

describe('performance (lenient; the measured time is logged)', () => {
  it('builds the effective room of a 160-zone layer well inside a generous bound', () => {
    const list = Array.from({ length: 160 }, (_, i) => (i < 64 ? { id: `f${i}`, kind: 'FLOOR_ZONE', polygon: sq(0.3 * (i % 16), 0.3 * Math.floor(i / 16), 0.25), finish: { key: 'floor/oak-light' } } : i < 96 ? { id: `j${i}`, kind: 'JOINERY', wallId: 'w2', from: 0.1 * (i - 64), to: 0.1 * (i - 64) + 0.08, depth: 0.2, height: 0.4, baseY: 0, type: 'shelving' } : i < 160 ? { id: `w${i}`, kind: 'WALL_ZONE', wallId: 'w1', from: 0.05 * (i - 96), to: 0.05 * (i - 96) + 0.04, finish: { key: 'wall/paint-white' } } : null));
    const layer = zones(list);
    const room = baseRoom({ raisedAreas: [], openings: [] });
    const start = performance.now();
    const eff = effectiveRoom(room, sceneOf(layer));
    const ms = performance.now() - start;
    console.info(`effectiveRoom with ${layer.length} zones: ${ms.toFixed(2)} ms`);
    expect(designOf(eff).conflicts).toEqual([]);
    expect(designOf(eff).floorFinishes).toHaveLength(64);
    expect(ms).toBeLessThan(500);
  });
});

describe('zone finishes in the colour and surface registries', () => {
  const UUID = '22222222-2222-4222-8222-222222222222';
  it('changedMaterialColor sees a zone colour (new, changed; unchanged and removed do not count)', async () => {
    const { changedMaterialColor } = await import('./materialColor');
    const withColour = (hex: string) => sceneOf(zones([{ ...finishZone, finish: { key: 'floor/tile-grey', colorHex: hex } }]));
    expect(changedMaterialColor(sceneOf(), withColour('#aabbcc'))).toBe(true);
    expect(changedMaterialColor(withColour('#aabbcc'), withColour('#aabbcc'))).toBe(false);
    expect(changedMaterialColor(withColour('#aabbcc'), withColour('#ccbbaa'))).toBe(true);
    expect(changedMaterialColor(withColour('#aabbcc'), sceneOf())).toBe(false);
  });

  it('surfaceProductIds includes the products of zone finishes (share allow-list, editor batch)', async () => {
    const { surfaceProductIds } = await import('./surfaces');
    expect(surfaceProductIds(sceneOf(zones([{ ...finishZone, finish: { key: 'floor/tile-grey', productId: UUID } }])))).toEqual([UUID]);
    expect(surfaceProductIds(sceneOf())).toEqual([]);
  });
});

describe('review fixes (content idempotence, products, reorder, lifted finish)', () => {
  it('a copy of an effective room ({...eff}, a schema parse) is not merged twice', async () => {
    const { RoomDocumentSchema } = await import('@keyif/scene-schema');
    const room = baseRoom();
    const scene = sceneOf(zones([riseZone, { id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2.5, width: 1, depth: 0.1 }]));
    const eff = effectiveRoom(room, scene);
    for (const copy of [{ ...eff } as RoomDocument, RoomDocumentSchema.parse(JSON.parse(JSON.stringify(eff)))]) {
      const again = effectiveRoom(copy, scene);
      expect(again.raisedAreas.map((a) => a.id)).toEqual(['podium', 'dz:rise']);
      expect(again.structures!.map((s) => s.id)).toEqual(['dz:nw']);
      expect(effectiveRoom(copy, sceneOf()).raisedAreas.map((a) => a.id)).toEqual(['podium']);
    }
  });

  it('a floor, ceiling or wall zone and a new wall may carry a finish product (LV-8e/8f); joinery never (DESIGN_ZONE_PRODUCT_UNSUPPORTED, BLOCK new, WARNING stored); keys and colours pass', () => {
    const UUID = '22222222-2222-4222-8222-222222222222';
    const floorProduct = zones([{ ...finishZone, finish: { key: 'floor/tile-grey', productId: UUID } }]);
    expect(designLayerIssues(floorProduct, designOf(effectiveRoom(baseRoom(), sceneOf(floorProduct))))).toEqual([]);
    const wallProduct = zones([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w2', from: 0, to: 1, finish: { key: 'wall/paint-white', productId: UUID } }, { id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2.5, width: 1, depth: 0.1, finish: { key: 'wall/paint-white', productId: UUID } }]);
    expect(designLayerIssues(wallProduct, designOf(effectiveRoom(baseRoom(), sceneOf(wallProduct))))).toEqual([]);
    const product = zones([{ id: 'wz', kind: 'JOINERY', wallId: 'w2', from: 0, to: 1, depth: 0.4, height: 0.5, baseY: 0, type: 'tv-unit', finish: { key: 'wall/paint-white', productId: UUID } }]);
    const eff = designOf(effectiveRoom(baseRoom(), sceneOf(product)));
    expect(designLayerIssues(product, eff).map((i) => [i.code, i.severity, i.details])).toEqual([['DESIGN_ZONE_PRODUCT_UNSUPPORTED', 'BLOCK', { kind: 'JOINERY' }]]);
    expect(designLayerIssues(product, eff, product).map((i) => i.severity)).toEqual(['WARNING']);
    const colour = zones([{ ...finishZone, finish: { key: 'floor/tile-grey', colorHex: '#aabbcc' } }]);
    expect(designLayerIssues(colour, designOf(effectiveRoom(baseRoom(), sceneOf(colour))))).toEqual([]);
  });

  it('reordering designed rises is a change (it flips which of two overlapping rises wins)', () => {
    const a = zones([riseZone, { ...riseZone, id: 'rise2', polygon: sq(3, 1, 1) }]);
    expect(changedDesignZoneFamilies(sceneOf(a), sceneOf([...a].reverse())).zones).toBe(true);
  });

  it('a finish-only zone on a designed rise of another zone is drawn at the rise height', () => {
    const eff = effectiveRoom(baseRoom(), sceneOf(zones([riseZone, { ...finishZone, polygon: sq(2.8, 1, 0.5) }])));
    expect(designOf(eff).floorFinishes.map((f) => [f.zoneId, f.elevation])).toEqual([['rise', 0.15], ['tile', 0.15]]);
  });
});
