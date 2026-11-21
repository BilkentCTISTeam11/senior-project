import { captureConnections, type DoorSpace } from '../capture/homeDoors';

/** Two 4 × 3 m rooms side by side along x; room A's east wall (index 1) meets room B's west wall (index 3). */
const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]] as [number, number][];
function space(key: string, overrides: Partial<DoorSpace> = {}): DoorSpace {
  return {
    captureKey: key, kind: 'ROOM', levelElevation: 0, floorY: 0,
    placement: { x: 0, z: 0, rotationY: 0 }, polygon: rect(4, 3), openings: [], ...overrides,
  };
}
/** Wall 1 of A runs (4,0)→(4,3); a door centred at z = 1.5 has offset 1.05 for width 0.9. */
const doorA = (offset = 1.05, type = 'DOOR', id = 'a1') => ({ id, type, wallIndex: 1, offset, width: 0.9 });
/** Wall 3 of B runs (0,3)→(0,0) in B's frame; B sits 0.2 m east (wall thickness). Centre z = 3 − (offset + 0.45). */
const doorB = (offset = 1.05, type = 'DOOR', id = 'b1') => ({ id, type, wallIndex: 3, offset, width: 0.9 });
const pair = (a: Partial<DoorSpace> = {}, b: Partial<DoorSpace> = {}) => [
  space('A', { openings: [doorA()], ...a }),
  space('B', { placement: { x: 4.2, z: 0, rotationY: 0 }, openings: [doorB()], ...b }),
];

it('links mutual-nearest doors on parallel walls of one level', () => {
  expect(captureConnections(pair())).toEqual([
    { kind: 'DOOR', a: { captureKey: 'A', openingId: 'a1' }, b: { captureKey: 'B', openingId: 'b1' } },
  ]);
});
it('keeps the 0.6 m centre and 0.35 m tangential bounds', () => {
  expect(captureConnections(pair({}, { placement: { x: 4.55, z: 0, rotationY: 0 } }))).toHaveLength(1);
  expect(captureConnections(pair({}, { placement: { x: 4.65, z: 0, rotationY: 0 } }))).toHaveLength(0);
  // Tangential 0.30 m passes (centre 0.36 m), 0.40 m fails although the centre distance (0.45 m) is under 0.6 m.
  expect(captureConnections(pair({}, { placement: { x: 4.2, z: 0.3, rotationY: 0 } }))).toHaveLength(1);
  expect(captureConnections(pair({}, { placement: { x: 4.2, z: 0.4, rotationY: 0 } }))).toHaveLength(0);
});
it('needs parallel walls and one level', () => {
  // B rotated by 45°: its wall direction is no longer parallel (|cos| ≈ 0.71).
  const turned = pair({}, { placement: { x: 4.2, z: 0, rotationY: Math.PI / 4 }, openings: [{ ...doorB(), offset: 0 }] });
  expect(captureConnections(turned)).toHaveLength(0);
  expect(captureConnections(pair({}, { floorY: 0.6 }))).toHaveLength(0);
  expect(captureConnections(pair({}, { floorY: 0.4 }))).toHaveLength(1);
});
it('ignores windows, needs at least one door, and gives OPENING only to door + opening pairs as DOOR', () => {
  expect(captureConnections(pair({ openings: [doorA(1.05, 'WINDOW')] }))).toHaveLength(0);
  expect(captureConnections(pair({ openings: [doorA(1.05, 'OPENING')] }, { openings: [doorB(1.05, 'OPENING')] }))).toHaveLength(0);
  expect(captureConnections(pair({ openings: [doorA(1.05, 'OPENING')] }))[0]).toMatchObject({ kind: 'DOOR' });
});
it('puts each opening in at most one connection (mutual nearest)', () => {
  const spaces = [
    space('A', { openings: [doorA()] }),
    space('B', { placement: { x: 4.2, z: 0, rotationY: 0 }, openings: [doorB(), doorB(1.25, 'DOOR', 'b2')] }),
  ];
  const links = captureConnections(spaces);
  expect(links).toHaveLength(1);
  expect(links[0]!.b.openingId).toBe('b1');
});
it('leaves out openings held by USER connections', () => {
  expect(captureConnections(pair(), new Set(['B:b1']))).toHaveLength(0);
});
it('never links two openings of one room', () => {
  expect(captureConnections([space('A', { openings: [doorA(), { ...doorA(), id: 'a2' }] })])).toHaveLength(0);
});
describe('stairs (minimal)', () => {
  const stair = space('S', { kind: 'STAIR_HALL', polygon: rect(1, 3), placement: { x: 1, z: 1, rotationY: 0 } });
  it('links a stair hall to the space above that contains its centroid', () => {
    const upper = space('U', { levelElevation: 3, floorY: 3, polygon: rect(6, 6) });
    const ground = space('G', { polygon: rect(6, 6) });
    expect(captureConnections([stair, upper, ground])).toEqual([{ kind: 'STAIR', a: { captureKey: 'S' }, b: { captureKey: 'U' } }]);
  });
  it('falls back to the nearest space within 1 m, else nothing', () => {
    // The stair centroid (1.5, 2.5) lies 0.5 m west of U2 (starts at x = 2).
    const near = space('U2', { levelElevation: 3, floorY: 3, polygon: rect(3, 3), placement: { x: 2, z: 1, rotationY: 0 } });
    expect(captureConnections([stair, near])).toEqual([{ kind: 'STAIR', a: { captureKey: 'S' }, b: { captureKey: 'U2' } }]);
    const far = space('U3', { levelElevation: 3, floorY: 3, polygon: rect(3, 3), placement: { x: 3, z: 1, rotationY: 0 } });
    expect(captureConnections([stair, far])).toHaveLength(0);
    expect(captureConnections([stair])).toHaveLength(0);
  });
  it('takes the next level up only', () => {
    const second = space('U4', { levelElevation: 6, floorY: 6, polygon: rect(6, 6) });
    const first = space('U5', { levelElevation: 3, floorY: 3, polygon: rect(0.5, 0.5) });
    // The first level up exists but holds nothing near: no link to the level above it.
    expect(captureConnections([stair, second, first])).toHaveLength(0);
  });
});

