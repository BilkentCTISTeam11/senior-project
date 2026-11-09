import { describe, expect, it } from 'vitest';
import {
  type RoomDocument,
  RoomStructureSchema,
  type RoomStructure,
  type SceneDocument,
  type StructureOpening,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { extrudeRoom, structureBaseboards, structureMesh } from './extrude';
import {
  HANGING_DROP_LIMITS,
  interiorWallFromAttachment,
  isHangingWall,
  reanchorStructures,
  structureBottom,
  structureFaces,
  structureWarnings,
  validateStructures,
  wallAttachmentOf,
} from './structures';
import { interiorWallJunctions, validateStructureOpenings } from './structureOpenings';
import { ceilingArea, floorArea, structureArea } from './surfaces';
import { type ProductDims, validateScene } from './validation';

// x: 0..4, z: 0..3, ceiling 2.7. Wall 0 along z = 0 (door 0.5..1.4, 2.1 high), wall 2 along z = 3 (window 2.6..3.8, sill 0.9, 1.2 high).
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' },
    { id: 'win', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.2, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

const beam = (patch: Partial<RoomStructure> = {}): RoomStructure => ({
  id: 'beam',
  kind: 'WALL',
  shape: 'RECT',
  x: 2,
  z: 1.5,
  width: 2,
  depth: 0.2,
  rotationY: 0,
  drop: 0.4,
  ...patch,
});
const full = (patch: Partial<RoomStructure> = {}): RoomStructure => {
  const { drop: _drop, ...rest } = beam({ id: 'full', ...patch });
  return rest;
};
const codes = (structures: RoomStructure[], patch: Partial<RoomDocument> = {}) =>
  validateStructures({ ...room, ...patch, structures }).map((i) => i.code);

describe('schema', () => {
  it('keeps an optional drop on a structure and leaves it absent otherwise', () => {
    expect(RoomStructureSchema.parse(beam()).drop).toBe(0.4);
    const { drop: _drop, ...plain } = beam();
    expect(RoomStructureSchema.parse(plain)).not.toHaveProperty('drop');
  });
  it('knows a hanging wall and its underside', () => {
    expect(isHangingWall(beam())).toBe(true);
    expect(isHangingWall(full())).toBe(false);
    expect(isHangingWall({ kind: 'COLUMN', drop: 0.4 })).toBe(false);
    expect(structureBottom(beam(), 2.7)).toBeCloseTo(2.3, 9);
    expect(structureBottom(full(), 2.7)).toBe(0);
  });
});

describe('mesh', () => {
  it('spans h - drop..h and merges a downward underside into the sides', () => {
    const mesh = structureMesh(beam(), 2.7);
    const ys = Array.from({ length: mesh.sides.positions.length / 3 }, (_, i) => mesh.sides.positions[i * 3 + 1]!);
    expect(Math.min(...ys)).toBeCloseTo(2.3, 5);
    expect(Math.max(...ys)).toBeCloseTo(2.7, 5);
    // 4 side quads + the underside (4 vertices, 2 triangles).
    expect(mesh.sides.positions.length / 3).toBe(4 * 4 + 4);
    const down: number[] = [];
    for (let i = 0; i < ys.length; i++) if (mesh.sides.normals[i * 3 + 1]! < -0.99) down.push(ys[i]!);
    expect(down).toHaveLength(4);
    for (const y of down) expect(y).toBeCloseTo(2.3, 5);
    expect(mesh.sides.uvs.length / 2).toBe(ys.length);
    expect(mesh.top.positions[1]).toBeCloseTo(2.7, 5);
  });
  it('draws no holes for a hanging wall, whatever openings are passed', () => {
    const plain = structureMesh(beam(), 2.7);
    const withOpening = structureMesh(beam(), 2.7, [{ offset: 0.5, width: 0.8, sillHeight: 0, height: 2 }]);
    expect(withOpening.sides.positions.length).toBe(plain.sides.positions.length);
  });
  it('keeps a full-height wall unchanged (floor to ceiling, no underside)', () => {
    const mesh = structureMesh(full(), 2.7);
    expect(mesh.sides.positions.length / 3).toBe(16);
    expect(Math.min(...Array.from({ length: 16 }, (_, i) => mesh.sides.positions[i * 3 + 1]!))).toBe(0);
  });
  it('extrudeRoom draws it from the stored structure', () => {
    const geometry = extrudeRoom({ ...room, structures: [beam()] });
    expect(geometry.structures[0]!.sides.positions.length / 3).toBe(20);
  });
});

describe('validateStructures for a hanging wall', () => {
  it('accepts a normal beam and the limits', () => {
    expect(codes([beam()])).toEqual([]);
    expect(codes([beam({ drop: HANGING_DROP_LIMITS.min })])).toEqual([]);
    expect(codes([beam({ drop: HANGING_DROP_LIMITS.max })])).toEqual([]);
  });
  it('refuses a drop outside 0.10-0.90 and a column with a drop', () => {
    expect(codes([beam({ drop: 0.05 })])).toEqual(['STRUCTURE_DROP_RANGE']);
    expect(codes([beam({ drop: 0.95 })])).toContain('STRUCTURE_DROP_RANGE');
    expect(codes([beam({ kind: 'COLUMN', width: 0.4, depth: 0.4 })])).toEqual(['STRUCTURE_DROP_KIND']);
  });
  it('checks headroom against the flat ceiling and the highest raised floor under the wall', () => {
    // 2.7 - 0.9 = 1.8: exactly the minimum.
    expect(codes([beam({ drop: 0.9 })])).toEqual([]);
    const raised = (x: number) => ({ id: 'r', x, z: 1, width: 1, depth: 1, elevation: 0.2 });
    // Under the beam (x 1..3, z 1.4..1.6): the floor is 0.2 higher, so 2.7 - 0.9 - 0.2 = 1.6 < 1.8.
    expect(codes([beam({ drop: 0.9 })], { raisedAreas: [raised(1.5)] })).toEqual(['STRUCTURE_DROP_HEADROOM']);
    // The raised area is clear of the wall's footprint.
    expect(codes([beam({ drop: 0.9, z: 2.4 })], { raisedAreas: [raised(1.5)] })).toEqual([]);
    // A polygon outline counts as well (diagonal edge through the beam).
    expect(
      codes([beam({ drop: 0.9 })], {
        raisedAreas: [{ id: 'r', x: 0, z: 0, width: 4, depth: 3, elevation: 0.2, polygon: [[0, 0], [4, 0], [0, 3]] }],
      }),
    ).toEqual(['STRUCTURE_DROP_HEADROOM']);
    // A lowered ceiling does not matter here: the rule is against the flat height.
    expect(
      codes([beam({ drop: 0.9 })], { ceilingAreas: [{ id: 'c', x: 0, z: 0, width: 4, depth: 3, elevation: 0.5 }] }),
    ).toEqual([]);
  });
  it('lowering the ceiling below the limit is refused with a STRUCTURE code', () => {
    expect(codes([beam({ drop: 0.9 })], { ceilingHeight: 2.6 })).toEqual(['STRUCTURE_DROP_HEADROOM']);
  });
  it('a beam over a tall window is refused, over a low one allowed', () => {
    const atWindow = (patch: Partial<RoomStructure> = {}) => beam({ x: 3.2, z: 2.9, width: 1, depth: 0.2, ...patch });
    // Window top 0.9 + 1.2 = 2.1 <= 2.3.
    expect(codes([atWindow()])).toEqual([]);
    expect(codes([full({ x: 3.2, z: 2.9, width: 1, depth: 0.2 })])).toContain('STRUCTURE_BLOCKS_OPENING');
    const tall = { ...room, openings: [{ ...room.openings[1]!, height: 1.6 }] };
    expect(validateStructures({ ...tall, structures: [atWindow()] }).map((i) => i.code)).toContain(
      'STRUCTURE_BLOCKS_OPENING',
    );
  });
  it('skips the door swing only when the underside clears the door', () => {
    const inArc = (patch: Partial<RoomStructure> = {}) => beam({ x: 0.95, z: 0.6, width: 0.8, depth: 0.1, ...patch });
    expect(codes([full({ x: 0.95, z: 0.6, width: 0.8, depth: 0.1 })])).toContain('STRUCTURE_DOOR_SWING');
    // Underside 2.3 >= door 2.1.
    expect(codes([inArc()])).not.toContain('STRUCTURE_DOOR_SWING');
    // Underside 1.8 < 2.1.
    expect(codes([inArc({ drop: 0.9 })])).toContain('STRUCTURE_DOOR_SWING');
  });
});

describe('validateStructures for a minimal room (no heights or areas)', () => {
  const minimal = (structures: RoomStructure[], openings = room.openings) => ({
    floorPolygon: room.floorPolygon,
    openings,
    structures,
  });
  const fullRoom = (structures: RoomStructure[]) => ({ ...room, structures });

  it('does not throw and matches the full room for every non-height check', () => {
    const cases: RoomStructure[][] = [
      [full()],
      [full({ x: 3.2, z: 2.9, width: 1, depth: 0.2 })], // blocks the window
      [full({ x: 0.95, z: 0.6, width: 0.8, depth: 0.1 })], // in the door swing
      [full({ x: 10, z: 10 })], // outside the room
      [full({ width: 40 })], // size range
      [full({ kind: 'COLUMN', width: 0.4, depth: 0.4, shape: 'ROUND' })],
      [full(), full({ id: 'full2', x: 1, z: 1 })],
    ];
    for (const structures of cases) {
      expect(() => validateStructures(minimal(structures))).not.toThrow();
      expect(validateStructures(minimal(structures))).toEqual(validateStructures(fullRoom(structures)));
    }
    expect(validateStructures(minimal([full({ x: 3.2, z: 2.9, width: 1, depth: 0.2 })])).map((i) => i.code)).toContain(
      'STRUCTURE_BLOCKS_OPENING',
    );
  });
  it('still reports the height-free rules of a hanging wall (kind, range) without a ceiling height', () => {
    expect(validateStructures(minimal([beam({ drop: 0.05 })])).map((i) => i.code)).toEqual(['STRUCTURE_DROP_RANGE']);
    expect(
      validateStructures(minimal([beam({ kind: 'COLUMN', width: 0.4, depth: 0.4 })])).map((i) => i.code),
    ).toEqual(['STRUCTURE_DROP_KIND']);
  });
  it('skips headroom, opening and door-swing checks of a hanging wall when the ceiling height is unknown', () => {
    // With a height these three are all reported (headroom 2.6 - 0.9 = 1.7 < 1.8; underside 1.7 below the window top 2.1 and the door 2.1).
    const lowRoom = (structures: RoomStructure[]) => ({ ...room, ceilingHeight: 2.6, structures });
    expect(validateStructures(lowRoom([beam({ drop: 0.9 })])).map((i) => i.code)).toEqual(['STRUCTURE_DROP_HEADROOM']);
    expect(() => validateStructures(minimal([beam({ drop: 0.9 })]))).not.toThrow();
    expect(validateStructures(minimal([beam({ drop: 0.9 })]))).toEqual([]);
    const atWindow = beam({ x: 3.2, z: 2.9, width: 1, depth: 0.2, drop: 0.9 });
    const inArc = beam({ id: 'arc', x: 0.95, z: 0.6, width: 0.8, depth: 0.1, drop: 0.9 });
    expect(validateStructures(lowRoom([atWindow, inArc])).map((i) => i.code)).toEqual([
      'STRUCTURE_DROP_HEADROOM',
      'STRUCTURE_BLOCKS_OPENING',
      'STRUCTURE_DROP_HEADROOM',
      'STRUCTURE_DOOR_SWING',
    ]);
    expect(validateStructures(minimal([atWindow, inArc]))).toEqual([]);
    // A full-height wall in the same spots is still reported without a height.
    expect(validateStructures(minimal([full({ x: 3.2, z: 2.9, width: 1, depth: 0.2 })])).map((i) => i.code)).toEqual([
      'STRUCTURE_BLOCKS_OPENING',
    ]);
  });
  it('a full room with every field gives the same issues as before', () => {
    const withAll = {
      ...room,
      raisedAreas: [{ id: 'r', x: 1.5, z: 1, width: 1, depth: 1, elevation: 0.2 }],
      ceilingAreas: [],
      structures: [beam({ drop: 0.9 })],
    };
    expect(validateStructures(withAll).map((i) => i.code)).toEqual(['STRUCTURE_DROP_HEADROOM']);
  });
});

describe('structureWarnings', () => {
  const area = (patch: Record<string, unknown> = {}) => ({ id: 'c', x: 1, z: 1, width: 3, depth: 1, elevation: 0.5, ...patch });
  const warn = (structures: RoomStructure[], ceilingAreas: RoomDocument['ceilingAreas']) =>
    structureWarnings({ ...room, structures, ceilingAreas }).map((w) => w.code);
  it('flags a beam wholly inside a deeper dropped ceiling, but not a deeper beam or a partial overlap', () => {
    expect(warn([beam({ drop: 0.3 })], [area()])).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(warn([beam({ drop: 0.5 })], [area()])).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(warn([beam({ drop: 0.6 })], [area()])).toEqual([]);
    expect(warn([beam({ drop: 0.3, width: 5 })], [area()])).toEqual([]);
    expect(warn([full()], [area()])).toEqual([]);
  });
  it('is not part of validateStructures (it never blocks)', () => {
    expect(validateStructures({ ...room, ceilingAreas: [area()], structures: [beam({ drop: 0.3 })] })).toEqual([]);
  });
  it('uses a diagonal outline, not its bounding box', () => {
    const triangle = area({ x: 0, z: 0, width: 4, depth: 3, polygon: [[0, 0], [4, 0], [0, 3]] });
    expect(warn([beam({ drop: 0.3, x: 1, z: 0.5, width: 0.6, depth: 0.2 })], [triangle])).toEqual([
      'STRUCTURE_HIDDEN_BY_CEILING',
    ]);
    // Inside the bounding box, but across the hypotenuse.
    expect(warn([beam({ drop: 0.3, x: 3, z: 2.5, width: 0.6, depth: 0.2 })], [triangle])).toEqual([]);
  });
  it('sees the ceiling frame border', () => {
    const framed = { ...room, structures: [beam({ drop: 0.2, x: 2, z: 0.15, width: 1, depth: 0.2 })], ceilingFrame: { width: 0.5, elevation: 0.3 } };
    expect(structureWarnings(framed).map((w) => w.code)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
  });
});

describe('openings and junctions', () => {
  const opening = (patch: Partial<StructureOpening> = {}): StructureOpening => ({
    id: 'o', structureId: 'full', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 1.1, swing: 'NONE', ...patch,
  });
  // A full wall along x (0.5..3.5 at z = 1.5), crossed by a beam along z at x = 2.
  const host = full({ x: 2, z: 1.5, width: 3, depth: 0.1 });
  const crossing = beam({ id: 'cross', x: 2, z: 1.5, width: 2, depth: 0.2, rotationY: Math.PI / 2 });
  it('refuses an opening in a hanging wall', () => {
    const issues = validateStructureOpenings({
      ceilingHeight: 2.7,
      structures: [beam()],
      structureOpenings: [opening({ structureId: 'beam', offset: 0.5 })],
    });
    expect(issues.map((i) => i.code)).toEqual(['STRUCTURE_OPENING_HOST']);
  });
  it('allows a partition door under a beam and refuses one reaching it', () => {
    const check = (o: StructureOpening) =>
      validateStructureOpenings({ ceilingHeight: 2.7, structures: [host, crossing], structureOpenings: [o] }).map((i) => i.code);
    // Door top 2.1 <= beam underside 2.3, right under the crossing (x 1.9..2.1 -> u 1.4..1.6).
    expect(check(opening({ offset: 1.1 }))).toEqual([]);
    expect(check(opening({ offset: 1.1, height: 2.5 }))).toEqual(['STRUCTURE_OPENING_JUNCTION']);
    // A full crossing wall blocks the same door.
    const fullCross = full({ id: 'xfull', x: 2, z: 1.5, width: 2, depth: 0.2, rotationY: Math.PI / 2 });
    expect(
      validateStructureOpenings({ ceilingHeight: 2.7, structures: [host, fullCross], structureOpenings: [opening({ offset: 1.1 })] }).map((i) => i.code),
    ).toEqual(['STRUCTURE_OPENING_JUNCTION']);
  });
  it('listing junctions without an opening keeps every wall', () => {
    expect(interiorWallJunctions(host, [crossing])).toHaveLength(1);
    expect(interiorWallJunctions(host, [crossing], { top: 2.1, ceilingHeight: 2.7 })).toHaveLength(0);
    expect(interiorWallJunctions(host, [crossing], { top: 2.5, ceilingHeight: 2.7 })).toHaveLength(1);
  });
});

describe('items and the walkway', () => {
  const products = new Map<string, ProductDims>([
    ['sofa', { productId: 'sofa', width: 1.8, depth: 0.9, height: 0.85, anchorType: 'FLOOR' }],
    ['wardrobe', { productId: 'wardrobe', width: 1, depth: 0.5, height: 2.5, anchorType: 'FLOOR' }],
    ['lamp', { productId: 'lamp', width: 0.4, depth: 0.4, height: 0.5, anchorType: 'CEILING' }],
  ]);
  const scene = (items: { id: string; productId: string; x: number; z: number; y?: number; anchor?: 'FLOOR' | 'CEILING' }[]): SceneDocument =>
    ({
      schemaVersion: 1,
      roomId: 'r',
      items: items.map((i) => ({
        id: i.id, productId: i.productId, variantId: null, assetVersion: 1,
        position: { x: i.x, y: i.y ?? 0, z: i.z }, rotationY: 0, anchor: i.anchor ?? 'FLOOR', origin: 'MANUAL',
      })),
      floor: { key: 'oak' },
      defaultWall: { key: 'white' },
      walls: [],
      lighting: { mode: 'DAY', fixtureItemId: null },
    }) as unknown as SceneDocument;
  const hit = (structures: RoomStructure[], items: Parameters<typeof scene>[0]) =>
    validateScene({ ...room, structures }, scene(items), products, { skipWalkway: true })
      .issues.filter((i) => i.code === 'STRUCTURE_COLLISION')
      .flatMap((i) => i.itemIds)
      .sort();
  it('lets an item pass under a beam by its absolute top, and blocks a taller or ceiling one', () => {
    const items = [
      { id: 'sofa', productId: 'sofa', x: 2, z: 1.5 },
      { id: 'wardrobe', productId: 'wardrobe', x: 1.5, z: 1.5 },
      { id: 'lamp', productId: 'lamp', x: 2.5, z: 1.5, y: 2.2, anchor: 'CEILING' as const },
    ];
    // Underside 2.3: the sofa (top 0.85) passes; the 2.5 m wardrobe and the ceiling lamp (top 2.7) do not.
    expect(hit([beam()], items)).toEqual(['lamp', 'wardrobe']);
    // Beneath a full wall they all collide.
    expect(hit([full()], items)).toEqual(['lamp', 'sofa', 'wardrobe']);
    // Underside 2.3 against a top of exactly 2.3 passes.
    expect(hit([beam()], [{ id: 'wardrobe', productId: 'wardrobe', x: 1.5, z: 1.5, y: -0.2 }])).toEqual([]);
  });
  it('does not count a hanging wall as a walkway obstacle', () => {
    const divider = { x: 2, z: 1.5, width: 4, depth: 0.1 };
    const walkway = (s: RoomStructure) =>
      validateScene({ ...room, structures: [s] }, scene([]), products).issues.some((i) => i.code === 'WALKWAY_CLEARANCE');
    expect(walkway(full(divider))).toBe(true);
    expect(walkway(beam(divider))).toBe(false);
  });
});

describe('baseboards, snapping and surfaces', () => {
  it('has no baseboard, and cuts none from a full wall it crosses', () => {
    const base = (structures: RoomStructure[]) => structureBaseboards({ floorPolygon: room.floorPolygon, structures }, 0.1);
    expect(base([beam()])).toEqual([]);
    const host = full({ x: 2, z: 1.5, width: 3, depth: 0.1 });
    const crossing = beam({ id: 'cross', x: 2, z: 1.5, width: 2, depth: 0.2, rotationY: Math.PI / 2 });
    const alone = base([host]);
    const withBeam = base([host, crossing]);
    expect(withBeam.map((b) => b.structureId)).toEqual(['full']);
    expect(withBeam[0]!.mesh.positions.length).toBe(alone[0]!.mesh.positions.length);
  });
  it('leaves hanging walls out of the snapping faces', () => {
    expect(structureFaces([beam()])).toEqual([]);
    expect(structureFaces([full()])).toHaveLength(4);
    // Face indices stay tied to the structure's position in the list.
    expect(structureFaces([beam(), full()]).every((f) => f.index <= -5)).toBe(true);
  });
  it('subtracts a hanging wall from the ceiling only, and prices it by its drop', () => {
    const r = { ...room, structures: [beam()] };
    expect(floorArea(r)).toBe(12);
    expect(ceilingArea(r)).toBeCloseTo(12 - 2 * 0.2, 9);
    expect(structureArea(r, 'beam')).toBeCloseTo(2 * 2 * 0.4 + 2 * 0.2, 9);
    const f = { ...room, structures: [full()] };
    expect(floorArea(f)).toBeCloseTo(12 - 0.4, 9);
    expect(ceilingArea(f)).toBeCloseTo(12 - 0.4, 9);
    expect(structureArea(f, 'full')).toBeCloseTo(2 * 2 * 2.7, 9);
  });
});

describe('rebuilders keep the stored structure', () => {
  const attached = (): RoomStructure => ({
    ...interiorWallFromAttachment(room.floorPolygon, { wallIndex: 3, offset: 1.5 }, { length: 1.5, thickness: 0.1 }, 'iw')!,
    drop: 0.4,
  });
  it('interiorWallFromAttachment carries the base through', () => {
    const rebuilt = interiorWallFromAttachment(room.floorPolygon, { wallIndex: 3, offset: 1 }, { length: 1.5, thickness: 0.1 }, 'iw', attached());
    expect(rebuilt).toMatchObject({ drop: 0.4, kind: 'WALL' });
    expect(interiorWallFromAttachment(room.floorPolygon, { wallIndex: 3, offset: 1 }, { length: 1.5, thickness: 0.1 }, 'iw')).not.toHaveProperty('drop');
  });
  it('a room resize keeps the drop, attached or free', () => {
    const wall = attached();
    expect(wallAttachmentOf(wall, room.floorPolygon)).not.toBeNull();
    const bigger = rectangularRoomPolygon(5, 4);
    const [moved] = reanchorStructures([wall], room.floorPolygon, bigger);
    expect(moved!.drop).toBe(0.4);
    const [freeMoved] = reanchorStructures([beam()], room.floorPolygon, bigger);
    expect(freeMoved!.drop).toBe(0.4);
    // Wall count changes: nothing is re-attached, the drop still stays.
    const [other] = reanchorStructures([wall], room.floorPolygon, [[0, 0], [4, 0], [4, 3], [2, 3.5], [0, 3]]);
    expect(other!.drop).toBe(0.4);
  });
});

describe('boundaries', () => {
  it('the underside triangle faces down (cross product points to -Y)', () => {
    const { sides } = structureMesh(beam(), 2.7);
    // The underside is the last part: 4 vertices, 6 indices.
    const vertexBase = sides.positions.length / 3 - 4;
    const idx = Array.from(sides.indices.slice(-6)).slice(0, 3);
    const p = (i: number) => [0, 1, 2].map((k) => sides.positions[i * 3 + k]!) as [number, number, number];
    const [a, b, c] = idx.map(p) as [[number, number, number], [number, number, number], [number, number, number]];
    expect(idx.every((i) => i >= vertexBase)).toBe(true);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const crossY = u[2]! * v[0]! - u[0]! * v[2]!;
    expect(crossY).toBeLessThan(0);
  });
  it('drop limits are exact, with a tolerance below 1e-7 only outside', () => {
    expect(codes([beam({ drop: 0.1 - 1e-7 })])).toEqual(['STRUCTURE_DROP_RANGE']);
    expect(codes([beam({ drop: 0.9 + 1e-7 })])).toContain('STRUCTURE_DROP_RANGE');
    expect(codes([beam({ drop: 0.1 })])).toEqual([]);
    expect(codes([beam({ drop: 0.9 })])).toEqual([]);
  });
  it('accepts headroom of exactly 1.80 over a raised floor', () => {
    // 2.7 - 0.7 - 0.2 = 1.8
    const raisedAreas = [{ id: 'r', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2 }];
    expect(codes([beam({ drop: 0.7 })], { raisedAreas })).toEqual([]);
  });
  it('a door whose top equals h - drop does not hit the swing', () => {
    const inArc = (drop: number) => beam({ x: 0.95, z: 0.6, width: 0.8, depth: 0.1, drop });
    expect(codes([inArc(0.6)])).not.toContain('STRUCTURE_DOOR_SWING');
    expect(codes([inArc(0.61)])).toContain('STRUCTURE_DOOR_SWING');
  });
  it('a column carrying a drop is not hanging and is refused', () => {
    const column = beam({ kind: 'COLUMN', width: 0.4, depth: 0.4 });
    expect(isHangingWall(column)).toBe(false);
    expect(codes([column])).toContain('STRUCTURE_DROP_KIND');
  });
  it('structureArea with a drop above the ceiling is never negative', () => {
    const r = { ...room, structures: [beam({ drop: 5 })] };
    expect(structureArea(r, 'beam')).toBeGreaterThanOrEqual(0);
    expect(structureArea(r, 'beam')).toBeCloseTo(2 * 2 * 2.7 + 2 * 0.2, 9);
  });
});
