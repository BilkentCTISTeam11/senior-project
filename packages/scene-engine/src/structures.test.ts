import { describe, expect, it } from 'vitest';
import {
  type RoomDocument,
  type RoomStructure,
  type SceneDocument,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';
import { snapFootprintToWalls } from './snap';
import { axisPoint, interiorWallAxis } from './structureOpenings';
import {
  interiorWallFromAttachment,
  reanchorStructures,
  structureCorners,
  structureFaces,
  validateStructures,
  wallAttachmentOf,
} from './structures';
import { type ProductDims, validateScene } from './validation';
import { clampMoveToPolygon } from './walkthrough';
import { resizeRectangleKeepingVertices } from './wallSpans';

// x: 0..4, z: 0..3. Wall 0 runs along z = 0 (+x), wall 1 along x = 4, wall 2 along z = 3, wall 3 along x = 0.
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [
    {
      id: 'door',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 0.5,
      swing: 'INWARD_LEFT',
    },
    {
      id: 'win',
      wallIndex: 2,
      type: 'WINDOW',
      width: 1.2,
      height: 1.2,
      sillHeight: 0.9,
      offset: 0.2,
      swing: 'NONE',
    },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const column = (patch: Partial<RoomStructure> = {}): RoomStructure => ({
  id: 'col',
  kind: 'COLUMN',
  shape: 'RECT',
  x: 2,
  z: 1.5,
  width: 0.4,
  depth: 0.4,
  rotationY: 0,
  ...patch,
});

const codes = (structures: RoomStructure[]) =>
  validateStructures({ ...room, structures }).map((i) => i.code);

describe('structure outline', () => {
  it('is the oriented rectangle for RECT and a centred polygon of the right radius for ROUND', () => {
    expect(structureCorners(column())).toEqual([
      [1.8, 1.3],
      [2.2, 1.3],
      [2.2, 1.7],
      [1.8, 1.7],
    ]);
    const round = structureCorners(column({ shape: 'ROUND', width: 0.5, depth: 0.5 }));
    expect(round).toHaveLength(24);
    for (const [x, z] of round) expect(Math.hypot(x - 2, z - 1.5)).toBeCloseTo(0.25, 9);
  });

  it('faces point away from the structure, into the room', () => {
    const faces = structureFaces([column()]);
    expect(faces).toHaveLength(4);
    for (const f of faces) {
      const mid = [(f.start[0] + f.end[0]) / 2, (f.start[1] + f.end[1]) / 2];
      // Stepping along the face normal moves away from the column centre.
      const before = Math.hypot(mid[0]! - 2, mid[1]! - 1.5);
      const after = Math.hypot(
        mid[0]! + f.inwardNormal[0] * 0.1 - 2,
        mid[1]! + f.inwardNormal[1] * 0.1 - 1.5,
      );
      expect(after).toBeGreaterThan(before);
      expect(f.index).toBeLessThan(0);
    }
    expect(structureFaces([column({ shape: 'ROUND' })])).toEqual([]);
  });
});

describe('validateStructures', () => {
  it('accepts a column in the open room, a corner column and a wall attached flush to a room wall', () => {
    expect(codes([column()])).toEqual([]);
    expect(codes([column({ x: 3.8, z: 0.2 })])).toEqual([]);
    const wall = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 1, offset: 1.5 },
      { length: 1.2, thickness: 0.1 },
      'w',
    );
    expect(codes([wall!])).toEqual([]);
  });

  it('rejects a structure that leaves the room', () => {
    expect(codes([column({ x: 3.9 })])).toEqual(['STRUCTURE_OUTSIDE']);
  });

  it('rejects one that covers a window or sits in a door swing', () => {
    // The window spans x 2.6..3.8 on wall 2 (z = 3); a column flush against it covers the frame.
    expect(codes([column({ x: 3, z: 2.8 })])).toContain('STRUCTURE_BLOCKS_OPENING');
    // The door swings into x 0.5..1.4, z 0..0.9.
    expect(codes([column({ x: 1, z: 0.5 })])).toContain('STRUCTURE_DOOR_SWING');
  });

  it('enforces the size ranges per kind and a rectangular wall', () => {
    expect(codes([column({ width: 0.05 })])).toEqual(['STRUCTURE_SIZE_RANGE']);
    expect(codes([column({ kind: 'WALL', width: 1, depth: 0.6 })])).toEqual([
      'STRUCTURE_SIZE_RANGE',
    ]);
    expect(codes([column({ kind: 'WALL', shape: 'ROUND', width: 0.3, depth: 0.3 })])).toContain(
      'STRUCTURE_SHAPE',
    );
  });

  it('allows structures to overlap each other (an L of two walls)', () => {
    const a = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 1, offset: 1.5 },
      { length: 1.5, thickness: 0.1 },
      'a',
    )!;
    // Turned 90°: its 0.9 m length runs along z, from the first wall's end towards wall 2.
    const b = column({
      id: 'b',
      kind: 'WALL',
      x: 2.5,
      z: 1.9,
      width: 0.9,
      depth: 0.1,
      rotationY: Math.PI / 2,
    });
    expect(codes([a, b])).toEqual([]);
  });

  it('caps the count', () => {
    const many = Array.from({ length: 21 }, (_, i) =>
      column({
        id: `c${i}`,
        x: 1.2 + (i % 7) * 0.4,
        z: 1 + Math.floor(i / 7) * 0.5,
        width: 0.2,
        depth: 0.2,
      }),
    );
    expect(codes(many)).toContain('TOO_MANY_STRUCTURES');
  });
});

