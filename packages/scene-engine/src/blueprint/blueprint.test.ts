import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import { buildBlueprint } from './build';
import { BLUEPRINT_LIMITS, blueprintSchema, type Blueprint } from './contracts';
import { BLUEPRINT_DRAFT_SCHEMA, blueprintFromDraft } from './draft';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from './example';
import { FRAME_RECESS, HANDLE, autoHandleSide, expandBlueprint, frontPieces, frontsGridLines } from './expand';
import {
  boxTriangleCount,
  frustumMesh,
  frustumTriangleCount,
  roundedBoxMesh,
  splitFrontFaces,
  squareBarMesh,
  squareBarTriangleCount,
} from './primitives';

const vertex = (mesh: MeshData, i: number) => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
const normalOf = (mesh: MeshData, i: number) => [mesh.normals[i * 3]!, mesh.normals[i * 3 + 1]!, mesh.normals[i * 3 + 2]!];
const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]!);
const dot = (a: number[], b: number[]) => a.reduce((n, v, i) => n + v * b[i]!, 0);
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const bounds = (mesh: MeshData) => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length / 3; i++)
    vertex(mesh, i).forEach((v, axis) => {
      min[axis] = Math.min(min[axis]!, v);
      max[axis] = Math.max(max[axis]!, v);
    });
  return { min, max };
};
/** Every triangle with area winds the way its vertex normals point. */
function expectOutward(mesh: MeshData): void {
  let checked = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
    const face = cross(sub(vertex(mesh, b), vertex(mesh, a)), sub(vertex(mesh, c), vertex(mesh, a)));
    if (Math.hypot(...face) < 1e-12) continue;
    const average = [0, 1, 2].map((k) => normalOf(mesh, a)[k]! + normalOf(mesh, b)[k]! + normalOf(mesh, c)[k]!);
    expect(dot(face, average)).toBeGreaterThan(0);
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
}
const expectUnitNormals = (mesh: MeshData) => {
  for (let i = 0; i < mesh.normals.length / 3; i++) expect(Math.hypot(...normalOf(mesh, i))).toBeCloseTo(1, 5);
};

type V = [number, number, number];
const NO_REPEAT = { count: 1, step: [0, 0, 0] as V };
/** The worked example in engine coordinates, with parts replaced. */
const blueprint = (over: Partial<Blueprint> = {}): Blueprint => {
  const result = blueprintFromDraft(BLUEPRINT_EXAMPLE_DRAFT, SIZE);
  expect(result.notes).toEqual([]);
  return blueprintSchema.parse({ ...result.blueprint!, ...over });
};
const box = (id: string, min: V, max: V, over: Partial<Blueprint['boxes'][number]> = {}): Blueprint['boxes'][number] => ({
  id,
  role: 'body',
  min,
  max,
  material: 'body',
  bevel: 0,
  mirror: 'none',
  repeat: NO_REPEAT,
  photo: false,
  ...over,
});
const leg = (id: string, from: V, to: V, over: Partial<Blueprint['cylinders'][number]> = {}): Blueprint['cylinders'][number] => ({
  id,
  role: 'leg',
  section: 'round',
  from,
  to,
  radiusFrom: 0.02,
  radiusTo: 0.02,
  material: 'handle',
  mirror: 'none',
  repeat: NO_REPEAT,
  ...over,
});
const bare = { fronts: [], cylinders: [], boxes: [] };

describe('OC-01 primitives', () => {
  it('a sharp box is 24 vertices and 12 outward triangles at the given corners', () => {
    const mesh = roundedBoxMesh([-0.3, 0.1, -0.2], [0.5, 0.9, 0.4]);
    expect(mesh.positions.length).toBe(24 * 3);
    expect(mesh.indices.length).toBe(36);
    expect(bounds(mesh).min).toEqual([expect.closeTo(-0.3, 6), expect.closeTo(0.1, 6), expect.closeTo(-0.2, 6)]);
    expect(bounds(mesh).max).toEqual([expect.closeTo(0.5, 6), expect.closeTo(0.9, 6), expect.closeTo(0.4, 6)]);
    expectUnitNormals(mesh);
    expectOutward(mesh);
  });

  it('a bevelled box keeps its extents, rounds its corners and matches the triangle estimate', () => {
    const min = [-0.4, 0, -0.3] as const;
    const max = [0.4, 0.2, 0.3] as const;
    for (const bevel of [0.005, 0.03, 0.06]) {
      const mesh = roundedBoxMesh(min, max, bevel);
      const extent = bounds(mesh);
      extent.min.forEach((v, i) => expect(v).toBeCloseTo(min[i]!, 6));
      extent.max.forEach((v, i) => expect(v).toBeCloseTo(max[i]!, 6));
      expect(mesh.indices.length / 3).toBe(boxTriangleCount([0.8, 0.2, 0.6], bevel));
      expectUnitNormals(mesh);
      expectOutward(mesh);
      // No vertex sits in the sharp corner any more.
      const reach = Math.max(...Array.from({ length: mesh.positions.length / 3 }, (_, i) => Math.hypot(...sub(vertex(mesh, i), [0, 0.1, 0]))));
      expect(reach).toBeLessThan(Math.hypot(0.4, 0.1, 0.3) - bevel * 0.2);
    }
  });

  it('a bevel larger than the box is clamped and never yields NaN', () => {
    const mesh = roundedBoxMesh([0, 0, 0], [0.1, 0.1, 0.4], 1);
    expect([...mesh.positions, ...mesh.normals].every(Number.isFinite)).toBe(true);
    expect(bounds(mesh).max).toEqual([expect.closeTo(0.1, 6), expect.closeTo(0.1, 6), expect.closeTo(0.4, 6)]);
    expectOutward(mesh);
    expect(roundedBoxMesh([0, 0, 0], [0, 1, 1]).indices.length).toBe(0);
  });

  it('a frustum winds outward on a slanted axis and leaves out a zero-radius cap', () => {
    const splayed = frustumMesh([0.3, 0.4, 0.2], [0.36, 0, 0.26], 0.025, 0.015);
    expect(splayed.indices.length / 3).toBe(frustumTriangleCount(0.025, 0.015, 20));
    expectUnitNormals(splayed);
    expectOutward(splayed);
    expect(bounds(splayed).min[1]).toBeCloseTo(0, 2);
    const cone = frustumMesh([0, 0, 0], [0, 0.2, 0], 0.05, 0, 12);
    expect(cone.indices.length / 3).toBe(frustumTriangleCount(0.05, 0, 12));
    expectOutward(cone);
    expect(frustumMesh([0, 0, 0], [0, 0, 0], 0.1, 0.1).indices.length).toBe(0);
  });

  it('a square bar has flat sides that face the axes when it stands upright, and tapers', () => {
    const bar = squareBarMesh([0.2, 0, 0.1], [0.2, 0.5, 0.1], 0.03, 0.02);
    expect(bar.indices.length / 3).toBe(squareBarTriangleCount(0.03, 0.02));
    expectUnitNormals(bar);
    expectOutward(bar);
    expect(bounds(bar).min).toEqual([expect.closeTo(0.17, 6), expect.closeTo(0, 6), expect.closeTo(0.07, 6)]);
    expect(bounds(bar).max).toEqual([expect.closeTo(0.23, 6), expect.closeTo(0.5, 6), expect.closeTo(0.13, 6)]);
    // Flat shading: every side normal is level apart from the taper, and lies along X or Z.
    for (let i = 0; i < 16; i++) {
      const n = normalOf(bar, i);
      expect(Math.min(Math.abs(n[0]!), Math.abs(n[2]!))).toBeCloseTo(0, 6);
      expect(Math.abs(n[1]!)).toBeLessThan(0.05);
    }
    expect(squareBarMesh([0, 0, 0], [0.3, 0, 0], 0.01, 0).indices.length / 3).toBe(squareBarTriangleCount(0.01, 0));
  });

  it('splits the flat front of a box from the rest', () => {
    const sharp = splitFrontFaces(roundedBoxMesh([-1, 0, -0.1], [1, 2, 0.1]));
    expect(sharp.front.indices.length / 3).toBe(2);
    expect(sharp.rest.indices.length / 3).toBe(10);
    for (let i = 0; i < sharp.front.positions.length / 3; i++) expect(vertex(sharp.front, i)[2]).toBeCloseTo(0.1, 6);
    const soft = roundedBoxMesh([-1, 0, -0.1], [1, 2, 0.1], 0.02);
    const parts = splitFrontFaces(soft);
    expect(parts.front.indices.length + parts.rest.indices.length).toBe(soft.indices.length);
    // The rounded rim stays out: the flat front is inset by the radius.
    expect(bounds(parts.front).min[0]).toBeCloseTo(-0.98, 5);
  });
});

