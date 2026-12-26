import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, emptyScene, type ElectricalPoint, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { effectiveRoom } from '../effectiveRoom';
import { collapseWall, deleteVertex, resolveWall, splitWall } from '../wallIds';
import { ELECTRICAL_KINDS, electricalKind } from './kinds';
import { electricalFace, electricalFaces, electricalPointFindings, electricalStepFinding, middleOfFreeStretch, moveAlongWall, placeOnWall, pointOnFace } from './points';

const room = (over: Partial<RoomDocument> = {}): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7,
    walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...over,
  });
const design = (designZones: unknown[] = []): SceneDocument => SceneDocumentSchema.parse({ ...emptyScene('room'), ...(designZones.length ? { designZones } : {}) });
const plain = design();
const point = (over: Partial<ElectricalPoint> = {}): ElectricalPoint => ({ id: 'p', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1.205, height: 0.4, ...over });
const inner = (over: object = {}) => ({ id: 's', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 2, depth: 0.1, rotationY: 0, ...over });
const found = (r: RoomDocument, scene: SceneDocument, ...points: ElectricalPoint[]) => Object.fromEntries(electricalPointFindings(r, scene, points));
const at = (r: RoomDocument, scene: SceneDocument, p: ElectricalPoint): Vec2 | null => {
  const face = electricalFace(r, scene, p.on);
  return face && (pointOnFace(face, p.along).map((n) => Math.round(n * 1e6) / 1e6 + 0) as Vec2);
};

describe('PRO-V2-12 kinds', () => {
  it('has a height that can be mounted and a block of its own for every kind', () => {
    const kinds = Object.entries(ELECTRICAL_KINDS);
    expect(new Set(kinds.map(([, k]) => k.symbol)).size).toBe(kinds.length);
    for (const [name, k] of kinds) {
      expect(k.height).toBeGreaterThan(0);
      expect(k.height).toBeLessThan(2.4);
      expect(k.switches > 0, name).toBe(k.group === 'SWITCH');
      expect(name.length).toBeLessThanOrEqual(32);
    }
  });
  it('says nothing about a kind it does not know', () => {
    expect(electricalKind('SOCKET')?.height).toBe(0.4);
    for (const kind of ['FLOOR_BOX', 'constructor', '__proto__']) expect(electricalKind(kind)).toBeNull();
  });
});

describe('PRO-V2-12 where a point stands', () => {
  it('uses the segment of resolveWall for every face, on both sides of a turned interior wall', () => {
    const r = room({ structures: [inner({ rotationY: Math.PI / 6 })] });
    const faces = electricalFaces(r, plain);
    expect(faces.map((f) => f.on)).toEqual([{ wallId: 'w0' }, { wallId: 'w1' }, { wallId: 'w2' }, { wallId: 'w3' }, { structureId: 's', side: 'A' }, { structureId: 's', side: 'B' }]);
    for (const face of faces) expect(face.segment).toEqual(resolveWall(r, face.on)!.segment);
  });

  it('`along` starts on the left of somebody who looks at the face, on side B of an interior wall on the right, at any angle', () => {
    for (const rotationY of [0, 0.4, Math.PI / 2, 2.5, -1.2]) {
      for (const face of electricalFaces(room({ structures: [inner({ rotationY })] }), plain)) {
        const { on, segment } = face;
        const [nx, nz] = segment.inwardNormal;
        // Looking against the normal, x to the right and z towards the reader of the plan: the right hand is at (nz, -nx).
        const startIsLeft = segment.dir[0] * nz - segment.dir[1] * nx > 0;
        expect(startIsLeft, JSON.stringify(on)).toBe(!('side' in on && on.side === 'B'));
        expect(pointOnFace(face, 0)).toEqual(segment.start);
        expect(moveAlongWall(room({ structures: [inner({ rotationY })] }), plain, point({ on, along: 0.5 }), 0.25).along).toBe(0.75);
      }
    }
  });

  it('places a point on the nearest face, in whole millimetres, on the side the pointer is on', () => {
    const r = room({ structures: [inner()] });
    expect(placeOnWall(r, plain, [1.20549, 0.2])).toEqual({ on: { wallId: 'w0' }, along: 1.205 });
    expect(placeOnWall(r, plain, [4.9, 1])).toEqual({ on: { wallId: 'w1' }, along: 1 });
    expect(placeOnWall(r, plain, [2, 2.2])).toEqual({ on: { structureId: 's', side: 'A' }, along: 0.5 });
    expect(placeOnWall(r, plain, [2, 1.8])).toEqual({ on: { structureId: 's', side: 'B' }, along: 0.5 });
    expect(placeOnWall(r, plain, [2.5, 1], 0.5)).toBeNull();
    expect(placeOnWall(room({ walls: undefined }), plain, [1, 0.2])).toBeNull();
  });

  it('moves along its wall and stops at the ends, also of a wall that is no whole number of millimetres long', () => {
    const r = room({ floorPolygon: [[0, 0], [5.00037, 0], [5.00037, 4], [0, 4]] });
    expect(moveAlongWall(r, plain, point(), 0.01).along).toBe(1.215);
    // It keeps the part of a millimetre that a wall of this length gives it.
    expect(moveAlongWall(r, plain, point({ along: 1.0034 }), 0.01).along).toBe(1.0134);
    expect(1.1 + 0.1).not.toBe(1.2);
    expect(moveAlongWall(r, plain, point({ along: 1.1 }), 0.1).along).toBe(1.2);
    expect(moveAlongWall(r, plain, point(), -9).along).toBe(0);
    expect(moveAlongWall(r, plain, point(), 9).along).toBe(5.00037);
    const lost = point({ on: { wallId: 'gone' } });
    expect(moveAlongWall(r, plain, lost, 1)).toBe(lost);
  });
});