describe('P3-2g-d: openings on interior walls', () => {
  /** A's partition at x = 2 runs +z from (2,0), 3 m long; its door at offset 1.05 is centred at z = 1.5. */
  const structureDoor = (offset = 1.05, type = 'DOOR', id = 'h1') => ({
    id, type, host: 'structure' as const, start: [2, 0] as [number, number], dir: [0, 1] as [number, number], length: 3, offset, width: 0.9,
  });
  /** B's west outer wall (index 3) at x = 2.1, 0.1 m (half the wall thickness) from the partition. */
  const outerB = (placementX = 2.1) => space('B', { placement: { x: placementX, z: 0, rotationY: 0 }, openings: [doorB()] });
  it('links a structure door with an outer door of another room', () => {
    expect(captureConnections([space('A', { openings: [structureDoor()] }), outerB()])).toEqual([
      { kind: 'DOOR', a: { captureKey: 'A', openingId: 'h1' }, b: { captureKey: 'B', openingId: 'b1' } },
    ]);
  });
  it('keeps the same bounds: 0.6 m centre, 0.35 m tangential, parallel, one door at least', () => {
    expect(captureConnections([space('A', { openings: [structureDoor()] }), outerB(2.55)])).toHaveLength(1);
    expect(captureConnections([space('A', { openings: [structureDoor()] }), outerB(2.65)])).toHaveLength(0);
    expect(captureConnections([space('A', { openings: [structureDoor(1.45)] }), outerB()])).toHaveLength(0);
    expect(captureConnections([space('A', { openings: [structureDoor(1.05, 'WINDOW')] }), outerB()])).toHaveLength(0);
    expect(captureConnections([space('A', { openings: [structureDoor(1.05, 'OPENING')] }), space('B', { placement: { x: 2.1, z: 0, rotationY: 0 }, openings: [doorB(1.05, 'OPENING')] })])).toHaveLength(0);
  });
  it('follows the room placement (rotated frame) and links two structure doors; unreadable axes are skipped', () => {
    const turned = space('B', { placement: { x: 0, z: 0, rotationY: Math.PI / 2 }, openings: [structureDoor()] });
    expect(captureConnections([space('A', { openings: [structureDoor()] }), turned])).toHaveLength(0);
    const other = space('B', { placement: { x: 0.1, z: 0, rotationY: 0 }, openings: [structureDoor(1.05, 'DOOR', 'h2')] });
    expect(captureConnections([space('A', { openings: [structureDoor()] }), other])).toEqual([
      { kind: 'DOOR', a: { captureKey: 'A', openingId: 'h1' }, b: { captureKey: 'B', openingId: 'h2' } },
    ]);
    expect(captureConnections([space('A', { openings: [{ ...structureDoor(), length: 0 }] }), outerB()])).toHaveLength(0);
  });
});