describe('OC-01 expansion', () => {
  it('lays out a fronts grid with gaps and pairs door handles', () => {
    const lines = frontsGridLines(-0.75, 0.75, [1, 1, 1], 0.003);
    expect(lines).toHaveLength(3);
    expect(lines[0]![0]).toBeCloseTo(-0.75, 9);
    expect(lines[2]![1]).toBeCloseTo(0.75, 9);
    expect(lines[1]![0] - lines[0]![1]).toBeCloseTo(0.003, 9);
    expect(lines.reduce((n, [a, b]) => n + (b - a), 0)).toBeCloseTo(1.5 - 0.006, 9);
    expect([0, 1, 2, 3].map((c) => autoHandleSide('door', c, 4))).toEqual(['right', 'left', 'right', 'left']);
    expect([0, 1, 2].map((c) => autoHandleSide('door', c, 3))).toEqual(['right', 'left', 'left']);
    expect(autoHandleSide('door', 0, 1)).toBe('right');
    expect(autoHandleSide('drawer', 1, 3)).toBe('center');
  });

  it('expands the example into two boxes, three doors and three bar handles', () => {
    const instances = expandBlueprint(blueprint());
    const boxes = instances.filter((i) => i.kind === 'box');
    expect(boxes.map((b) => b.part)).toEqual(['plinth', 'body', 'doors.0.0', 'doors.1.0', 'doors.2.0']);
    expect(boxes.find((b) => b.part === 'doors.1.0')!.material).toBe('mirror');
    const handles = instances.filter((i) => i.role === 'handle');
    expect(handles).toHaveLength(9);
    expect(new Set(handles.map((h) => h.part))).toEqual(new Set(['doors.0.0.handle', 'doors.1.0.handle', 'doors.2.0.handle']));
  });

  it('mirrors and repeats, and does not duplicate a part that is its own mirror image', () => {
    const legs = expandBlueprint(blueprint({ ...bare, cylinders: [leg('leg', [0.6, 0, 0.2], [0.6, 0.15, 0.2], { mirror: 'xz', section: 'square' })] }));
    expect(legs.map((l) => (l.kind === 'frustum' ? [l.from[0], l.from[2], l.section] : []))).toEqual([
      [0.6, 0.2, 'square'],
      [-0.6, 0.2, 'square'],
      [0.6, -0.2, 'square'],
      [-0.6, -0.2, 'square'],
    ]);
    const slats = expandBlueprint(
      blueprint({ ...bare, boxes: [box('slat', [-0.5, 0.2, -0.01], [0.5, 0.25, 0.01], { mirror: 'x', repeat: { count: 3, step: [0, 0.1, 0] } })] }),
    );
    expect(slats).toHaveLength(3);
    expect(slats.map((s) => (s.kind === 'box' ? s.min[1] : 0))).toEqual([expect.closeTo(0.2, 9), expect.closeTo(0.3, 9), expect.closeTo(0.4, 9)]);
  });

  it('leaves an open cell without a front or a handle', () => {
    const draft = blueprint();
    draft.fronts[0]!.cells = [{ column: 0, row: 0, kind: 'open', material: null, handleSide: null }];
    const instances = expandBlueprint(draft);
    expect(instances.some((i) => i.part.startsWith('doors.0.0'))).toBe(false);
    expect(instances.filter((i) => i.role === 'door')).toHaveLength(2);
  });
});

