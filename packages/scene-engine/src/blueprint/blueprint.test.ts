import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import { buildBlueprint } from './build';
import { BLUEPRINT_LIMITS, blueprintSchema, type Blueprint, type BlueprintIssue } from './contracts';
import { BLUEPRINT_DRAFT_SCHEMA, blueprintFromDraft } from './draft';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from './example';
import { CORD_SIDES, FRAME_RECESS, HANDLE, HUB_TUBE, autoHandleSide, expandBlueprint, frontPieces, frontsGridLines, ringArc, type Instance } from './expand';
import {
  boxTriangleCount,
  discMesh,
  discTriangleCount,
  DOME_RINGS,
  planeAxes,
  ringMesh,
  ringSegments,
  ringTriangleCount,
  roundExtent,
  type PlaneFrame,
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

describe('OC-11 rings and panels', () => {
  /** Every edge of a closed surface is shared by exactly two triangles (vertices are matched by position). */
  const expectClosed = (mesh: MeshData) => {
    // A coordinate a hair below zero is zero: "-0.000000" is the same place as "0.000000".
    const key = (i: number) => vertex(mesh, i).map((v) => (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6)).join(',');
    const edges = new Map<string, number>();
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const tri = [0, 1, 2].map((k) => key(mesh.indices[t + k]!));
      for (let k = 0; k < 3; k++) {
        const [a, b] = [tri[k]!, tri[(k + 1) % 3]!];
        if (a === b) continue;
        const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    expect([...edges.values()].every((n) => n === 2)).toBe(true);
  };
  const frameOf = (centre: V, normal: V): PlaneFrame => {
    const axes = planeAxes(normal)!;
    return { centre, u: axes.u, v: axes.v };
  };
  const RING_SIZE = { width: 0.804, depth: 0.728, height: 0.79 };
  const ring = (id: string, over: Partial<Blueprint['rings'][number]> = {}): Blueprint['rings'][number] => ({
    id,
    role: 'frame',
    centre: [0, 0.56, 0],
    normal: [0, 0.829, 0.559],
    radius: 0.39,
    ellipse: 1,
    tube: 0.012,
    arcStart: 0,
    arcEnd: 360,
    material: 'body',
    mirror: 'none',
    repeat: NO_REPEAT,
    ...over,
  });
  const panel = (id: string, over: Partial<Blueprint['panels'][number]> = {}): Blueprint['panels'][number] => ({
    id,
    role: 'panel',
    ring: null,
    centre: [0, 0.4, 0],
    normal: [0, 1, 0],
    radii: [0.3, 0.2],
    thickness: 0.02,
    fill: { kind: 'solid', pattern: 'parallel', count: 1, cordRadius: 0.002, angle: 0, hub: 0, sag: 0 },
    material: 'body',
    mirror: 'none',
    repeat: NO_REPEAT,
    ...over,
  });
  const cords = (instances: Instance[], part: string) => instances.filter((i): i is Extract<Instance, { kind: 'frustum' }> => i.kind === 'frustum' && i.part === part);
  const insideBox = (b: { min: number[]; max: number[] }, size: { width: number; depth: number; height: number }) => {
    expect(b.min[0]!).toBeGreaterThanOrEqual(-size.width / 2 - 1e-6);
    expect(b.max[0]!).toBeLessThanOrEqual(size.width / 2 + 1e-6);
    expect(b.min[1]!).toBeGreaterThanOrEqual(-1e-6);
    expect(b.max[1]!).toBeLessThanOrEqual(size.height + 1e-6);
    expect(b.min[2]!).toBeGreaterThanOrEqual(-size.depth / 2 - 1e-6);
    expect(b.max[2]!).toBeLessThanOrEqual(size.depth / 2 + 1e-6);
  };

  it('gives a plane its right and its top: upright, tilted, lying flat, and none for a zero normal', () => {
    const upright = planeAxes([0, 0, 2])!;
    expect([...upright.u, ...upright.v]).toEqual([1, 0, 0, 0, 1, 0].map((value) => expect.closeTo(value, 12)));
    const tilted = planeAxes([0, 1, 1])!;
    expect(tilted.u[0]).toBeCloseTo(1, 9);
    expect(tilted.v[1]).toBeCloseTo(Math.SQRT1_2, 9);
    expect(tilted.v[2]).toBeCloseTo(-Math.SQRT1_2, 9);
    const flat = planeAxes([0, 1, 0])!;
    expect(flat.u).toEqual([1, 0, 0]);
    expect(flat.v[2]).toBeCloseTo(-1, 9);
    expect(planeAxes([0, 0, 0])).toBeNull();
  });

  it('a whole ring is a closed tube at its radius, winds outward and matches its triangle estimate and extent', () => {
    const frame = frameOf([0.1, 0.5, -0.05], [0, 0.829, 0.559]);
    const { segments, sides } = ringSegments(0.39, 0.012, 2 * Math.PI);
    const mesh = ringMesh(frame, 0.39, 0.012, 0, 2 * Math.PI, segments, sides);
    expect(mesh.indices.length / 3).toBe(ringTriangleCount(segments, sides, 2 * Math.PI));
    expectOutward(mesh);
    expectUnitNormals(mesh);
    expectClosed(mesh);
    const n = cross([...frame.u], [...frame.v]);
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      const d = sub(vertex(mesh, i), [...frame.centre]);
      const off = dot(d, n);
      const inPlane = Math.hypot(...d.map((value, k) => value - off * n[k]!));
      // Every vertex is one tube radius from the centre line.
      expect(Math.hypot(inPlane - 0.39, off)).toBeCloseTo(0.012, 5);
    }
    const exact = roundExtent(frame, 0.39, 0.39, 0, 2 * Math.PI, { tube: 0.012, halfThickness: 0 });
    const built = bounds(mesh);
    for (let k = 0; k < 3; k++) {
      // A polygon lies inside the round shape, by at most its sagitta.
      expect(built.min[k]!).toBeGreaterThanOrEqual(exact.min[k] - 1e-6);
      expect(built.max[k]!).toBeLessThanOrEqual(exact.max[k] + 1e-6);
      expect(built.max[k]! - exact.max[k]).toBeGreaterThan(-0.002);
    }
  });

  it('a part ring ends in caps, stays closed, and covers only its arc', () => {
    const frame = frameOf([0, 0.5, 0], [0, 0, 1]);
    const { start, arc } = ringArc(0, 180);
    const { segments, sides } = ringSegments(0.3, 0.01, arc);
    const mesh = ringMesh(frame, 0.3, 0.01, start, arc, segments, sides);
    expect(mesh.indices.length / 3).toBe(ringTriangleCount(segments, sides, arc));
    expectOutward(mesh);
    expectClosed(mesh);
    const built = bounds(mesh);
    // The upper half: from the right through the top to the left; its flat ends lie on the centre's height.
    expect(built.min[1]!).toBeCloseTo(0.5, 5);
    expect(built.max[1]!).toBeCloseTo(0.81, 3);
    // The extent counts a whole tube round each end: a little more than the capped ends reach, never less.
    const exact = roundExtent(frame, 0.3, 0.3, start, arc, { tube: 0.01, halfThickness: 0 });
    expect(exact.min[1]).toBeCloseTo(0.49, 9);
    expect(exact.max[1]).toBeCloseTo(0.81, 9);
    expect(ringArc(90, 90).arc).toBeCloseTo(2 * Math.PI, 9);
    // From 300 on through 0 to 60 is a third of the ring.
    expect(ringArc(300, 60).arc).toBeCloseTo((2 * Math.PI) / 3, 9);
  });

  it('a disc or ellipse is a closed slab with flat faces, at its radii and thickness', () => {
    const frame = frameOf([0, 0.7, 0], [0, 1, 0]);
    const mesh = discMesh(frame, 0.4, 0.25, 0.03, 48);
    expect(mesh.indices.length / 3).toBe(discTriangleCount(48));
    expectOutward(mesh);
    expectUnitNormals(mesh);
    expectClosed(mesh);
    const built = bounds(mesh);
    expect(built.min).toEqual([expect.closeTo(-0.4, 6), expect.closeTo(0.685, 6), expect.closeTo(-0.25, 3)]);
    expect(built.max).toEqual([expect.closeTo(0.4, 6), expect.closeTo(0.715, 6), expect.closeTo(0.25, 3)]);
    expect(discMesh(frame, 0, 0.2, 0.02, 24).indices.length).toBe(0);
  });

  it('mirrors a part ring as the exact reflection of the original, and builds a ring on its own mirror plane once', () => {
    const made = blueprint({ ...bare, rings: [ring('arm', { centre: [-0.3, 0.6, 0], normal: [1, 0, 0.2], radius: 0.15, arcStart: 20, arcEnd: 160, mirror: 'x' })] });
    const rings = expandBlueprint(made).filter((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring');
    expect(rings).toHaveLength(2);
    const [a, b] = rings.map((r) => ringMesh(r.frame, r.radius, r.tube, r.start, r.arc, r.segments, r.sides));
    const points = (mesh: MeshData, sx: number) =>
      Array.from({ length: mesh.positions.length / 3 }, (_, i) => vertex(mesh, i))
        .map(([x, y, z]) => [x! * sx, y, z].map((value) => value!.toFixed(5)).join(','))
        .sort();
    expect(points(b!, 1)).toEqual(points(a!, -1));
    expectOutward(b!);
    const centred = blueprint({ ...bare, rings: [ring('hoop', { mirror: 'xz' }), ring('top', { arcStart: 0, arcEnd: 180, mirror: 'x' })] });
    // The whole hoop and the upper half on the mirror plane are their own images; a lopsided arc is not.
    expect(expandBlueprint(centred).filter((i) => i.kind === 'ring')).toHaveLength(3);
    const lopsided = blueprint({ ...bare, rings: [ring('top', { arcStart: 0, arcEnd: 120, mirror: 'x' })] });
    expect(expandBlueprint(lopsided).filter((i) => i.kind === 'ring')).toHaveLength(2);
  });

  it('fills an ellipse with parallel cords whose ends lie on its edge, evenly across it', () => {
    const made = blueprint({ ...bare, panels: [panel('seat', { fill: { kind: 'cords', pattern: 'parallel', count: 10, cordRadius: 0.002, angle: 90, hub: 0, sag: 0 } })] });
    const list = cords(expandBlueprint(made), 'seat');
    expect(list).toHaveLength(10);
    for (const cord of list) {
      expect(cord).toMatchObject({ radiusFrom: 0.002, radiusTo: 0.002, sides: CORD_SIDES, section: 'round' });
      for (const end of [cord.from, cord.to]) {
        expect(end[1]).toBeCloseTo(0.4, 9);
        expect((end[0] / 0.3) ** 2 + (end[2] / 0.2) ** 2).toBeCloseTo(1, 9);
      }
      // Angle 90 runs along the panel's top: for a flat panel, front to back.
      expect(cord.from[0]).toBeCloseTo(cord.to[0], 9);
    }
    const xs = list.map((c) => c.from[0]).sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(-0.27, 9);
    expect(xs[9]).toBeCloseTo(0.27, 9);
  });

  it('fills radially from the centre or from a hub below it, and weaves two crossing families', () => {
    const radial = (hub: number) =>
      cords(expandBlueprint(blueprint({ ...bare, panels: [panel('back', { normal: [0, 0, 1], centre: [0, 0.5, 0], radii: [0.3, 0.3], fill: { kind: 'cords', pattern: 'radial', count: 12, cordRadius: 0.002, angle: 90, hub, sag: 0 } })] })), 'back');
    const spokes = radial(0);
    expect(spokes).toHaveLength(12);
    for (const s of spokes) {
      expect(s.from).toEqual([expect.closeTo(0, 9), expect.closeTo(0.5, 9), expect.closeTo(0, 9)]);
      expect(Math.hypot(s.to[0], s.to[1] - 0.5, s.to[2])).toBeCloseTo(0.3, 9);
    }
    const low = radial(0.2);
    for (const s of low) {
      expect(s.from[1]).toBeCloseTo(0.3, 9);
      expect(Math.hypot(s.to[0], s.to[1] - 0.5, s.to[2])).toBeCloseTo(0.3, 9);
    }
    // A hub outside the shape is kept inside it.
    for (const s of radial(1)) expect(s.from[1]).toBeCloseTo(0.5 - 0.27, 9);
    const woven = cords(expandBlueprint(blueprint({ ...bare, panels: [panel('cane', { fill: { kind: 'woven', pattern: 'parallel', count: 8, cordRadius: 0.002, angle: 0, hub: 0, sag: 0 } })] })), 'cane');
    expect(woven).toHaveLength(16);
    expect(woven.filter((c) => Math.abs(c.from[2] - c.to[2]) < 1e-9)).toHaveLength(8);
    expect(woven.filter((c) => Math.abs(c.from[0] - c.to[0]) < 1e-9)).toHaveLength(8);
    const solid = expandBlueprint(blueprint({ ...bare, panels: [panel('top')] }));
    expect(solid).toEqual([expect.objectContaining({ kind: 'disc', part: 'top', radiusU: 0.3, radiusV: 0.2, thickness: 0.02 })]);
  });

  it('fills the inside of a ring out to its centre line and follows the ring through mirror and repeat', () => {
    const made = blueprint({
      ...bare,
      rings: [ring('frame', { centre: [-0.2, 0.5, 0], normal: [0, 0, 1], radius: 0.15, mirror: 'x', repeat: { count: 2, step: [0, 0.2, 0] } })],
      panels: [panel('glass', { ring: 'frame', centre: [9, 9, 9], radii: [0, 0], mirror: 'none', thickness: 0.006 })],
    });
    const instances = expandBlueprint(made);
    const discs = instances.filter((i): i is Extract<Instance, { kind: 'disc' }> => i.kind === 'disc');
    expect(discs.map((d) => d.frame.centre)).toEqual([
      [-0.2, 0.5, 0],
      [0.2, 0.5, 0],
      [-0.2, 0.7, 0],
      [0.2, 0.7, 0],
    ]);
    expect(discs.every((d) => d.radiusU === 0.15 && d.radiusV === 0.15)).toBe(true);
  });

  it('builds a hoop chair inside its box without issues, with the triangles it estimated', () => {
    const made = blueprint({
      ...bare,
      cylinders: [leg('leg', [-0.2, 0.37, 0.28], [-0.34, 0, 0.33], { radiusFrom: 0.008, radiusTo: 0.008, mirror: 'x' })],
      rings: [ring('hoop'), ring('edge', { centre: [0, 0.48, 0.19], radius: 0.13, tube: 0.035, material: 'handle' })],
      panels: [
        panel('weave', { ring: 'hoop', fill: { kind: 'cords', pattern: 'radial', count: 48, cordRadius: 0.002, angle: 90, hub: 0.2, sag: 0 } }),
        panel('cushion', { ring: 'edge', thickness: 0.07, material: 'handle' }),
      ],
    });
    const built = buildBlueprint(made, RING_SIZE);
    expect(built.issues).toEqual([]);
    // The slanted end of a leg dips a few millimetres under the floor (as every slanted cylinder does); the rest is inside.
    insideBox({ min: [built.bounds.min[0], 0, built.bounds.min[2]], max: built.bounds.max }, RING_SIZE);
    expect(built.bounds.min[1]).toBeGreaterThan(-0.005);
    expect(built.bounds.max[0]).toBeCloseTo(0.402, 3);
    expect(built.bounds.max[1]).toBeCloseTo(0.79, 2);
    const instances = expandBlueprint(made);
    const estimate = instances.reduce(
      (n, i) =>
        n +
        (i.kind === 'ring'
          ? ringTriangleCount(i.segments, i.sides, i.arc)
          : i.kind === 'disc'
            ? discTriangleCount(i.sides)
            : i.kind === 'frustum'
              ? frustumTriangleCount(i.radiusFrom, i.radiusTo, i.sides)
              : 0),
      0,
    );
    expect(built.triangles).toBe(estimate);
    expect(built.triangles).toBeLessThan(10_000);
    for (const group of built.groups) expectOutward(group.mesh);
    expect(buildBlueprint(made, RING_SIZE)).toEqual(built);
  });

  it('moves a ring that leaves the box back in, shrinks one too big for it, and reports both', () => {
    const moved = buildBlueprint(blueprint({ ...bare, rings: [ring('hoop', { centre: [0.2, 0.7, 0] })] }), RING_SIZE);
    expect(moved.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'hoop' }));
    insideBox(moved.bounds, RING_SIZE);
    const big = buildBlueprint(blueprint({ ...bare, rings: [ring('rim', { normal: [0, 1, 0], radius: 1.5 })], panels: [panel('top', { ring: 'rim', thickness: 0.03 })] }), RING_SIZE);
    expect(big.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'rim' }));
    insideBox(big.bounds, RING_SIZE);
    // The ring now spans the depth, and the top inside it shrank with it.
    expect(big.bounds.max[2] - big.bounds.min[2]).toBeCloseTo(RING_SIZE.depth, 2);
    const loose = buildBlueprint(blueprint({ ...bare, panels: [panel('top', { centre: [0.5, 0.9, 0], radii: [1, 1] })] }), RING_SIZE);
    expect(loose.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'top' }));
    insideBox(loose.bounds, RING_SIZE);
    const thick = buildBlueprint(blueprint({ ...bare, boxes: [box('body', [-0.1, 0, -0.1], [0.1, 0.1, 0.1])], rings: [ring('fat', { normal: [0, 1, 0], tube: 0.2, radius: 0.3 })] }), { width: 0.3, depth: 0.3, height: 0.3 });
    expect(thick.issues).toContainEqual(expect.objectContaining({ code: 'PART_DROPPED', part: 'fat' }));
  });

  it('reports a panel whose ring is missing, a zero normal, and a ring written twice', () => {
    const built = buildBlueprint(
      blueprint({
        ...bare,
        rings: [ring('hoop'), ring('again'), ring('flat', { normal: [0, 0, 0] })],
        panels: [panel('orphan', { ring: 'nothing' }), panel('lost', { ring: 'nothing', radii: [0, 0] })],
      }),
      RING_SIZE,
    );
    const codes = built.issues.map((i) => `${i.code}:${i.part ?? ''}`);
    expect(codes).toContain('DUPLICATE_PART:again');
    expect(codes).toContain('PART_DROPPED:flat');
    expect(codes).toContain('PART_DROPPED:orphan');
    expect(codes).toContain('PART_DROPPED:lost');
    // The orphan still built from its own shape.
    expect(built.groups.length).toBeGreaterThan(0);
  });

  it('keeps rings and dense fills under the triangle budget and the instance limit', () => {
    const many = blueprint({
      ...bare,
      rings: Array.from({ length: BLUEPRINT_LIMITS.rings }, (_, k) => ring(`r${k}`, { centre: [0, 0.1 + k * 0.02, 0], normal: [0, 1, 0], radius: 0.39, tube: 0.04 })),
    });
    const built = buildBlueprint(many, RING_SIZE);
    expect(built.issues.map((i) => i.code)).toContain('TRIANGLE_BUDGET');
    expect(built.triangles).toBeLessThanOrEqual(BLUEPRINT_LIMITS.triangles);
    const dense = blueprint({
      ...bare,
      panels: Array.from({ length: BLUEPRINT_LIMITS.panels }, (_, k) =>
        panel(`p${k}`, { centre: [0, 0.05 + k * 0.04, 0], fill: { kind: 'woven', pattern: 'parallel', count: BLUEPRINT_LIMITS.cords, cordRadius: 0.001, angle: 0, hub: 0, sag: 0 } }),
      ),
    });
    const capped = buildBlueprint(dense, RING_SIZE);
    expect(capped.issues.map((i) => i.code)).toContain('INSTANCE_LIMIT');
    expect(capped.triangles).toBeLessThanOrEqual(BLUEPRINT_LIMITS.triangles);
  });

  it('hangs radial cords to a hub below the plane and parallel or woven cords in a bowl', () => {
    const n = planeAxes([0, 1, 0])!.n;
    const hung = (fill: Partial<Blueprint['panels'][number]['fill']>) =>
      cords(
        expandBlueprint(
          blueprint({ ...bare, panels: [panel('seat', { centre: [0, 0.5, 0], radii: [0.3, 0.2], fill: { kind: 'cords', pattern: 'parallel', count: 6, cordRadius: 0.002, angle: 0, hub: 0, sag: 0, ...fill } })] }),
          { box: { min: [-0.4, 0, -0.4], max: [0.4, 1, 0.4] } },
        ),
        'seat',
      );
    // Radial: one straight spoke each, from the hub 0.25 below the plane up to the rim on it.
    const cone = hung({ pattern: 'radial', count: 8, sag: 0.25 });
    expect(cone).toHaveLength(8);
    for (const c of cone) {
      expect(c.from).toEqual([expect.closeTo(0, 9), expect.closeTo(0.25, 9), expect.closeTo(0, 9)]);
      expect(c.to[1]).toBeCloseTo(0.5, 9);
    }
    expect(n[1]).toBe(1);
    // Parallel: each cord a polyline, level with the plane at its ends and lowest in its middle.
    const bowl = hung({ sag: 0.2 });
    const flat = hung({});
    expect(flat).toHaveLength(6);
    expect(bowl.length).toBeGreaterThan(flat.length);
    expect(bowl.length % 6).toBe(0);
    const pieces = bowl.length / 6;
    const lowest = Math.min(...bowl.map((c) => Math.min(c.from[1], c.to[1])));
    expect(lowest).toBeLessThan(0.5 - 0.15);
    expect(lowest).toBeGreaterThanOrEqual(0.3 - 1e-9);
    for (let k = 0; k < 6; k++) {
      const line = bowl.slice(k * pieces, (k + 1) * pieces);
      expect(line[0]!.from[1]).toBeCloseTo(0.5, 9);
      expect(line[line.length - 1]!.to[1]).toBeCloseTo(0.5, 9);
      // Joined end to end.
      for (let j = 1; j < line.length; j++) expect(line[j]!.from).toEqual(line[j - 1]!.to);
    }
    // Woven: both families hang in the same bowl, so where they cross they are at one depth (the centre is deepest).
    const woven = hung({ kind: 'woven', count: 5, sag: 0.2 });
    const mids = woven.filter((c) => Math.abs(c.to[0]) < 1e-9 && Math.abs(c.to[2]) < 1e-9);
    expect(mids.length).toBeGreaterThanOrEqual(1);
    for (const c of mids) expect(c.to[1]).toBeCloseTo(0.3, 9);
  });

  it('keeps a sagging fill inside the box, outward, with the triangles it estimated, and makes a too deep sag shallower', () => {
    const made = blueprint({
      ...bare,
      rings: [ring('hoop', { ellipse: 0.8 })],
      panels: [
        panel('weave', { ring: 'hoop', fill: { kind: 'woven', pattern: 'parallel', count: 24, cordRadius: 0.003, angle: 0, hub: 0, sag: 0.28 } }),
        panel('spokes', { ring: 'hoop', fill: { kind: 'cords', pattern: 'radial', count: 32, cordRadius: 0.002, angle: 90, hub: 0.05, sag: 0.25 } }),
      ],
    });
    const built = buildBlueprint(made, RING_SIZE);
    // Nothing cut back, dropped or over budget (a lone hoop does not stand on the floor or fill the box).
    expect(built.issues.map((i) => i.code).filter((code) => !['NOT_ON_FLOOR', 'BOUNDS_UNDERFILLED'].includes(code))).toEqual([]);
    insideBox(built.bounds, RING_SIZE);
    // The bowl hangs well below the hoop's lowest point.
    expect(built.bounds.min[1]).toBeLessThan(0.56 - 0.39 * 0.8 * 0.559 - 0.012 - 0.05);
    const instances = expandBlueprint(made, { box: { min: [-RING_SIZE.width / 2, 0, -RING_SIZE.depth / 2], max: [RING_SIZE.width / 2, RING_SIZE.height, RING_SIZE.depth / 2] } });
    const estimate = instances.reduce(
      (n, i) =>
        n +
        (i.kind === 'ring'
          ? ringTriangleCount(i.segments, i.sides, i.arc)
          : i.kind === 'disc'
            ? discTriangleCount(i.sides)
            : i.kind === 'frustum'
              ? frustumTriangleCount(i.radiusFrom, i.radiusTo, i.sides)
              : 0),
      0,
    );
    expect(built.triangles).toBe(estimate);
    expect(built.triangles).toBeLessThanOrEqual(BLUEPRINT_LIMITS.triangles);
    for (const group of built.groups) expectOutward(group.mesh);
    // A sag deeper than the box allows stops at the floor and is reported.
    const deep = buildBlueprint(
      blueprint({ ...bare, rings: [ring('hoop', { normal: [0, 1, 0], centre: [0, 0.3, 0], radius: 0.3 })], panels: [panel('seat', { ring: 'hoop', fill: { kind: 'cords', pattern: 'parallel', count: 10, cordRadius: 0.002, angle: 0, hub: 0, sag: 0.9 } })] }),
      RING_SIZE,
    );
    expect(deep.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'seat' }));
    insideBox(deep.bounds, RING_SIZE);
    expect(deep.bounds.min[1]).toBeLessThan(0.05);
  });

  it('bends an oval ring, and a panel inside it takes the oval', () => {
    const made = blueprint({ ...bare, rings: [ring('hoop', { normal: [0, 0, 1], centre: [0, 0.4, 0], radius: 0.3, ellipse: 0.5 })], panels: [panel('disc', { ring: 'hoop' })] });
    const instances = expandBlueprint(made);
    const hoop = instances.find((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring')!;
    expect(hoop.radiusV).toBeCloseTo(0.15, 12);
    const disc = instances.find((i): i is Extract<Instance, { kind: 'disc' }> => i.kind === 'disc')!;
    expect([disc.radiusU, disc.radiusV]).toEqual([0.3, expect.closeTo(0.15, 12)]);
    const mesh = ringMesh(hoop.frame, hoop.radius, hoop.tube, hoop.start, hoop.arc, hoop.segments, hoop.sides, hoop.radiusV);
    expectClosed(mesh);
    expectOutward(mesh);
    const built = buildBlueprint(made, RING_SIZE);
    expect(built.bounds.max[0]).toBeCloseTo(0.312, 4);
    expect(built.bounds.max[1]).toBeCloseTo(0.4 + 0.15 + 0.012, 4);
    expect(built.bounds.min[1]).toBeCloseTo(0.4 - 0.15 - 0.012, 4);
    // A round ring keeps no radiusV, so what was built before is built the same.
    expect(expandBlueprint(blueprint({ ...bare, rings: [ring('hoop')] }))[0]).not.toHaveProperty('radiusV');
  });

  const ringDraft = (over: Record<string, unknown> = {}) => ({
    id: 'hoop',
    role: 'frame',
    centre: { x: 402, y: 560, z: 364 },
    normal: { x: 0, y: 829, z: 559 },
    radius: 390,
    tube: 12,
    arcStart: 0,
    arcEnd: 360,
    material: 'body',
    mirror: 'none',
    repeat: { count: 1, step: { x: 0, y: 0, z: 0 } },
    ...over,
  });
  const panelDraft = (over: Record<string, unknown> = {}) => ({
    id: 'weave',
    role: 'panel',
    ring: 'hoop',
    centre: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0, z: 0 },
    halfWidth: 0,
    halfHeight: 0,
    thickness: 0,
    fill: { kind: 'cords', layout: 'radial', count: 48, cordRadius: 2, angle: 90, hub: 200 },
    material: 'body',
    mirror: 'none',
    repeat: { count: 1, step: { x: 0, y: 0, z: 0 } },
    ...over,
  });

  it('reads rings and panels from a draft in millimetres from the corner', () => {
    const draft = { ...structuredClone(BLUEPRINT_EXAMPLE_DRAFT), rings: [ringDraft()], panels: [panelDraft(), panelDraft({ id: 'top', ring: null, centre: { x: 750, y: 1000, z: 300 }, normal: { x: 0, y: 1, z: 0 }, halfWidth: 400, halfHeight: 250, thickness: 25, fill: { kind: 'solid', layout: 'parallel', count: 1, cordRadius: 0, angle: 0, hub: 0 } })] };
    const result = blueprintFromDraft(draft, SIZE);
    expect(result.notes).toEqual([]);
    const made = result.blueprint!;
    expect(made.rings[0]).toMatchObject({ id: 'hoop', centre: [expect.closeTo(-0.348, 9), 0.56, expect.closeTo(0.064, 9)], normal: [0, 829, 559], radius: 0.39, tube: 0.012, arcStart: 0, arcEnd: 360 });
    expect(made.panels[0]).toMatchObject({ ring: 'hoop', fill: { kind: 'cords', pattern: 'radial', count: 48, cordRadius: 0.002, angle: 90, hub: 0.2 } });
    // Drafts written before sag and ellipse hang flat and round.
    expect(made.panels[0]!.fill.sag).toBe(0);
    expect(made.rings[0]!.ellipse).toBe(1);
    const oval = blueprintFromDraft({ ...draft, rings: [ringDraft({ ellipse: 0.8 })], panels: [panelDraft({ fill: { kind: 'woven', layout: 'parallel', count: 20, cordRadius: 3, angle: 0, hub: 0, sag: 280 } })] }, SIZE);
    expect(oval.notes).toEqual([]);
    expect(oval.blueprint!.rings[0]!.ellipse).toBe(0.8);
    expect(oval.blueprint!.panels[0]!.fill.sag).toBeCloseTo(0.28, 12);
    const wild = blueprintFromDraft({ ...draft, rings: [ringDraft({ ellipse: 7 })], panels: [panelDraft({ fill: { kind: 'cords', layout: 'radial', count: 4, cordRadius: 2, angle: 0, hub: 0, sag: 5000 } })] }, SIZE);
    expect(wild.blueprint!.rings[0]!.ellipse).toBe(1);
    expect(wild.blueprint!.panels[0]!.fill.sag).toBe(1);
    expect(made.panels[1]).toMatchObject({ ring: null, centre: [0, 1, 0], radii: [0.4, 0.25], thickness: 0.025, fill: { kind: 'solid' } });
  });

  it('survives hostile rings and panels in a draft, and says what it changed', () => {
    const draft = {
      ...structuredClone(BLUEPRINT_EXAMPLE_DRAFT),
      rings: [
        ringDraft({ id: 'thin', tube: 900 }),
        ringDraft({ id: 'nothing', radius: -5 }),
        ringDraft({ id: 'still', normal: { x: 0, y: 0, z: 0 } }),
        ringDraft({ id: 'junk', centre: 'here', normal: null, radius: 1e12, tube: 'thick', arcStart: NaN, arcEnd: 1e9, repeat: { count: 1e6, step: null } }),
        'not a ring',
        ...Array.from({ length: 40 }, (_, k) => ringDraft({ id: `many${k}` })),
      ],
      panels: [
        panelDraft({ ring: 'nowhere', halfWidth: 0, halfHeight: 0 }),
        panelDraft({ id: 'own', ring: 'nowhere', normal: { x: 0, y: 0, z: 1 }, halfWidth: 200, halfHeight: 200 }),
        panelDraft({ id: 'odd', ring: 'thin', fill: { kind: 'lace', layout: 'spiral', count: 1e9, cordRadius: -3, angle: 1e9, hub: 'low' } }),
        panelDraft({ id: 'flat', ring: null, normal: { x: 0, y: 1, z: 0 }, halfWidth: 300, halfHeight: 300, thickness: 0, fill: { kind: 'solid', layout: 'radial', count: 0, cordRadius: 0, angle: 0, hub: 0 } }),
        null,
      ],
    };
    const result = blueprintFromDraft(draft, SIZE);
    expect(result.blueprint).not.toBeNull();
    const made = result.blueprint!;
    expect(result.notes).toEqual(
      expect.arrayContaining([
        'ring thin: the tube is as thick as the ring is wide, it is made thinner',
        'ring nothing: a ring without radius or tube is left out',
        'ring still: the normal is zero, it faces up',
        'ring junk: a ring without radius or tube is left out',
        `rings: ${BLUEPRINT_LIMITS.rings + 18} entries, only the first ${BLUEPRINT_LIMITS.rings} are used`,
        'panel weave: there is no ring "nowhere", its own centre and size are used',
        'panel weave: a panel without size is left out',
        'panel odd: unknown fill "lace", it is solid',
        'panel flat: a solid panel without thickness is made 10 mm thick',
      ]),
    );
    expect(made.rings).toHaveLength(BLUEPRINT_LIMITS.rings);
    expect(made.rings.find((r) => r.id === 'thin')!.tube).toBeLessThan(made.rings.find((r) => r.id === 'thin')!.radius);
    expect(made.panels.map((p) => p.id)).toEqual(['own', 'odd', 'flat']);
    expect(made.panels[0]).toMatchObject({ ring: null, radii: [0.2, 0.2] });
    expect(made.panels[1]).toMatchObject({ ring: 'thin', fill: { kind: 'solid', pattern: 'parallel', count: BLUEPRINT_LIMITS.cords, cordRadius: BLUEPRINT_LIMITS.minSize / 2, angle: 360, hub: 0 } });
    expect(made.panels[2]!.thickness).toBe(0.01);
    const built = buildBlueprint(made, SIZE);
    expect(built.triangles).toBeLessThanOrEqual(BLUEPRINT_LIMITS.triangles);
    // The example's handles may stand proud of the front; everything else is inside.
    insideBox({ min: built.bounds.min, max: [built.bounds.max[0], built.bounds.max[1], built.bounds.max[2] - BLUEPRINT_LIMITS.handleProtrusion] }, SIZE);
  });

  it('reads and builds drafts and blueprints written before rings and panels exactly as before', () => {
    const old = structuredClone(BLUEPRINT_EXAMPLE_DRAFT) as Record<string, unknown>;
    delete old.rings;
    delete old.panels;
    const result = blueprintFromDraft(old, SIZE);
    expect(result.notes).toEqual([]);
    expect(result.blueprint).toEqual(blueprintFromDraft(BLUEPRINT_EXAMPLE_DRAFT, SIZE).blueprint);
    expect(result.blueprint).toMatchObject({ rings: [], panels: [] });
    const stored = JSON.parse(JSON.stringify(blueprint())) as Record<string, unknown>;
    delete stored.rings;
    delete stored.panels;
    const parsed = blueprintSchema.parse(stored);
    expect(expandBlueprint(parsed)).toEqual(expandBlueprint(blueprint()));
    expect(buildBlueprint(parsed, SIZE)).toEqual(buildBlueprint(blueprint(), SIZE));
    // A fill stored without a hub meets at the centre.
    const fill = { kind: 'cords', pattern: 'radial', count: 4, cordRadius: 0.002, angle: 0 };
    const withPanel = blueprintSchema.parse({ ...stored, panels: [{ ...panel('p'), fill }] });
    expect(withPanel.panels[0]!.fill.hub).toBe(0);
  });
  /** Largest jump of U and of V inside one triangle of a mesh: a seam without its own vertices shows as a jump. */
  const uvJump = (mesh: MeshData) => {
    let [du, dv] = [0, 0];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
      const us = tri.map((i) => mesh.uvs[i * 2]!);
      const vs = tri.map((i) => mesh.uvs[i * 2 + 1]!);
      du = Math.max(du, Math.max(...us) - Math.min(...us));
      dv = Math.max(dv, Math.max(...vs) - Math.min(...vs));
    }
    return { du, dv };
  };

  it('lays a ring\'s UVs in metres along the tube and round it, without a jump at either seam', () => {
    const frame = frameOf([0, 0.5, 0], [0, 0.866, 0.5]);
    const { segments, sides } = ringSegments(0.39, 0.018, 2 * Math.PI);
    const mesh = ringMesh(frame, 0.39, 0.018, 0, 2 * Math.PI, segments, sides, 0.38);
    const us = Array.from({ length: mesh.uvs.length / 2 }, (_, i) => mesh.uvs[i * 2]!);
    const vs = Array.from({ length: mesh.uvs.length / 2 }, (_, i) => mesh.uvs[i * 2 + 1]!);
    // U runs once round the centre line (about its length), V once round the tube.
    expect(Math.max(...us)).toBeCloseTo(Math.PI * (0.39 + 0.38), 6);
    expect(Math.max(...vs)).toBeCloseTo(2 * Math.PI * 0.018, 6);
    const { du, dv } = uvJump(mesh);
    expect(du).toBeLessThanOrEqual((Math.PI * (0.39 + 0.38)) / segments + 1e-6);
    expect(dv).toBeLessThanOrEqual((2 * Math.PI * 0.018) / sides + 1e-6);
    // The seam vertices cost no triangles.
    expect(mesh.indices.length / 3).toBe(ringTriangleCount(segments, sides, 2 * Math.PI));
    expectClosed(mesh);
    expectOutward(mesh);
    const disc = discMesh(frame, 0.2, 0.2, 0.02, 32);
    // The rim of a disc closes on a copy of its first column too.
    expect(uvJump(disc).du).toBeLessThanOrEqual((2 * Math.PI * 0.2) / 32 + 0.2 + 1e-6);
  });

  it('gives the cords of a panel U along the cord and V round it, as a ring, while a leg keeps V along it', () => {
    const made = blueprint({ ...bare, panels: [panel('seat', { fill: { kind: 'cords', pattern: 'parallel', count: 4, cordRadius: 0.003, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0 } })] });
    const spokes = cords(expandBlueprint(made), 'seat');
    expect(spokes.every((c) => c.alongU === true)).toBe(true);
    const built = buildBlueprint(made, RING_SIZE);
    const mesh = built.groups[0]!.mesh;
    const longest = Math.max(...spokes.map((c) => Math.hypot(c.to[0] - c.from[0], c.to[1] - c.from[1], c.to[2] - c.from[2])));
    const us = Array.from({ length: mesh.uvs.length / 2 }, (_, i) => mesh.uvs[i * 2]!);
    expect(Math.max(...us)).toBeCloseTo(longest, 6);
    const leg = frustumMesh([0, 0, 0], [0, 0.4, 0], 0.01, 0.01, 8);
    const vs = Array.from({ length: leg.uvs.length / 2 }, (_, i) => leg.uvs[i * 2 + 1]!);
    expect(Math.max(...vs)).toBeCloseTo(0.4, 6);
    const along = frustumMesh([0, 0, 0], [0, 0.4, 0], 0.01, 0.01, 8, true);
    expect(along.positions).toEqual(leg.positions);
    expect(Math.max(...Array.from({ length: along.uvs.length / 2 }, (_, i) => along.uvs[i * 2]!))).toBeCloseTo(0.4, 6);
  });

  it('ends radial cords on a round hub of hubRadius and builds the hub at the bottom of the cone in the cords\' material', () => {
    const fill = { kind: 'cords' as const, pattern: 'radial' as const, count: 12, cordRadius: 0.003, angle: 90, hub: 0.05, sag: 0.25, dome: 0 };
    const box = { min: [-0.4, 0, -0.4] as const, max: [0.4, 1, 0.4] as const };
    const seat = (hubRadius: number) => blueprint({ ...bare, panels: [panel('seat', { centre: [0, 0.5, 0], radii: [0.3, 0.25], material: 'body', fill: { ...fill, hubRadius } })] });
    const plain = expandBlueprint(seat(0), { box });
    const hubbed = expandBlueprint(seat(0.04), { box });
    // Without a hub nothing changes: the spokes meet in one point and nothing else is built.
    expect(plain.every((i) => i.kind === 'frustum')).toBe(true);
    const point = cords(plain, 'seat')[0]!.from;
    for (const c of cords(plain, 'seat')) expect(c.from).toEqual(point);
    // With one, each spoke starts on a circle of that radius round the same point, at the same depth.
    for (const c of cords(hubbed, 'seat')) {
      expect(c.from[1]).toBeCloseTo(point[1], 6);
      expect(Math.hypot(c.from[0] - point[0], c.from[2] - point[2])).toBeCloseTo(0.04, 6);
    }
    const ringPart = hubbed.find((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring')!;
    const discPart = hubbed.find((i): i is Extract<Instance, { kind: 'disc' }> => i.kind === 'disc')!;
    expect(ringPart).toMatchObject({ part: 'seat', material: 'body', radius: 0.04, tube: expect.closeTo(0.003 * HUB_TUBE, 12), arc: 2 * Math.PI });
    expect(discPart).toMatchObject({ part: 'seat', material: 'body', radiusU: 0.04, radiusV: 0.04, thickness: 0.006 });
    expect(ringPart.frame.centre).toEqual(point.map((value) => expect.closeTo(value, 9)));
    expect(discPart.frame.centre).toEqual(ringPart.frame.centre);
    // A hub far too large for the shape is kept small next to it.
    const huge = expandBlueprint(seat(0.2), { box }).find((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring')!;
    expect(huge.radius).toBeCloseTo(0.25 * 0.25, 12);
    // Parallel and woven fills have no hub.
    const parallel = expandBlueprint(blueprint({ ...bare, panels: [panel('seat', { fill: { ...fill, pattern: 'parallel', hubRadius: 0.04 } })] }), { box });
    expect(parallel.every((i) => i.kind === 'frustum')).toBe(true);
  });

  it('keeps a hub that would hang out of the box inside it, with the cords, and within the triangle estimate', () => {
    const made = blueprint({
      ...bare,
      rings: [ring('hoop', { ellipse: 0.98 })],
      panels: [panel('spokes', { ring: 'hoop', fill: { kind: 'cords', pattern: 'radial', count: 48, cordRadius: 0.003, angle: 90, hub: 0.06, sag: 0.9, hubRadius: 0.04, dome: 0 } })],
    });
    const built = buildBlueprint(made, RING_SIZE);
    insideBox(built.bounds, RING_SIZE);
    expect(built.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'spokes' }));
    // The hub stands on the floor: the sag stopped where its ring touches it (a polygon lies a hair inside its circle).
    expect(built.bounds.min[1]).toBeLessThan(0.0005);
    const estimate = expandBlueprint(made, { box: { min: [-RING_SIZE.width / 2, 0, -RING_SIZE.depth / 2], max: [RING_SIZE.width / 2, RING_SIZE.height, RING_SIZE.depth / 2] } }).reduce(
      (n, i) => n + (i.kind === 'ring' ? ringTriangleCount(i.segments, i.sides, i.arc) : i.kind === 'disc' ? discTriangleCount(i.sides, i.dome ?? 0) : i.kind === 'frustum' ? frustumTriangleCount(i.radiusFrom, i.radiusTo, i.sides) : 0),
      0,
    );
    expect(built.triangles).toBe(estimate);
    for (const group of built.groups) expectOutward(group.mesh);
  });

  it('builds an open hub as the ring alone when hubOpen is set, and the closed hub as before when it is not', () => {
    const fill = { kind: 'cords' as const, pattern: 'radial' as const, count: 12, cordRadius: 0.003, angle: 90, hub: 0.05, sag: 0.25, hubRadius: 0.04, dome: 0 };
    const box = { min: [-0.4, 0, -0.4] as const, max: [0.4, 1, 0.4] as const };
    const seat = (extra: Partial<typeof fill> & { hubOpen?: boolean }) => blueprint({ ...bare, panels: [panel('seat', { centre: [0, 0.5, 0], radii: [0.3, 0.25], material: 'body', fill: { ...fill, ...extra } })] });
    const closed = expandBlueprint(seat({}), { box });
    const open = expandBlueprint(seat({ hubOpen: true }), { box });
    // Without the option, or with it false, the hub is a ring round a disc, exactly as before.
    expect(expandBlueprint(seat({ hubOpen: false }), { box })).toEqual(closed);
    expect(closed.filter((i) => i.kind === 'disc')).toHaveLength(1);
    // Open: the same ring and the same cords, and nothing inside the ring.
    expect(open.filter((i) => i.kind === 'disc')).toEqual([]);
    expect(open).toEqual(closed.filter((i) => i.kind !== 'disc'));
    // A stored blueprint without the field reads and builds as before.
    const stored = JSON.parse(JSON.stringify(seat({}))) as Blueprint;
    expect(blueprintSchema.parse(stored).panels[0]!.fill).not.toHaveProperty('hubOpen');
  });

  describe('a solid panel that rests on a panel of cords', () => {
    const SEAT_SIZE = { width: 0.82, depth: 0.7, height: 0.8 };
    const seatBox = { min: [-0.41, 0, -0.35] as const, max: [0.41, 0.8, 0.35] as const };
    const tilt: [number, number, number] = [0, 0.857, 0.515];
    const spokes = { kind: 'cords' as const, pattern: 'radial' as const, count: 48, cordRadius: 0.004, angle: 90, hub: 0.06, sag: 0.22, hubRadius: 0.035, dome: 0, hubOpen: true };
    const cushionFill = { kind: 'solid' as const, pattern: 'parallel' as const, count: 1, cordRadius: 0.002, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0.025 };
    /** A tilted hoop of cords and a round cushion (a short ring and a domed panel in it) placed `lift` above the hoop's plane. */
    const chair = (lift: number, restsOn: string | null | undefined, cushionRadius = 0.185) => {
      const centre: [number, number, number] = [0, 0.45, 0];
      const at: [number, number, number] = [0, 0.45 + lift * tilt[1], lift * tilt[2]];
      return blueprint({
        ...bare,
        rings: [ring('hoop', { centre, normal: tilt, radius: 0.33, tube: 0.015 }), ring('rim', { centre: at, normal: tilt, radius: cushionRadius, tube: 0.025 })],
        panels: [
          panel('cushion', { ring: 'rim', thickness: 0.05, fill: cushionFill, ...(restsOn === undefined ? {} : { restsOn }) }),
          panel('seat', { ring: 'hoop', fill: spokes }),
        ],
      });
    };
    const discOf = (instances: Instance[]) => instances.find((i): i is Extract<Instance, { kind: 'disc' }> => i.kind === 'disc' && i.part === 'cushion')!;
    const rimOf = (instances: Instance[]) => instances.find((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring' && i.part === 'rim')!;
    /** The smallest clearance between the cushion's lower face (and its rim's tube) and the cords' surfaces under it. */
    const clearance = (instances: Instance[]) => {
      const disc = discOf(instances);
      const { u, v } = disc.frame;
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const rel = (p: readonly number[]) => [0, 1, 2].map((i) => p[i]! - disc.frame.centre[i]!);
      const dot = (a: number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
      let least = Infinity;
      for (const cord of cords(instances, 'seat')) {
        for (let k = 0; k <= 10; k++) {
          const p = [0, 1, 2].map((i) => cord.from[i]! + (k / 10) * (cord.to[i]! - cord.from[i]!));
          const r = rel(p);
          const [x, y, h] = [dot(r, disc.frame.u), dot(r, disc.frame.v), dot(r, n)];
          const rho2 = (x / disc.radiusU) ** 2 + (y / disc.radiusV) ** 2;
          if (rho2 <= 1) least = Math.min(least, -disc.thickness / 2 - (disc.dome ?? 0) * (1 - rho2) - (h + cord.radiusFrom));
          // Under the rim's tube, which reaches its tube radius round the rim line.
          const ringRim = rimOf(instances);
          const off = Math.hypot(Math.sqrt(rho2) * disc.radiusU - disc.radiusU, h);
          if (Math.abs(Math.sqrt(rho2) - 1) * disc.radiusU < ringRim.tube) least = Math.min(least, off - ringRim.tube - cord.radiusFrom);
        }
      }
      return least;
    };

    it('moves a cushion that cuts into the bowl, and one that floats above it, until it lies on the cords', () => {
      for (const lift of [-0.12, 0, 0.08]) {
        const issues: BlueprintIssue[] = [];
        const made = expandBlueprint(chair(lift, 'seat'), { box: seatBox, report: (issue) => issues.push(issue) });
        expect(issues).toEqual([]);
        // It touches the cords: no cord cuts into it, and it is a few millimetres from one at most. Measured straight
        // along the normal, the top of a sloping cord stands a little more than its radius above its axis.
        const gap = clearance(made);
        expect(gap).toBeGreaterThanOrEqual(-1e-6);
        expect(gap).toBeLessThan(0.005);
        // The ring of its rounded edge moves with it.
        expect(rimOf(made).frame.centre).toEqual(discOf(made).frame.centre);
      }
      // Where it is given makes no difference: it rests at one place along the normal.
      const a = discOf(expandBlueprint(chair(-0.12, 'seat'), { box: seatBox })).frame.centre;
      const b = discOf(expandBlueprint(chair(0.08, 'seat'), { box: seatBox })).frame.centre;
      for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i]!, 6);
      // Its place across the seat and its direction stay: it moved only along the normal.
      const given = chair(0.08, 'seat').rings[1]!.centre;
      const moved = [0, 1, 2].map((i) => b[i]! - given[i]!);
      const along = Math.hypot(...moved);
      const unit = Math.hypot(...tilt);
      for (let i = 0; i < 3; i++) expect(Math.abs(moved[i]!)).toBeCloseTo((along * Math.abs(tilt[i]!)) / unit, 6);
    });

    it('lays the cushion tilted across a bowl whose cords meet off centre, so no side of it floats', () => {
      const lopsided = chair(0, 'seat');
      lopsided.panels[1] = { ...lopsided.panels[1]!, fill: { ...spokes, hub: 0.15 } };
      const made = expandBlueprint(lopsided, { box: seatBox });
      const disc = discOf(made);
      const rim = rimOf(made);
      const normal = (frame: { u: readonly number[]; v: readonly number[] }) => [frame.u[1]! * frame.v[2]! - frame.u[2]! * frame.v[1]!, frame.u[2]! * frame.v[0]! - frame.u[0]! * frame.v[2]!, frame.u[0]! * frame.v[1]! - frame.u[1]! * frame.v[0]!];
      const n = normal(disc.frame);
      const unit = Math.hypot(...tilt);
      const along = (n[0]! * tilt[0] + n[1]! * tilt[1] + n[2]! * tilt[2]) / unit;
      // It is turned off the hoop's plane by some degrees, as one rigid piece with the ring of its edge.
      expect(Math.hypot(...n)).toBeCloseTo(1, 6);
      expect(along).toBeLessThan(Math.cos((5 * Math.PI) / 180));
      expect(along).toBeGreaterThan(Math.cos((45 * Math.PI) / 180));
      const rimNormal = normal(rim.frame);
      for (let i = 0; i < 3; i++) expect(rimNormal[i]).toBeCloseTo(n[i]!, 9);
      // Nothing cuts in, and under every quarter of its rim a cord is close: kept parallel to the hoop one side would hang free.
      expect(clearance(made)).toBeGreaterThanOrEqual(-1e-6);
      const quarters = [Infinity, Infinity, Infinity, Infinity];
      for (const cord of cords(made, 'seat')) {
        for (let k = 0; k <= 40; k++) {
          const r = [0, 1, 2].map((i) => cord.from[i]! + (k / 40) * (cord.to[i]! - cord.from[i]!) - disc.frame.centre[i]!);
          const dot = (b: readonly number[]) => r[0]! * b[0]! + r[1]! * b[1]! + r[2]! * b[2]!;
          const [x, y, h] = [dot(disc.frame.u), dot(disc.frame.v), dot(n)];
          const s = Math.hypot(x, y);
          if (Math.abs(s - disc.radiusU) > rim.tube) continue;
          const quarter = Math.floor(((Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2)) % 4;
          quarters[quarter] = Math.min(quarters[quarter]!, Math.hypot(s - disc.radiusU, h) - rim.tube - cord.radiusFrom);
        }
      }
      for (const gap of quarters) expect(gap).toBeLessThan(0.03);
    });

    it('rests on the panel whatever their order, and leaves a cushion without restsOn exactly where it was', () => {
      const made = chair(-0.12, 'seat');
      const swapped = { ...made, panels: [made.panels[1]!, made.panels[0]!] };
      expect(discOf(expandBlueprint(swapped, { box: seatBox })).frame.centre).toEqual(discOf(expandBlueprint(made, { box: seatBox })).frame.centre);
      // Without the option, or with it null, nothing moves: older drafts build as they did.
      const plain = expandBlueprint(chair(-0.12, undefined), { box: seatBox });
      expect(expandBlueprint(chair(-0.12, null), { box: seatBox })).toEqual(plain);
      expect(discOf(plain).frame.centre).toEqual(rimOf(plain).frame.centre);
      expect(clearance(plain)).toBeLessThan(0);
    });

    it('reports PART_CLAMPED when the cushion reaches past the rim, or would leave the box, or names no cords panel', () => {
      const wide: BlueprintIssue[] = [];
      expandBlueprint(chair(0, 'seat', 0.34), { box: seatBox, report: (issue) => wide.push(issue) });
      expect(wide).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'cushion' }));
      const tight: BlueprintIssue[] = [];
      // A cushion 200 mm thick with a 100 mm dome would stand above a box only 700 mm high once it rests in the bowl.
      const tall = chair(-0.12, 'seat');
      tall.rings[1] = { ...tall.rings[1]!, tube: 0.1 };
      tall.panels[0] = { ...tall.panels[0]!, thickness: 0.2, fill: { ...cushionFill, dome: 0.1 } };
      const low = { min: [-0.41, 0, -0.35] as const, max: [0.41, 0.7, 0.35] as const };
      const stays = expandBlueprint(tall, { box: low, report: (issue) => tight.push(issue) });
      expect(tight).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'cushion' }));
      expect(discOf(stays).frame.centre).toEqual(rimOf(stays).frame.centre);
      const none: BlueprintIssue[] = [];
      expandBlueprint(chair(0, 'nothing'), { box: seatBox, report: (issue) => none.push(issue) });
      expect(none).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'cushion' }));
      // The build is fine with it and stays in the box.
      const built = buildBlueprint(chair(-0.12, 'seat'), SEAT_SIZE);
      insideBox(built.bounds, SEAT_SIZE);
      expect(built.issues.filter((i) => i.part === 'cushion')).toEqual([]);
    });
  });

  it('domes a solid panel into a closed lens that bulges dome beyond the slab at its centre, and fits it in the box', () => {
    const frame = frameOf([0, 0.4, 0], [0, 1, 0]);
    const flat = discMesh(frame, 0.2, 0.2, 0.06, 48);
    const domed = discMesh(frame, 0.2, 0.2, 0.06, 48, 0.03);
    expect(domed.indices.length / 3).toBe(discTriangleCount(48, 0.03));
    expect(discTriangleCount(48, 0.03)).toBe(48 * 2 + 2 * 48 * (2 * DOME_RINGS - 1));
    expect(discTriangleCount(48, 0)).toBe(discTriangleCount(48));
    expectClosed(domed);
    expectOutward(domed);
    expectUnitNormals(domed);
    // The flat slab is 60 mm thick; the lens is 60 at its rim and 120 at its centre.
    expect(bounds(flat).max[1]! - bounds(flat).min[1]!).toBeCloseTo(0.06, 6);
    expect(bounds(domed).max[1]!).toBeCloseTo(0.4 + 0.03 + 0.03, 6);
    expect(bounds(domed).min[1]!).toBeCloseTo(0.4 - 0.03 - 0.03, 6);
    expect(bounds(domed).max[0]!).toBeCloseTo(0.2, 6);
    // Halfway out, a face stands three quarters of the dome beyond the slab.
    const half = Array.from({ length: domed.positions.length / 3 }, (_, i) => vertex(domed, i)).filter((p) => Math.abs(Math.hypot(p[0]!, p[2]!) - 0.2 * (3 / DOME_RINGS)) < 1e-6 && p[1]! > 0.4);
    expect(half.length).toBeGreaterThan(0);
    for (const p of half) expect(p[1]).toBeCloseTo(0.4 + 0.03 + 0.03 * (1 - 0.25), 6);

    const cushion = (dome: number, y = 0.2) =>
      blueprint({
        ...bare,
        rings: [ring('edge', { normal: [0, 1, 0], centre: [0, y, 0], radius: 0.17, tube: 0.03 })],
        panels: [panel('cushion', { ring: 'edge', thickness: 0.06, fill: { kind: 'solid', pattern: 'parallel', count: 1, cordRadius: 0.002, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome } })],
      });
    const plain = buildBlueprint(cushion(0), RING_SIZE);
    const plump = buildBlueprint(cushion(0.035), RING_SIZE);
    // A flat cushion is built as before; the plump one is counted, bounded and fitted with its dome.
    expect(expandBlueprint(cushion(0)).find((i) => i.kind === 'disc')).not.toHaveProperty('dome');
    expect(plain.bounds.max[1]! - plain.bounds.min[1]!).toBeCloseTo(0.06, 6);
    expect(plump.bounds.max[1]! - plump.bounds.min[1]!).toBeCloseTo(0.06 + 0.07, 6);
    expect(plump.issues.filter((i) => i.code === 'PART_CLAMPED')).toEqual([]);
    const sides = expandBlueprint(cushion(0)).find((i): i is Extract<Instance, { kind: 'disc' }> => i.kind === 'disc')!.sides;
    expect(plump.triangles).toBe(plain.triangles - discTriangleCount(sides) + discTriangleCount(sides, 0.035));
    // A cushion whose ring lies on the floor has no room for a dome below it: the dome is made lower and that is said.
    const low = buildBlueprint(cushion(0.035, 0.03), RING_SIZE);
    insideBox(low.bounds, RING_SIZE);
    expect(low.issues).toContainEqual(expect.objectContaining({ code: 'PART_CLAMPED', part: 'cushion' }));
  });

  it('reads hubRadius and dome from a draft in millimetres, only for the fills that use them, and 0 when absent', () => {
    const base = structuredClone(BLUEPRINT_EXAMPLE_DRAFT);
    const fillSchema = ((BLUEPRINT_DRAFT_SCHEMA.properties as Record<string, { items: { properties: { fill: { required: string[] } } } }>).panels!.items.properties.fill);
    expect(fillSchema.required).toEqual(expect.arrayContaining(['hubRadius', 'dome']));
    const read = (fill: Record<string, unknown>, over: Record<string, unknown> = {}) => blueprintFromDraft({ ...base, rings: [ringDraft()], panels: [panelDraft({ fill, ...over })] }, SIZE);
    const hubbed = read({ kind: 'cords', layout: 'radial', count: 48, cordRadius: 3, angle: 90, hub: 60, sag: 280, hubRadius: 40, dome: 25 });
    expect(hubbed.notes).toEqual([]);
    expect(hubbed.blueprint!.panels[0]!.fill).toMatchObject({ hubRadius: 0.04, dome: 0 });
    const plump = read({ kind: 'solid', layout: 'parallel', count: 1, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 40, dome: 35 }, { thickness: 60 });
    expect(plump.blueprint!.panels[0]!.fill).toMatchObject({ hubRadius: 0, dome: 0.035 });
    const wild = read({ kind: 'cords', layout: 'radial', count: 8, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 9000, dome: 'x' });
    expect(wild.blueprint!.panels[0]!.fill).toMatchObject({ hubRadius: 0.2, dome: 0 });
    const negative = read({ kind: 'solid', layout: 'parallel', count: 1, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: -5, dome: -5 }, { thickness: 60 });
    expect(negative.blueprint!.panels[0]!.fill).toMatchObject({ hubRadius: 0, dome: 0 });
    // A draft written before them, and a stored blueprint without them, have neither, and build as before.
    const old = read({ kind: 'cords', layout: 'radial', count: 48, cordRadius: 2, angle: 90, hub: 200 });
    expect(old.blueprint!.panels[0]!.fill).toMatchObject({ hubRadius: 0, dome: 0 });
    const stored = JSON.parse(JSON.stringify(old.blueprint)) as { panels: { fill: Record<string, unknown> }[] };
    delete stored.panels[0]!.fill.hubRadius;
    delete stored.panels[0]!.fill.dome;
    const parsed = blueprintSchema.parse(stored);
    expect(parsed.panels[0]!.fill).toMatchObject({ hubRadius: 0, dome: 0 });
    expect(buildBlueprint(parsed, SIZE)).toEqual(buildBlueprint(old.blueprint!, SIZE));
  });

  it('reads hubOpen and restsOn from a draft, only where they apply, and leaves them out when absent', () => {
    const base = structuredClone(BLUEPRINT_EXAMPLE_DRAFT);
    const panelSchema = (BLUEPRINT_DRAFT_SCHEMA.properties as Record<string, { items: { required: string[]; properties: { fill: { required: string[] } } } }>).panels!.items;
    expect(panelSchema.required).toContain('restsOn');
    expect(panelSchema.properties.fill.required).toContain('hubOpen');
    const spokes = { kind: 'cords', layout: 'radial', count: 48, cordRadius: 3, angle: 90, hub: 60, sag: 220, hubRadius: 35, dome: 0, hubOpen: true };
    const cushion = { kind: 'solid', layout: 'parallel', count: 1, cordRadius: 0, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 25, hubOpen: true };
    const read = (restsOn: unknown, over: Record<string, unknown> = {}) =>
      blueprintFromDraft({ ...base, rings: [ringDraft()], panels: [panelDraft({ id: 'Seat Cords', fill: spokes }), panelDraft({ id: 'cushion', ring: null, centre: { x: 750, y: 300, z: 300 }, normal: { x: 0, y: 1, z: 0 }, halfWidth: 200, halfHeight: 200, thickness: 50, fill: cushion, restsOn, ...over })] }, SIZE);
    const made = read('Seat Cords');
    expect(made.notes).toEqual([]);
    expect(made.blueprint!.panels[0]!.fill).toMatchObject({ hubOpen: true });
    // A solid fill has no hub to open.
    expect(made.blueprint!.panels[1]!.fill).not.toHaveProperty('hubOpen');
    expect(made.blueprint!.panels[1]!.restsOn).toBe('seat_cords');
    // Null, an unknown panel, a panel resting on itself and a cords panel that rests are left out, with a note for the wrong ones.
    expect(read(null).blueprint!.panels[1]).not.toHaveProperty('restsOn');
    const unknown = read('sofa');
    expect(unknown.blueprint!.panels[1]).not.toHaveProperty('restsOn');
    expect(unknown.notes).toEqual([expect.stringContaining('restsOn')]);
    expect(read('cushion').blueprint!.panels[1]).not.toHaveProperty('restsOn');
    const cords = blueprintFromDraft({ ...base, rings: [ringDraft()], panels: [panelDraft({ fill: spokes, restsOn: 'weave' })] }, SIZE);
    expect(cords.blueprint!.panels[0]).not.toHaveProperty('restsOn');
    // A draft written before them has neither.
    const old = blueprintFromDraft({ ...base, rings: [ringDraft()], panels: [panelDraft()] }, SIZE);
    expect(old.blueprint!.panels[0]).not.toHaveProperty('restsOn');
    expect(old.blueprint!.panels[0]!.fill).not.toHaveProperty('hubOpen');
  });
});
