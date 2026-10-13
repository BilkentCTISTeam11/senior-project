import { describe, expect, it } from 'vitest';
import { structureCorners, wallAttachmentOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type RoomStructure } from '@keyif/scene-schema';
import {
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