describe('wall attachment', () => {
  it('round-trips through every wall of the room', () => {
    for (const wallIndex of [0, 1, 2, 3]) {
      const s = interiorWallFromAttachment(
        room.floorPolygon,
        { wallIndex, offset: 1 },
        { length: 0.8, thickness: 0.12 },
        'w',
      )!;
      expect(s.width).toBe(0.8);
      expect(s.depth).toBe(0.12);
      const back = wallAttachmentOf(s, room.floorPolygon);
      expect(back?.wallIndex).toBe(wallIndex);
      expect(back?.offset).toBeCloseTo(1, 9);
    }
  });

  it('places the wall square to its room wall, from the wall into the room', () => {
    // Wall 3 runs along x = 0 (from z = 3 to z = 0); 1 m along it is z = 2. Into the room is +x.
    const s = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 3, offset: 1 },
      { length: 1, thickness: 0.1 },
      'w',
    )!;
    const xs = structureCorners(s).map(([x]) => x);
    const zs = structureCorners(s).map(([, z]) => z);
    expect(Math.min(...xs)).toBeCloseTo(0, 9);
    expect(Math.max(...xs)).toBeCloseTo(1, 9);
    expect(Math.min(...zs)).toBeCloseTo(1.95, 9);
    expect(Math.max(...zs)).toBeCloseTo(2.05, 9);
  });

  it('is null for a free-standing or turned structure', () => {
    expect(wallAttachmentOf(column(), room.floorPolygon)).toBeNull();
    const s = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 1, offset: 1 },
      { length: 1, thickness: 0.1 },
      'w',
    )!;
    expect(wallAttachmentOf({ ...s, rotationY: s.rotationY + 0.2 }, room.floorPolygon)).toBeNull();
    expect(wallAttachmentOf({ ...s, x: s.x - 0.1 }, room.floorPolygon)).toBeNull();
  });
});

