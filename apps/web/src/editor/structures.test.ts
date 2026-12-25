import { describe, expect, it } from 'vitest';
import { interiorWallFromAttachment, structureCorners, wallAttachmentOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type RoomStructure } from '@keyif/scene-schema';
import {
  draggedStructure,
  draftChanged,
  draftOf,
  newColumnDraft,
  newInteriorWallDraft,
  structureOf,
  withPlacement,
} from './structures';

// x: 0..5, z: 0..3 — walls 0 and 2 (along x) are the long ones.
const polygon = rectangularRoomPolygon(5, 3);

describe('structure drafts', () => {
  it('a new column sits in the middle of the room at the default size', () => {
    const s = structureOf(newColumnDraft('c', polygon), polygon)!;
    expect(s).toMatchObject({
      kind: 'COLUMN',
      shape: 'RECT',
      x: 2.5,
      z: 1.5,
      width: 0.4,
      depth: 0.4,
    });
  });

  it('a new interior wall starts from the middle of the longest wall and reaches 40 % across', () => {
    const draft = newInteriorWallDraft('w', polygon);
    const s = structureOf(draft, polygon)!;
    expect(draft.placement).toBe('attached');
    expect(wallAttachmentOf(s, polygon)).toEqual({ wallIndex: draft.wallIndex, offset: 2.5 });
    expect(s.width).toBeCloseTo(1.2, 9); // min(1.2 m default, 40 % of 3 m)
    expect(s.depth).toBe(0.1);
  });

  it('round-trips a saved structure without reporting a change', () => {
    const saved: RoomStructure[] = [
      {
        id: 'c',
        kind: 'COLUMN',
        shape: 'RECT',
        x: 1.2,
        z: 0.8,
        width: 0.3,
        depth: 0.5,
        rotationY: Math.PI / 4,
      },
      {
        id: 'r',
        kind: 'COLUMN',
        shape: 'ROUND',
        x: 3,
        z: 2,
        width: 0.45,
        depth: 0.45,
        rotationY: 0,
      },
      structureOf({ ...newInteriorWallDraft('w', polygon), offset: '140' }, polygon)!,
    ];
    for (const s of saved) {
      const draft = draftOf(s, polygon);
      expect(draftChanged(draft, s, polygon)).toBe(false);
      const back = structureOf(draft, polygon)!;
      expect(back.x).toBeCloseTo(s.x, 6);
      expect(back.z).toBeCloseTo(s.z, 6);
      expect(back.width).toBeCloseTo(s.width, 6);
      expect(back.depth).toBeCloseTo(s.depth, 6);
    }
    expect(draftChanged({ ...draftOf(saved[0]!, polygon), x: '130' }, saved[0]!, polygon)).toBe(
      true,
    );
  });

  it('a round column ignores the depth field and is a circle of the typed diameter', () => {
    const draft = {
      ...newColumnDraft('r', polygon),
      shape: 'ROUND' as const,
      width: '50',
      depth: '999',
    };
    const s = structureOf(draft, polygon)!;
    expect(s.depth).toBe(0.5);
    for (const [x, z] of structureCorners(s))
      expect(Math.hypot(x - s.x, z - s.z)).toBeCloseTo(0.25, 9);
  });

  it('is null while a field is empty or not a number', () => {
    expect(structureOf({ ...newColumnDraft('c', polygon), width: '' }, polygon)).toBeNull();
    expect(structureOf({ ...newColumnDraft('c', polygon), x: 'abc' }, polygon)).toBeNull();
    expect(structureOf({ ...newInteriorWallDraft('w', polygon), offset: '' }, polygon)).toBeNull();
  });

  it('switching a wall between attached and free keeps it in place', () => {
    const attached = { ...newInteriorWallDraft('w', polygon), offset: '120' };
    const before = structureOf(attached, polygon)!;
    const free = withPlacement(attached, 'free', polygon);
    const after = structureOf(free, polygon)!;
    expect(after.x).toBeCloseTo(before.x, 2);
    expect(after.z).toBeCloseTo(before.z, 2);
    const again = withPlacement(free, 'attached', polygon);
    expect(again.wallIndex).toBe(attached.wallIndex);
    expect(again.offset).toBe('120');
    // Only the way it is edited changed, so there is nothing to save.
    expect(draftChanged(free, before, polygon)).toBe(false);
    expect(draftChanged({ ...free, angle: '30' }, before, polygon)).toBe(true);
  });
});

