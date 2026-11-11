import { apertureRectanglesOverlap } from '@keyif/scene-engine';
import { isHarmlessCover, resolveOpeningOverlaps, type OpeningPair } from '../capture/openingOverlaps';

const walls = [{ index: 0 }, { index: 1 }];
const pair = (type: OpeningPair['opening']['type'], offset: number, width: number,
  extra: Partial<OpeningPair['opening']> = {}, meta: OpeningPair['meta'] = {}): OpeningPair => ({
  opening: { type, wallIndex: 0, offset, width, height: type === 'WINDOW' ? 1.2 : 2.1,
    sillHeight: type === 'WINDOW' ? 0.9 : 0, swing: 'NONE', ...extra }, meta,
});
const manual = { manual: true as const, method: 'capturedRoom' as const, reseated: false };
const rect = (p: OpeningPair) => [p.opening.offset, p.opening.offset + p.opening.width, p.opening.sillHeight ?? 0, (p.opening.sillHeight ?? 0) + p.opening.height]
  .map((n) => Math.round(n * 1e6) / 1e6);
const overlapCount = (pairs: OpeningPair[]) => pairs.flatMap((a, i) => pairs.slice(i + 1).filter((b) => a.opening.wallIndex === b.opening.wallIndex
  && apertureRectanglesOverlap(a.opening, b.opening))).length;