describe('reanchorStructures', () => {
  const wider = rectangularRoomPolygon(5, 3); // wall 1 moves from x = 4 to x = 5

  it('keeps an attached interior wall on its room wall when the room is resized', () => {
    const wall = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 1, offset: 1 },
      { length: 1, thickness: 0.1 },
      'w',
    )!;
    const [moved] = reanchorStructures([wall], room.floorPolygon, wider);
    const back = wallAttachmentOf(moved!, wider);
    expect(back?.wallIndex).toBe(1);
    expect(back?.offset).toBeCloseTo(1, 9);
    expect(moved!.x).toBeCloseTo(4.5, 9);
  });

  it('does not slide along its wall when that wall’s start corner moves', () => {
    // Wall 3 runs along x = 0 from (0, 3) down to (0, 0); attached 1 m from its start = at z = 2.
    const wall = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 3, offset: 1 },
      { length: 1, thickness: 0.1 },
      'w',
    )!;
    const shallower = rectangularRoomPolygon(4, 2.5); // wall 3 now starts at (0, 2.5)
    const [moved] = reanchorStructures([wall], room.floorPolygon, shallower);
    expect(moved!.z).toBeCloseTo(2, 9);
    expect(wallAttachmentOf(moved!, shallower)?.offset).toBeCloseTo(0.5, 9);
  });

  it('clamps the offset so the wall still fits on a shorter room wall', () => {
    const wall = interiorWallFromAttachment(
      room.floorPolygon,
      { wallIndex: 0, offset: 3.8 },
      { length: 1, thickness: 0.1 },
      'w',
    )!;
    const [moved] = reanchorStructures([wall], room.floorPolygon, rectangularRoomPolygon(3, 3));
    expect(wallAttachmentOf(moved!, rectangularRoomPolygon(3, 3))?.offset).toBeCloseTo(2.95, 9);
  });

  it('keeps an interior wall on wall 2 after a vertex-preserving resize when vertex 0 is not the min corner (P3-2f5)', () => {
    // CCW, vertex 0 at (4, 3): wall 2 runs (0, 0) -> (4, 0). A rebuild from the min corner would renumber it as wall 0.
    const before: [number, number][] = [[4, 3], [0, 3], [0, 0], [4, 0]];
    const after = resizeRectangleKeepingVertices(before, 5, 3.5);
    expect(after).toEqual([[5, 3.5], [0, 3.5], [0, 0], [5, 0]]);
    const wall = interiorWallFromAttachment(before, { wallIndex: 2, offset: 1.5 }, { length: 1, thickness: 0.1 }, 'w')!;
    const [moved] = reanchorStructures([wall], before, after);
    const back = wallAttachmentOf(moved!, after);
    expect(back?.wallIndex).toBe(2);
    expect(back?.offset).toBeCloseTo(1.5, 9);
    expect(moved!.x).toBeCloseTo(wall.x, 9);
    expect(moved!.z).toBeCloseTo(wall.z, 9);
  });

  describe('a wall attached at both ends (P3-2g §5.0)', () => {
    // Wall 0 runs along z = 0, wall 2 along z = 3 (from x = 4 to x = 0): a 3 m wall at x = 3 meets both.
    const fromWall0 = interiorWallFromAttachment(room.floorPolygon, { wallIndex: 0, offset: 3 }, { length: 3, thickness: 0.1 }, 'w')!;
    const fromWall2 = interiorWallFromAttachment(room.floorPolygon, { wallIndex: 2, offset: 1 }, { length: 3, thickness: 0.1 }, 'w')!;
    const doorAt = (s: RoomStructure, offset = 0.3) => axisPoint(interiorWallAxis(s), offset);

    it('reads the attachment at the local −X end, whichever room wall that is, and names the far wall', () => {
      expect(wallAttachmentOf(fromWall0, room.floorPolygon)).toEqual({ wallIndex: 0, offset: expect.closeTo(3, 9), farWallIndex: 2 });
      // Wall 0 comes first in the polygon, but there the wall meets it with its +X end: wall 2 wins.
      expect(wallAttachmentOf(fromWall2, room.floorPolygon)).toEqual({ wallIndex: 2, offset: expect.closeTo(1, 9), farWallIndex: 0 });
    });

    it.each([
      ['wall 0 → wall 2', fromWall0],
      ['wall 2 → wall 0', fromWall2],
    ])('%s: a resize keeps rotationY and a door at offset 0.3 from the same end', (_label, wall) => {
      const before = doorAt(wall);
      const [moved] = reanchorStructures([wall], room.floorPolygon, wider);
      expect(moved!.rotationY).toBeCloseTo(wall.rotationY, 9);
      expect(moved!.width).toBeCloseTo(3, 9);
      const after = doorAt(moved!);
      // Wall 1 moved out to x = 5; the interior wall keeps its x and the door its place along it.
      expect(after[0]).toBeCloseTo(before[0], 9);
      expect(after[1]).toBeCloseTo(before[1], 9);
      expect(wallAttachmentOf(moved!, wider)?.wallIndex).toBe(wallAttachmentOf(wall, room.floorPolygon)?.wallIndex);
    });

    it.each([
      ['grows', 3.5],
      ['shrinks', 2.4],
    ])('%s with the room so it still spans both walls; offsets from −X stay valid', (_label, depth) => {
      const resized = rectangularRoomPolygon(4, depth);
      for (const wall of [fromWall0, fromWall2]) {
        const [moved] = reanchorStructures([wall], room.floorPolygon, resized);
        expect(moved!.width).toBeCloseTo(depth, 9);
        expect(moved!.rotationY).toBeCloseTo(wall.rotationY, 9);
        const back = wallAttachmentOf(moved!, resized);
        expect(back).toEqual({
          wallIndex: wallAttachmentOf(wall, room.floorPolygon)!.wallIndex,
          offset: expect.any(Number),
          farWallIndex: wallAttachmentOf(wall, room.floorPolygon)!.farWallIndex,
        });
        expect(validateStructures({ ...room, floorPolygon: resized, openings: [], structures: [moved!] })).toEqual([]);
      }
      // From wall 0 the −X end stays on z = 0, so a door 0.3 m along it does not move.
      const [moved0] = reanchorStructures([fromWall0], room.floorPolygon, resized);
      expect(doorAt(moved0!)[1]).toBeCloseTo(0.3, 9);
      // From wall 2 the −X end follows wall 2 (z = depth): the door stays 0.3 m from that wall.
      const [moved2] = reanchorStructures([fromWall2], room.floorPolygon, resized);
      expect(doorAt(moved2!)[1]).toBeCloseTo(depth - 0.3, 9);
    });

    it('keeps the width when the far wall is no longer straight ahead', () => {
      // Same four walls, but wall 2 now only spans x = 3.5..4: the ray from x = 3 misses it, so the length stays
      // (validation then decides whether the wall still fits the room).
      const skewed: [number, number][] = [[0, 0], [4, 0], [4, 3], [3.5, 3]];
      const [moved] = reanchorStructures([fromWall0], room.floorPolygon, skewed);
      expect(moved!.width).toBeCloseTo(3, 9);
      expect(moved!.rotationY).toBeCloseTo(fromWall0.rotationY, 9);
    });

    it('breaks a tie between two −X matches toward the lower wall index', () => {
      // Walls 0 and 1 are collinear along z = 0 and meet at (2, 0), where the interior wall starts.
      const split: [number, number][] = [[0, 0], [2, 0], [4, 0], [4, 3], [0, 3]];
      const s = interiorWallFromAttachment(split, { wallIndex: 1, offset: 0 }, { length: 1, thickness: 0.1 }, 'w')!;
      expect(wallAttachmentOf(s, split)).toEqual({ wallIndex: 0, offset: expect.closeTo(2, 9) });
    });
  });

  it('keeps a one-end-attached wall stored the other way round turned the same way, with its doors in place', () => {
    const wall = interiorWallFromAttachment(room.floorPolygon, { wallIndex: 1, offset: 1 }, { length: 1, thickness: 0.1 }, 'w')!;
    const flipped = { ...wall, rotationY: wall.rotationY + Math.PI };
    expect(wallAttachmentOf(flipped, room.floorPolygon)).toEqual({ wallIndex: 1, offset: expect.closeTo(1, 9), flipped: true });
    // Rebuilding from the attachment gives the same footprint and the same orientation.
    const rebuilt = interiorWallFromAttachment(room.floorPolygon, wallAttachmentOf(flipped, room.floorPolygon)!, { length: 1, thickness: 0.1 }, 'w')!;
    expect(Math.cos(rebuilt.rotationY)).toBeCloseTo(Math.cos(flipped.rotationY), 9);
    expect(Math.sin(rebuilt.rotationY)).toBeCloseTo(Math.sin(flipped.rotationY), 9);
    expect(rebuilt.x).toBeCloseTo(flipped.x, 9);
    const door = (s: RoomStructure) => axisPoint(interiorWallAxis(s), 0.2);
    const [moved] = reanchorStructures([flipped], room.floorPolygon, wider);
    expect(moved!.x).toBeCloseTo(4.5, 9);
    expect(Math.cos(moved!.rotationY)).toBeCloseTo(Math.cos(flipped.rotationY), 9);
    expect(Math.sin(moved!.rotationY)).toBeCloseTo(Math.sin(flipped.rotationY), 9);
    // The −X end is the free end inside the room (x = 3 before, 4 after); the door 0.2 m from it moves with the wall.
    expect(door(flipped)).toEqual([expect.closeTo(3.2, 9), expect.closeTo(1, 9)]);
    expect(door(moved!)).toEqual([expect.closeTo(4.2, 9), expect.closeTo(1, 9)]);
    expect(wallAttachmentOf(moved!, wider)).toEqual({ wallIndex: 1, offset: expect.closeTo(1, 9), flipped: true });
  });
  it('keeps columns and free walls at the same place relative to the room corner', () => {
    const shifted: [number, number][] = wider.map(([x, z]) => [x + 10, z + 20]);
    const [moved] = reanchorStructures([column()], room.floorPolygon, shifted);
    expect(moved).toMatchObject({ x: 12, z: 21.5 });
  });
});

