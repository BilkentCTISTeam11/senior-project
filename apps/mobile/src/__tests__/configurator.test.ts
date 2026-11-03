import { signedArea, validatePolygon, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { addCorner, applyWallLength, canCarryOver, defaultOpening, formatLength, invalidEdges, openingInput, parseLength, quickAsFreeform, rectangle, roomDocument, serverInvalidEdges, shortWalls, snapPoint, validateOpenings, wallAtPoint } from '../rooms/configurator';

const rect = rectangle(4.2, 3.6);
const door = defaultOpening(rect, 0, 'DOOR', 'door')!;
test.each(['en', 'tr'])('accepts either decimal separator in %s', (locale) => {
  expect(parseLength(' 4,2 ', locale)).toBe(4.2);
  expect(parseLength('4.20', locale)).toBe(4.2);
  for (const value of ['', '4.2m', 'Infinity', '1,000.2', '-2', '2x']) expect(parseLength(value, locale)).toBeNaN();
});
test('formats metre inputs to two decimals', () => {
  expect(formatLength(4.2, 'en')).toBe('4.20');
  expect(formatLength(4.2, 'tr')).toBe('4,20');
});
test('snaps, rejects duplicates, and only closes after three points within 0.3m', () => {
  expect(snapPoint([1.24, 2.26])).toEqual([1.2, 2.3]);
  expect(addCorner([[1, 1]], [1.02, 1])).toEqual({ points: [[1, 1]], closed: false });
  expect(addCorner([[1, 1], [4, 1]], [1, 1]).closed).toBe(false);
  const points: Vec2[] = [[1, 1], [4, 1], [4, 4]];
  expect(addCorner(points, [1.3, 1]).closed).toBe(true);
  expect(addCorner(points, [1.4, 1]).closed).toBe(false);
  expect(addCorner(points, [NaN, 1]).points).toBe(points);
  expect(validatePolygon(addCorner([[1, 1], [1, 4], [4, 4], [4, 1]], [1, 1]).points)).toEqual([]);
});
test('length editing moves only the endpoint along the current direction including the closing edge', () => {
  const next = applyWallLength(rect, 0, 5);
  expect(next).toEqual([[0, 0], [5, 0], [4.2, 3.6], [0, 3.6]]);
  expect(rect[1]).toEqual([4.2, 0]);
  expect(applyWallLength(rect, 3, 2)[0]).toEqual([0, 1.6]);
  for (const length of [0, 31, NaN]) expect(applyWallLength(rect, 0, length)).toBe(rect);
  expect(applyWallLength(rect, 10, 2)).toBe(rect);
  const diagonal: Vec2[] = [[0, 0], [3, 4], [5, 0]];
  expect(applyWallLength(diagonal, 0, 10)[1]).toEqual([6, 8]);
});
test('door and window defaults are centred and capped to wall minus 0.1m', () => {
  expect(door).toMatchObject({ width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' });
  expect(door.offset).toBeCloseTo(1.65);
  expect(defaultOpening(rect, 2, 'WINDOW', 'window')).toMatchObject({ width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE', offset: 1.5 });
  expect(defaultOpening(rectangle(0.8, 2), 0, 'DOOR', 'd')!.width).toBeCloseTo(0.7);
  expect(defaultOpening(rect, 9, 'DOOR', 'd')).toBeNull();
  expect(openingInput(door)).not.toHaveProperty('id');
});
test('validates all opening dimensions, wall indices, offsets and swings', () => {
  expect(validateOpenings(rect, [door])).toEqual([]);
  expect(validateOpenings(rect, Array.from({ length: 21 }, (_, i) => ({ ...door, id: String(i) })))).toHaveLength(21);
  const invalid: Partial<RoomOpening>[] = [{ width: 0.2 }, { width: 6.1 }, { height: 0.2 }, { height: 6.1 }, { sillHeight: -1 }, { sillHeight: 3.1 }, { wallIndex: 9 }, { wallIndex: 0.5 }, { offset: -1 }, { offset: 4 }, { width: NaN }, { swing: 'NONE' }];
  for (const patch of invalid) expect(validateOpenings(rect, [{ ...door, ...patch }])).toEqual(['door']);
  expect(validateOpenings(rect, [{ ...door, offset: 3.3 }])).toEqual([]);
});
test('maps local and server edge errors safely', () => {
  const bowtie: Vec2[] = [[1, 1], [5, 5], [1, 5], [5, 1]];
  expect(invalidEdges(validatePolygon(bowtie))).toEqual([0, 2]);
  expect(serverInvalidEdges({ code: 'POLYGON_INVALID', details: [{ edgeIndex: 3 }, { edgeA: 3, edgeB: 1 }, null, { edgeIndex: '0' }, { edgeIndex: -1 }] })).toEqual([3, 1]);
  expect(serverInvalidEdges({ code: 'OTHER', details: [{ edgeIndex: 1 }] })).toEqual([]);
  expect(invalidEdges(null)).toEqual([]);
});
test('builds schema-compatible previews and warns only on walls shorter than 1m', () => {
  const doc = roomDocument(rect, 2.7, [door], 'B', 'freeform');
  expect(RoomDocumentSchema.safeParse(doc).success).toBe(true);
  expect(doc).toMatchObject({ source: 'CONFIGURATOR_POLYGON', originClass: 'B' });
  expect(shortWalls(rectangle(0.9, 1))).toEqual([0, 2]);
  expect(shortWalls(rect)).toEqual([]);
});
test('wall hit testing uses distance to a segment rather than its infinite line', () => {
  expect(wallAtPoint(rect, [2, 0.1], 0.2)).toBe(0);
  expect(wallAtPoint(rect, [20, 0], 0.2)).toBeUndefined();
});

describe('AI-13d quick → freeform carry-over', () => {
  const door: RoomOpening = { id: 'ai-open-1-1', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.4, swing: 'INWARD_RIGHT' };
  const window: RoomOpening = { id: 'quick-window', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
  test('the rectangle is counter-clockwise and every opening keeps its wall, offset and swing', () => {
    const plan = quickAsFreeform(5, 4, [door, window]);
    expect(plan.closed).toBe(true);
    expect(plan.points).toEqual(rectangle(5, 4));
    expect(signedArea(plan.points)).toBeGreaterThan(0);
    expect(validatePolygon(plan.points)).toEqual([]);
    expect(plan.openings).toEqual([door, window]);
    expect(plan.openings[0]).not.toBe(door);
    // Same wall geometry: wall 1 runs (5,0) → (5,4) with the room on its left.
    expect(wallsOf(plan.points)[1]).toMatchObject({ start: [5, 0], end: [5, 4], inwardNormal: [-1, 0] });
    expect(validateOpenings(plan.points, plan.openings)).toEqual([]);
  });
  test('carries over only into an empty freeform or the unchanged last carried plan', () => {
    const carried = quickAsFreeform(5, 4, [door]);
    expect(canCarryOver({ points: [], closed: false, openings: [] }, null)).toBe(true);
    expect(canCarryOver({ points: [], closed: false, openings: [] }, carried)).toBe(true);
    expect(canCarryOver(quickAsFreeform(5, 4, [door]), carried)).toBe(true);
    expect(canCarryOver(quickAsFreeform(5, 4, [door]), null)).toBe(false);
    expect(canCarryOver({ ...carried, points: [[0, 0], [4.5, 0], [5, 4], [0, 4]] }, carried)).toBe(false);
    expect(canCarryOver({ ...carried, openings: [{ ...door, offset: 1 }] }, carried)).toBe(false);
    expect(canCarryOver({ ...carried, closed: false }, carried)).toBe(false);
    expect(canCarryOver({ points: [[1, 1], [4, 1]], closed: false, openings: [] }, null)).toBe(false);
  });
});
