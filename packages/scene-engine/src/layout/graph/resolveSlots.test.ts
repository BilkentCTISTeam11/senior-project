import { describe, expect, it } from 'vitest';
import { wallsOf } from '../../polygon';
import { resolveAgainstWall, resolveBesideSide } from './resolveSlots';
import { PRODUCTS, item, room } from './testKit';
import type { PlacedItem } from '@keyif/scene-schema';

/** FIX-01 Part 6: the chat-time side / wall resolution (concrete values, deterministic). Room 6 x 5 m, wall 0 = north (z = 0). */
const at = (items: PlacedItem[], w = 6, d = 5) => ({ room: room(w, d), items, products: PRODUCTS });
const wallFacing = (w: number, d: number, nx: number, nz: number) => wallsOf(room(w, d).floorPolygon).find(wall => wall.inwardNormal[0] === nx && wall.inwardNormal[1] === nz)!.index;

describe('resolveBesideSide', () => {
  const sofa = item('ref', 'sofa', 3, 2.5, 0);
  it('a side the user named is kept as is', () => {
    expect(resolveBesideSide(at([item('moved', 'ns', 1, 4, 0), sofa]), 'moved', 'ref', 'right')).toBe('right');
  });
  it('without one: the feasible side nearest to where the item is now', () => {
    expect(resolveBesideSide(at([item('moved', 'ns', 1, 4, 0), sofa]), 'moved', 'ref')).toBe('left');
    expect(resolveBesideSide(at([item('moved', 'ns', 5, 4, 0), sofa]), 'moved', 'ref')).toBe('right');
  });
  it('an equidistant item goes to the right (stable tie-break)', () => {
    expect(resolveBesideSide(at([item('moved', 'ns', 3, 4, 0), sofa]), 'moved', 'ref')).toBe('right');
  });
  it('a side that would leave the room is not feasible, even when it is the nearer one', () => {
    // sofa against the east wall: its right point is outside the room, so the answer is left although the item stands on the right
    expect(resolveBesideSide(at([item('moved', 'ns', 5.5, 4, 0), item('ref', 'sofa', 5, 2.5, 0)]), 'moved', 'ref')).toBe('left');
  });
  it('neither side fits -> undefined (the chat tool refuses; nothing is guessed)', () => {
    expect(resolveBesideSide(at([item('moved', 'ns', 1, 2, 0), item('ref', 'sofa', 1.4, 2.5, 0)], 2.6, 5), 'moved', 'ref')).toBeUndefined();
  });
  it('a side taken by another item is skipped: the free side wins even when it is the farther one; both blocked -> undefined; the carried child and the item itself never block', () => {
    const base = [item('moved', 'ns', 5, 4, 0), sofa];
    expect(resolveBesideSide(at(base), 'moved', 'ref')).toBe('right');
    expect(resolveBesideSide(at([...base, item('block-r', 'sofa', 4.7, 2.5, 0)]), 'moved', 'ref')).toBe('left');
    expect(resolveBesideSide(at([item('moved', 'ns', 1, 4, 0), sofa, item('block-l', 'sofa', 1.3, 2.5, 0)]), 'moved', 'ref')).toBe('right');
    expect(resolveBesideSide(at([...base, item('block-r', 'sofa', 4.7, 2.5, 0), item('block-l', 'sofa', 1.3, 2.5, 0)]), 'moved', 'ref')).toBeUndefined();
    // a child standing on the moved item travels with it: it is not an obstacle
    expect(resolveBesideSide(at([...base, { ...item('child', 'ns', 4.7, 2.5, 0), parentItemId: 'moved', anchor: 'SURFACE' } as PlacedItem]), 'moved', 'ref')).toBe('right');
  });
  it('is deterministic and unknown ids give undefined', () => {
    const scene = at([item('moved', 'ns', 1, 4, 0), sofa]);
    expect(resolveBesideSide(scene, 'moved', 'ref')).toBe(resolveBesideSide(scene, 'moved', 'ref'));
    expect(resolveBesideSide(scene, 'ghost', 'ref')).toBeUndefined();
    expect(resolveBesideSide(scene, 'moved', 'ghost')).toBeUndefined();
  });
});

