import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from './polygon';
import { remapWallSpans, resizeRectangleKeepingVertices } from './wallSpans';

// x: 0..4, z: 0..3, CCW. Wall 0 along z = 0 (+x), wall 1 along x = 4, wall 2 along z = 3 (−x), wall 3 along x = 0.
const room: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const rotate = (polygon: Vec2[], by: number): Vec2[] => polygon.map((_, i) => polygon[(i + by) % polygon.length]!);

describe('resizeRectangleKeepingVertices (P3-2f5)', () => {
  it.each([0, 1, 2, 3])('vertex 0 at corner %i keeps every wall on its side', (by) => {
    const before = rotate(room, by);
    const after = resizeRectangleKeepingVertices(before, 5, 3.5);
    expect(after).toHaveLength(4);
    const [oldWalls, newWalls] = [wallsOf(before), wallsOf(after)];
    newWalls.forEach((wall, i) => {
      expect(wall.dir[0]).toBeCloseTo(oldWalls[i]!.dir[0], 9);
      expect(wall.dir[1]).toBeCloseTo(oldWalls[i]!.dir[1], 9);
    });
    expect(Math.max(...after.map(([x]) => x))).toBe(5);
    expect(Math.max(...after.map(([, z]) => z))).toBe(3.5);
    expect(Math.min(...after.map(([x]) => x))).toBe(0);
  });

  it('keeps a CW input CW (defensive: stored polygons are CCW)', () => {
    const cw = [...room].reverse();
    const after = resizeRectangleKeepingVertices(cw, 6, 2);
    expect(after).toEqual([[0, 2], [6, 2], [6, 0], [0, 0]]);
  });

  it('keeps the min corner of a room away from the origin', () => {
    const shifted = room.map(([x, z]) => [x + 2, z + 1] as Vec2);
    expect(resizeRectangleKeepingVertices(shifted, 5, 3)).toEqual([[2, 1], [7, 1], [7, 4], [2, 4]]);
  });
});