describe('OC-01 buildBlueprint', () => {
  it('builds the example inside the declared box, deterministically and under budget', () => {
    const first = buildBlueprint(blueprint(), SIZE);
    const second = buildBlueprint(blueprint(), SIZE);
    expect(first.issues).toEqual([]);
    expect(first).toEqual(second);
    expect(first.groups.map((g) => [g.material, g.photo])).toEqual([['body', false], ['mirror', false], ['handle', false], ['plinth', false]]);
    expect(first.triangles).toBeLessThan(BLUEPRINT_LIMITS.triangles);
    expect(first.bounds.min).toEqual([expect.closeTo(-0.75, 6), expect.closeTo(0, 6), expect.closeTo(-0.3, 6)]);
    expect(first.bounds.max[0]).toBeCloseTo(0.75, 6);
    expect(first.bounds.max[1]).toBeCloseTo(2.1, 6);
    // Only the handles pass the front plane, by standoff plus bar radius.
    expect(first.bounds.max[2]).toBeCloseTo(0.3 + 0.03 + 0.005, 4);
    for (const group of first.groups) expectOutward(group.mesh);
  });

  it('puts photo fronts in their own group with UVs over the declared front, but never on a reflective material', () => {
    const draft = blueprint({ frontPhoto: { photo: 0, corners: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]] } });
    draft.fronts[0]!.photo = true;
    const build = buildBlueprint(draft, SIZE);
    const photo = build.groups.filter((g) => g.photo);
    expect(photo.map((g) => g.material)).toEqual(['body']);
    const uvs = [...photo[0]!.mesh.uvs];
    expect(Math.min(...uvs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...uvs)).toBeLessThanOrEqual(1);
    // The left door's lower-left corner: u = 0, v = 1 − 0.08 / 2.1.
    const corner = Array.from({ length: photo[0]!.mesh.positions.length / 3 }, (_, i) => i).find((i) => {
      const p = vertex(photo[0]!.mesh, i);
      return Math.abs(p[0]! + 0.75) < 1e-6 && Math.abs(p[1]! - 0.08) < 1e-6;
    })!;
    expect(photo[0]!.mesh.uvs[corner * 2]).toBeCloseTo(0, 6);
    expect(photo[0]!.mesh.uvs[corner * 2 + 1]).toBeCloseTo(1 - 0.08 / 2.1, 6);
    expect(build.issues).toEqual([{ code: 'PHOTO_ON_REFLECTIVE', part: 'doors.1.0', detail: expect.any(String) }]);
    // Without a front photo the same blueprint has no photo group at all.
    draft.frontPhoto = null;
    expect(buildBlueprint(draft, SIZE).groups.some((g) => g.photo)).toBe(false);
  });

  it('cuts parts back into the box, drops what lies outside and reports both', () => {
    const draft = blueprint({
      fronts: [],
      cylinders: [leg('leg', [0.75, 0, 0.3], [0.75, 0.08, 0.3], { material: 'nope' })],
      boxes: [box('body', [-0.9, 0.08, -0.3], [0.75, 2.4, 0.3]), box('ghost', [2, 0, 0], [3, 1, 0.2])],
    });
    const build = buildBlueprint(draft, SIZE);
    expect(build.issues.map((i) => [i.code, i.part])).toEqual([
      ['PART_CLAMPED', 'body'],
      ['PART_DROPPED', 'ghost'],
      ['UNKNOWN_MATERIAL', 'leg'],
      ['PART_CLAMPED', 'leg'],
    ]);
    expect(build.bounds.min[0]).toBeCloseTo(-0.75, 6);
    expect(build.bounds.max).toEqual([expect.closeTo(0.75, 6), expect.closeTo(2.1, 6), expect.closeTo(0.3, 6)]);
  });

  it('builds a part written twice only once, across parts and through a mirror', () => {
    const draft = blueprint({
      fronts: [],
      boxes: [box('top', [-0.75, 2.05, -0.3], [0.75, 2.1, 0.3]), box('top_again', [-0.75, 2.05, -0.3], [0.75, 2.1, 0.3])],
      // Both left legs are listed and mirrored as well: four legs, not six.
      cylinders: [
        leg('leg_front', [-0.7, 0, 0.25], [-0.7, 2.05, 0.25], { mirror: 'xz' }),
        leg('leg_back', [-0.7, 0, -0.25], [-0.7, 2.05, -0.25], { mirror: 'xz' }),
      ],
    });
    const build = buildBlueprint(draft, SIZE);
    expect(build.issues.map((i) => [i.code, i.part])).toEqual([
      ['DUPLICATE_PART', 'top_again'],
      ['DUPLICATE_PART', 'leg_back'],
    ]);
    expect(build.triangles).toBe(12 + 4 * frustumTriangleCount(0.02, 0.02, 20));
  });

  it('reports faces that would flicker, a model that floats and one that sits off centre', () => {
    const flicker = buildBlueprint(
      blueprint({ ...bare, boxes: [box('body', [-0.75, 0, -0.3], [0.75, 2.1, 0.3]), box('panel', [-0.5, 0.5, 0.1], [0.5, 1.5, 0.3], { material: 'plinth' })] }),
      SIZE,
    );
    expect(flicker.issues).toEqual([
      { code: 'COPLANAR_OVERLAP', part: 'panel', detail: 'its front face lies in the same plane as that of "body" and overlaps it' },
    ]);
    // Parts that only touch, or share a plane without overlapping, are fine: the worked example has many. So is one
    // material in one plane, which is how the panels of a carcass meet.
    expect(buildBlueprint(blueprint(), SIZE).issues).toEqual([]);
    const carcass = blueprint({ ...bare, boxes: [box('side', [-0.75, 0, -0.3], [-0.73, 2.1, 0.3]), box('back', [-0.75, 0, -0.3], [0.75, 2.1, -0.28])] });
    expect(buildBlueprint(carcass, SIZE).issues).toEqual([]);

    const floating = buildBlueprint(blueprint({ ...bare, boxes: [box('body', [-0.75, 0.1, -0.3], [0.75, 2.1, 0.3])] }), SIZE);
    expect(floating.issues).toEqual([{ code: 'NOT_ON_FLOOR', detail: 'the lowest part starts 100 mm above the floor' }]);

    const shifted = buildBlueprint(blueprint({ ...bare, boxes: [box('body', [-0.6, 0, -0.3], [0.75, 2.1, 0.3])] }), SIZE);
    expect(shifted.issues.map((i) => i.code)).toEqual(['OFF_CENTRE']);
    expect(shifted.issues[0]!.detail).toBe("the model's centre is 5% of the width to the right, 0% of the depth to the front of the box's centre");
  });

  it('reports a model that does not fill its declared box, and an empty one', () => {
    const small = blueprint({ ...bare, boxes: [box('cube', [-0.2, 0, -0.2], [0.2, 0.4, 0.2])] });
    expect(buildBlueprint(small, SIZE).issues).toEqual([
      { code: 'BOUNDS_UNDERFILLED', detail: 'the model fills width 27%, height 19%, depth 67% of the declared size' },
    ]);
    const empty = buildBlueprint(blueprint(bare), SIZE);
    expect(empty.groups).toEqual([]);
    expect(empty.issues.map((i) => i.code)).toEqual(['EMPTY']);
  });

  it('stays under the triangle budget by giving up bevels first, and caps the number of primitives', () => {
    // 20 rows of 14 rounded cubes: 280 × 588 triangles with bevels, 280 × 12 without.
    const cubes = blueprint({
      ...bare,
      boxes: Array.from({ length: 20 }, (_, i) =>
        box(`row${i}`, [-0.7, 0.1 * i, -0.05], [-0.6, 0.1 * i + 0.1, 0.05], { bevel: 0.045, repeat: { count: 14, step: [0.1, 0, 0] } }),
      ),
    });
    const build = buildBlueprint(cubes, SIZE);
    expect(build.issues.map((i) => i.code)).toContain('TRIANGLE_BUDGET');
    expect(build.triangles).toBe(280 * 12);
    const many = blueprint({
      ...bare,
      boxes: Array.from({ length: 101 }, (_, i) =>
        box(`slat${i}`, [-0.7, 0.02 * i, -0.05], [-0.69, 0.02 * i + 0.01, 0.05], { repeat: { count: 12, step: [0.1, 0, 0] } }),
      ),
    });
    const capped = buildBlueprint(many, SIZE);
    expect(capped.issues.map((i) => i.code)).toContain('INSTANCE_LIMIT');
    expect(capped.triangles).toBe(BLUEPRINT_LIMITS.instances * 12);
  });
});

