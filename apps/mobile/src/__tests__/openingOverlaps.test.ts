import { openingsOverlap } from '@keyif/scene-engine';
import { isHarmlessCover, resolveOpeningOverlaps, type OpeningPair } from '../capture/openingOverlaps';

const walls = [{ index: 0 }, { index: 1 }];
const pair = (type: OpeningPair['opening']['type'], offset: number, width: number,
  extra: Partial<OpeningPair['opening']> = {}, meta: OpeningPair['meta'] = {}): OpeningPair => ({
  opening: { type, wallIndex: 0, offset, width, height: type === 'WINDOW' ? 1.2 : 2.1,
    sillHeight: type === 'WINDOW' ? 0.9 : 0, swing: 'NONE', ...extra }, meta,
});
const spans = (pairs: OpeningPair[]) => pairs.map(({ opening }) => [opening.type, opening.offset, opening.width]);
function expectClean(pairs: OpeningPair[]) {
  pairs.forEach((a, i) => pairs.slice(i + 1).forEach((b) => {
    if (a.opening.wallIndex === b.opening.wallIndex) expect(openingsOverlap(a.opening, b.opening)).toBe(false);
  }));
}

it('leaves touching and separate openings alone and never mutates its input', () => {
  const input = [pair('DOOR', 0, 1), pair('WINDOW', 1, 1), pair('DOOR', 0.5, 1, { wallIndex: 1 })];
  const copy = structuredClone(input);
  const result = resolveOpeningOverlaps(input, walls);
  expect(result).toEqual({ pairs: copy, merged: 0, dropped: [] });
  expect(input).toEqual(copy);
});
it('merges two overlapping same-type parts: span, sill, top, the wider one\'s meta with the lower confidence', () => {
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 1, { sillHeight: 1, height: 1 }, { confidence: 'low' }),
    pair('WINDOW', 1.2, 1.5, { sillHeight: 0.8, height: 1 }, { confidence: 'high' }),
  ], walls);
  expect(result.merged).toBe(1);
  expect(result.pairs).toHaveLength(1);
  expect(result.pairs[0]!.opening).toMatchObject({ type: 'WINDOW', offset: 0.5, sillHeight: 0.8 });
  expect(result.pairs[0]!.opening.width).toBeCloseTo(2.2);
  expect(result.pairs[0]!.opening.height).toBeCloseTo(1.2);
  // P3-2f2: the merge keeps the lower (more cautious) confidence of the two.
  expect(result.pairs[0]!.meta).toEqual({ confidence: 'low' });
});
it('the wider opening wins, not the larger-area one; the narrower keeps its outside part with touching edges', () => {
  // The door is narrower (0.9 m) but has the larger area (0.9 × 2.1 > 1.2 × 1.2).
  const result = resolveOpeningOverlaps([pair('DOOR', 1.8, 0.9), pair('WINDOW', 1, 1.2)], walls);
  const door = result.pairs.find(({ opening }) => opening.type === 'DOOR')!.opening;
  const window = result.pairs.find(({ opening }) => opening.type === 'WINDOW')!.opening;
  expect(window).toMatchObject({ offset: 1, width: 1.2 });
  expect(door.offset).toBe(window.offset + window.width);
  expect(door.offset + door.width).toBeCloseTo(2.7);
  expect(result.merged).toBe(1);
  expectClean(result.pairs);
});
it('drops a trimmed sliver under 0.30 m', () => {
  const result = resolveOpeningOverlaps([pair('WINDOW', 1, 1.5), pair('DOOR', 2.2, 0.5)], walls);
  expect(spans(result.pairs)).toEqual([['WINDOW', 1, 1.5]]);
  expect(result.merged).toBe(0);
  expect(result.dropped.map(({ pair: { opening }, byType }) => [opening.type, byType])).toEqual([['DOOR', 'WINDOW']]);
});
it('a narrower opening sticking out on both sides keeps its longer outside part, or is dropped under 0.30 m', () => {
  // The loser can only reach past both sides of the winner when the winner is the manual one (narrower).
  const longer = resolveOpeningOverlaps([
    pair('OPENING', 0.5, 2.5), pair('DOOR', 1, 0.9, {}, { manual: true }),
  ], walls);
  expect(longer.pairs.find(({ meta }) => meta.manual)!.opening).toMatchObject({ offset: 1, width: 0.9 });
  const rest = longer.pairs.find(({ meta }) => !meta.manual)!.opening;
  expect(rest.offset).toBe(1.9);
  expect(rest.offset + rest.width).toBeCloseTo(3);
  const short = resolveOpeningOverlaps([
    pair('OPENING', 0.8, 1.3), pair('DOOR', 1, 0.9, {}, { manual: true }),
  ], walls);
  expect(spans(short.pairs)).toEqual([['DOOR', 1, 0.9]]);
  expect(short.dropped).toHaveLength(1);
});
it('a same-type merge over 6 m trims the narrower part instead, keeping its longer outside part', () => {
  const result = resolveOpeningOverlaps([pair('WINDOW', 0, 4), pair('WINDOW', 3.5, 3)], walls);
  expect(result.pairs).toHaveLength(2);
  const [wide, narrow] = result.pairs.map(({ opening }) => opening);
  expect(wide).toMatchObject({ offset: 0, width: 4 });
  expect(narrow!.offset).toBe(4);
  expect(narrow!.width).toBeCloseTo(2.5);
  expect(result.merged).toBe(1);
  expectClean(result.pairs);
  // Exactly 6 m still merges.
  expect(resolveOpeningOverlaps([pair('WINDOW', 0, 4), pair('WINDOW', 3, 3)], walls).pairs).toHaveLength(1);
});
it('a chain of three overlapping parts resolves in repeated passes to a clean set', () => {
  // A + B merge to 0.5..2.6, which then reaches C; a door D overlaps the merged window and is trimmed.
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 1.2, {}, { confidence: 'medium' }),
    pair('WINDOW', 1.5, 1.1, {}, { confidence: 'low' }),
    pair('WINDOW', 2.5, 1.0, {}, { confidence: 'high' }),
    pair('DOOR', 3.3, 0.9),
    pair('WINDOW', 0.2, 0.6, { wallIndex: 1 }),
  ], walls);
  expectClean(result.pairs);
  const windows = result.pairs.filter(({ opening }) => opening.type === 'WINDOW' && opening.wallIndex === 0);
  expect(windows).toHaveLength(1);
  expect(windows[0]!.opening.offset).toBe(0.5);
  expect(windows[0]!.opening.offset + windows[0]!.opening.width).toBeCloseTo(3.5);
  expect(windows[0]!.meta).toEqual({ confidence: 'low' });
  const door = result.pairs.find(({ opening }) => opening.type === 'DOOR')!.opening;
  expect(door.offset).toBe(windows[0]!.opening.offset + windows[0]!.opening.width);
  expect(door.offset + door.width).toBeCloseTo(4.2);
  expect(result.merged).toBe(3);
  expect(result.pairs.find(({ opening }) => opening.wallIndex === 1)!.opening).toMatchObject({ offset: 0.2, width: 0.6 });
});
it('a manual glass door is never trimmed by a scanned opening, even a wider one', () => {
  const result = resolveOpeningOverlaps([
    pair('WINDOW', 0.5, 2, {}, { confidence: 'high' }), pair('DOOR', 2, 0.9, {}, { manual: true, method: 'capturedRoom', reseated: true }),
  ], walls);
  expect(result.pairs.find(({ meta }) => meta.manual)!.opening).toMatchObject({ offset: 2, width: 0.9 });
  const window = result.pairs.find(({ meta }) => !meta.manual)!.opening;
  expect(window).toMatchObject({ offset: 0.5, width: 1.5 });
});
it('a manual door merges with an overlapping same-type scanned part and keeps the manual meta', () => {
  // RoomPlan splits a glass sliding door into 0.55–1.45 and 0.95–2.35 m; the glass-door mark landed on the first part.
  const manual = { manual: true as const, method: 'capturedRoom' as const, reseated: true };
  const door = resolveOpeningOverlaps([pair('DOOR', 0.55, 0.9, {}, manual), pair('DOOR', 0.95, 1.4, {}, { confidence: 'high' })], walls);
  expect(door.pairs).toHaveLength(1);
  expect(door.pairs[0]!.opening.offset).toBe(0.55);
  expect(door.pairs[0]!.opening.width).toBeCloseTo(1.8);
  expect(door.pairs[0]!.meta).toEqual(manual);
  expect(door.merged).toBe(1);
  // Over 6 m the scanned part is trimmed instead, even when it is the wider one.
  const capped = resolveOpeningOverlaps([pair('DOOR', 0, 4.5, {}, { confidence: 'high' }), pair('DOOR', 4, 2.5, {}, manual)], walls);
  expect(spans(capped.pairs)).toEqual([['DOOR', 0, 4], ['DOOR', 4, 2.5]]);
  expect(capped.pairs[1]!.meta).toEqual(manual);
});
it('counts each affected opening once: a loser trimmed by two winners is 1', () => {
  // The door (1.1 m) is narrower than both passages (1.2 m) and overlaps each of them.
  const result = resolveOpeningOverlaps([pair('OPENING', 0, 1.2), pair('DOOR', 1, 1.1), pair('OPENING', 2, 1.2)], walls);
  expectClean(result.pairs);
  const door = result.pairs.find(({ opening }) => opening.type === 'DOOR')!.opening;
  expect(door.offset).toBe(1.2);
  expect(door.offset + door.width).toBeCloseTo(2);
  expect(result.merged).toBe(1);
  // Trimmed by one to 1.2–1.6 m, then dropped by the other (0.2 m left): counted once. A door under a passage loses
  // nothing (P3-2f7d), so it counts as merged.
  const gone = resolveOpeningOverlaps([pair('OPENING', 0, 1.2), pair('DOOR', 1, 0.6), pair('OPENING', 1.4, 1.2)], walls);
  expect(gone.dropped).toHaveLength(1);
  expect(gone.merged).toBe(1);
  // Under a window the door is a real loss: dropped, not merged.
  const lost = resolveOpeningOverlaps([pair('WINDOW', 0, 1.2), pair('DOOR', 1, 0.6), pair('WINDOW', 1.4, 1.2)], walls);
  expect(lost.dropped).toHaveLength(1);
  expect(lost.merged).toBe(0);
});
it('two overlapping manual openings are merged and keep the manual meta', () => {
  const manual = { manual: true as const, method: 'capturedRoom' as const, reseated: false };
  const result = resolveOpeningOverlaps([pair('DOOR', 1, 0.9, {}, manual), pair('DOOR', 1.5, 0.9, {}, manual)], walls);
  expect(result.pairs).toHaveLength(1);
  expect(result.pairs[0]!.opening.offset).toBe(1);
  expect(result.pairs[0]!.opening.width).toBeCloseTo(1.4);
  expect(result.pairs[0]!.meta).toEqual(manual);
  expect(result.merged).toBe(1);
});

