import { describe, expect, it } from 'vitest';
import { cm, formatCm, formatDims, spacingLines } from './measure';

describe('measurement formatting', () => {
  it('always renders centimetres, rounded to whole numbers', () => {
    expect(cm(0.124)).toBe(12);
    expect(cm(0.126)).toBe(13);
    expect(formatCm(6)).toBe('600 cm');
    expect(formatCm(2.7)).toBe('270 cm');
  });

  it('formats a product as width×depth×height', () => {
    expect(formatDims({ width: 2.28, depth: 0.98, height: 0.78 })).toBe('228×98×78 cm');
  });
});

describe('spacingLines', () => {
  const clearance = {
    itemId: 'a',
    walls: [],
    nearestWall: { wallIndex: 2, distance: 0.124 },
    neighbours: [
      { itemId: 'b', distance: 0.45 },
      { itemId: 'c', distance: 1.2 },
      { itemId: 'd', distance: 2.9 },
    ],
  } as unknown as Parameters<typeof spacingLines>[0];

  it('lists the nearest wall first, then at most two neighbours, in cm', () => {
    expect(spacingLines(clearance)).toEqual([
      { kind: 'wall', cm: 12, wallIndex: 2 },
      { kind: 'neighbour', cm: 45 },
      { kind: 'neighbour', cm: 120 },
    ]);
  });

  it('is empty without a clearance and skips a missing nearest wall', () => {
    expect(spacingLines(undefined)).toEqual([]);
    const noWall = { ...(clearance as object), nearestWall: null } as unknown as Parameters<
      typeof spacingLines
    >[0];
    expect(spacingLines(noWall).every((l) => l.kind === 'neighbour')).toBe(true);
  });
});