describe('OC-01 blueprint draft', () => {
  it('the model-facing schema requires every property and uses only supported keywords', () => {
    const banned = ['minimum', 'maximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'pattern'];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      for (const key of banned) expect(schema, key).not.toHaveProperty(key);
      if (schema.type === 'object') {
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(Object.keys(schema.properties as object));
      }
      Object.values(schema).forEach(walk);
    };
    walk(BLUEPRINT_DRAFT_SCHEMA);
    expect(Object.keys(BLUEPRINT_DRAFT_SCHEMA.properties as object)).toEqual(Object.keys(BLUEPRINT_EXAMPLE_DRAFT));
  });

  it('reads millimetres from the left-bottom-back corner into metres about the floor centre', () => {
    const result = blueprintFromDraft(BLUEPRINT_EXAMPLE_DRAFT, SIZE);
    expect(result.notes).toEqual([]);
    const made = result.blueprint!;
    expect(made).toMatchObject({ schemaVersion: 1, shapeClass: 'case_goods' });
    expect(made.boxes[0]).toMatchObject({ id: 'plinth', min: [-0.75, 0, -0.3], max: [0.75, 0.08, expect.closeTo(0.26, 9)] });
    expect(made.fronts[0]).toMatchObject({ x: [-0.75, 0.75], y: [0.08, 2.1], zFront: 0.3, thickness: 0.018, gap: 0.003 });
    expect(made.fronts[0]!.handle.length).toBe(0.3);
    expect(made.fronts[0]!.cells).toEqual([{ column: 1, row: 0, kind: 'door', material: 'mirror', handleSide: null }]);
  });

  it('snaps what is a few millimetres off a face of the box, but leaves a leg where it was put', () => {
    const result = blueprintFromDraft(
      {
        ...BLUEPRINT_EXAMPLE_DRAFT,
        boxes: [{ ...BLUEPRINT_EXAMPLE_DRAFT.boxes[0], min: { x: 2, y: -1, z: 3 }, max: { x: 1498, y: 80, z: 597 } }],
        cylinders: [
          {
            id: 'leg',
            role: 'leg',
            section: 'square',
            from: { x: 2, y: 2, z: 598 },
            to: { x: 2, y: 80, z: 598 },
            radiusFrom: 20,
            radiusTo: 15,
            material: 'handle',
            mirror: 'xz',
            repeat: { count: 1, step: { x: 0, y: 0, z: 0 } },
          },
        ],
      },
      SIZE,
    );
    expect(result.blueprint!.boxes[0]).toMatchObject({ min: [-0.75, 0, -0.3], max: [0.75, 0.08, 0.3] });
    expect(result.blueprint!.cylinders[0]).toMatchObject({
      section: 'square',
      from: [expect.closeTo(-0.748, 9), 0, expect.closeTo(0.298, 9)],
      radiusFrom: 0.02,
      radiusTo: 0.015,
    });
  });

  it('clamps ranges, cleans ids and says what it changed', () => {
    const result = blueprintFromDraft(
      {
        ...BLUEPRINT_EXAMPLE_DRAFT,
        materials: [{ id: 'Body Panel!', preset: 'melamine', color: 'white', sample: { photo: 2.4, x: 1.7, y: -3 } }],
        boxes: [
          { id: '', role: 'body', min: { x: 0, y: 0 }, max: { x: 1000, y: 1000, z: 600 }, material: 'Body Panel!', bevel: 500, mirror: 'none', repeat: { count: 0 }, photo: 'yes' },
        ],
        fronts: [{ ...BLUEPRINT_EXAMPLE_DRAFT.fronts[0], columns: [1, -2, 0], rows: [], cells: [{ column: 7, row: 0, kind: 'open', material: null, handleSide: null }] }],
        frontPhoto: { photo: 0, topLeft: { x: 0.1, y: 0.1 }, topRight: { x: 1.4, y: 0.1 }, bottomRight: { x: 0.9, y: 0.9 }, bottomLeft: { x: 0.1, y: 0.9 } },
      },
      SIZE,
    );
    const made = result.blueprint!;
    expect(made.materials[0]).toEqual({ id: 'body_panel', preset: 'melamine', color: '#808080', sample: { photo: 2, x: 1, y: 0 }, swatch: null });
    expect(made.boxes[0]).toMatchObject({ id: 'box_0', min: [-0.75, 0, -0.3], material: 'body_panel', bevel: BLUEPRINT_LIMITS.maxBevel, repeat: { count: 1, step: [0, 0, 0] }, photo: false });
    expect(made.fronts[0]).toMatchObject({ columns: [1], rows: [1], cells: [] });
    expect(made.frontPhoto).toBeNull();
    expect(result.notes).toEqual([
      'material body_panel: colour "white" is not #rrggbb, grey is used',
      'frontPhoto: a corner lies outside the photo, the photo is not used',
    ]);
  });

  it('keeps a front photo whose corners are inside the picture', () => {
    const result = blueprintFromDraft(
      { ...BLUEPRINT_EXAMPLE_DRAFT, frontPhoto: { photo: 1, topLeft: { x: 0.2, y: -0.01 }, topRight: { x: 0.8, y: 0.1 }, bottomRight: { x: 0.8, y: 0.9 }, bottomLeft: { x: 0.2, y: 0.9 } } },
      SIZE,
    );
    expect(result.blueprint!.frontPhoto).toEqual({ photo: 1, corners: [[0.2, 0], [0.8, 0.1], [0.8, 0.9], [0.2, 0.9]] });
  });

  it('refuses what cannot be a blueprint', () => {
    expect(blueprintFromDraft('nope', SIZE)).toEqual({ blueprint: null, notes: ['the answer is not a JSON object'] });
    const bad = blueprintFromDraft({ ...BLUEPRINT_EXAMPLE_DRAFT, materials: [] }, SIZE);
    expect(bad.blueprint).toBeNull();
    expect(bad.notes[0]).toContain('materials');
    expect(blueprintFromDraft({ ...BLUEPRINT_EXAMPLE_DRAFT, shapeClass: 'spaceship' }, SIZE).blueprint).toBeNull();
  });
});

describe('OC-01 review fixes', () => {
  it('cuts a bar back to the box across its axis, and lets a tube lie on the floor', () => {
    const fat = buildBlueprint(blueprint({ ...bare, cylinders: [leg('column', [0, 0, 0], [0, 2.1, 0], { radiusFrom: 0.65, radiusTo: 2 })] }), SIZE);
    expect(fat.issues.map((i) => [i.code, i.part])).toEqual([['PART_CLAMPED', 'column'], ['BOUNDS_UNDERFILLED', undefined]]);
    // Half the depth is the most a bar can be across an upright axis in a 1.5 × 0.6 box.
    expect(fat.bounds.min).toEqual([expect.closeTo(-0.3, 5), expect.closeTo(0, 5), expect.closeTo(-0.3, 5)]);
    expect(fat.bounds.max).toEqual([expect.closeTo(0.3, 5), expect.closeTo(2.1, 5), expect.closeTo(0.3, 5)]);
    const rail = buildBlueprint(
      blueprint({ ...bare, boxes: [box('body', [-0.75, 0.03, -0.3], [0.75, 2.1, 0.3])], cylinders: [leg('rail', [-0.75, 0.015, 0], [0.75, 0.015, 0], { radiusFrom: 0.015, radiusTo: 0.015 })] }),
      SIZE,
    );
    expect(rail.issues).toEqual([]);
    expect(rail.bounds.min[1]).toBeCloseTo(0, 5);
  });

  it('keeps a sleeve around a bar: the same axis with another radius is another part', () => {
    const build = buildBlueprint(
      blueprint({
        ...bare,
        boxes: [box('top', [-0.75, 2.05, -0.3], [0.75, 2.1, 0.3])],
        cylinders: [leg('post', [0, 0, 0], [0, 2.05, 0], { radiusFrom: 0.3, radiusTo: 0.3 }), leg('foot', [0, 0, 0], [0, 2.05, 0], { radiusFrom: 0.02, radiusTo: 0.02, section: 'square' })],
      }),
      SIZE,
    );
    expect(build.issues.map((i) => i.code)).not.toContain('DUPLICATE_PART');
  });

  it('keeps a drawer bar on its own front whichever edge it is asked for', () => {
    const drawers = blueprint();
    drawers.fronts[0] = { ...drawers.fronts[0]!, kind: 'drawer', cells: [], handle: { kind: 'bar', side: 'left', length: 0.3, material: 'handle' } };
    const build = buildBlueprint(drawers, SIZE);
    expect(build.issues).toEqual([]);
    const bars = expandBlueprint(drawers).filter((i) => i.kind === 'frustum' && i.radiusFrom === 0.005);
    // Three fronts of 498 mm: each bar starts 40 mm in from its own left edge.
    expect(bars.map((b) => (b.kind === 'frustum' ? [b.from[0], b.to[0]] : []))).toEqual([
      [expect.closeTo(-0.71, 6), expect.closeTo(-0.41, 6)],
      [expect.closeTo(-0.209, 6), expect.closeTo(0.091, 6)],
      [expect.closeTo(0.292, 6), expect.closeTo(0.592, 6)],
    ]);
  });

  it('keeps the flats of a square leg towards the sides however the leg is splayed', () => {
    const splayed = squareBarMesh([0.5, 0.4, 0.2], [0.6, 0, 0.3], 0.02, 0.012);
    expectOutward(splayed);
    for (let i = 0; i < 16; i++) {
      const n = normalOf(splayed, i);
      // Each side looks mostly along X or mostly along Z, not along a diagonal.
      expect(Math.max(Math.abs(n[0]!), Math.abs(n[2]!))).toBeGreaterThan(0.9);
    }
  });

  it('reads a thin part at a face, an empty material and a repeated id without losing the blueprint', () => {
    const result = blueprintFromDraft(
      {
        ...BLUEPRINT_EXAMPLE_DRAFT,
        boxes: [
          { ...BLUEPRINT_EXAMPLE_DRAFT.boxes[1], id: 'panel', min: { x: 0, y: 0, z: 0 }, max: { x: 1500, y: 2100, z: 3 }, material: '' },
          { ...BLUEPRINT_EXAMPLE_DRAFT.boxes[1], id: 'panel' },
        ],
        fronts: [{ ...BLUEPRINT_EXAMPLE_DRAFT.fronts[0], handle: { kind: 'none', side: 'auto', length: 0, material: '' } }],
      },
      SIZE,
    );
    expect(result.notes).toEqual([]);
    const made = result.blueprint!;
    expect(made.boxes.map((b) => b.id)).toEqual(['panel', 'panel_2']);
    // 3 mm from the back face stays 3 mm: only the low corner snaps onto the face at zero.
    expect(made.boxes[0]).toMatchObject({ min: [-0.75, 0, -0.3], max: [0.75, 2.1, expect.closeTo(-0.297, 9)], material: 'unknown' });
    const build = buildBlueprint(made, SIZE);
    expect(build.issues.map((i) => [i.code, i.part])).toEqual([['UNKNOWN_MATERIAL', 'panel']]);
  });
});