describe('remapWallSpans (P3-2f5)', () => {
  const spans = [
    { id: 'a', wallIndex: 0, offset: 1 },
    { id: 'b', wallIndex: 1, offset: 1 },
    { id: 'c', wallIndex: 2, offset: 1 },
    { id: 'd', wallIndex: 3, offset: 1 },
  ];

  it('moves a span on a wall whose start corner moves by the length change, so it stays in the room', () => {
    const wider = resizeRectangleKeepingVertices(room, 5, 3);
    const out = remapWallSpans(room, wider, spans);
    expect(out[0]).toBe(spans[0]);
    expect(out[1]).toBe(spans[1]);
    expect(out[2]).toEqual({ id: 'c', wallIndex: 2, offset: 2 });
    expect(out[3]).toBe(spans[3]);
    const deeper = resizeRectangleKeepingVertices(room, 4, 3.6);
    const down = remapWallSpans(room, deeper, spans);
    expect(down[3]).toEqual({ id: 'd', wallIndex: 3, offset: 1.6 });
    expect(down[1]).toBe(spans[1]);
  });

  it('keeps the world start point of every span (vertex 0 not at the min corner)', () => {
    const before = rotate(room, 2); // vertex 0 = (4, 3)
    const after = resizeRectangleKeepingVertices(before, 5.5, 2.5);
    const [oldWalls, newWalls] = [wallsOf(before), wallsOf(after)];
    remapWallSpans(before, after, spans).forEach((span, i) => {
      const was = oldWalls[i]!;
      const is = newWalls[i]!;
      const old = [was.start[0] + was.dir[0], was.start[1] + was.dir[1]];
      const now = [is.start[0] + is.dir[0] * span.offset, is.start[1] + is.dir[1] * span.offset];
      // The wall itself may move (a side wall follows the resize); along the wall the place is kept.
      expect(now[0] * is.dir[0] + now[1] * is.dir[1]).toBeCloseTo(old[0]! * is.dir[0] + old[1]! * is.dir[1], 9);
    });
  });

  it('returns the spans unchanged when the wall count differs or a wall index is missing', () => {
    const pentagon: Vec2[] = [[0, 0], [4, 0], [4, 3], [2, 4], [0, 3]];
    expect(remapWallSpans(room, pentagon, spans)).toEqual(spans);
    const missing = { id: 'x', wallIndex: 7, offset: 1 };
    expect(remapWallSpans(room, resizeRectangleKeepingVertices(room, 5, 3), [missing])[0]).toBe(missing);
  });

  it('returns a span unchanged when its wall reversed direction (fallback)', () => {
    // Same vertex count, order reversed: walls 1 and 3 now point the other way ((4, 3) -> (4, 0), (0, 0) -> (0, 3)),
    // so their spans fall back to the input object. Walls 0 and 2 keep their direction and their offsets.
    const reversed = [...room].reverse();
    const out = remapWallSpans(room, reversed, spans);
    expect(out[1]).toBe(spans[1]);
    expect(out[3]).toBe(spans[3]);
    expect(out[0]!.offset).toBeCloseTo(1, 9);
    expect(out[2]!.offset).toBeCloseTo(1, 9);
    // A reversed wall with a different length still falls back rather than projecting onto the wrong side.
    const wider = [...resizeRectangleKeepingVertices(room, 5, 3.5)].reverse();
    expect(remapWallSpans(room, wider, spans)[3]).toBe(spans[3]);
  });

  it('works in the min-corner frame when the new polygon sits elsewhere (the API re-anchors at (0, 0))', () => {
    const shifted = room.map(([x, z]) => [x + 10, z + 20] as Vec2);
    const wider = resizeRectangleKeepingVertices(room, 5, 3);
    // From a room at (10, 20) to the wider room at the origin: the same offsets as from the room at the origin.
    expect(remapWallSpans(shifted, wider, spans)).toEqual(remapWallSpans(room, wider, spans));
    expect(remapWallSpans(shifted, wider, spans)[2]).toEqual({ id: 'c', wallIndex: 2, offset: 2 });
    // And a pure translation changes nothing.
    remapWallSpans(room, shifted, spans).forEach((span, i) => expect(span).toBe(spans[i]));
  });

  it('is identity for the same polygon', () => {
    remapWallSpans(room, room, spans).forEach((span, i) => expect(span).toBe(spans[i]));
  });

  it("anchor 'sheet' reads the coordinates as they are; without it nothing changes for today's callers", () => {
    const left: Vec2[] = [[-1, 0], [4, 0], [4, 3], [-1, 3]];
    const door = [{ wallIndex: 0, offset: 0.5 }];
    expect(remapWallSpans(room, left, door, { anchor: 'sheet' })).toEqual([{ wallIndex: 0, offset: 1.5 }]);
    expect(remapWallSpans(room, left, door)[0]).toBe(door[0]);
    expect(remapWallSpans(room, left, door, {})[0]).toBe(door[0]);
    expect(remapWallSpans(room, left, door, { anchor: 'minCorner' })[0]).toBe(door[0]);
  });

  it('a span on a wall that turned keeps its distance from the start of the wall, with both anchors', () => {
    const turnedWall: Vec2[] = [[0, 0], [3.5, 0], [4, 3], [0, 3]];
    const onTurned = { wallIndex: 1, offset: 1 };
    for (const anchor of ['sheet', 'minCorner'] as const) expect(remapWallSpans(room, turnedWall, [onTurned], { anchor })[0]).toBe(onTurned);
  });

  // PRO-V2-14: corners lie on whole millimetres, so in a turned room the opposite wall of a changed one turns a little by rounding alone.
  it('a wall that rounding turned is no turned wall: its door stays in its place', () => {
    const mm = (v: number) => Math.round(v * 1000) / 1000;
    for (let tenth = 0; tenth < 900; tenth++) {
      const a = (tenth / 10) * (Math.PI / 180);
      const turnedRoom = (w: number, d: number): Vec2[] => ([[0, 0], [w, 0], [w, d], [0, d]] as Vec2[]).map(([x, z]) => [mm(x * Math.cos(a) - z * Math.sin(a)), mm(x * Math.sin(a) + z * Math.cos(a))]);
      for (const [from, to] of [[0.6, 0.9], [0.8, 1.4], [1, 0.7]] as const) {
        const [before, after] = [turnedRoom(from, 0.7), turnedRoom(to, 0.7)];
        const door = { wallIndex: 2, offset: 0.1 };
        const [moved] = remapWallSpans(before, after, [door], { anchor: 'sheet' });
        const at = (outline: Vec2[], offset: number) => { const w = wallsOf(outline)[2]!; return [w.start[0] + w.dir[0] * offset, w.start[1] + w.dir[1] * offset] as const; };
        const [p, q] = [at(before, door.offset), at(after, moved!.offset)];
        expect(Math.hypot(p[0] - q[0], p[1] - q[1]), `${tenth / 10}° ${from} to ${to}`).toBeLessThan(0.003);
      }
    }
  });

  it('a wall that turned by more than rounding can, or was turned around, keeps the distance from its start', () => {
    const door = { wallIndex: 0, offset: 0.4 };
    const lean = (by: number): Vec2[] => [[0, 0], [1, by], [1, 2], [0, 2]];
    const from: Vec2[] = [[-0.5, 0], [1, 0], [1, 2], [0, 2]];
    expect(remapWallSpans(from, lean(0.002), [door], { anchor: 'sheet' })[0]).not.toBe(door);
    expect(remapWallSpans(from, lean(0.004), [door], { anchor: 'sheet' })[0]).toBe(door);
    expect(remapWallSpans([[0, 0], [1, 0], [1, 2], [0, 2]], [[1, 0], [0, 0], [1, 2], [0, 2]], [door], { anchor: 'sheet' })[0]).toBe(door);
  });
});
