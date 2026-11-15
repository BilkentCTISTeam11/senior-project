import { rotateY, spaceToHome } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { capturePlacement, connectionKey, connectionsInScope, diffConnections, matchLevel, rankByElevation, canonicalJson, stairSeedUpdate } from './home-capture.rules';

const level = (id: string, elevation: number, sortOrder: number) => ({ id, elevation, sortOrder });

describe('matchLevel (server-side level reuse, §5.2 step 4 / R2)', () => {
  const levels = [level('ground', 0, 1), level('basement', -2.8, 0), level('first', 2.9, 2)];

  it('reuses the level within ±0.5 m and picks the nearest', () => {
    expect(matchLevel(levels, 0.31)?.id).toBe('ground');
    expect(matchLevel(levels, -0.5)?.id).toBe('ground');
    expect(matchLevel(levels, 2.5)?.id).toBe('first');
    expect(matchLevel(levels, -3.2)?.id).toBe('basement');
  });

  it('returns null beyond the tolerance (a new level is created)', () => {
    expect(matchLevel(levels, 0.51)).toBeNull();
    expect(matchLevel(levels, 5.9)).toBeNull();
    expect(matchLevel([], 0)).toBeNull();
  });

  it('is deterministic on a tie: lower stacking position first', () => {
    expect(matchLevel([level('b', 0.4, 1), level('a', -0.4, 0)], 0)?.id).toBe('a');
  });

  it('matches by elevation, never by story index: a basement scanned later does not renumber the others', () => {
    // The datum stays room 1's floor (§4.2): elevations sent before and after a basement appears are identical.
    const before = [level('ground', 0, 0), level('first', 2.9, 1)];
    const withBasement = [...before, level('basement', -2.7, 2)];
    expect(matchLevel(withBasement, 0)?.id).toBe('ground');
    expect(matchLevel(withBasement, 2.9)?.id).toBe('first');
    expect(rankByElevation(withBasement)).toEqual([
      { id: 'basement', sortOrder: 0 },
      { id: 'ground', sortOrder: 1 },
      { id: 'first', sortOrder: 2 },
    ]);
  });
});

describe('rankByElevation', () => {
  it('keeps the previous order of levels at the same elevation', () => {
    expect(rankByElevation([level('x', 0, 3), level('y', 0, 1), level('z', -1, 2)]).map((l) => l.id)).toEqual(['z', 'y', 'x']);
  });
});

describe('capturePlacement (origin compensation, §5.2 step 6)', () => {
  it('keeps every home-frame corner where the client placed the submitted polygon', () => {
    const submitted: [number, number][] = [[0.4, 0.25], [4.4, 0.25], [4.4, 3.25], [0.4, 3.25]];
    const anchor: [number, number] = [0.4, 0.25]; // the polygon's minimum: the server re-anchors it to (0, 0)
    const stored = submitted.map(([x, z]) => [x - anchor[0], z - anchor[1]] as [number, number]);
    const client = { x: 6, z: -2, rotationY: 0.7, elevation: 0 };
    const placed = { ...capturePlacement(client, anchor), elevation: 0 };
    for (let i = 0; i < submitted.length; i++) {
      const want = spaceToHome(client, 0, submitted[i]!);
      const got = spaceToHome(placed, 0, stored[i]!);
      expect(got.x).toBeCloseTo(want.x, 9);
      expect(got.z).toBeCloseTo(want.z, 9);
    }
    expect(placed.rotationY).toBe(0.7);
  });

  it('is the identity for an anchor at the origin and deterministic for a retry', () => {
    expect(capturePlacement({ x: 1, z: 2, rotationY: 3 }, [0, 0])).toEqual({ x: 1, z: 2, rotationY: 3 });
    const a = capturePlacement({ x: 1.1, z: -2.2, rotationY: 0.3 }, [0.123, 4.56]);
    const b = capturePlacement({ x: 1.1, z: -2.2, rotationY: 0.3 }, [0.123, 4.56]);
    expect(a).toEqual(b);
    const [dx, dz] = rotateY([0.123, 4.56], 0.3);
    expect(a.x).toBeCloseTo(1.1 + dx, 12);
    expect(a.z).toBeCloseTo(-2.2 + dz, 12);
  });
});