describe('OC-01 surface', () => {
  const withSwatch = (swatch: unknown, preset = 'wood_matte') => ({
    ...BLUEPRINT_EXAMPLE_DRAFT,
    materials: [{ id: 'body', preset, color: '#8a6a4a', sample: null, swatch }, ...BLUEPRINT_EXAMPLE_DRAFT.materials.slice(1)],
  });

  it('reads a swatch region and its real width, and drops one that is empty', () => {
    const good = blueprintFromDraft(withSwatch({ photo: 3, left: 0.2, top: 0.1, right: 0.7, bottom: 1.4, widthMm: 350, quarterTurn: true }), SIZE);
    expect(good.notes).toEqual([]);
    expect(good.blueprint!.materials[0]!.swatch).toEqual({ photo: 3, rect: [0.2, 0.1, 0.7, 1], width: 0.35, quarterTurn: true });
    const empty = blueprintFromDraft(withSwatch({ photo: 0, left: 0.5, top: 0.1, right: 0.5, bottom: 0.9, widthMm: 300, quarterTurn: false }), SIZE);
    expect(empty.blueprint!.materials[0]!.swatch).toBeNull();
    expect(empty.notes).toEqual(['material body: the swatch region is empty or has no width, it is not used']);
    // A draft written before swatches existed has no such key: it reads as no swatch.
    const old = { ...BLUEPRINT_EXAMPLE_DRAFT, materials: BLUEPRINT_EXAMPLE_DRAFT.materials.map(({ swatch: _unused, ...rest }) => rest) };
    expect(blueprintFromDraft(old, SIZE).blueprint!.materials.every((m) => m.swatch === null)).toBe(true);
  });

  it('keeps the blueprint when a photo index is absurd', () => {
    const swatch = { photo: 1e20, left: 0.2, top: 0.2, right: 0.6, bottom: 0.6, widthMm: 300, quarterTurn: false };
    const draft = { ...withSwatch(swatch), frontPhoto: { photo: 2 ** 60, topLeft: { x: 0.2, y: 0.1 }, topRight: { x: 0.8, y: 0.1 }, bottomRight: { x: 0.8, y: 0.9 }, bottomLeft: { x: 0.2, y: 0.9 } } };
    const made = blueprintFromDraft({ ...draft, materials: draft.materials.map((m, i) => (i === 1 ? { ...m, sample: { photo: 1e300, x: 0.5, y: 0.5 } } : m)) }, SIZE);
    expect(made.blueprint).not.toBeNull();
    expect(made.blueprint!.materials[0]!.swatch!.photo).toBe(255);
    expect(made.blueprint!.materials[1]!.sample!.photo).toBe(255);
    expect(made.blueprint!.frontPhoto!.photo).toBe(255);
  });

  it('reports a swatch on a reflective material', () => {
    const glossy = blueprintFromDraft(withSwatch({ photo: 0, left: 0.2, top: 0.2, right: 0.6, bottom: 0.6, widthMm: 300, quarterTurn: false }, 'lacquer_gloss'), SIZE);
    expect(buildBlueprint(glossy.blueprint!, SIZE).issues).toEqual([
      { code: 'SWATCH_ON_REFLECTIVE', detail: 'material "body" is reflective and never takes a pattern from a photo' },
    ]);
  });

  it('gives every upright face of a box the height as V, in metres, so a pattern stands the same way all round', () => {
    for (const bevel of [0, 0.02]) {
      const mesh = roundedBoxMesh([-0.4, 0.1, -0.3], [0.4, 1.9, 0.3], bevel);
      for (let i = 0; i < mesh.positions.length / 3; i++) {
        const n = normalOf(mesh, i);
        if (Math.abs(n[1]!) > 0.5) continue;
        // Flat upright faces: V is the height above the box's bottom.
        if (Math.max(Math.abs(n[0]!), Math.abs(n[2]!)) > 0.999) expect(mesh.uvs[i * 2 + 1]).toBeCloseTo(vertex(mesh, i)[1]! - 0.1, 5);
      }
    }
    const top = splitFrontFaces(roundedBoxMesh([0, 0, 0], [2, 1, 0.5]));
    // The front face of a 2 m wide box spans 2 m in U.
    expect(Math.max(...Array.from({ length: top.front.uvs.length / 2 }, (_, i) => top.front.uvs[i * 2]!))).toBeCloseTo(2, 6);
  });
});