// PRO-V2-14: the fields show whole centimetres and degrees; a number nobody touched keeps the stored one.
describe('a draft keeps the stored numbers of the fields nobody changed', () => {
  const column: RoomStructure = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1.234, z: 0.807, width: 0.303, depth: 0.498, rotationY: 0.3 };
  const attached = interiorWallFromAttachment(polygon, { wallIndex: 0, offset: 1.403 }, { length: 1.257, thickness: 0.104 }, 'w')!;
  const free: RoomStructure = { id: 'f', kind: 'WALL', shape: 'RECT', x: 2.503, z: 1.497, width: 1.204, depth: 0.096, rotationY: 0.3, drop: 0.403 };

  it.each([['column', column], ['attached wall', attached], ['free wall', free]] as const)('an untouched %s is the stored one, number by number', (_name, s) => {
    expect(structureOf(draftOf(s, polygon), polygon, s)).toEqual(s);
    expect(draftChanged(draftOf(s, polygon), s, polygon)).toBe(false);
  });

  it('a change of 3 mm or of 0.3 degrees is a change', () => {
    const exact: RoomStructure = { ...column, x: 1.2, rotationY: Math.PI / 6 };
    expect(draftChanged({ ...draftOf(exact, polygon), x: '120.3' }, exact, polygon)).toBe(true);
    expect(draftChanged({ ...draftOf(exact, polygon), angle: '30.3' }, exact, polygon)).toBe(true);
    expect(structureOf({ ...draftOf(exact, polygon), x: '120.3' }, polygon, exact)!.x).toBeCloseTo(1.203, 9);
  });

  it('one changed field leaves the others exact', () => {
    expect(structureOf({ ...draftOf(column, polygon), width: '40' }, polygon, column)).toEqual({ ...column, width: 0.4 });
    expect(structureOf({ ...draftOf(free, polygon), x: '200' }, polygon, free)).toEqual({ ...free, x: 2 });
    expect(structureOf({ ...draftOf(attached, polygon), depth: '20' }, polygon, attached)).toEqual({ ...attached, depth: 0.2 });
    const longer = structureOf({ ...draftOf(attached, polygon), width: '150' }, polygon, attached)!;
    expect(longer).toMatchObject({ width: 1.5, depth: 0.104 });
    expect(wallAttachmentOf(longer, polygon)!.offset).toBeCloseTo(1.403, 9);
  });

  it('switching the placement moves nothing, there and back', () => {
    for (const s of [attached, structureOf({ ...draftOf(attached, polygon), width: '150.3' }, polygon, attached)!]) {
      const asFree = withPlacement(draftOf(s, polygon), 'free', polygon);
      expect(structureOf(asFree, polygon, s)).toEqual(s);
      const back = structureOf(withPlacement(asFree, 'attached', polygon), polygon, s)!;
      expect(back.x).toBeCloseTo(s.x, 9);
      expect(back.z).toBeCloseTo(s.z, 9);
      expect(draftChanged(withPlacement(asFree, 'attached', polygon), s, polygon)).toBe(false);
    }
  });

  it('switching a stored wall that is a little off its room wall moves it by nothing', () => {
    // Up to 3 mm off the room wall still counts as attached; the switch used to put its end exactly on that wall.
    const off: RoomStructure = { ...attached, z: attached.z + 0.0021 };
    // 2.995 m from wall to wall, its centre stored on a whole millimetre.
    const across: RoomStructure = { id: 'a', kind: 'WALL', shape: 'RECT', x: 1.403, z: 1.4985, width: 2.995, depth: 0.1, rotationY: attached.rotationY };
    for (const s of [off, across]) {
      const draft = draftOf(s, polygon);
      expect(draft.placement).toBe('attached');
      const asFree = withPlacement(draft, 'free', polygon, s);
      expect(structureOf(asFree, polygon, s)).toEqual(s);
      expect(draftChanged(asFree, s, polygon)).toBe(false);
      const back = withPlacement(asFree, 'attached', polygon, s);
      expect(structureOf(back, polygon, s)).toEqual(s);
      expect(draftChanged(back, s, polygon)).toBe(false);
    }
  });

  it('switching the placement of an edited wall keeps the typed millimetres', () => {
    const typed = { ...draftOf(attached, polygon), offset: '150.7', width: '130.3' };
    const before = structureOf(typed, polygon, attached)!;
    const after = structureOf(withPlacement(typed, 'free', polygon), polygon, attached)!;
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.z).toBeCloseTo(before.z, 9);
    expect(after.width).toBeCloseTo(1.303, 9);
  });
});