it('leaves touching, separate and vertically stacked openings alone and never mutates its input', () => {
  const input = [pair('DOOR', 0, 1), pair('WINDOW', 1, 1), pair('DOOR', 0.5, 1, { wallIndex: 1 }),
    pair('OPENING', 3, 1, { sillHeight: 2.2, height: 0.5 }), pair('OPENING', 3, 1, { sillHeight: 0, height: 2.1 })];
  const copy = structuredClone(input);
  const result = resolveOpeningOverlaps(input, walls);
  expect(result.pairs.map((p) => p.opening)).toEqual(copy.map((p) => p.opening));
  expect(result.pairs.map((p) => p.meta.sourceIndices)).toEqual([[0], [1], [2], [3], [4]]);
  expect(result.merged).toBe(0);
  expect(result.dropped).toEqual([]);
  expect(input).toEqual(copy);
});
it('same type and same vertical extent: one exact rectangle with the lower confidence and both source indices', () => {
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 1, { sillHeight: 1, height: 1 }, { confidence: 'low' }),
    pair('WINDOW', 1.2, 1.5, { sillHeight: 1, height: 1 }, { confidence: 'high' }),
  ], walls);
  expect(result.merged).toBe(1);
  expect(result.pairs).toHaveLength(1);
  expect(rect(result.pairs[0]!)).toEqual([0.5, 2.7, 1, 2]);
  expect(result.pairs[0]!.meta).toEqual({ confidence: 'low', sourceIndices: [0, 1] });
});
it('same type, different heights: the exact union as cells, never a bounding rectangle', () => {
  // Window 0.5..2.5 x 0.9..2.1 and window 1.5..3.5 x 0.9..1.7: the second only adds the part right of the first.
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 2, { sillHeight: 0.9, height: 1.2 }), pair('WINDOW', 1.5, 2, { sillHeight: 0.9, height: 0.8 }),
  ], walls);
  expect(overlapCount(result.pairs)).toBe(0);
  const area = result.pairs.reduce((sum, p) => sum + p.opening.width * p.opening.height, 0);
  expect(area).toBeCloseTo(2 * 1.2 + 1 * 0.8);
  expect(result.pairs.map(rect)).toEqual([[0.5, 2.5, 0.9, 2.1], [2.5, 3.5, 0.9, 1.7]]);
  expect(result.pairs.map((p) => p.meta.sourceIndices)).toEqual([[0], [1]]);
});
it('a same-type rectangle inside a larger one is absorbed and both source entries stay traced', () => {
  const result = resolveOpeningOverlaps([pair('DOOR', 0, 2, { height: 2.1 }), pair('DOOR', 0.5, 0.9, { height: 1.5 })], walls);
  expect(result.pairs).toHaveLength(1);
  expect(rect(result.pairs[0]!)).toEqual([0, 2, 0, 2.1]);
  expect(result.pairs[0]!.meta.sourceIndices).toEqual([0, 1]);
});
it('an exact union with a cell under 0.30 m keeps both complete observations for review', () => {
  const input = [pair('WINDOW', 0, 2, { sillHeight: 0.5, height: 1 }), pair('WINDOW', 1.8, 2, { sillHeight: 0.8, height: 1 })];
  const result = resolveOpeningOverlaps(input, walls);
  expect(result.pairs.map((p) => p.opening)).toEqual(input.map((p) => p.opening));
  expect(result.pairs.map((p) => p.meta.sourceIndices)).toEqual([[0], [1]]);
  expect(overlapCount(result.pairs)).toBe(1);
  expect(result.dropped).toEqual([]);
});
it('a same-type union over 6 m keeps both observations whole', () => {
  const result = resolveOpeningOverlaps([pair('WINDOW', 0, 4), pair('WINDOW', 3.5, 3)], walls);
  expect(result.pairs.map(rect)).toEqual([[0, 4, 0.9, 2.1], [3.5, 6.5, 0.9, 2.1]]);
  // Exactly 6 m still merges.
  expect(resolveOpeningOverlaps([pair('WINDOW', 0, 4), pair('WINDOW', 3, 3)], walls).pairs).toHaveLength(1);
});
it('different types overlapping stay as complete observations: no trim, no drop', () => {
  const input = [pair('DOOR', 1.8, 0.9), pair('WINDOW', 1, 1.2), pair('OPENING', 5, 2.5), pair('DOOR', 5.5, 0.9, { wallIndex: 1 })];
  const result = resolveOpeningOverlaps(input, walls);
  expect(result.pairs.map((p) => p.opening)).toEqual(input.map((p) => p.opening));
  expect(result.dropped).toEqual([]);
  expect(result.merged).toBe(0);
  expect(overlapCount(result.pairs)).toBe(1);
});
it('different scanned types grazing under 5 cm and under 25 %: the narrower edge is trimmed, counted as merged, sources kept', () => {
  const result = resolveOpeningOverlaps([pair('DOOR', 0, 1), pair('WINDOW', 0.97, 1.23)], walls);
  expect(result.pairs).toHaveLength(2);
  expect(rect(result.pairs[0]!)).toEqual([0, 0.97, 0, 2.1]);
  expect(rect(result.pairs[1]!)).toEqual([0.97, 2.2, 0.9, 2.1]);
  expect(result.pairs[0]!.meta).toEqual({ sourceIndices: [0], edgeTrimmed: 0.03 });
  expect(result.merged).toBe(1);
  expect(result.dropped).toEqual([]);
  expect(overlapCount(result.pairs)).toBe(0);
  // Trimming the other way round (the wider one starts first) keeps the narrower one's far part.
  const right = resolveOpeningOverlaps([pair('WINDOW', 0, 1.23), pair('DOOR', 1.2, 1)], walls);
  expect(rect(right.pairs[1]!)).toEqual([1.23, 2.2, 0, 2.1]);
});
it('different types over the edge-touch limit (5 cm, or a quarter of the narrower) stay a blocking conflict', () => {
  const input = [pair('DOOR', 0, 1), pair('WINDOW', 0.94, 1.5), pair('DOOR', 5, 0.3), pair('WINDOW', 4.3, 0.75)];
  const result = resolveOpeningOverlaps(input, walls);
  expect(result.pairs.map((p) => p.opening)).toEqual(input.map((p) => p.opening));
  expect(result.merged).toBe(0);
});
it('a manual mark is never merged or trimmed: the conflict stays visible', () => {
  const input = [pair('WINDOW', 0.5, 2, {}, { confidence: 'high' }), pair('DOOR', 2, 0.9, {}, { manual: true, method: 'capturedRoom', reseated: true }),
    pair('DOOR', 5, 0.9, {}, manual), pair('DOOR', 5.5, 0.9, {}, manual)];
  const result = resolveOpeningOverlaps(input, walls);
  expect(result.pairs.map((p) => p.opening)).toEqual(input.map((p) => p.opening));
  expect(result.pairs.find(({ meta }) => meta.manual)!.meta).toMatchObject({ manual: true, reseated: true });
  expect(overlapCount(result.pairs)).toBe(2);
});
it('a chain of same-type overlaps with equal height merges into one rectangle', () => {
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 1.2, {}, { confidence: 'medium' }), pair('WINDOW', 1.5, 1.1, {}, { confidence: 'low' }),
    pair('WINDOW', 2.5, 1.0, {}, { confidence: 'high' }), pair('WINDOW', 0.2, 0.6, { wallIndex: 1 }),
  ], walls);
  const onWall = result.pairs.filter((p) => p.opening.wallIndex === 0);
  expect(onWall).toHaveLength(1);
  expect(rect(onWall[0]!)[0]).toBe(0.5);
  expect(rect(onWall[0]!)[1]).toBeCloseTo(3.5);
  expect(onWall[0]!.meta).toEqual({ confidence: 'low', sourceIndices: [0, 1, 2] });
  expect(result.pairs.find((p) => p.opening.wallIndex === 1)!.opening).toMatchObject({ offset: 0.2, width: 0.6 });
});

describe('P3-2f7d: covered openings', () => {
  it.each([
    ['DOOR', 'DOOR', true], ['DOOR', 'WINDOW', false], ['DOOR', 'OPENING', true],
    ['WINDOW', 'DOOR', true], ['WINDOW', 'WINDOW', true], ['WINDOW', 'OPENING', true],
    ['OPENING', 'DOOR', true], ['OPENING', 'WINDOW', false], ['OPENING', 'OPENING', true],
  ] as const)('isHarmlessCover(%s under %s) is %s', (loser, by, harmless) => {
    expect(isHarmlessCover(loser, by)).toBe(harmless);
  });
});
