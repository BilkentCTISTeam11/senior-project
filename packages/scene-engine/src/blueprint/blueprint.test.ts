import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import { buildBlueprint } from './build';
import { BLUEPRINT_LIMITS, blueprintSchema, type Blueprint } from './contracts';
import { BLUEPRINT_DRAFT_SCHEMA, blueprintFromDraft } from './draft';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from './example';
import { autoHandleSide, expandBlueprint, frontsGridLines } from './expand';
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
        box(`slat${i}`, [-0.7, 0.02 * i, -0.05], [-0.69, 0.02 * i + 0.01, 0.05], { repeat: { count: 4, step: [0.3, 0, 0] } }),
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