describe('structure mesh', () => {
  it('builds floor-to-ceiling sides with outward normals and a top at ceiling height', () => {
    const geometry = extrudeRoom({
      ...room,
      structures: [
        column(),
        column({ id: 'r', shape: 'ROUND', x: 1, z: 2, width: 0.3, depth: 0.3 }),
      ],
    });
    expect(geometry.structures.map((s) => s.id)).toEqual(['col', 'r']);
    const box = geometry.structures[0]!;
    const ys = [...box.sides.positions].filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBeCloseTo(2.7, 6);
    for (let v = 0; v < box.sides.positions.length / 3; v++) {
      const px = box.sides.positions[v * 3]! - 2;
      const pz = box.sides.positions[v * 3 + 2]! - 1.5;
      const nx = box.sides.normals[v * 3]!;
      const nz = box.sides.normals[v * 3 + 2]!;
      expect(px * nx + pz * nz).toBeGreaterThan(0);
    }
    expect(
      box.top.positions.filter((_, i) => i % 3 === 1).every((y) => Math.abs(y - 2.7) < 1e-6),
    ).toBe(true);
    expect(geometry.structures[1]!.sides.indices.length).toBe(24 * 6);
    expect(extrudeRoom(room).structures).toEqual([]);
  });
});

describe('scene validation with structures', () => {
  const products = new Map<string, ProductDims>([
    ['sofa', { productId: 'sofa', width: 1.8, depth: 0.9, height: 0.85, anchorType: 'FLOOR' }],
    ['rug', { productId: 'rug', width: 2, depth: 1.5, height: 0.01, anchorType: 'FLOOR' }],
    ['lamp', { productId: 'lamp', width: 0.4, depth: 0.4, height: 0.5, anchorType: 'CEILING' }],
  ]);
  const scene = (
    items: {
      id: string;
      productId: string;
      x: number;
      z: number;
      y?: number;
      anchor?: 'FLOOR' | 'CEILING';
    }[],
  ): SceneDocument =>
    ({
      schemaVersion: 1,
      roomId: 'r',
      items: items.map((i) => ({
        id: i.id,
        productId: i.productId,
        variantId: null,
        assetVersion: 1,
        position: { x: i.x, y: i.y ?? 0, z: i.z },
        rotationY: 0,
        anchor: i.anchor ?? 'FLOOR',
        origin: 'MANUAL',
      })),
      floor: { key: 'oak' },
      defaultWall: { key: 'white' },
      walls: [],
      lighting: { mode: 'DAY', fixtureItemId: null },
    }) as unknown as SceneDocument;
  const withColumn = { ...room, structures: [column()] };

  it('capture columns block placement exactly like configurator columns', () => {
    const placed = scene([{ id: 'sofa', productId: 'sofa', x: 2, z: 1.5 }]);
    const configured = validateScene(withColumn, placed, products, { skipWalkway: true });
    const captured = validateScene({ ...withColumn, source: 'CAPTURE', originClass: 'A' }, placed, products, { skipWalkway: true });
    expect(captured.issues).toEqual(configured.issues);
    expect(captured.issues.some((issue) => issue.code === 'STRUCTURE_COLLISION')).toBe(true);
  });

  it('blocks a floor or ceiling item inside a column, not a rug or an item beside it', () => {
    const result = validateScene(
      withColumn,
      scene([
        { id: 'sofa', productId: 'sofa', x: 2, z: 1.5 },
        { id: 'rug', productId: 'rug', x: 2, z: 1.5 },
        { id: 'lamp', productId: 'lamp', x: 2, z: 1.5, y: 2.2, anchor: 'CEILING' },
      ]),
      products,
      { skipWalkway: true },
    );
    const blocked = result.issues
      .filter((i) => i.code === 'STRUCTURE_COLLISION')
      .flatMap((i) => i.itemIds);
    expect(blocked.sort()).toEqual(['lamp', 'sofa']);

    // Flush against the column's +x face (2.2): no collision.
    const beside = validateScene(
      withColumn,
      scene([{ id: 'sofa', productId: 'sofa', x: 2.2 + 0.9 + 0.001, z: 1.5 }]),
      products,
      { skipWalkway: true },
    );
    expect(beside.issues.some((i) => i.code === 'STRUCTURE_COLLISION')).toBe(false);
  });

  it('counts structures as walkway obstacles', () => {
    // A wall across the whole room between the door (z = 0) and the window (z = 3) cuts the path.
    const divider: RoomStructure = column({ kind: 'WALL', x: 2, z: 1.5, width: 4, depth: 0.1 });
    const open = validateScene(room, scene([]), products);
    const blocked = validateScene({ ...room, structures: [divider] }, scene([]), products);
    expect(open.issues.some((i) => i.code === 'WALKWAY_CLEARANCE')).toBe(false);
    expect(blocked.issues.some((i) => i.code === 'WALKWAY_CLEARANCE')).toBe(true);
  });
});

