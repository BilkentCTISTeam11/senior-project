import { describe, expect, it } from 'vitest';
import { connectionShapeError, openingIdsOf, prunedOpenings, reorderLevels } from './homes.rules';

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

  it('STAIR needs both spaces and rejects params until P3-6', () => {
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a' })).toMatch(/both spaces/);
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b' })).toBeNull();
    expect(connectionShapeError({ kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', params: {} })).toMatch(/not supported/);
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
