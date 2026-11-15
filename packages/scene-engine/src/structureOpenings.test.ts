import { describe, expect, it } from 'vitest';
import {
  type RoomDocument,
  RoomDocumentSchema,
  type RoomStructure,
  rectangularRoomPolygon,
  type SceneDocument,
  type StructureOpening,
} from '@keyif/scene-schema';
import { type MeshData, structureBaseboards, structureMesh } from './extrude';
import { type ProductDims, validateScene } from './validation';
import {
  axisPoint,
  interiorWallAxis,
  interiorWallJunctions,
  validateStructureOpenings,
} from './structureOpenings';

// A 3 m interior wall along x from (1, 1.5) to (4, 1.5), 10 cm thick, in a 5 x 3 room.
const wall: RoomStructure = {
  id: 'iw',
  kind: 'WALL',
  shape: 'RECT',
  x: 2.5,
  z: 1.5,
  width: 3,
  depth: 0.1,
  rotationY: 0,
};
const door = (patch: Partial<StructureOpening> = {}): StructureOpening => ({
  id: 'd',
  structureId: 'iw',
  type: 'DOOR',
  width: 0.8,
  height: 2,
  sillHeight: 0,
  offset: 0.5,
  swing: 'NONE',
  ...patch,
});
const room = (structures: RoomStructure[], structureOpenings: StructureOpening[]): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 3),
  ceilingHeight: 2.6,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures,
  structureOpenings,
});

/** Total area of a mesh's triangles. */
function meshArea(m: MeshData): number {
  let area = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!].map((k) => [
      m.positions[k * 3]!,
      m.positions[k * 3 + 1]!,
      m.positions[k * 3 + 2]!,
    ]);
    const u = [b![0]! - a![0]!, b![1]! - a![1]!, b![2]! - a![2]!];
    const v = [c![0]! - a![0]!, c![1]! - a![1]!, c![2]! - a![2]!];
    area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return area;
}

describe('interiorWallAxis', () => {
  it('starts at the local −X end and runs along the wall', () => {
    const axis = interiorWallAxis(wall);
    expect(axis.start[0]).toBeCloseTo(1);
    expect(axis.start[1]).toBeCloseTo(1.5);
    expect(axisPoint(axis, 3)).toEqual([expect.closeTo(4), expect.closeTo(1.5)]);
    expect(axis.length).toBe(3);
    expect(axis.thickness).toBe(0.1);
  });

  it('keeps the same start end when the wall is turned', () => {
    const turned = interiorWallAxis({ ...wall, rotationY: Math.PI / 2 });
    // Local +X maps to world (cos r, −sin r) = (0, −1): the wall runs from z = 3 down to z = 0.
    expect(turned.start[0]).toBeCloseTo(2.5);
    expect(turned.start[1]).toBeCloseTo(3);
    expect(turned.dir[1]).toBeCloseTo(-1);
  });
});

describe('interiorWallJunctions', () => {
  it('finds where a crossing wall and a built-in column meet it', () => {
    const crossing: RoomStructure = { ...wall, id: 'x', x: 2, z: 1.5, width: 2, rotationY: Math.PI / 2 };
    const column: RoomStructure = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 3.5, z: 1.5, width: 0.3, depth: 0.3, rotationY: 0 };
    const spans = interiorWallJunctions(wall, [wall, crossing, column]);
    expect(spans).toHaveLength(2);
    expect(spans[0]!.from).toBeCloseTo(0.95);
    expect(spans[0]!.to).toBeCloseTo(1.05);
    expect(spans[1]!.from).toBeCloseTo(2.35);
    expect(spans[1]!.to).toBeCloseTo(2.65);
  });

  it('ignores a structure that does not touch it', () => {
    const apart: RoomStructure = { ...wall, id: 'far', z: 2.5 };
    expect(interiorWallJunctions(wall, [apart])).toEqual([]);
  });
});