describe('OC-01b front detail', () => {
  const CELL = { x: [0, 0.4] as [number, number], y: [0, 2] as [number, number] };
  const area = (pieces: { x: [number, number]; y: [number, number] }[]) => pieces.reduce((n, p) => n + (p.x[1] - p.x[0]) * (p.y[1] - p.y[0]), 0);

  it('a plain front stays one slab', () => {
    expect(frontPieces(CELL, 'door', 0.018, null, [])).toEqual([{ x: [0, 0.4], y: [0, 2], setback: 0, material: 'door' }]);
  });

  it('a framed front is four frame bars around a panel of its own material, set back', () => {
    const pieces = frontPieces(CELL, 'glass', 0.018, { width: 0.02, material: 'alu' }, []);
    expect(pieces).toHaveLength(5);
    const panel = pieces.filter((p) => p.material === 'glass');
    expect(panel).toEqual([{ x: [expect.closeTo(0.02, 9), expect.closeTo(0.38, 9)], y: [expect.closeTo(0.02, 9), expect.closeTo(1.98, 9)], setback: FRAME_RECESS, material: 'glass' }]);
    expect(pieces.filter((p) => p.material === 'alu').every((p) => p.setback === 0)).toBe(true);
    // The pieces tile the front: nothing missing, nothing twice.
    expect(area(pieces)).toBeCloseTo(0.8, 9);
  });

  it('a frame too wide for the front is left out', () => {
    expect(frontPieces(CELL, 'glass', 0.018, { width: 0.2, material: 'alu' }, [])).toEqual([{ x: [0, 0.4], y: [0, 2], setback: 0, material: 'glass' }]);
  });

  it('cuts a band across a door and a deeper grip inside it, and keeps the material unless one is named', () => {
    const pieces = frontPieces(CELL, 'door', 0.018, null, [
      { x: [-1, 1], y: [0.85, 0.93], depth: 0.003, material: null },
      { x: [0.3, 0.36], y: [0.86, 0.92], depth: 0.01, material: 'metal' },
    ]);
    expect(area(pieces)).toBeCloseTo(0.8, 9);
    const grip = pieces.filter((p) => p.material === 'metal');
    expect(grip).toEqual([{ x: [expect.closeTo(0.3, 9), expect.closeTo(0.36, 9)], y: [expect.closeTo(0.86, 9), expect.closeTo(0.92, 9)], setback: 0.01, material: 'metal' }]);
    const band = pieces.filter((p) => p.setback === 0.003);
    expect(band.length).toBeGreaterThan(0);
    expect(band.every((p) => p.material === 'door' && p.y[0] >= 0.85 - 1e-9 && p.y[1] <= 0.93 + 1e-9)).toBe(true);
    // The band reaches both edges of the door, clipped to it.
    expect(Math.min(...band.map((p) => p.x[0]))).toBeCloseTo(0, 9);
    expect(Math.max(...band.map((p) => p.x[1]))).toBeCloseTo(0.4, 9);
    // Above and below the band the door is whole again.
    expect(pieces.filter((p) => p.setback === 0)).toHaveLength(2);
  });

  it('never sinks a recess through the front, and ignores one that misses it', () => {
    const through = frontPieces(CELL, 'door', 0.018, null, [{ x: [0.1, 0.2], y: [1, 1.1], depth: 0.05, material: null }]);
    expect(Math.max(...through.map((p) => p.setback))).toBeCloseTo(0.018 - BLUEPRINT_LIMITS.minFrontThickness, 9);
    expect(frontPieces(CELL, 'door', 0.018, null, [{ x: [0.5, 0.9], y: [1, 1.1], depth: 0.003, material: null }])).toHaveLength(1);
  });

  it('builds framed doors with a routed band as pieces of their own part, inside the box and without issues', () => {
    const draft = blueprint();
    const fronts = draft.fronts[0]!;
    fronts.frame = { width: 0.02, material: 'handle' };
    fronts.recesses = [{ x: [-0.75, -0.25], y: [0.85, 0.93], depth: 0.003, material: null }];
    const instances = expandBlueprint(draft);
    const doors = instances.filter((i) => i.kind === 'box' && i.role === 'door');
    expect(new Set(doors.map((d) => d.part))).toEqual(new Set(['doors.0.0', 'doors.1.0', 'doors.2.0']));
    // Only the left door carries the band; the others are a frame and a panel.
    expect(doors.filter((d) => d.part === 'doors.1.0')).toHaveLength(5);
    expect(doors.filter((d) => d.part === 'doors.0.0').length).toBeGreaterThan(5);
    for (const door of doors) if (door.kind === 'box') expect(door.max[2]).toBeLessThanOrEqual(fronts.zFront + 1e-9);
    const built = buildBlueprint(draft, SIZE);
    expect(built.issues).toEqual([]);
    expect(built.bounds.max[0]).toBeCloseTo(0.75, 6);
    for (const group of built.groups) expectOutward(group.mesh);
  });

  it('puts an edge profile on the opening edge of a door at the asked height and length', () => {
    const draft = blueprint();
    const fronts = draft.fronts[0]!;
    fronts.handle = { ...fronts.handle, kind: 'edge', length: 0.3, height: 1.0 };
    const instances = expandBlueprint(draft);
    const handles = instances.filter((i) => i.role === 'handle');
    expect(handles).toHaveLength(3);
    const first = handles[0]!;
    if (first.kind !== 'box') throw new Error('an edge handle is a box');
    expect(first.max[1] - first.min[1]).toBeCloseTo(0.3, 9);
    expect((first.max[1] + first.min[1]) / 2).toBeCloseTo(1.0, 9);
    expect(first.max[0] - first.min[0]).toBeCloseTo(HANDLE.profileWidth, 9);
    expect(first.max[2] - fronts.zFront).toBeCloseTo(HANDLE.profileDepth, 9);
    // The first door of three opens at its right edge: the profile sits just inside that edge.
    const door = instances.find((i) => i.part === 'doors.0.0')!;
    if (door.kind !== 'box') throw new Error('a door is a box');
    expect(door.max[0] - first.max[0]).toBeCloseTo(HANDLE.profileInset, 9);
    expect(buildBlueprint(draft, SIZE).issues).toEqual([]);
  });

  it('a bar handle follows the asked height too, and a height outside the door falls back to the default', () => {
    const at = (height: number) => {
      const draft = blueprint();
      draft.fronts[0]!.handle = { ...draft.fronts[0]!.handle, height };
      const bar = expandBlueprint(draft).find((i) => i.role === 'handle')!;
      if (bar.kind !== 'frustum') throw new Error('a bar is a frustum');
      return (bar.from[1] + bar.to[1]) / 2;
    };
    expect(at(0.9)).toBeCloseTo(0.9, 9);
    expect(at(5)).toBeCloseTo(at(0), 9);
  });

  it('reads frame, recesses and handle height from a draft in millimetres, and drops what is empty', () => {
    const draft = structuredClone(BLUEPRINT_EXAMPLE_DRAFT) as unknown as { fronts: Record<string, unknown>[] };
    draft.fronts[0]!.frame = { width: 20, material: 'handle' };
    draft.fronts[0]!.recesses = [
      { x: { min: 0, max: 500 }, y: { min: 850, max: 930 }, depth: 3, material: null },
      { x: { min: 0, max: 500 }, y: { min: 850, max: 850 }, depth: 3, material: null },
      { x: { min: 0, max: 500 }, y: { min: 100, max: 200 }, depth: 0, material: null },
    ];
    draft.fronts[0]!.handle = { kind: 'edge', side: 'auto', length: 300, height: 1000, material: 'handle' };
    const result = blueprintFromDraft(draft, SIZE);
    const fronts = result.blueprint!.fronts[0]!;
    expect(fronts.frame).toEqual({ width: 0.02, material: 'handle' });
    expect(fronts.recesses).toEqual([{ x: [expect.closeTo(-0.75, 9), expect.closeTo(-0.25, 9)], y: [expect.closeTo(0.85, 9), expect.closeTo(0.93, 9)], depth: 0.003, material: null }]);
    expect(fronts.handle).toMatchObject({ kind: 'edge', length: 0.3, height: 1 });
    expect(result.notes).toHaveLength(2);
  });

  /** No two pieces share area, and together they cover the front. */
  const expectTiling = (pieces: { x: [number, number]; y: [number, number] }[], cell: { x: [number, number]; y: [number, number] }) => {
    expect(area(pieces)).toBeCloseTo((cell.x[1] - cell.x[0]) * (cell.y[1] - cell.y[0]), 9);
    pieces.forEach((a, i) =>
      pieces.slice(i + 1).forEach((b) => {
        const overlap = Math.min(a.x[1], b.x[1]) - Math.max(a.x[0], b.x[0]) > 1e-9 && Math.min(a.y[1], b.y[1]) - Math.max(a.y[0], b.y[0]) > 1e-9;
        expect(overlap).toBe(false);
      }),
    );
    for (const piece of pieces) {
      expect(piece.x[1] - piece.x[0]).toBeGreaterThanOrEqual(BLUEPRINT_LIMITS.minSize - 1e-9);
      expect(piece.y[1] - piece.y[0]).toBeGreaterThanOrEqual(BLUEPRINT_LIMITS.minSize - 1e-9);
    }
  };

  it('where recesses overlap the deepest wins whatever the order, and the last material named is the one seen', () => {
    const deepFirst = frontPieces(CELL, 'door', 0.018, null, [
      { x: [0.1, 0.3], y: [1, 1.2], depth: 0.01, material: 'a' },
      { x: [0.1, 0.3], y: [1, 1.2], depth: 0.003, material: 'b' },
    ]);
    const sunk = deepFirst.find((p) => p.setback > 0)!;
    expect(sunk.setback).toBe(0.01);
    expect(sunk.material).toBe('b');
    expectTiling(deepFirst, CELL);
  });

  it('reads a recess whose corners are written in either order, and clips it to the front in both directions', () => {
    const forward = frontPieces(CELL, 'door', 0.018, null, [{ x: [0.1, 0.3], y: [1, 1.2], depth: 0.003, material: null }]);
    const backward = frontPieces(CELL, 'door', 0.018, null, [{ x: [0.3, 0.1], y: [1.2, 1], depth: 0.003, material: null }]);
    expect(backward).toEqual(forward);
    expect(forward.filter((p) => p.setback > 0)).toHaveLength(1);
    const beyond = frontPieces(CELL, 'door', 0.018, null, [{ x: [0.1, 0.3], y: [1.5, 9], depth: 0.003, material: null }]);
    expect(Math.max(...beyond.map((p) => p.y[1]))).toBeCloseTo(2, 9);
    expectTiling(beyond, CELL);
  });

  it('keeps pieces of different materials apart even when they stand equally far back', () => {
    const pieces = frontPieces(CELL, 'door', 0.018, null, [
      { x: [0.1, 0.2], y: [1, 1.2], depth: 0.003, material: 'a' },
      { x: [0.2, 0.3], y: [1, 1.2], depth: 0.003, material: 'b' },
    ]);
    expect(pieces.filter((p) => p.setback > 0).map((p) => p.material).sort()).toEqual(['a', 'b']);
    expectTiling(pieces, CELL);
  });

  it('cuts no sliver: an edge next to the front edge or to another cut line lies on it', () => {
    // The front is sized by the grid, the band was written on whole millimetres beside it.
    const cell = { x: [0.3445, 0.686] as [number, number], y: [0, 2] as [number, number] };
    const band = frontPieces(cell, 'door', 0.018, null, [{ x: [0.345, 0.686], y: [0.85, 0.93], depth: 0.003, material: null }]);
    expectTiling(band, cell);
    expect(band).toHaveLength(3);
    // Two millimetres short of the edge is meant to reach it: no lip is left standing.
    const lip = frontPieces(cell, 'door', 0.018, null, [{ x: [0.3465, 0.684], y: [0.85, 0.93], depth: 0.003, material: null }]);
    expectTiling(lip, cell);
    expect(lip).toHaveLength(3);
    // A frame that would leave a panel thinner than a millimetre is left out.
    expect(frontPieces({ x: [0, 0.498], y: [0, 2] }, 'glass', 0.018, { width: 0.2488, material: 'alu' }, [])).toHaveLength(1);
    // Two lines half a millimetre apart are one line.
    const close = frontPieces(CELL, 'door', 0.018, null, [
      { x: [0.1, 0.2], y: [1, 1.1], depth: 0.003, material: null },
      { x: [0.2005, 0.3], y: [1, 1.1], depth: 0.005, material: null },
    ]);
    expectTiling(close, CELL);
    const draft = blueprint();
    draft.fronts[0]!.recesses = [{ x: [-0.7495, 0.75], y: [0.85, 0.93], depth: 0.003, material: null }];
    expect(buildBlueprint(draft, SIZE).issues).toEqual([]);
  });

  it('measures a recess on the panel of a framed front from the panel, and never sinks the panel through the front', () => {
    const pieces = frontPieces(CELL, 'glass', 0.018, { width: 0.05, material: 'alu' }, [{ x: [0, 0.4], y: [1, 1.1], depth: 0.003, material: null }]);
    expectTiling(pieces, CELL);
    const onPanel = pieces.find((p) => p.material === 'glass' && p.y[0] >= 1 - 1e-9 && p.y[1] <= 1.1 + 1e-9)!;
    expect(onPanel.setback).toBeCloseTo(FRAME_RECESS + 0.003, 9);
    const onFrame = pieces.find((p) => p.material === 'alu' && p.y[0] >= 1 - 1e-9 && p.y[1] <= 1.1 + 1e-9)!;
    expect(onFrame.setback).toBeCloseTo(0.003, 9);
    const thin = frontPieces(CELL, 'glass', 0.004, { width: 0.05, material: 'alu' }, []);
    expect(Math.max(...thin.map((p) => p.setback))).toBeCloseTo(0.004 - BLUEPRINT_LIMITS.minFrontThickness, 9);
  });

  it('runs one band across several fronts and their gaps', () => {
    const draft = blueprint();
    draft.fronts[0]!.recesses = [{ x: [-0.75, 0.75], y: [0.85, 0.93], depth: 0.003, material: null }];
    const doors = expandBlueprint(draft).filter((i) => i.kind === 'box' && i.role === 'door');
    for (const part of ['doors.0.0', 'doors.1.0', 'doors.2.0']) {
      const pieces = doors.filter((d) => d.part === part);
      expect(pieces).toHaveLength(3);
      expect(pieces.every((p) => p.kind === 'box' && p.cut === true)).toBe(true);
    }
    expect(buildBlueprint(draft, SIZE).issues).toEqual([]);
  });

  it('keeps every piece of a front when two narrow grooves lie close together', () => {
    const draft = blueprint();
    draft.fronts[0]!.recesses = [
      { x: [-0.6, -0.5985], y: [0.2, 1.8], depth: 0.001, material: null },
      { x: [-0.597, -0.5955], y: [0.2, 1.8], depth: 0.001, material: null },
    ];
    const built = buildBlueprint(draft, SIZE);
    expect(built.issues.map((i) => i.code)).not.toContain('DUPLICATE_PART');
    expect(built.issues).toEqual([]);
  });

  it('holds many framed and grooved fronts without reaching the instance limit', () => {
    const draft = blueprint();
    const fronts = draft.fronts[0]!;
    fronts.columns = Array.from({ length: 12 }, () => 1);
    fronts.rows = [1, 1, 1];
    fronts.cells = [];
    fronts.frame = { width: 0.02, material: 'handle' };
    fronts.recesses = [0.3, 1.0, 1.7].map((y) => ({ x: [-0.75, 0.75] as [number, number], y: [y, y + 0.004] as [number, number], depth: 0.002, material: null }));
    const built = buildBlueprint(draft, SIZE);
    expect(built.issues.map((i) => i.code)).not.toContain('INSTANCE_LIMIT');
    expect(expandBlueprint(draft).filter((i) => i.role === 'handle')).toHaveLength(36 * 3);
  });

  it('shows the front photo on the panel of a framed front only', () => {
    const draft = blueprint({ frontPhoto: { photo: 0, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] } });
    const fronts = draft.fronts[0]!;
    fronts.photo = true;
    fronts.cells = [];
    fronts.frame = { width: 0.02, material: 'handle' };
    const doors = expandBlueprint(draft).filter((i) => i.kind === 'box' && i.role === 'door');
    expect(doors.filter((d) => d.kind === 'box' && d.photo).map((d) => d.material)).toEqual(['body', 'body', 'body']);
    const built = buildBlueprint(draft, SIZE);
    expect(built.issues.map((i) => i.code)).not.toContain('PHOTO_ON_REFLECTIVE');
    expect(built.groups.filter((g) => g.photo).map((g) => g.material)).toEqual(['body']);
  });

  it('roots an edge handle inside the front, on the side it is asked for, with the asked length', () => {
    const draft = blueprint();
    const fronts = draft.fronts[0]!;
    fronts.frame = { width: 0.01, material: 'handle' };
    fronts.handle = { ...fronts.handle, kind: 'edge', length: 0.22, height: 0 };
    fronts.cells = [{ column: 0, row: 0, kind: 'door', material: null, handleSide: 'left' }];
    const instances = expandBlueprint(draft);
    const handle = instances.find((i) => i.part === 'doors.0.0.handle')!;
    const door = instances.find((i) => i.part === 'doors.0.0')!;
    if (handle.kind !== 'box' || door.kind !== 'box') throw new Error('boxes');
    expect(handle.max[1] - handle.min[1]).toBeCloseTo(0.22, 9);
    expect(handle.min[2]).toBeLessThan(fronts.zFront - 0.003);
    expect(handle.min[2]).toBeGreaterThan(fronts.zFront - fronts.thickness);
    const leftEdge = Math.min(...instances.filter((i) => i.part === 'doors.0.0' && i.kind === 'box').map((i) => (i.kind === 'box' ? i.min[0] : 0)));
    expect(handle.min[0] - leftEdge).toBeCloseTo(HANDLE.profileInset, 9);
    expect(buildBlueprint(draft, SIZE).issues).toEqual([]);
  });

  it('lays an edge handle along the top edge of a drawer front and leaves its height alone', () => {
    const draft = blueprint();
    const fronts = draft.fronts[0]!;
    fronts.kind = 'drawer';
    fronts.cells = [];
    fronts.handle = { ...fronts.handle, kind: 'edge', length: 0.2, height: 0.5 };
    const instances = expandBlueprint(draft);
    const handle = instances.find((i) => i.part === 'doors.0.0.handle')!;
    const drawer = instances.find((i) => i.part === 'doors.0.0')!;
    if (handle.kind !== 'box' || drawer.kind !== 'box') throw new Error('boxes');
    expect(handle.max[0] - handle.min[0]).toBeCloseTo(0.2, 9);
    expect(drawer.max[1] - handle.max[1]).toBeCloseTo(HANDLE.profileInset, 9);
    // A drawer's bar stays at mid-height whatever height is asked.
    fronts.handle = { ...fronts.handle, kind: 'bar' };
    const bar = expandBlueprint(draft).find((i) => i.part === 'doors.0.0.handle')!;
    if (bar.kind !== 'frustum') throw new Error('a bar');
    expect(bar.from[1]).toBeCloseTo((drawer.min[1] + drawer.max[1]) / 2, 9);
  });

  it('treats a handle height of zero as no height, also when the fronts start below the floor', () => {
    const draft = blueprint();
    draft.fronts[0]!.y = [-0.01, 2.1];
    const bar = expandBlueprint(draft).find((i) => i.role === 'handle')!;
    if (bar.kind !== 'frustum') throw new Error('a bar');
    expect((bar.from[1] + bar.to[1]) / 2).toBeCloseTo(HANDLE.tallDoorHeight, 9);
  });

  it('keeps the first eight usable recesses of a draft and survives junk in their place', () => {
    const draft = structuredClone(BLUEPRINT_EXAMPLE_DRAFT) as unknown as { fronts: Record<string, unknown>[] };
    const good = (i: number) => ({ x: { min: 100, max: 400 }, y: { min: 100 + i * 100, max: 150 + i * 100 }, depth: 3, material: null });
    draft.fronts[0]!.recesses = [{ x: { min: 0, max: 0 }, y: { min: 0, max: 0 }, depth: 3, material: null }, ...Array.from({ length: 9 }, (_, i) => good(i))];
    expect(blueprintFromDraft(draft, SIZE).blueprint!.fronts[0]!.recesses).toHaveLength(BLUEPRINT_LIMITS.recesses);
    draft.fronts[0]!.recesses = [null, 'x', 7, { x: 'no', y: [], depth: 'deep', material: 3 }, { x: { min: NaN, max: 1e308 }, y: { min: -1e308, max: 5 }, depth: 1e308, material: null }];
    draft.fronts[0]!.frame = { width: 'wide', material: null };
    const junk = blueprintFromDraft(draft, SIZE);
    expect(junk.blueprint).not.toBeNull();
    expect(junk.blueprint!.fronts[0]!.frame).toBeNull();
  });

  it('expands a blueprint without the new fields exactly as before they existed', () => {
    // The boxes and handle primitives of the worked example as the code before front detail produced them.
    const instances = expandBlueprint(blueprint());
    expect(instances).toHaveLength(14);
    expect(instances.every((i) => i.kind !== 'box' || i.cut === undefined)).toBe(true);
    const door = instances.find((i) => i.part === 'doors.0.0')!;
    expect(door).toEqual({ kind: 'box', part: 'doors.0.0', role: 'door', min: [-0.75, 0.08, expect.closeTo(0.282, 9)], max: [expect.closeTo(-0.252, 9), 2.1, 0.3], bevel: 0, material: 'body', photo: false });
    const bar = instances.find((i) => i.part === 'doors.0.0.handle')!;
    expect(bar).toMatchObject({ kind: 'frustum', from: [expect.closeTo(-0.292, 9), expect.closeTo(0.9, 9), expect.closeTo(0.33, 9)], to: [expect.closeTo(-0.292, 9), expect.closeTo(1.2, 9), expect.closeTo(0.33, 9)] });
  });

  it('still reads a blueprint and a draft written before these fields existed', () => {
    const old = structuredClone(BLUEPRINT_EXAMPLE_DRAFT) as unknown as { fronts: Record<string, unknown>[] };
    delete old.fronts[0]!.frame;
    delete old.fronts[0]!.recesses;
    delete (old.fronts[0]!.handle as Record<string, unknown>).height;
    const result = blueprintFromDraft(old, SIZE);
    expect(result.notes).toEqual([]);
    expect(result.blueprint!.fronts[0]).toMatchObject({ frame: null, recesses: [] });
    const stored = JSON.parse(JSON.stringify(blueprint())) as { fronts: Record<string, unknown>[] };
    delete stored.fronts[0]!.frame;
    delete stored.fronts[0]!.recesses;
    delete (stored.fronts[0]!.handle as Record<string, unknown>).height;
    const parsed = blueprintSchema.parse(stored);
    expect(parsed.fronts[0]!.handle.height).toBe(0);
    expect(buildBlueprint(parsed, SIZE)).toEqual(buildBlueprint(blueprint(), SIZE));
  });
});
