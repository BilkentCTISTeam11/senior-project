import { describe, expect, it } from 'vitest';
import { connectionShapeError, openingIdsOf, orderStairSpaces, prunedOpenings, reorderLevels, stairParamsDowngrade, stairParamsIssue } from './homes.rules';

describe('connectionShapeError (P3-0 §5.5)', () => {
  it('accepts a door between two spaces with both openings, and an entrance with one', () => {
    expect(connectionShapeError({ kind: 'DOOR', spaceAId: 'a', spaceBId: 'b', openingAId: 'o1', openingBId: 'o2' })).toBeNull();
    expect(connectionShapeError({ kind: 'DOOR', spaceAId: 'a', openingAId: 'o1' })).toBeNull();
    expect(connectionShapeError({ kind: 'OPENING', spaceAId: 'a', spaceBId: null, openingAId: 'o1' })).toBeNull();
  });

  it('refuses the same space twice', () => {
    expect(connectionShapeError({ kind: 'OPENING', spaceAId: 'a', spaceBId: 'a', openingAId: 'o1', openingBId: 'o2' })).toMatch(/different/);
  });

  it('DOOR and OPENING need openingAId, and openingBId when spaceBId is set', () => {
    expect(connectionShapeError({ kind: 'DOOR', spaceAId: 'a' })).toMatch(/openingAId/);
    expect(connectionShapeError({ kind: 'OPENING', spaceAId: 'a', spaceBId: 'b', openingAId: 'o1' })).toMatch(/openingBId/);
  });

  it('openingBId without spaceBId is refused', () => {
    expect(connectionShapeError({ kind: 'RAMP', spaceAId: 'a', openingBId: 'o2' })).toMatch(/spaceBId/);
  });

  it('STAIR needs both spaces and validates params with StairParams', () => {
    const params = { version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a' })).toMatch(/both spaces/);
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b' })).toBeNull();
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params })).toBeNull();
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params: {} })).toMatch(/invalid/);
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: 'o1' })).toMatch(/no openings/);
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingBId: 'o1' })).toMatch(/no openings/);
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params: { ...params, steps: Array(900).fill({ rise: 0.2, going: 0.25 }) } })).toMatch(/too large/);
  });

  it('stairParamsIssue reports the first zod field path', () => {
    const params = { version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };
    expect(stairParamsIssue(params)).toBeNull();
    expect(stairParamsIssue({ ...params, width: 9 })?.path).toBe('width');
    expect(stairParamsIssue({ ...params, steps: [{ rise: 0.2, going: 0.25 }, { rise: 1, going: 0.25 }] })?.path).toBe('steps.1.rise');
    expect(stairParamsIssue({ ...params, type: 'U', turn: 'LEFT' })?.path).toBe('flightSplit');
  });

  it('orderStairSpaces puts the lower floor first and refuses a difference under 0.10 m', () => {
    const low = { id: 'low', floorHeight: 0 };
    const high = { id: 'high', floorHeight: 2.8 };
    expect(orderStairSpaces(low, high)).toEqual({ lower: low, upper: high });
    expect(orderStairSpaces(high, low)).toEqual({ lower: low, upper: high });
    expect(orderStairSpaces(low, { id: 'x', floorHeight: 0.09 })).toBeNull();
    expect(orderStairSpaces(low, { id: 'x', floorHeight: 0.1 })).not.toBeNull();
    expect(orderStairSpaces(low, { id: 'x', floorHeight: 0 })).toBeNull();
  });

  it('accepts only empty params for the other kinds and caps their size', () => {
    expect(connectionShapeError({ kind: 'LIFT', spaceAId: 'a', spaceBId: 'b', params: {} })).toBeNull();
    expect(connectionShapeError({ kind: 'LIFT', spaceAId: 'a', spaceBId: 'b', params: { speed: 1 } })).toMatch(/not supported/);
    expect(connectionShapeError({ kind: 'LIFT', spaceAId: 'a', spaceBId: 'b', params: { x: 'y'.repeat(5000) } })).toMatch(/too large/);
  });
});