describe('snapping and walking around structures', () => {
  it('snaps a floor footprint flush against a nearby column face', () => {
    // Sofa 1.8 × 0.9 just right of the column (face at x = 2.2), 5 cm away.
    const snapped = snapFootprintToWalls(
      { cx: 2.2 + 0.45 + 0.05, cz: 1.5, width: 0.9, depth: 1.8, rotationY: 0 },
      room.floorPolygon,
      undefined,
      undefined,
      structureFaces([column()]),
    );
    expect(snapped.cx - 0.45).toBeCloseTo(2.2005, 6);
  });

  it('keeps the walker out of a column and lets them slide along it', () => {
    const obstacle = structureCorners(column());
    // Walking straight at the column's west face from x = 1.4 stops short of it.
    expect(clampMoveToPolygon([1.4, 1.5], [1.7, 1.5], room.floorPolygon, 0.25, [obstacle])).toEqual(
      [1.4, 1.5],
    );
    // A diagonal move into it keeps its along-face component.
    const slid = clampMoveToPolygon([1.5, 1.5], [1.7, 1.7], room.floorPolygon, 0.25, [obstacle]);
    expect(slid[0]).toBeCloseTo(1.5, 9);
    expect(slid[1]).toBeCloseTo(1.7, 9);
  });
});
