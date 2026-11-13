import { describe, expect, it } from 'vitest';
import { ensureCounterClockwise, wallsOf } from '@keyif/scene-engine';
import type { DollhouseRoomGeometry } from '@keyif/scene-engine';
import { bodyCutY, buildWallCaps, contextCapY, EMPTY_CONTEXT_CAPS, buildContextCaps } from './cutWalls';
import type { HomeDetail } from './homes.api';

it('contextCapY: the cap sits at the band top only while that top passes through the wall', () => {
  expect(contextCapY(3.65, 0, 5)).toBe(3.65); // a 5 m hall wall cut at 3.65
  expect(contextCapY(3.65, 0, 2.6)).toBeNull(); // a wall that ends under the band top: it has its own top
  expect(contextCapY(3.65, 3.65, 5)).toBeNull(); // the wall starts at the band top
  expect(contextCapY(3.65, 4, 5)).toBeNull(); // a wall above the band
  expect(contextCapY(undefined, 0, 5)).toBeNull(); // a full band (no band top)
});

it('buildContextCaps: nothing without a chosen level or a band top', () => {
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], null, 3)).toBe(EMPTY_CONTEXT_CAPS);
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], 'L1', null)).toBe(EMPTY_CONTEXT_CAPS);
});

describe('P3-6o: tall (uncut) rooms', () => {
  const poly: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const geo = (spaceId: string) => ({ spaceId, levelId: 'L1', height: 2.6, transform: { x: 0, y: 0, z: 0, rotationY: 0 }, walls: wallsOf(ensureCounterClockwise(poly)) }) as unknown as DollhouseRoomGeometry;
  const home = { spaces: ['a', 'b'].map((id) => ({ id, room: { openings: [], structures: [], structureOpenings: [] } })) } as unknown as HomeDetail;

  it('buildWallCaps: an excluded room gets no cap, the others do', () => {
    const rooms = [geo('a'), geo('b')];
    expect([...buildWallCaps(home, rooms).keys()].sort()).toEqual(['a', 'b']);
    expect([...buildWallCaps(home, rooms, [], new Set(['a'])).keys()]).toEqual(['b']);
  });

  it('bodyCutY: unchanged for rooms that are not tall', () => {
    expect(bodyCutY(0.8, 1.2)).toBe(1.2);
    expect(bodyCutY(1.2, 0.8, false, false)).toBe(1.2);
    expect(bodyCutY(undefined, 0.8)).toBe(0.8);
    expect(bodyCutY(undefined, undefined)).toBeUndefined();
  });

  it('bodyCutY: a body between a tall room and a low one is uncut', () => {
    expect(bodyCutY(undefined, 0.8, true, false)).toBeUndefined();
    expect(bodyCutY(0.8, undefined, false, true)).toBeUndefined();
    expect(bodyCutY(0.8, 0.8, true, false)).toBeUndefined();
  });

  it('bodyCutY: one tall room and one not on this stage is uncut', () => {
    expect(bodyCutY(undefined, undefined, true, false)).toBeUndefined();
    expect(bodyCutY(undefined, undefined, false, true)).toBeUndefined();
  });
});
