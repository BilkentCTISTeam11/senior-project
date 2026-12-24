import { describe, expect, it } from 'vitest';
import { interiorWallFaces, wallsOf } from '@keyif/scene-engine';
import { Ray, Vector3 } from 'three';
import { type OpeningEdge } from '../openingMove';
import { dragOpening, grabOpening, resizeOpening } from './openingDrag';

// Wall 0 runs along +x at z = 0, the room lies at z > 0.
const wall = wallsOf([[0, 0], [5, 0], [5, 4], [0, 4]])[0]!;
const win = { type: 'WINDOW' as const, width: 1, height: 1.2, offset: 1, sillHeight: 0.9 };
const door = { type: 'DOOR' as const, width: 0.9, height: 2.1, offset: 1, sillHeight: 0 };
const ray = (from: [number, number, number], to: [number, number, number]) => {
  const origin = new Vector3(...from);
  return new Ray(origin, new Vector3(...to).sub(origin).normalize());
};
/** From the middle of the room to a point on the wall. */
const at = (x: number, y: number) => ray([2.5, 1.6, 3.5], [x, y, 0]);
const drag = (opening: typeof win | typeof door, from: [number, number], to: [number, number], ceiling = 2.7) =>
  dragOpening(grabOpening(at(...from), wall, opening, from[1])!, at(...to), ceiling)!;

describe('dragging a saved opening on its wall', () => {
  it('keeps its distance to the pointer, in whole centimetres', () => {
    expect(drag(door, [1.2, 1], [2.204, 1])).toEqual({ offset: 2, sillHeight: 0 });
    expect(drag(win, [1.9, 1.3], [2.9, 1.7])).toEqual({ offset: 2, sillHeight: 1.3 });
  });
  it('a door never leaves the floor', () => {
    expect(drag(door, [1.2, 1], [2.2, 1.8]).sillHeight).toBe(0);
  });
  it('a window slid sideways keeps its height, and one lifted straight up keeps its place', () => {
    expect(drag(win, [1.5, 1.3], [2.5, 1.34])).toEqual({ offset: 2, sillHeight: 0.9 });
    expect(drag(win, [1.5, 1.3], [1.54, 1.5])).toEqual({ offset: 1, sillHeight: 1.1 });
  });
  it('stops at the wall’s ends, the floor and the ceiling', () => {
    expect(drag(win, [1.5, 1.3], [-3, -2])).toEqual({ offset: 0.05, sillHeight: 0 });
    expect(drag(win, [1.5, 1.3], [9, 4])).toEqual({ offset: 3.95, sillHeight: 1.5 });
  });
  it('one that stands at the very end of the wall is not pushed away from it', () => {
    expect(drag({ ...door, offset: 0 }, [0.4, 1], [-1, 1]).offset).toBe(0);
  });
  it('keeps the exact old value while nothing was moved', () => {
    expect(drag({ ...win, offset: 1.0372 }, [1.5, 1.3], [1.51, 1.3]).offset).toBe(1.0372);
  });
  it('from straight above it follows the pointer along the wall and leaves the height', () => {
    const down = (x: number) => ray([x, 9, 0.01], [x, 0, 0.01]);
    const grab = grabOpening(down(1.5), wall, win, 2.7)!;
    expect(dragOpening(grab, down(2.5), 2.7)).toEqual({ offset: 2, sillHeight: 0.9 });
  });
  it('a ray along the wall moves nothing', () => {
    expect(grabOpening(ray([-2, 1, 0], [0, 1, 0]), wall, win, 1)).toBeNull();
  });
});

describe('on every wall', () => {
  const polygon: [number, number][] = [[0, 0], [5, 0], [5, 4], [0, 4]];
  it.each([0, 1, 2, 3])('wall %s: the opening follows the pointer from the wall’s own start', (index) => {
    const host = wallsOf(polygon)[index]!;
    const on = (along: number, y: number) => ray([2.5, 1.6, 2], [host.start[0] + host.dir[0] * along, y, host.start[1] + host.dir[1] * along]);
    expect(dragOpening(grabOpening(on(1.5, 1.3), host, win, 1.3)!, on(2.5, 1.7), 2.7)).toEqual({ offset: 2, sillHeight: 1.3 });
  });

  // The face the drag is given is always the first one; the camera may stand on the other side of the wall.
  it.each([['its near side', 1], ['its far side', -1]])('a turned interior wall, seen from %s', (_name, side) => {
    const host = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2.5, z: 2, width: 3, depth: 0.1, rotationY: 0.7 };
    const face = interiorWallFaces(host)[0]!;
    const point = (along: number, y: number, away: number): [number, number, number] => [
      face.start[0] + face.dir[0] * along + face.inwardNormal[0] * away, y, face.start[1] + face.dir[1] * along + face.inwardNormal[1] * away,
    ];
    // Straight at the wall, so that both sides see the same place on it whatever its depth.
    const on = (along: number, y: number) => ray(point(along, y, 2 * side), point(along, y, 0));
    const small = { ...win, offset: 0.5 };
    expect(dragOpening(grabOpening(on(1, 1.3), face, small, 1.3)!, on(1.8, 1.7), 2.7)).toEqual({ offset: 1.3, sillHeight: 1.3 });
    expect(dragOpening(grabOpening(on(1, 1.3), face, small, 1.3)!, on(9, 1.3), 2.7)).toEqual({ offset: 1.95, sillHeight: 0.9 });
  });
});