describe('draggedStructure (53-A)', () => {
  // 4 x 3 room; wall 0 runs along z = 0 from x = 0 to 4.
  const polygon: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  it('slides an attached interior wall along its room wall only', () => {
    const attached = { id: 'a', kind: 'WALL' as const, shape: 'RECT' as const, x: 1, z: 0.75, width: 1.5, depth: 0.1, rotationY: -Math.PI / 2 };
    const moved = draggedStructure(attached, polygon, [3, 2]);
    expect(moved.x).toBeCloseTo(3);
    expect(moved.z).toBeCloseTo(0.75);
    // Past the wall's end it stops half its thickness inside.
    expect(draggedStructure(attached, polygon, [9, 1]).x).toBeCloseTo(4 - 0.05);
  });

  it('P3-2g: keeps a wall stored with its +X end on the room wall turned the same way (its door offsets stay valid)', () => {
    // Attached to wall 0 at x = 1 by its +X end: local X points out of the room (rotationY = +π/2).
    const flipped = { id: 'f', kind: 'WALL' as const, shape: 'RECT' as const, x: 1, z: 0.75, width: 1.5, depth: 0.1, rotationY: Math.PI / 2 };
    const moved = draggedStructure(flipped, polygon, [3, 2]);
    expect(moved.x).toBeCloseTo(3);
    expect(moved.z).toBeCloseTo(0.75);
    expect(Math.cos(moved.rotationY)).toBeCloseTo(Math.cos(flipped.rotationY), 9);
    expect(Math.sin(moved.rotationY)).toBeCloseTo(Math.sin(flipped.rotationY), 9);
    // The draft round-trip (structures panel) keeps it too, attached and unchanged.
    const draft = draftOf(flipped, polygon);
    expect(draft).toMatchObject({ placement: 'attached', wallIndex: 0, flipped: true });
    const back = structureOf(draft, polygon)!;
    expect(back.x).toBeCloseTo(1, 9);
    expect(back.z).toBeCloseTo(0.75, 9);
    expect(Math.sin(back.rotationY)).toBeCloseTo(1, 9);
    expect(draftChanged(draft, flipped, polygon)).toBe(false);
    // Free and back to attached keeps the flag.
    expect(withPlacement(withPlacement(draft, 'free', polygon), 'attached', polygon)).toMatchObject({ flipped: true });
  });

  it('moves a column freely and keeps it inside the room', () => {
    const column = { id: 'c', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
    expect(draggedStructure(column, polygon, [2.5, 1.5])).toMatchObject({ x: 2.5, z: 1.5, width: 0.4 });
    const clamped = draggedStructure(column, polygon, [5, 1.5]);
    expect(clamped.x).toBeCloseTo(3.8);
    expect(clamped.z).toBeCloseTo(1.5);
  });
});

describe('hanging walls keep drop (P3-2g-i R3/I4)', () => {
  const saved = { id: 'h', kind: 'WALL' as const, shape: 'RECT' as const, x: 1, z: 0.75, width: 1.5, depth: 0.1, rotationY: -Math.PI / 2, drop: 0.4 };
  const free = { id: 'f', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.2, rotationY: 0, drop: 0.3 };

  it('the form path keeps drop for an attached wall and a free one', () => {
    const attached = draftOf(saved, polygon);
    expect(attached.placement).toBe('attached');
    expect(structureOf({ ...attached, width: '200' }, polygon, saved)).toMatchObject({ width: 2, drop: 0.4 });
    expect(structureOf({ ...draftOf(free, polygon), placement: 'free', x: '250' }, polygon, free)).toMatchObject({ x: 2.5, drop: 0.3 });
  });

  it('does not take a base of another id, and drop does not count as a change', () => {
    const draft = draftOf(saved, polygon);
    expect(structureOf(draft, polygon, { ...free, id: 'other' })!.drop).toBeUndefined();
    expect(draftChanged(draft, saved, polygon)).toBe(false);
  });

  it('a drag keeps drop', () => {
    const moved = draggedStructure(saved, polygon, [3, 2]);
    expect(moved.drop).toBe(0.4);
    expect(draggedStructure(free, polygon, [2.5, 1.5]).drop).toBe(0.3);
  });

  it('draftChanged ignores drop: an untouched hanging wall is unchanged, and a size edit is a change', () => {
    expect(draftChanged(draftOf(free, polygon), free, polygon)).toBe(false);
    expect(draftChanged({ ...draftOf(free, polygon), width: '300' }, free, polygon)).toBe(true);
  });

  it('a form save through the attached branch keeps drop (the real save path rebuilds from the base)', () => {
    const draft = { ...draftOf(saved, polygon), offset: '60' };
    const next = structureOf(draft, polygon, saved)!;
    expect(next.drop).toBe(0.4);
    expect(next.kind).toBe('WALL');
  });
});
