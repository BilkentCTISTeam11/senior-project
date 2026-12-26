import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, emptyScene, type ElectricalPoint, type RoomDocument } from '@keyif/scene-schema';
import { electricalFloorInFront, electricalPointWarnings, type DoorLeaves } from './warnings';

const room = (over: object = {}): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7,
    walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...over,
  });
const plain = SceneDocumentSchema.parse(emptyScene('room'));
const at = (along: number, over: Partial<ElectricalPoint> = {}): ElectricalPoint => ({ id: 'p', kind: 'SWITCH', on: { wallId: 'w0' }, along, height: 1.1, ...over });
const door = (over: object = {}) => ({ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 2, sillHeight: 0, swing: 'INWARD_LEFT', ...over });
const warned = (r: RoomDocument, point: ElectricalPoint, leaves?: ReadonlyMap<string, DoorLeaves>, scene = plain) => electricalPointWarnings(r, scene, [point], leaves).get('p');

describe('PRO-V2-12 a switch behind a door', () => {
  it('is on the hinge side, as far as the leaf is wide, and not on the side of the handle', () => {
    const left = room({ openings: [door()] });
    expect(warned(left, at(1.9))).toEqual(['BEHIND_DOOR']);
    expect(warned(left, at(1.15))).toEqual(['BEHIND_DOOR']);
    expect(warned(left, at(1))).toBeUndefined();
    expect(warned(left, at(3))).toBeUndefined();
    const right = room({ openings: [door({ swing: 'INWARD_RIGHT' })] });
    expect(warned(right, at(3))).toEqual(['BEHIND_DOOR']);
    expect(warned(right, at(1.9))).toBeUndefined();
  });
  it('also on the next wall, when the door stands at the corner', () => {
    const r = room({ openings: [door({ offset: 0.05 })] });
    // w3 runs from [0, 4] to [0, 0]: the corner is at its end.
    const onNext = (fromCorner: number) => warned(r, at(4 - fromCorner, { on: { wallId: 'w3' } }));
    expect(onNext(0.5)).toEqual(['BEHIND_DOOR']);
    expect(onNext(1.1)).toBeUndefined();
    expect(warned(room({ openings: [door({ offset: 1 })] }), at(3.5, { on: { wallId: 'w3' } }))).toBeUndefined();
  });
  it('only for switches, below the top of the door, and for a door that opens into this room', () => {
    const r = room({ openings: [door()] });
    expect(warned(r, at(1.9, { kind: 'SOCKET' }))).toBeUndefined();
    expect(warned(r, at(1.9, { kind: 'SWITCH_DIMMER' }))).toEqual(['BEHIND_DOOR']);
    expect(warned(r, at(1.9, { kind: 'SWITCH_2031' }))).toBeUndefined();
    expect(warned(r, at(1.9, { height: 2.2 }))).toBeUndefined();
    expect(warned(room({ openings: [door({ swing: 'OUTWARD_LEFT' })] }), at(1.9))).toBeUndefined();
    expect(warned(room({ openings: [door({ type: 'WINDOW' })] }), at(1.9))).toBeUndefined();
  });
  it('a sliding or folding door has no leaf, one with two leaves has a smaller one on each side', () => {
    expect(warned(room({ openings: [door()] }), at(1.9), new Map([['d', 'NONE']]))).toBeUndefined();
    for (const kind of ['SLIDING_DOOR', 'FOLDING_GLAZING']) expect(warned(room({ openings: [door({ kind })] }), at(1.9))).toBeUndefined();
    const two = room({ openings: [door({ width: 1.6 })] });
    for (const along of [1.9, 1.3, 3.7, 4.3]) expect(warned(two, at(along), new Map([['d', 'TWO']])), String(along)).toEqual(['BEHIND_DOOR']);
    for (const along of [1.1, 4.5]) expect(warned(two, at(along), new Map([['d', 'TWO']])), String(along)).toBeUndefined();
  });
  it('without a known side both are open questions', () => {
    const r = room({ openings: [door({ swing: 'NONE' })] });
    for (const along of [1.5, 3.4]) expect(warned(r, at(along))).toEqual(['DOOR_UNKNOWN']);
    expect(warned(r, at(0.5))).toBeUndefined();
    expect(warned(r, at(1.9), new Map([['d', 'NONE']]))).toBeUndefined();
  });
  it('the door of an interior wall opens to one side of it, also when the wall is turned', () => {
    for (const rotationY of [0, 0.7, Math.PI / 2]) {
      const withDoor = (swing: string) => room({
        structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 3, depth: 0.1, rotationY }],
        structureOpenings: [{ id: 'so', structureId: 's', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 1, swing }],
      });
      const on = (side: 'A' | 'B', along = 0.7) => at(along, { on: { structureId: 's', side } });
      expect(warned(withDoor('INWARD_LEFT'), on('A'))).toEqual(['BEHIND_DOOR']);
      expect(warned(withDoor('INWARD_LEFT'), on('B'))).toBeUndefined();
      expect(warned(withDoor('OUTWARD_LEFT'), on('B'))).toEqual(['BEHIND_DOOR']);
      expect(warned(withDoor('OUTWARD_LEFT'), on('A'))).toBeUndefined();
      expect(warned(withDoor('OUTWARD_RIGHT'), on('B', 2.1))).toEqual(['BEHIND_DOOR']);
      for (const side of ['A', 'B'] as const) expect(warned(withDoor('NONE'), on(side))).toEqual(['DOOR_UNKNOWN']);
    }
  });
  it('not on the far side of a wall that stands between', () => {
    const wall = { id: 's', kind: 'WALL', shape: 'RECT', x: 1.7, z: 0.8, width: 1.6, depth: 0.1, rotationY: Math.PI / 2 };
    const r = room({ openings: [door()], structures: [wall] });
    const side = (s: 'A' | 'B') => [0.2, 0.4, 1.2, 1.4].map((along) => warned(r, at(along, { on: { structureId: 's', side: s } }))?.[0]);
    // One face looks at the door, the other away from it.
    expect([side('A'), side('B')].map((list) => list.some(Boolean)).sort()).toEqual([false, true]);
    expect(warned(r, at(1.3))).toBeUndefined();
  });
});

