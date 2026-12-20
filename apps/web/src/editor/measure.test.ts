import { describe, expect, it } from 'vitest';
import { closestPointPair, cm, formatCm, formatDims, parseMeasurementPrefs, spacingLines } from './measure';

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

describe('parseMeasurementPrefs', () => {
  it('starts with every overlay off', () => {
    expect(parseMeasurementPrefs(null)).toEqual({ room: false, dimensions: false, spacing: false, person: false });
    expect(parseMeasurementPrefs('false')).toEqual({ room: false, dimensions: false, spacing: false, person: false });
  });

  it('keeps a remembered single "on" flag meaning all three overlays', () => {
    expect(parseMeasurementPrefs('true')).toEqual({ room: true, dimensions: true, spacing: true, person: false });
  });

  it('reads each overlay separately and ignores anything that is not exactly true', () => {
    expect(parseMeasurementPrefs('{"room":true,"dimensions":false,"spacing":true}')).toEqual({
      room: true,
      dimensions: false,
      spacing: true,
      person: false,
    });
    expect(parseMeasurementPrefs('{"room":"yes","spacing":1,"person":"on"}')).toEqual({
      room: false,
      dimensions: false,
      spacing: false,
      person: false,
    });
  });

  it('HUMAN-01: reads the human figure choice', () => {
    expect(parseMeasurementPrefs('{"room":false,"dimensions":false,"spacing":false,"person":true}')).toEqual({
      room: false,
      dimensions: false,
      spacing: false,
      person: true,
    });
  });

  it('falls back to off for unreadable values', () => {
    expect(parseMeasurementPrefs('not json')).toEqual({ room: false, dimensions: false, spacing: false, person: false });
    expect(parseMeasurementPrefs('42')).toEqual({ room: false, dimensions: false, spacing: false, person: false });
    expect(parseMeasurementPrefs('null')).toEqual({ room: false, dimensions: false, spacing: false, person: false });
  });
});

describe('closestPointPair (54-D)', () => {
  it('finds the nearest points between two boxes and between a box and a wall', () => {
    const box = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
    const other = [[2, 0.2], [3, 0.2], [3, 0.8], [2, 0.8]] as const;
    const pair = closestPointPair(box, other);
    expect(pair.distance).toBeCloseTo(1);
    expect(pair.from[0]).toBeCloseTo(1);
    expect(pair.to[0]).toBeCloseTo(2);
    const wall = [[-1, 3], [4, 3]] as const;
    const toWall = closestPointPair(box, wall);
    expect(toWall.distance).toBeCloseTo(2);
    expect(toWall.to[1]).toBeCloseTo(3);
  });
});