describe('resolveAgainstWall', () => {
  it('nearest: the wall closest to the item centre', () => {
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 0.8, 0)]), 'moved', 'nearest')).toBe(wallFacing(6, 5, 0, 1)); // north wall (normal +z)
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 4.3, 0)]), 'moved', 'nearest')).toBe(wallFacing(6, 5, 0, -1)); // south wall
  });
  it('nearest: a tie goes to the lowest wall index', () => {
    const walls = wallsOf(room(6, 5).floorPolygon);
    const found = resolveAgainstWall(at([item('moved', 'ns', 1, 4, 0)]), 'moved', 'nearest')!; // 1 m from the south AND the west wall
    const tied = walls.filter(w => Math.abs(Math.abs((1 - w.start[0]) * w.inwardNormal[0] + (4 - w.start[1]) * w.inwardNormal[1]) - 1) < 1e-9).map(w => w.index);
    expect(tied.length).toBe(2);
    expect(found).toBe(Math.min(...tied));
  });
  it('nearest skips a wall shorter than the item is wide', () => {
    // 1.5 m wide room: the 2.0 m sofa cannot lie flat on the 1.5 m north / south walls
    const found = resolveAgainstWall(at([item('moved', 'sofa', 0.75, 0.6, 0)], 1.5, 5), 'moved', 'nearest')!;
    expect(wallsOf(room(1.5, 5).floorPolygon)[found]!.length).toBe(5);
  });
  it('behind: the wall the back is turned to (the first wall hit going straight back)', () => {
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 2.5, 0)]), 'moved', 'behind')).toBe(wallFacing(6, 5, 0, 1)); // faces +z, back to the north wall
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 2.5, Math.PI)]), 'moved', 'behind')).toBe(wallFacing(6, 5, 0, -1));
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 2.5, Math.PI / 2)]), 'moved', 'behind')).toBe(wallFacing(6, 5, 1, 0)); // faces +x, back to the west wall
  });
  it('an unknown item gives undefined', () => {
    expect(resolveAgainstWall(at([item('moved', 'sofa', 3, 2.5, 0)]), 'ghost', 'nearest')).toBeUndefined();
  });
});

describe('resolveBesideSide with floor coverings and the gap range (live run 2: A3, A9, A11, G4, D9)', () => {
  it('a rug under the sofa (and a lamp nearby) never blocks a side', () => {
    const sofa = item('ref', 'sofa', 3, 2.5, 0);
    const rug = item('rug', 'rug', 3, 2.9, 0);
    expect(resolveBesideSide(at([item('moved', 'ns', 5.4, 4, 0), sofa, rug]), 'moved', 'ref')).toBe('right');
  });
});

describe('resolveAgainstWall opposite-window / opposite-door (live run 2, B8)', () => {
  const withOpenings = (items: PlacedItem[], openings: unknown[]) => ({ room: { ...room(6, 5), openings } as never, items, products: PRODUCTS });
  const window0 = { id: 'w', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' };
  it('the wall facing the opening wall; several openings of the type: undefined (ask)', () => {
    const scene = withOpenings([item('moved', 'sofa', 3, 2.5, 0)], [window0]);
    expect(resolveAgainstWall(scene, 'moved', 'opposite-window')).toBe(wallFacing(6, 5, 0, -1)); // window on the north wall -> the south wall
    expect(resolveAgainstWall(withOpenings(scene.items, [window0, { ...window0, id: 'w2', offset: 3.5 }]), 'moved', 'opposite-window')).toBeUndefined();
    expect(resolveAgainstWall(withOpenings(scene.items, []), 'moved', 'opposite-door')).toBeUndefined();
    expect(resolveAgainstWall(withOpenings(scene.items, [{ ...window0, id: 'd', type: 'DOOR', wallIndex: 3, sillHeight: 0, swing: 'INWARD_LEFT' }]), 'moved', 'opposite-door')).toBe(wallFacing(6, 5, -1, 0)); // door on the west wall -> the east wall
  });
});
