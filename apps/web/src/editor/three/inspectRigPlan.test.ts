import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem } from '@keyif/scene-schema';
import { inspectShellTreatment, inspectSubject } from './inspectRigPlan';

/** INS-00 INS-4: the own walls and the pure shell treatment (3.8). The 4 x 3 room: wall 0 is the z = 0 side. */
const room = { floorPolygon: rectangularRoomPolygon(4, 3) };
const dims = new Map([['p', { width: 0.6, depth: 0.5, height: 0.5 }]]) as unknown as Parameters<typeof inspectSubject>[2];
const placed = (id: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number, wallIndex?: number): PlacedItem => ({
  id, productId: 'p', assetVersion: 1, variantId: null, anchor, origin: 'MANUAL', position: { x, y, z }, rotationY: 0,
  ...(wallIndex === undefined ? {} : { wallIndex }),
});
const subjectOf = (item: PlacedItem) => inspectSubject({ ...emptyScene('r'), items: [item] }, room, dims, { itemId: item.id, compositionId: null })!;
const walls = [
  { index: 0, start: [0, 0], end: [4, 0], inwardNormal: [0, 1] },
  { index: 1, start: [4, 0], end: [4, 3], inwardNormal: [-1, 0] },
  { index: 2, start: [4, 3], end: [0, 3], inwardNormal: [0, -1] },
  { index: 3, start: [0, 3], end: [0, 0], inwardNormal: [1, 0] },
] as const;

describe('inspectSubject own walls', () => {
  it('names the item, and the wall a wall item hangs on; a floor item has none', () => {
    expect(subjectOf(placed('a', 'WALL', 2, 1.4, 0.05, 2))).toMatchObject({ itemIds: ['a'], ownWalls: [2] });
    expect(subjectOf(placed('b', 'FLOOR', 2, 0, 1.5))).toMatchObject({ itemIds: ['b'], ownWalls: [] });
  });
});

describe('inspectSubject own walls of run members (CV3-03d)', () => {
  const member = { ...placed('m', 'WALL', 2, 0.9, 0.3), runId: 'r' } as PlacedItem; // a run member carries only runId
  const fade = (roomWall: number | undefined) => ({
    walls: new Map<string, number>(roomWall === undefined ? [] : [['m', roomWall]]),
    layout: { runs: new Map(), memberOf: new Map([['m', 'r']]) },
  });
  const subject = (f: ReturnType<typeof fade> | null) =>
    inspectSubject({ ...emptyScene('r'), items: [member] }, room, dims, { itemId: 'm', compositionId: null }, f);

  it('takes the room wall of the run frame, with no wallIndex on the item', () => {
    expect(subject(fade(2))!.ownWalls).toEqual([2]);
  });
  it('a member on an interior-wall face owns no room wall (a face index is never a room wall)', () => {
    expect(subject(fade(undefined))!.ownWalls).toEqual([]);
  });
});

describe('inspectShellTreatment', () => {
  const floor = subjectOf(placed('b', 'FLOOR', 2, 0, 1.5));
  it('inside the room: nothing is cut, the ceiling stays', () => {
    expect(inspectShellTreatment(floor, [2, 1.4, 2.8], walls, 2.6)).toEqual({ cutWalls: [], outside: false, hideCeiling: false });
  });
  it('outside the room: the wall in between is cut and the ceiling goes', () => {
    expect(inspectShellTreatment(floor, [2, 1.6, -4], walls, 2.6)).toEqual({ cutWalls: [0], outside: true, hideCeiling: true });
  });
  it('never cuts an own wall; a ceiling item keeps its ceiling', () => {
    expect(inspectShellTreatment(subjectOf(placed('a', 'WALL', 2, 1.4, 0.05, 0)), [2, 1.6, -4], walls, 2.6).cutWalls).toEqual([]);
    expect(inspectShellTreatment(subjectOf(placed('c', 'CEILING', 2, 2.5, 1.5)), [2, 1.6, -4], walls, 2.6).hideCeiling).toBe(false);
  });
});