describe('connection diff (§5.3 step 3)', () => {
  const c = (kind: string, a: string, oa: string | null, b: string | null, ob: string | null) => ({
    kind, spaceAId: a, openingAId: oa, spaceBId: b, openingBId: ob,
  });

  it('keys are order-free and include the kind', () => {
    expect(connectionKey(c('DOOR', 's1', 'o1', 's2', 'o2'))).toBe(connectionKey(c('DOOR', 's2', 'o2', 's1', 'o1')));
    expect(connectionKey(c('DOOR', 's1', 'o1', 's2', 'o2'))).not.toBe(connectionKey(c('OPENING', 's1', 'o1', 's2', 'o2')));
    expect(connectionKey(c('STAIR', 's1', null, 's2', null))).toBe(connectionKey(c('STAIR', 's2', null, 's1', null)));
  });

  it('keeps unchanged pairs (same ids), removes the rest and inserts the missing ones once', () => {
    const existing = [
      { id: 'keep', ...c('DOOR', 's1', 'o1', 's2', 'o2') },
      { id: 'gone', ...c('DOOR', 's3', 'o3', 's4', 'o4') },
      { id: 'dup', ...c('DOOR', 's2', 'o2', 's1', 'o1') },
    ];
    const desired = [
      { index: 0, ...c('DOOR', 's2', 'o2', 's1', 'o1') },
      { index: 1, ...c('STAIR', 's1', null, 's5', null) },
      { index: 2, ...c('STAIR', 's5', null, 's1', null) },
    ];
    const diff = diffConnections(existing, desired);
    expect(diff.keep).toEqual(['keep']);
    expect(diff.remove.sort()).toEqual(['dup', 'gone']);
    expect(diff.insert.map((d) => d.index)).toEqual([1]);
  });

  it('an identical retry is a no-op', () => {
    const desired = [{ index: 0, ...c('OPENING', 's1', 'o1', 's2', 'o2') }];
    const existing = [{ id: 'x', ...c('OPENING', 's1', 'o1', 's2', 'o2') }];
    expect(diffConnections(existing, desired)).toEqual({ keep: ['x'], remove: [], insert: [] });
  });

  it('P3-5a: a layout that names only the new session diffs only links touching its spaces', () => {
    const existing = [
      { id: 'old', ...c('DOOR', 's1', 'o1', 's2', 'o2') },
      { id: 'cross', ...c('DOOR', 's2', 'o3', 's9', 'o4') },
      { id: 'stair', ...c('STAIR', 's1', null, null, null) },
    ];
    const scoped = connectionsInScope(existing, new Set(['s9']));
    expect(scoped.map((e) => e.id)).toEqual(['cross']);
    expect(diffConnections(scoped, []).remove).toEqual(['cross']);
    expect(connectionsInScope(existing, new Set(['s1', 's2', 's9'])).map((e) => e.id)).toEqual(['old', 'cross', 'stair']);
    expect(connectionsInScope(existing, new Set())).toEqual([]);
  });

  it('an empty body removes every capture connection', () => {
    expect(diffConnections([{ id: 'x', ...c('DOOR', 's1', 'o1', 's2', 'o2') }], [])).toEqual({ keep: [], remove: ['x'], insert: [] });
  });
});

describe('stairSeedUpdate (P3-6i i3 write rule)', () => {
  const seed = { version: 1, type: 'STRAIGHT', origin: [2, 4], direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 };

  it('canonicalJson ignores key order at every depth but not array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: [1, 2] } })).toBe(canonicalJson({ a: { c: [1, 2], d: 1 }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });

  it('writes nothing when the stored JSON equals the seed, whatever the key order or null/undefined form', () => {
    expect(stairSeedUpdate({ treadDepth: 0.25, riserCount: 14, width: 0.9, direction: 0, origin: [2, 4], type: 'STRAIGHT', version: 1 }, seed)).toBeNull();
    expect(stairSeedUpdate(null, null)).toBeNull();
    expect(stairSeedUpdate(undefined, null)).toBeNull();
  });

  it('writes the seed when it is new or differs, and null to clear a previous seed', () => {
    expect(stairSeedUpdate(null, seed)).toEqual({ params: seed });
    expect(stairSeedUpdate({ ...seed, width: 1 }, seed)).toEqual({ params: seed });
    expect(stairSeedUpdate(seed, null)).toEqual({ params: null });
  });

  it('a seed that fails stairParamsIssue or the byte limit counts as no seed', () => {
    expect(stairSeedUpdate(null, { ...seed, width: 9 })).toBeNull();
    expect(stairSeedUpdate(seed, { ...seed, width: 9 })).toEqual({ params: null });
    expect(stairSeedUpdate(null, { ...seed, pad: 'x'.repeat(5000) })).toBeNull();
  });
});