describe('openingIdsOf', () => {
  it('collects wall and interior-wall openings', () => {
    const ids = openingIdsOf({
      openings: [{ id: 'w1' }, { id: 'w2' }] as never,
      structureOpenings: [{ id: 's1' }] as never,
    });
    expect([...ids].sort()).toEqual(['s1', 'w1', 'w2']);
    expect(openingIdsOf({ openings: [] as never }).size).toBe(0);
  });
});

describe('prunedOpenings (B5)', () => {
  const conns = [
    { id: 'c1', spaceAId: 's', spaceBId: 't', openingAId: 'gone', openingBId: 'other' },
    { id: 'c2', spaceAId: 't', spaceBId: 's', openingAId: 'gone', openingBId: 'gone' },
    { id: 'c3', spaceAId: 's', spaceBId: null, openingAId: 'kept', openingBId: null },
    { id: 'c4', spaceAId: 's', spaceBId: 't', openingAId: null, openingBId: null },
  ];
  it('clears only the side that belongs to the edited space and whose opening is gone', () => {
    expect(prunedOpenings('s', conns, new Set(['kept']))).toEqual([
      { id: 'c1', clearA: true, clearB: false },
      { id: 'c2', clearA: false, clearB: true },
    ]);
  });
  it('is empty when every opening still exists', () => {
    expect(prunedOpenings('s', conns, new Set(['kept', 'gone']))).toEqual([]);
  });
});

describe('reorderLevels', () => {
  const levels = [
    { id: 'b', sortOrder: 0 },
    { id: 'g', sortOrder: 1 },
    { id: 'f1', sortOrder: 2 },
  ];
  it('moves a level and shifts the others into a contiguous order', () => {
    expect(reorderLevels(levels, 'f1', 0)).toEqual([
      { id: 'f1', sortOrder: 0 },
      { id: 'b', sortOrder: 1 },
      { id: 'g', sortOrder: 2 },
    ]);
    expect(reorderLevels(levels, 'b', 1)).toEqual([
      { id: 'g', sortOrder: 0 },
      { id: 'b', sortOrder: 1 },
      { id: 'f1', sortOrder: 2 },
    ]);
  });
  it('clamps a target past the end and normalises gaps', () => {
    expect(reorderLevels([{ id: 'a', sortOrder: 0 }, { id: 'b', sortOrder: 5 }], 'a', 99)).toEqual([
      { id: 'b', sortOrder: 0 },
      { id: 'a', sortOrder: 1 },
    ]);
  });
});

describe('stairParamsDowngrade (P3-6e R4 / P3-6f)', () => {
  const v = (version: number, type = 'STRAIGHT') => ({ version, type });
  it('flags older params over newer stored ones', () => {
    expect(stairParamsDowngrade(v(2), v(1))).toEqual({ stored: 2, sent: 1 });
    expect(stairParamsDowngrade(v(3, 'HELICAL'), v(2, 'HELICAL'))).toEqual({ stored: 3, sent: 2 });
  });
  it('allows equal or newer versions, missing data, and a deliberate switch from radial to linear at v2', () => {
    expect(stairParamsDowngrade(v(2), v(2))).toBeNull();
    expect(stairParamsDowngrade(v(1), v(3, 'SPIRAL'))).toBeNull();
    expect(stairParamsDowngrade(null, v(1))).toBeNull();
    expect(stairParamsDowngrade(v(3, 'SPIRAL'), undefined)).toBeNull();
    expect(stairParamsDowngrade(v(3, 'SPIRAL'), null)).toBeNull();
    expect(stairParamsDowngrade(v(3, 'SPIRAL'), v(2, 'U'))).toBeNull();
    expect(stairParamsDowngrade(v(3, 'HELICAL'), v(1, 'STRAIGHT'))).toBeNull();
    expect(stairParamsDowngrade(v(3, 'SPIRAL'), v(1, 'SPIRAL'))).toEqual({ stored: 3, sent: 1 });
    expect(stairParamsDowngrade(v(3, 'STRAIGHT'), v(1))).toEqual({ stored: 3, sent: 1 });
  });
});