describe('PRO-V2-12 a wall that changes', () => {
  const walls = ['w0', 'w1', 'w2', 'w3'].map((id) => ({ id }));
  const polygon: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
  const far = point({ id: 'far', along: 4.5 });

  it('shorter or longer: the point keeps its distance from the start, and one past the end has no place', () => {
    const short = room({ floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] });
    expect(at(short, plain, point())).toEqual([1.205, 0]);
    expect(found(short, plain, point(), far)).toEqual({ far: ['PAST_END'] });
    expect(found(room({ floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] }), plain, point(), far)).toEqual({});
  });
  it('turned: the point turns with it', () => {
    expect(at(room({ floorPolygon: [[0, 0], [4, 3], [0, 4], [-1, 2]] }), plain, point({ along: 2.5 }))).toEqual([2, 1.5]);
  });
  it('split: the part with the old start keeps the points, and they are not moved to the new wall', () => {
    const edit = splitWall(polygon, walls, 0, [2, 0], () => 'new');
    const split = room({ floorPolygon: edit.polygon, walls: edit.walls });
    expect(at(split, plain, point())).toEqual([1.205, 0]);
    expect(found(split, plain, point(), far)).toEqual({ far: ['PAST_END'] });
  });
  it('joined or deleted: the points of the wall that is gone are kept and have no place', () => {
    const split = splitWall(polygon, walls, 0, [2, 0], () => 'new');
    const joined = deleteVertex(split.polygon, split.walls, 1);
    const onNew = point({ id: 'n', on: { wallId: 'new' } });
    expect(found(room({ floorPolygon: joined.polygon, walls: joined.walls }), plain, point(), far, onNew)).toEqual({ n: ['NO_WALL'] });
    const gone = collapseWall(polygon, walls, 0);
    expect(found(room({ floorPolygon: gone.polygon, walls: gone.walls }), plain, point())).toEqual({ p: ['NO_WALL'] });
    expect(found(room(), plain, point({ on: { structureId: 's', side: 'A' } }))).toEqual({ p: ['NO_WALL'] });
  });
});

describe('PRO-V2-12 walls of the design', () => {
  const lining = { id: 'lin', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2.5, protrusion: 0.1, finish: { key: 'wall/paint-white' } };
  const wall = { id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2, width: 2, depth: 0.1, finish: { key: 'wall/paint-white' } };

  it('a lining from floor to ceiling is a structure of the room as designed, but a point on it names the room wall and stays without it', () => {
    const lined = design([lining]);
    expect(effectiveRoom(room(), lined).structures).toMatchObject([{ id: 'dz:lin', kind: 'WALL' }]);
    expect(electricalFaces(room(), lined).map((f) => f.on)).toEqual(['w0', 'w1', 'w2', 'w3'].map((wallId) => ({ wallId })));
    const placed = point({ ...placeOnWall(room(), lined, [1.205, 0.15])! });
    expect(placed).toEqual(point());
    expect(found(room(), lined, placed)).toEqual({});
    expect(found(room(), plain, placed)).toEqual({});
    expect(found(room(), lined, point({ on: { structureId: 'dz:lin', side: 'A' } }))).toEqual({ p: ['NO_WALL'] });
  });

  it('a new wall has two sides, and its points are lost with it', () => {
    const walled = design([wall]);
    const p = point({ ...placeOnWall(room(), walled, [2, 2.2])! });
    expect(p.on).toEqual({ structureId: 'dz:nw', side: 'A' });
    expect(found(room(), walled, p)).toEqual({});
    expect(found(room(), plain, p)).toEqual({ p: ['NO_WALL'] });
    // The room that already is effective, or a copy of it, gives the same.
    expect(found(effectiveRoom(room(), walled), walled, p)).toEqual({});
    expect(found({ ...effectiveRoom(room(), walled) }, walled, p)).toEqual({});
  });
});