describe('validateStructureOpenings', () => {
  it('accepts a door that fits in its interior wall', () => {
    expect(validateStructureOpenings(room([wall], [door()]))).toEqual([]);
  });

  it('rejects a column or a missing wall as host', () => {
    const column: RoomStructure = { ...wall, id: 'c', kind: 'COLUMN', width: 0.4, depth: 0.4 };
    expect(validateStructureOpenings(room([column], [door({ structureId: 'c' })]))[0]?.code).toBe(
      'STRUCTURE_OPENING_HOST',
    );
    expect(validateStructureOpenings(room([], [door()]))[0]?.code).toBe('STRUCTURE_OPENING_HOST');
  });

  it('rejects a door running past the wall end or above the ceiling', () => {
    expect(validateStructureOpenings(room([wall], [door({ offset: 2.5 })]))[0]?.code).toBe('STRUCTURE_OPENING_FIT');
    expect(validateStructureOpenings(room([wall], [door({ height: 2.7 })]))[0]?.code).toBe('STRUCTURE_OPENING_FIT');
  });

  it('rejects a door in a junction, and two that overlap', () => {
    const crossing: RoomStructure = { ...wall, id: 'x', x: 2, z: 1.5, width: 2, rotationY: Math.PI / 2 };
    expect(validateStructureOpenings(room([wall, crossing], [door({ offset: 0.6 })]))[0]?.code).toBe(
      'STRUCTURE_OPENING_JUNCTION',
    );
    expect(
      validateStructureOpenings(room([wall], [door(), door({ id: 'd2', offset: 1 })])).map((i) => i.code),
    ).toEqual(['STRUCTURE_OPENING_OVERLAP']);
  });
});

describe('structureMesh with openings', () => {
  it('cuts the door through both long faces and lines the hole', () => {
    const solid = meshArea(structureMesh(wall, 2.6).sides);
    const cut = meshArea(structureMesh(wall, 2.6, [door()]).sides);
    // Two faces lose 0.8 x 2 m each; the hole gains two jambs (2 m x 0.1) and a head (0.8 x 0.1).
    expect(cut).toBeCloseTo(solid - 2 * 0.8 * 2 + 2 * 2 * 0.1 + 0.8 * 0.1, 6);
  });

  it('P3-2g-e: a full-width passage extrudes without degenerate faces or NaN', () => {
    const passage = { offset: 0, width: wall.width, sillHeight: 0, height: 2.3 };
    const mesh = structureMesh(wall, 2.6, [passage]);
    for (const part of [mesh.sides, mesh.top]) {
      expect(Array.from(part.positions).every(Number.isFinite)).toBe(true);
      expect(Array.from(part.normals).every(Number.isFinite)).toBe(true);
      const p = (i: number) => [part.positions[i * 3]!, part.positions[i * 3 + 1]!, part.positions[i * 3 + 2]!] as const;
      for (let t = 0; t < part.indices.length; t += 3) {
        const [a, b, c] = [p(part.indices[t]!), p(part.indices[t + 1]!), p(part.indices[t + 2]!)];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const area = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
        expect(area).toBeGreaterThan(1e-9);
      }
    }
    // Only the lintel remains: the sides lose the passage on both faces.
    expect(meshArea(mesh.sides)).toBeLessThan(meshArea(structureMesh(wall, 2.6).sides));
  });

  it('leaves a column whole even if an opening names it', () => {
    const column: RoomStructure = { ...wall, kind: 'COLUMN' };
    expect(meshArea(structureMesh(column, 2.6, [door()]).sides)).toBeCloseTo(
      meshArea(structureMesh(column, 2.6).sides),
      6,
    );
  });
});

describe('schema', () => {
  it('parses an older room without structure openings unchanged', () => {
    const parsed = RoomDocumentSchema.parse({ ...room([wall], []), structureOpenings: undefined });
    expect(parsed.structureOpenings).toBeUndefined();
  });
});

