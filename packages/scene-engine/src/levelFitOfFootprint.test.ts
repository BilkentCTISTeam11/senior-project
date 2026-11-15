import { describe, expect, it } from 'vitest';
import type { RaisedArea } from '@keyif/scene-schema';
import { createLevelIndex, levelFitOfFootprint, levelOfFootprint, levelSharesOfFootprint } from './floorPlacement';

const area = (id: string, x: number, z: number, width: number, depth: number, elevation: number): RaisedArea => ({ id, x, z, width, depth, elevation }) as RaisedArea;
const fp = (cx: number, cz: number, width = 0.5, depth = 0.5) => ({ cx, cz, width, depth, rotationY: 0 });

describe('levelFitOfFootprint', () => {
  const room = { raisedAreas: [area('pod', 2, 1, 2, 2, 0.35), area('step', 5, 1, 1, 2, 0.15)] };

  it('is flat when the room has no raised level', () => {
    expect(levelFitOfFootprint({ raisedAreas: [] }, fp(1, 1))).toEqual({ fit: 'flat', levelId: null, y: 0 });
  });

  it('is one, with the level, for a footprint wholly on a raised area', () => {
    expect(levelFitOfFootprint(room, fp(3, 2))).toEqual({ fit: 'one', levelId: 'pod', y: 0.35 });
  });

  it('is one, with the room floor, for a footprint on no area', () => {
    expect(levelFitOfFootprint(room, fp(0.8, 3))).toEqual({ fit: 'one', levelId: null, y: 0 });
  });

  it('is a straddle for a footprint over an area edge, with the lowest touched level, as levelOfFootprint says', () => {
    const over = fp(4.05, 2, 0.5, 0.5);
    const fit = levelFitOfFootprint(room, over);
    expect(fit.fit).toBe('straddle');
    const lowest = levelOfFootprint(room, over);
    expect({ levelId: fit.levelId, y: fit.y }).toEqual(lowest);
    expect(fit.y).toBe(0);
  });

  it('a straddle of two raised areas is lowest-wins', () => {
    const two = { raisedAreas: [area('a', 0, 0, 2, 2, 0.3), area('b', 2, 0, 2, 2, 0.1)] };
    const fit = levelFitOfFootprint(two, fp(2, 1, 0.6, 0.6));
    expect(fit).toEqual({ fit: 'straddle', levelId: 'b', y: 0.1 });
  });

  it('takes a prebuilt index and rotation into account', () => {
    const index = createLevelIndex(room);
    expect(levelFitOfFootprint(room, fp(3, 2), index)).toEqual(levelFitOfFootprint(room, fp(3, 2)));
    // A long item rotated 45 degrees at the area edge pokes over it.
    expect(levelFitOfFootprint(room, { cx: 3, cz: 1.3, width: 1.6, depth: 0.2, rotationY: Math.PI / 4 }, index).fit).toBe('straddle');
  });

  it('leaves levelOfFootprint as it was', () => {
    expect(levelOfFootprint(room, fp(3, 2))).toEqual({ levelId: 'pod', y: 0.35 });
    expect(levelOfFootprint({ raisedAreas: [] }, fp(3, 2))).toEqual({ levelId: null, y: 0 });
  });
});

describe('levelSharesOfFootprint', () => {
  const room = { raisedAreas: [area('pod', 2, 1, 2, 2, 0.35)] };
  it('lists the floor first and shares that sum to one', () => {
    const r = levelSharesOfFootprint(room, fp(4, 2, 1, 1));
    expect(r.shares.map((s) => [s.levelId, s.y])).toEqual([[null, 0], ['pod', 0.35]]);
    expect(r.shares[0]!.share).toBeCloseTo(0.5, 9);
    expect(r.shares[1]!.share).toBeCloseTo(0.5, 9);
    expect(r.centre).toEqual({ levelId: 'pod', y: 0.35 });
  });
  it('is all floor in a flat room and fully on one level when inside it', () => {
    expect(levelSharesOfFootprint({ raisedAreas: [] }, fp(1, 1)).shares).toEqual([{ levelId: null, y: 0, share: 1 }]);
    const inside = levelSharesOfFootprint(room, fp(3, 2));
    expect(inside.shares[1]!.share).toBeCloseTo(1, 9);
    expect(inside.shares[0]!.share).toBeCloseTo(0, 9);
  });
  it('handles a rotated footprint and a hole', () => {
    const holed = { raisedAreas: [{ ...area('ring', 0, 0, 4, 4, 0.2), holes: [[[1, 1], [3, 1], [3, 3], [1, 3]]] } as RaisedArea] };
    const inHole = levelSharesOfFootprint(holed, fp(2, 2, 1, 1));
    expect(inHole.shares[0]!.share).toBeCloseTo(1, 9);
    const turned = levelSharesOfFootprint(room, { cx: 2, cz: 2, width: 1, depth: 1, rotationY: Math.PI / 4 });
    expect(turned.shares.reduce((a, s) => a + s.share, 0)).toBeCloseTo(1, 9);
  });
});
