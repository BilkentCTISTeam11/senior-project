import { wallsOf } from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { openingFaults, resizeOpenings } from './resizeOpenings';

const window = (id: string, wallIndex: number, offset: number, width = 1): RoomOpening => ({
  id, wallIndex, offset, width, type: 'WINDOW', height: 1.2, sillHeight: 0.9, swing: 'NONE',
});
const room = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

describe('openingFaults', () => {
  const walls = wallsOf(room(4, 3));

  it('finds nothing where every opening fits, also edge to edge', () => {
    expect(openingFaults([window('a', 0, 0, 2), window('b', 0, 2, 2), window('c', 1, 0, 3)], walls)).toEqual({ tooWide: [], offWall: [], overlapping: [] });
    expect(openingFaults([], walls)).toEqual({ tooWide: [], offWall: [], overlapping: [] });
  });

  it('names the openings: too wide, off its wall, or on top of another', () => {
    const openings = [window('wide', 1, 0, 3.2), window('left', 0, -0.2), window('right', 2, 3.5), window('a', 3, 0), window('b', 3, 0.5), window('gone', 9, 0)];
    expect(openingFaults(openings, walls)).toEqual({ tooWide: ['wide'], offWall: ['left', 'right', 'gone'], overlapping: ['a', 'b'] });
    // Two on a wall that is gone lie on top of each other all the same.
    expect(openingFaults([window('a', 9, 0), window('b', 9, 0)], walls)).toEqual({ tooWide: [], offWall: ['a', 'b'], overlapping: ['a', 'b'] });
    // The same place on another wall is no overlap.
    expect(openingFaults([window('a', 0, 1), window('b', 1, 1)], walls).overlapping).toEqual([]);
  });
});

describe('resizeOpenings', () => {
  it('without an anchor it measures from the minimum corner, as before', () => {
    const wider = resizeOpenings([window('a', 0, 1), window('c', 2, 0.5)], room(4, 3), room(5, 3));
    expect(wider.openings.map((o) => o.offset)).toEqual([1, 1.5]);
    expect(wider).toMatchObject({ changed: true, moved: 0, tooWide: 0, overlapping: 0 });
    const narrower = resizeOpenings([window('a', 0, 2.9), window('b', 0, 1.5), window('w', 2, 0, 3.8)], room(4, 3), room(3.5, 3));
    expect(narrower.openings.map((o) => o.offset)).toEqual([2.5, 1.5, -0.5]);
    expect(narrower).toMatchObject({ moved: 1, tooWide: 1, overlapping: 0 });
    expect(resizeOpenings([window('a', 0, 2.9), window('b', 0, 1.8)], room(4, 3), room(3.5, 3))).toMatchObject({ moved: 1, tooWide: 0, overlapping: 2 });
  });

  it("anchor 'sheet': a door on a wall nobody touched stays where it is when the outline grows to the left", () => {
    const grown: Vec2[] = [[-1, 0], [4, 0], [4, 3], [-1, 3]];
    const door = [window('a', 0, 0.5), window('b', 2, 0.5)];
    expect(resizeOpenings(door, room(4, 3), grown, { anchor: 'sheet' }).openings.map((o) => o.offset)).toEqual([1.5, 0.5]);
    expect(resizeOpenings(door, room(4, 3), grown).openings.map((o) => o.offset)).toEqual([0.5, 1.5]);
  });
});