describe('furniture against a door in an interior wall', () => {
  const products = new Map<string, ProductDims>([
    ['box', { productId: 'box', width: 0.4, depth: 0.4, height: 0.5, anchorType: 'FLOOR' }],
  ]);
  const scene = (x: number, z: number): SceneDocument =>
    ({
      schemaVersion: 1,
      roomId: 'r',
      items: [
        { id: 'box', productId: 'box', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
      ],
      floor: { key: 'oak' },
      defaultWall: { key: 'white' },
      walls: [],
      lighting: { mode: 'DAY', fixtureItemId: null },
    }) as unknown as SceneDocument;
  // The door spans x 1.5..2.3 of the wall at z = 1.5; its faces sit at z = 1.45 and 1.55.
  const codes = (x: number, z: number) =>
    validateScene(room([wall], [door()]), scene(x, z), products, { skipWalkway: true }).issues.map((i) => i.code);

  it('blocks an item pushed into the door frame, on either face', () => {
    expect(codes(1.9, 1.76)).toContain('OPENING_FRAME_COLLISION');
    expect(codes(1.9, 1.24)).toContain('OPENING_FRAME_COLLISION');
  });

  it('warns about an item in front of the door, on either face', () => {
    expect(codes(1.9, 2.0)).toContain('DOOR_CLEARANCE');
    expect(codes(1.9, 1.0)).toContain('DOOR_CLEARANCE');
  });

  it("blocks an item in the door's swing, on the side it opens toward (55-C)", () => {
    const swingCodes = (swing: StructureOpening['swing'], x: number, z: number) =>
      validateScene(room([wall], [door({ swing })]), scene(x, z), products, { skipWalkway: true }).issues.map((i) => i.code);
    // INWARD opens toward the first face (+z): a box in front of it is in the arc.
    expect(swingCodes('INWARD_LEFT', 1.75, 2.0)).toContain('DOOR_SWING');
    expect(swingCodes('INWARD_LEFT', 1.75, 1.0)).not.toContain('DOOR_SWING');
    // OUTWARD opens toward the other face.
    expect(swingCodes('OUTWARD_LEFT', 1.75, 1.0)).toContain('DOOR_SWING');
    expect(swingCodes('NONE', 1.75, 2.0)).not.toContain('DOOR_SWING');
  });

  it('says nothing about an item along the wall away from the door', () => {
    const far = codes(3.5, 2.0);
    expect(far).not.toContain('DOOR_CLEARANCE');
    expect(far).not.toContain('OPENING_FRAME_COLLISION');
  });
});

describe('baseboard on columns and interior walls (53-B)', () => {
  const H = 0.1;
  const T = 0.015;
  /** Area of the faces pointing outward horizontally (the strip's fronts and cut ends). */
  const verticalArea = (m: MeshData) => {
    let area = 0;
    for (let i = 0; i < m.indices.length; i += 3) {
      const k = m.indices[i]!;
      if (Math.abs(m.normals[k * 3 + 1]!) > 0.5) continue;
      const [a, b, c] = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!].map((j) => [m.positions[j * 3]!, m.positions[j * 3 + 1]!, m.positions[j * 3 + 2]!]);
      const u = [b![0]! - a![0]!, b![1]! - a![1]!, b![2]! - a![2]!];
      const v = [c![0]! - a![0]!, c![1]! - a![1]!, c![2]! - a![2]!];
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    return area;
  };

  it('runs all round a free-standing interior wall, mitred at the corners', () => {
    const [strip] = structureBaseboards(room([wall], []), H, T);
    expect(strip!.structureId).toBe('iw');
    // The front follows the outline offset by T: (3 + 2T) x (0.1 + 2T).
    expect(verticalArea(strip!.mesh)).toBeCloseTo(2 * (3 + 2 * T + 0.1 + 2 * T) * H, 6);
  });

  it('is cut at a door through the wall, on both faces, with closed ends', () => {
    const [plain] = structureBaseboards(room([wall], []), H, T);
    const [cut] = structureBaseboards(room([wall], [door()]), H, T);
    // Two faces lose 0.8 m of front each, and gain two cut ends each.
    expect(verticalArea(cut!.mesh)).toBeCloseTo(verticalArea(plain!.mesh) - 2 * 0.8 * H + 4 * T * H, 6);
  });

  it('leaves out the end against the room wall and the part inside a crossing wall', () => {
    // Attached: from the room wall z = 0 straight in, 1.5 m long.
    const attached: RoomStructure = { ...wall, id: 'a', x: 1, z: 0.75, width: 1.5, rotationY: -Math.PI / 2 };
    const [strip] = structureBaseboards(room([attached], []), H, T);
    // Only one end is boxed; the other sits against the room wall.
    expect(verticalArea(strip!.mesh)).toBeLessThan(2 * (1.5 + 2 * T + 0.1 + 2 * T) * H - 0.09 * H);
    const crossing: RoomStructure = { ...wall, id: 'x', x: 2, z: 1.5, width: 2, rotationY: Math.PI / 2 };
    const [crossed] = structureBaseboards(room([wall, crossing], []), H, T);
    const [alone] = structureBaseboards(room([wall], []), H, T);
    // The crossing wall takes its own 0.1 m out of each long face, and each of the four new ends
    // is boxed. (The crossing wall's own strip runs up to this one's faces.)
    expect(verticalArea(crossed!.mesh)).toBeCloseTo(verticalArea(alone!.mesh) - 2 * 0.1 * H + 4 * T * H, 6);
  });

  it('rings a round column', () => {
    const column: RoomStructure = { id: 'c', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 };
    const [ring] = structureBaseboards(room([column], []), H, T);
    expect(verticalArea(ring!.mesh)).toBeCloseTo(Math.PI * (0.4 + 2 * T) * H, 2);
  });
});
