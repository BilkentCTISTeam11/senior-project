import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon } from '@keyif/scene-schema';
import {
  ensureCounterClockwise,
  isCounterClockwise,
  pointInPolygon,
  polygonArea,
  validatePolygon,
  wallsOf,
} from './polygon';

describe('polygon', () => {
  const rect = rectangularRoomPolygon(4.2, 3.6);

  it('rectangular helper is counter-clockwise with the expected area', () => {
    expect(isCounterClockwise(rect)).toBe(true);
    expect(polygonArea(rect)).toBeCloseTo(15.12, 6);
  });

  it('accepts a simple polygon', () => {
    expect(validatePolygon(rect)).toEqual([]);
  });

  it('rejects fewer than three vertices', () => {
    expect(
      validatePolygon([
        [0, 0],
        [1, 0],
      ]).map((i) => i.code),
    ).toEqual(['TOO_FEW_VERTICES']);
  });

  it('rejects a bow-tie (self-intersecting) polygon', () => {
    const bowtie = [
      [0, 0],
      [2, 2],
      [2, 0],
      [0, 2],
    ] as const;
    const codes = validatePolygon(bowtie.map(([x, z]) => [x, z])).map((i) => i.code);
    expect(codes).toContain('SELF_INTERSECTING');
  });

  it('rejects duplicated corners', () => {
    const dup = [
      [0, 0],
      [0, 0],
      [3, 0],
      [3, 3],
    ] as const;
    expect(validatePolygon(dup.map(([x, z]) => [x, z])).map((i) => i.code)).toEqual([
      'DEGENERATE_EDGE',
    ]);
  });

  it('normalises clockwise input to counter-clockwise', () => {
    const cw = [...rect].reverse();
    expect(isCounterClockwise(cw)).toBe(false);
    expect(isCounterClockwise(ensureCounterClockwise(cw))).toBe(true);
  });

  it('classifies points inside, outside and on the boundary', () => {
    expect(pointInPolygon([1, 1], rect)).toBe(true);
    expect(pointInPolygon([5, 1], rect)).toBe(false);
    expect(pointInPolygon([0, 1.5], rect)).toBe(true);
  });

  it('computes walls with inward normals', () => {
    const walls = wallsOf(rect);
    expect(walls).toHaveLength(4);
    expect(walls[0]!.length).toBeCloseTo(4.2);
    // Wall 0 runs along +X at z=0; the room lies at z>0, so the inward normal points +Z.
    expect(walls[0]!.inwardNormal[0]).toBeCloseTo(0);
    expect(walls[0]!.inwardNormal[1]).toBeCloseTo(1);
  });
});
