import { describe, expect, it } from 'vitest';
import { wallsOf } from '@keyif/scene-engine';
import { Ray, Vector3 } from 'three';
import { dragOpening, grabOpening } from './openingDrag';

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