describe('PRO-V2-12 what is wrong with a place', () => {
  const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, offset: 2, sillHeight: 0, swing: 'NONE' as const };

  it('in a door or window, not beside, above or below it', () => {
    const r = room({ openings: [door, { ...door, id: 'w', type: 'WINDOW', offset: 3.5, sillHeight: 0.9, height: 1.2 }] });
    const place = (along: number, height: number) => found(r, plain, point({ along, height })).p;
    expect(place(2.4, 1.1)).toEqual(['IN_OPENING']);
    expect(place(2.4, 2.2)).toBeUndefined();
    expect(place(2, 1.1)).toBeUndefined();
    expect(place(1.95, 1.1)).toBeUndefined();
    expect(place(3.9, 1.1)).toEqual(['IN_OPENING']);
    expect(place(3.9, 0.4)).toBeUndefined();
  });
  it('in a designed window and in the door of an interior wall, from both sides', () => {
    const window = design([{ id: 'zo', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', openingKind: 'WINDOW', along: 2.5, width: 1, height: 1.2, sillHeight: 0.9 }]);
    expect(effectiveRoom(room(), window).openings).toHaveLength(1);
    expect(found(room(), window, point({ along: 2.5, height: 1.1 }))).toEqual({ p: ['IN_OPENING'] });
    const r = room({ structures: [inner()], structureOpenings: [{ id: 'so', structureId: 's', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 0.2, swing: 'NONE' }] });
    for (const side of ['A', 'B'] as const) {
      expect(found(r, plain, point({ on: { structureId: 's', side }, along: 0.6 }))).toEqual({ p: ['IN_OPENING'] });
      expect(found(r, plain, point({ on: { structureId: 's', side }, along: 1.4 }))).toEqual({});
    }
  });
  it('above the ceiling, and below the edge of a wall that hangs', () => {
    expect(found(room(), plain, point({ height: 2.71 }))).toEqual({ p: ['OUT_OF_HEIGHT'] });
    expect(found(room(), plain, point({ height: 2.7 }), point({ id: 'q', height: 0 }))).toEqual({});
    const r = room({ structures: [inner({ drop: 0.6 })] });
    const on = { structureId: 's', side: 'B' as const };
    expect(found(r, plain, point({ on, height: 1.1 }))).toEqual({ p: ['NO_WALL_HERE'] });
    expect(found(r, plain, point({ on, height: 2.3 }))).toEqual({});
  });
  it('where another wall or a column meets the wall; under one that hangs there is room', () => {
    const meets = (over: object) => found(room({ structures: [inner({ x: 2, z: 1, rotationY: Math.PI / 2, ...over })] }), plain, point({ along: 2 })).p;
    expect(meets({})).toEqual(['IN_CORNER']);
    expect(meets({ x: 2.08 })).toEqual(['IN_CORNER']);
    expect(meets({ x: 2.1 })).toBeUndefined();
    expect(meets({ z: 1.1 })).toBeUndefined();
    expect(meets({ drop: 0.6 })).toBeUndefined();
    expect(meets({ kind: 'COLUMN', width: 0.3, depth: 0.3, z: 0.15 })).toEqual(['IN_CORNER']);
  });
  it('two plates closer than 71 mm along the wall and in height, on one face', () => {
    const two = (over: Partial<ElectricalPoint>, r = room()) => found(r, plain, point({ id: 'a', along: 1 }), point({ id: 'b', along: 1, ...over }));
    expect(two({ along: 1.07 })).toEqual({ a: ['CLOSE'], b: ['CLOSE'] });
    expect(two({ along: 1.071 })).toEqual({});
    expect(two({ height: 0.46 })).toEqual({ a: ['CLOSE'], b: ['CLOSE'] });
    expect(two({ height: 0.471 })).toEqual({});
    expect(two({ on: { wallId: 'w1' } })).toEqual({});
  });
  it('a kind it does not know has a place like any other', () => {
    expect(found(room(), plain, point({ kind: 'FLOOR_BOX_2031', height: 2.8 }))).toEqual({ p: ['OUT_OF_HEIGHT'] });
  });
});

describe('PRO-V2-12 the free stretch of a wall', () => {
  const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 1, height: 2.1, offset: 1, sillHeight: 0, swing: 'NONE' as const };
  const window = { ...door, id: 'w', type: 'WINDOW' as const, offset: 3.5, sillHeight: 0.9, height: 1.2 };
  const middle = (r: RoomDocument, height = 0.4, points: ElectricalPoint[] = [], on: ElectricalPoint['on'] = { wallId: 'w0' }) => middleOfFreeStretch(r, plain, points, on, height);

  it('is the longest one at the height of the point', () => {
    expect(middle(room())).toBeCloseTo(2.5, 2);
    expect(middle(room({ openings: [door] }))).toBeCloseTo(3.5, 1);
    // Under the window there is room, at its height only beside it.
    expect(middle(room({ openings: [door, window] }), 0.4)).toBeCloseTo(3.5, 1);
    expect(middle(room({ openings: [door, window] }), 1.1)).toBeCloseTo(2.75, 1);
  });
  it('keeps off the points that are there and off a wall that meets it', () => {
    const next = middle(room(), 0.4, [point({ along: 2.5, height: 0.4 })])!;
    expect(Math.abs(next - 2.5)).toBeGreaterThan(1);
    expect(middle(room(), 1.1, [point({ along: 2.5, height: 0.4 })])).toBeCloseTo(2.5, 2);
    const met = room({ structures: [inner({ x: 3, z: 1, rotationY: Math.PI / 2 })] });
    expect(middle(met)).toBeCloseTo(1.455, 1);
  });
  it('works on both sides of an interior wall, and gives places that a step accepts', () => {
    const r = room({ openings: [door, window], structures: [inner({ rotationY: 0.4 })] });
    for (const { on } of electricalFaces(r, plain))
      for (const height of [0.4, 1.1]) expect(found(r, plain, point({ on, height, along: middle(r, height, [], on)! }))).toEqual({});
  });
  it('is nowhere on a wall that is gone, too short or full', () => {
    expect(middle(room(), 0.4, [], { wallId: 'gone' })).toBeNull();
    expect(middle(room({ openings: [{ ...door, offset: 0, width: 5 }] }))).toBeNull();
    expect(middle(room(), 3)).toBeNull();
    expect(middle(room({ structures: [inner({ width: 0.07 })] }), 0.4, [], { structureId: 's', side: 'A' })).toBeNull();
  });
});

describe('PRO-V2-12 what a step may not bring', () => {
  const hole = (id: string, type: string, offset: number) => ({ id, wallIndex: 0, type, width: 1, height: 2.1, offset, sillHeight: 0, swing: 'NONE' }) as never;
  const step = (r: RoomDocument, from: Partial<ElectricalPoint>, to: Partial<ElectricalPoint>) => electricalStepFinding(r, plain, point(to), point(from));

  it('goes by the opening and by what stands in the way, not by the kind of finding', () => {
    const r = room({ openings: [hole('d', 'DOOR', 0.5), hole('w', 'WINDOW', 2)], structures: [inner({ id: 'c1', x: 4, z: 0.2, width: 0.3, depth: 0.4 }), { ...inner({ id: 'c2', x: 4.6, z: 0.2, width: 0.3, depth: 0.4 }), kind: 'COLUMN' }] as never });
    expect(step(r, { along: 1 }, { along: 1.2 })).toBeNull();
    expect(step(r, { along: 1 }, { along: 2.5 })).toBe('IN_OPENING');
    expect(step(r, { along: 4 }, { along: 4.05 })).toBeNull();
    expect(step(r, { along: 4 }, { along: 4.6 })).toBe('IN_CORNER');
    expect(step(r, { along: 1 }, { along: 3.4 })).toBeNull();
    expect(electricalStepFinding(r, plain, point({ along: 1 }), null)).toBe('IN_OPENING');
  });
  it('a warning is no reason, and neither is what was there', () => {
    const r = room();
    expect(step(r, { height: 3 }, { height: 2.9 })).toBeNull();
    expect(step(r, { height: 1 }, { height: 2.9 })).toBe('OUT_OF_HEIGHT');
    expect(step(r, {}, { on: { wallId: 'gone' } })).toBe('NO_WALL');
  });
});