describe('resizing by an edge', () => {
  type Sized = Parameters<typeof grabOpening>[2];
  const resize = (opening: Sized, edge: OpeningEdge, from: [number, number], to: [number, number], ceiling = 2.7) =>
    resizeOpening(grabOpening(at(...from), wall, opening, from[1])!, edge, at(...to), ceiling)!;

  it('moves only the dragged edge, in whole centimetres; the opposite one stays', () => {
    expect(resize(win, 'right', [2, 1.5], [2.504, 1.9])).toEqual({ offset: 1, sillHeight: 0.9, width: 1.5, height: 1.2 });
    expect(resize(win, 'left', [1, 1.5], [0.6, 1.5])).toEqual({ offset: 0.6, sillHeight: 0.9, width: 1.4, height: 1.2 });
    expect(resize(win, 'top', [1.5, 2.1], [1.9, 2.3])).toEqual({ offset: 1, sillHeight: 0.9, width: 1, height: 1.4 });
    expect(resize(win, 'bottom', [1.5, 0.9], [1.5, 0.5])).toEqual({ offset: 1, sillHeight: 0.5, width: 1, height: 1.6 });
  });
  it('on every wall, also a slanted one: the pointer takes the edge with it and the opposite one stays', () => {
    const walls = wallsOf([[0, 0], [5, 0.7], [4.2, 4], [0, 4]]);
    for (const slanted of walls) {
      const point = (along: number, y: number): [number, number, number] => [slanted.start[0] + slanted.dir[0] * along, y, slanted.start[1] + slanted.dir[1] * along];
      const seen = (along: number, y: number) => ray([2.2, 1.6, 2], point(along, y));
      const pull = (edge: 'left' | 'right', from: number, to: number) => resizeOpening(grabOpening(seen(from, 1.5), slanted, win, 1.5)!, edge, seen(to, 1.5), 2.7)!;
      expect(pull('right', 2, 2.3)).toMatchObject({ offset: 1, width: 1.3 });
      const left = pull('left', 1, 0.7);
      expect(left).toMatchObject({ offset: 0.7, width: 1.3 });
    }
  });
  it('an opposite edge that is not on a whole centimetre keeps its exact place', () => {
    const scanned = { ...win, offset: 0.456, width: 1.2345 };
    const next = resize(scanned, 'left', [0.456, 1.5], [0.7, 1.5]);
    expect(next.width).toBe(0.99);
    expect(next.offset + next.width).toBeCloseTo(0.456 + 1.2345, 6);
    expect(resize(scanned, 'right', [1.69, 1.5], [1.9, 1.5]).offset).toBe(0.456);
  });
  it('a door stays on the floor', () => {
    expect(resize(door, 'top', [1.4, 2.1], [1.4, 1.9])).toEqual({ offset: 1, sillHeight: 0, width: 0.9, height: 1.9 });
  });
  it('stops at the wall’s ends, the floor, the ceiling and the smallest and largest size', () => {
    expect(resize(win, 'left', [1, 1.5], [-3, 1.5])).toMatchObject({ offset: 0.05, width: 1.95 });
    expect(resize(win, 'right', [2, 1.5], [9, 1.5])).toMatchObject({ offset: 1, width: 3.95 });
    expect(resize(win, 'top', [1.5, 2.1], [1.5, 5])).toMatchObject({ sillHeight: 0.9, height: 1.8 });
    expect(resize(win, 'bottom', [1.5, 0.9], [1.5, -3])).toMatchObject({ sillHeight: 0, height: 2.1 });
    // Pulled past the opposite edge it stays as small as the engine allows.
    expect(resize(win, 'right', [2, 1.5], [-3, 1.5])).toMatchObject({ offset: 1, width: 0.3 });
    expect(resize(win, 'bottom', [1.5, 0.9], [1.5, 9])).toMatchObject({ sillHeight: 1.8, height: 0.3 });
    const long = wallsOf([[0, 0], [9, 0], [9, 4], [0, 4]])[0]!;
    expect(resizeOpening(grabOpening(at(2, 1.5), long, win, 1.5)!, 'right', at(8.9, 1.5), 2.7)).toMatchObject({ width: 6 });
  });
  it('one that already stands nearer to the wall’s end keeps that place', () => {
    expect(resize({ ...door, offset: 0 }, 'right', [0.9, 1], [1.2, 1])).toMatchObject({ offset: 0, width: 1.2 });
    expect(resize({ ...door, offset: 0.02 }, 'left', [0.02, 1], [-1, 1])).toMatchObject({ offset: 0.02, width: 0.9 });
  });
  it('one under a ceiling that is too low can be made smaller', () => {
    expect(resize(win, 'top', [1.5, 2.1], [1.5, 1.9], 2)).toMatchObject({ height: 1 });
  });
  it('keeps the exact old values while nothing was moved', () => {
    const scanned = { ...win, offset: 0.456, width: 1.2345 };
    expect(resize(scanned, 'left', [0.456, 1.5], [0.459, 1.5])).toEqual({ offset: 0.456, sillHeight: 0.9, width: 1.2345, height: 1.2 });
  });
  it('from straight above the sides follow the pointer; top and bottom cannot', () => {
    const down = (x: number) => ray([x, 9, 0.01], [x, 0, 0.01]);
    const grab = grabOpening(down(2), wall, win, 2.1)!;
    expect(resizeOpening(grab, 'right', down(2.5), 2.7)).toMatchObject({ offset: 1, width: 1.5 });
    expect(resizeOpening(grab, 'top', down(2.5), 2.7)).toBeNull();
  });
  it('a top handle that is shown next to that limit works, although the pointer is a little steeper', () => {
    const steep = (y: number) => ray([1.5, 4.1, 0.9], [1.5, y, 0]);
    expect(Math.abs(steep(2.1).direction.y)).toBeGreaterThan(0.9);
    expect(resizeOpening(grabOpening(steep(2.1), wall, win, 2.1, 'top')!, 'top', steep(2.3), 2.7)).toMatchObject({ sillHeight: 0.9, height: 1.4 });
  });
});