describe('P3-2f7d: covered openings', () => {
  it('a dropped entry carries its winner\'s type; a same-type merge has no dropped entry', () => {
    const covered = resolveOpeningOverlaps([pair('OPENING', 0.5, 2), pair('DOOR', 1, 0.9)], walls);
    expect(covered.dropped.map(({ byType }) => byType)).toEqual(['OPENING']);
    expect(resolveOpeningOverlaps([pair('DOOR', 0.5, 1), pair('DOOR', 1, 1)], walls).dropped).toEqual([]);
  });
  it('merged counts a harmless covered loser once and a door under a window not at all', () => {
    const windowUnderDoor = resolveOpeningOverlaps([pair('DOOR', 0.5, 2), pair('WINDOW', 1, 0.9)], walls);
    expect(windowUnderDoor.dropped).toHaveLength(1);
    expect(windowUnderDoor.merged).toBe(1);
    const doorUnderWindow = resolveOpeningOverlaps([pair('WINDOW', 0.5, 2), pair('DOOR', 1, 0.9)], walls);
    expect(doorUnderWindow.dropped).toHaveLength(1);
    expect(doorUnderWindow.merged).toBe(0);
    // A manual loser is never counted as merged (it stays in MARKS_DROPPED).
    const manual = resolveOpeningOverlaps([pair('DOOR', 0.5, 2, {}, { manual: true, method: 'capturedRoom', reseated: false }),
      pair('WINDOW', 1, 0.9, {}, { manual: true, method: 'capturedRoom', reseated: false })], walls);
    expect(manual.dropped).toHaveLength(1);
    expect(manual.merged).toBe(0);
  });
  it.each([
    ['DOOR', 'DOOR', true], ['DOOR', 'WINDOW', false], ['DOOR', 'OPENING', true],
    ['WINDOW', 'DOOR', true], ['WINDOW', 'WINDOW', true], ['WINDOW', 'OPENING', true],
    ['OPENING', 'DOOR', true], ['OPENING', 'WINDOW', false], ['OPENING', 'OPENING', true],
  ] as const)('isHarmlessCover(%s under %s) is %s', (loser, by, harmless) => {
    expect(isHarmlessCover(loser, by)).toBe(harmless);
  });
});