describe('PRO-V2-12 something was moved over a point', () => {
  const raised = (elevation: number) => ({ id: 'r', x: 0, z: 0, width: 2, depth: 1, elevation });
  it('a raised floor that is higher than the point', () => {
    const low = at(1, { kind: 'SOCKET', height: 0.4 });
    expect(warned(room({ raisedAreas: [raised(0.45)] }), low)).toEqual(['UNDER_FLOOR']);
    expect(warned(room({ raisedAreas: [raised(0.15)] }), low)).toBeUndefined();
    expect(warned(room({ raisedAreas: [raised(0.45)] }), at(3, { height: 0.4 }))).toBeUndefined();
    expect(electricalFloorInFront(room({ raisedAreas: [raised(0.15)] }), plain, low)).toBe(0.15);
    expect(electricalFloorInFront(room({ raisedAreas: [raised(0.15)] }), plain, at(3))).toBe(0);
    expect(electricalFloorInFront(room(), plain, at(1, { on: { wallId: 'gone' } }))).toBe(0);
  });
  it('a ceiling that is lower than the point', () => {
    const dropped = (elevation: number) => room({ ceilingAreas: [{ id: 'c', x: 0, z: 0, width: 2, depth: 1, elevation }] });
    const high = at(1, { kind: 'WALL_LIGHT', height: 2.3 });
    expect(warned(dropped(0.5), high)).toEqual(['ABOVE_CEILING']);
    expect(warned(dropped(0.2), high)).toBeUndefined();
    expect(warned(dropped(0.5), { ...high, along: 3 })).toBeUndefined();
    // The ceiling of the room itself is a matter of the place, not of this list.
    expect(warned(room(), { ...high, height: 2.7 })).toBeUndefined();
  });
  it('says nothing of a point without a place', () => {
    const r = room({ openings: [door()], raisedAreas: [raised(0.45)] });
    expect(warned(r, at(9))).toBeUndefined();
    expect(warned(r, at(1, { on: { wallId: 'gone' } }))).toBeUndefined();
  });
});
