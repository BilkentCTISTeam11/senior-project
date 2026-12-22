/**
 * OC-01 — blueprint → meshes. The model decided what the product is made of; this code decides what is allowed:
 * everything is clamped into the declared box, limits are enforced before any geometry is made, and every correction
 * or oddity is reported as an issue (the judge round reads them). Same blueprint and size → identical output.
 */
import { mergeMeshData, type MeshData } from '../extrude';
import { BLUEPRINT_LIMITS, type Blueprint, type BlueprintIssue, type BlueprintSize } from './contracts';
import { expandBlueprint, type Instance } from './expand';
import { MATERIAL_LOOKS } from './materials';
import {
  boxTriangleCount,
  discMesh,
  discTriangleCount,
  ringMesh,
  ringTriangleCount,
  roundExtent,
  frustumMesh,
  frustumTriangleCount,
  roundedBoxMesh,
  splitFrontFaces,
  squareBarMesh,
  squareBarTriangleCount,
  type Point3,
} from './primitives';

export interface BlueprintMeshGroup {
  /** A material id of the blueprint. */
  material: string;
  /** Front faces that take the rectified front photo; their UVs span the declared front rectangle (v down). */
  photo: boolean;
  mesh: MeshData;
}

export interface BlueprintBuild {
  groups: BlueprintMeshGroup[];
  triangles: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  issues: BlueprintIssue[];
  /**
   * The primitives the meshes were made from, as built: clamped into the declared box, duplicates and anything over a
   * limit left out. For checks that measure the built geometry (OC-10a D5); the meshes do not depend on this field.
   */
  instances: Instance[];
}

/** Below this share of a declared dimension the model does not fill its box. */
const UNDERFILL = 0.9;
/** Two primitives closer than this in every coordinate are the same primitive written twice. */
const SAME = 0.002;
/** Faces closer than this lie in one plane and flicker where they overlap. */
const COPLANAR = 0.0005;
const OVERLAP = 0.005;
const FLOOR_GAP = 0.005;
const OFF_CENTRE = 0.02;
const FACES = ['left', 'right', 'bottom', 'top', 'back', 'front'] as const;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const near = (a: Point3, b: Point3, tolerance: number) =>
  Math.abs(a[0] - b[0]) < tolerance && Math.abs(a[1] - b[1]) < tolerance && Math.abs(a[2] - b[2]) < tolerance;

const triangleCost = (instance: Instance): number => {
  if (instance.kind === 'box') {
    const size: Point3 = [instance.max[0] - instance.min[0], instance.max[1] - instance.min[1], instance.max[2] - instance.min[2]];
    return boxTriangleCount(size, instance.bevel);
  }
  if (instance.kind === 'ring') return ringTriangleCount(instance.segments, instance.sides, instance.arc);
  if (instance.kind === 'disc') return discTriangleCount(instance.sides, instance.dome ?? 0);
  return instance.section === 'square'
    ? squareBarTriangleCount(instance.radiusFrom, instance.radiusTo)
    : frustumTriangleCount(instance.radiusFrom, instance.radiusTo, instance.sides);
};

const sameInstance = (a: Instance, b: Instance): boolean => {
  if (a.kind === 'box' && b.kind === 'box') return near(a.min, b.min, SAME) && near(a.max, b.max, SAME);
  if (a.kind === 'frustum' && b.kind === 'frustum') {
    // A sleeve around a bar shares its axis but not its radius: that is two parts, not one written twice.
    if (a.section !== b.section) return false;
    const close = (p: number, q: number) => Math.abs(p - q) < SAME;
    return (
      (near(a.from, b.from, SAME) && near(a.to, b.to, SAME) && close(a.radiusFrom, b.radiusFrom) && close(a.radiusTo, b.radiusTo)) ||
      (near(a.from, b.to, SAME) && near(a.to, b.from, SAME) && close(a.radiusFrom, b.radiusTo) && close(a.radiusTo, b.radiusFrom))
    );
  }
  if (a.kind === 'ring' && b.kind === 'ring') {
    return (
      near(a.frame.centre, b.frame.centre, SAME) &&
      Math.abs(a.radius - b.radius) < SAME &&
      Math.abs((a.radiusV ?? a.radius) - (b.radiusV ?? b.radius)) < SAME &&
      Math.abs(a.tube - b.tube) < SAME &&
      Math.abs(Math.abs(dot(cross(a.frame.u, a.frame.v), cross(b.frame.u, b.frame.v))) - 1) < 1e-6 &&
      Math.abs(a.arc - b.arc) < 1e-6 &&
      (a.arc >= 2 * Math.PI - 1e-9 || near(arcPoint(a, 0), arcPoint(b, 0), SAME) || near(arcPoint(a, 0), arcPoint(b, 1), SAME))
    );
  }
  if (a.kind === 'disc' && b.kind === 'disc') {
    return (
      near(a.frame.centre, b.frame.centre, SAME) &&
      Math.abs(a.thickness - b.thickness) < SAME &&
      Math.abs((a.dome ?? 0) - (b.dome ?? 0)) < SAME &&
      Math.abs(Math.abs(dot(cross(a.frame.u, a.frame.v), cross(b.frame.u, b.frame.v))) - 1) < 1e-6 &&
      Math.abs(a.radiusU - b.radiusU) < SAME &&
      Math.abs(a.radiusV - b.radiusV) < SAME
    );
  }
  return false;
};

const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** A point of a ring's centre line: `t` 0 is the start of its arc, 1 its end. */
const arcPoint = (ring: Extract<Instance, { kind: 'ring' }>, t: number): Point3 => {
  const angle = ring.start + ring.arc * t;
  const { centre: c, u, v } = ring.frame;
  const rv = ring.radiusV ?? ring.radius;
  return [0, 1, 2].map((i) => c[i]! + ring.radius * Math.cos(angle) * u[i]! + rv * Math.sin(angle) * v[i]!) as unknown as Point3;
};
/** The box a ring or a flat disc fills. */
const roundBounds = (instance: Extract<Instance, { kind: 'ring' | 'disc' }>) =>
  instance.kind === 'ring'
    ? roundExtent(instance.frame, instance.radius, instance.radiusV ?? instance.radius, instance.start, instance.arc, { tube: instance.tube, halfThickness: 0 })
    : roundExtent(instance.frame, instance.radiusU, instance.radiusV, 0, 2 * Math.PI, { tube: 0, halfThickness: instance.thickness / 2 + (instance.dome ?? 0) });

/** The face of `a` that lies in the same plane as the same-facing face of `b` and overlaps it, if any. */
function coplanarFace(a: Extract<Instance, { kind: 'box' }>, b: Extract<Instance, { kind: 'box' }>): (typeof FACES)[number] | null {
  for (let axis = 0; axis < 3; axis++) {
    const [p, q] = [(axis + 1) % 3, (axis + 2) % 3];
    const overlap = (i: number) => Math.min(a.max[i]!, b.max[i]!) - Math.max(a.min[i]!, b.min[i]!);
    if (overlap(p) <= OVERLAP || overlap(q) <= OVERLAP) continue;
    if (Math.abs(a.min[axis]! - b.min[axis]!) < COPLANAR) return FACES[axis * 2]!;
    if (Math.abs(a.max[axis]! - b.max[axis]!) < COPLANAR) return FACES[axis * 2 + 1]!;
  }
  return null;
}

/** Builds the meshes of a blueprint inside the declared box. Never throws on a schema-valid blueprint. */
export function buildBlueprint(blueprint: Blueprint, size: BlueprintSize): BlueprintBuild {
  const issues: BlueprintIssue[] = [];
  const low: Point3 = [-size.width / 2, 0, -size.depth / 2];
  const high: Point3 = [size.width / 2, size.height, size.depth / 2];
  const materialIds = blueprint.materials.map((m) => m.id);
  const fallback = materialIds[0]!;
  const reported = new Set<string>();
  const once = (issue: BlueprintIssue) => {
    const key = `${issue.code}:${issue.part ?? ''}`;
    if (reported.has(key)) return;
    reported.add(key);
    issues.push(issue);
  };

  // Rings and panels cannot be cut back like a box: they are moved and shrunk into the box while they are expanded.
  let instances = expandBlueprint(blueprint, { box: { min: low, max: high }, report: once });
  if (instances.length > BLUEPRINT_LIMITS.instances) {
    once({
      code: 'INSTANCE_LIMIT',
      detail: `${instances.length} primitives; the last ${instances.length - BLUEPRINT_LIMITS.instances} were dropped`,
    });
    instances = instances.slice(0, BLUEPRINT_LIMITS.instances);
  }

  // Clamp into the declared box. Only handles may stick out, and only towards the front.
  const kept: Instance[] = [];
  for (const instance of instances) {
    const material = materialIds.includes(instance.material) ? instance.material : fallback;
    if (material !== instance.material) {
      once({ code: 'UNKNOWN_MATERIAL', part: instance.part, detail: `material "${instance.material}" is not declared` });
    }
    const front = high[2] + (instance.role === 'handle' ? BLUEPRINT_LIMITS.handleProtrusion : 0);
    const top: Point3 = [high[0], high[1], front];
    let moved = false;
    const fit = (p: Point3, shrink: Point3 = [0, 0, 0]): Point3 => {
      const q: Point3 = [
        clamp(p[0], low[0] + shrink[0], top[0] - shrink[0]),
        clamp(p[1], low[1] + shrink[1], top[1] - shrink[1]),
        clamp(p[2], low[2] + shrink[2], top[2] - shrink[2]),
      ];
      if (!near(p, q, 1e-6)) moved = true;
      return q;
    };
    let next: Instance;
    let tooSmall: boolean;
    if (instance.kind === 'ring' || instance.kind === 'disc') {
      // Already fitted into the box by the expansion.
      moved = instance.fitted === true;
      tooSmall = false;
      next = { ...instance, material };
    } else if (instance.kind === 'box') {
      const min = fit(instance.min);
      const max = fit(instance.max);
      tooSmall = [0, 1, 2].some((i) => max[i]! - min[i]! < BLUEPRINT_LIMITS.minSize);
      next = { ...instance, material, min, max };
    } else {
      // Keep the body of the bar inside too: shrink the box by the radius across the bar's axis.
      const axis = [instance.to[0] - instance.from[0], instance.to[1] - instance.from[1], instance.to[2] - instance.from[2]];
      const length = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
      const crosses = [0, 1, 2].filter((i) => length > 0 && Math.abs(axis[i]! / length) < 0.5);
      // A bar is no thicker than the box is wide across it (across everything when it runs diagonally).
      const widest = Math.min(...(crosses.length ? crosses : [0, 1, 2]).map((i) => (top[i]! - low[i]!) / 2));
      const radiusFrom = Math.min(instance.radiusFrom, widest);
      const radiusTo = Math.min(instance.radiusTo, widest);
      if (radiusFrom !== instance.radiusFrom || radiusTo !== instance.radiusTo) moved = true;
      const across = (radius: number): Point3 => {
        const s = [0, 1, 2].map((i) => (crosses.includes(i) ? radius : 0));
        return [s[0]!, s[1]!, s[2]!];
      };
      const from = fit(instance.from, across(radiusFrom));
      const to = fit(instance.to, across(radiusTo));
      tooSmall =
        Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) < BLUEPRINT_LIMITS.minSize ||
        Math.max(radiusFrom, radiusTo) < BLUEPRINT_LIMITS.minSize / 2;
      if (instance.fitted === true) moved = true;
      next = { ...instance, material, from, to, radiusFrom, radiusTo };
    }
    if (tooSmall) {
      once({ code: 'PART_DROPPED', part: instance.part, detail: 'outside the declared box or thinner than 1 mm' });
      continue;
    }
    if (moved) once({ code: 'PART_CLAMPED', part: instance.part, detail: 'reached outside the declared box and was cut back' });
    // The same primitive written twice (both legs listed and mirrored too) is built once.
    const piece = next.kind === 'box' && next.cut === true;
    const twin = kept.find((other) => !(piece && other.kind === 'box' && other.cut === true && other.part === next.part) && sameInstance(other, next));
    if (twin) {
      once({ code: 'DUPLICATE_PART', part: instance.part, detail: `repeats ${twin.part === instance.part ? 'itself' : `"${twin.part}"`}; built once` });
      continue;
    }
    kept.push(next);
  }

  // Triangle budget: bevels go first and rings and discs are made coarser, then primitives go from the end.
  let budgeted = kept;
  const cost = (list: readonly Instance[]) => list.reduce((n, i) => n + triangleCost(i), 0);
  if (cost(budgeted) > BLUEPRINT_LIMITS.triangles) {
    budgeted = budgeted.map((i) =>
      i.kind === 'box'
        ? { ...i, bevel: 0 }
        : i.kind === 'ring'
          ? { ...i, segments: Math.max(3, Math.ceil(i.segments / 2)), sides: 6 }
          : i.kind === 'disc'
            ? { ...i, sides: 16 }
            : i,
    );
    once({ code: 'TRIANGLE_BUDGET', detail: `over ${BLUEPRINT_LIMITS.triangles} triangles; bevels were removed and round parts made coarser` });
    while (budgeted.length > 0 && cost(budgeted) > BLUEPRINT_LIMITS.triangles) budgeted = budgeted.slice(0, -1);
  }

  // Two boxes of different parts and materials with same-facing faces in one plane flicker where they overlap
  // (the same material in one plane is one surface: the panels of a carcass).
  const solids = budgeted.filter((i): i is Extract<Instance, { kind: 'box' }> => i.kind === 'box');
  for (let j = 1; j < solids.length; j++) {
    for (let i = 0; i < j; i++) {
      const a = solids[i]!;
      const b = solids[j]!;
      if (a.part === b.part || a.material === b.material) continue;
      const face = coplanarFace(b, a);
      if (face) once({ code: 'COPLANAR_OVERLAP', part: b.part, detail: `its ${face} face lies in the same plane as that of "${a.part}" and overlaps it` });
    }
  }

  const reflective = new Map(blueprint.materials.map((m) => [m.id, MATERIAL_LOOKS[m.preset].reflective]));
  // A photo of a reflective surface shows the room: it is no more a pattern than it is a front.
  for (const m of blueprint.materials) {
    if (m.swatch && MATERIAL_LOOKS[m.preset].reflective) {
      issues.push({ code: 'SWATCH_ON_REFLECTIVE', detail: `material "${m.id}" is reflective and never takes a pattern from a photo` });
    }
  }
  const plain = new Map<string, MeshData[]>();
  const photo = new Map<string, MeshData[]>();
  const push = (map: Map<string, MeshData[]>, material: string, mesh: MeshData) => {
    if (mesh.indices.length === 0) return;
    const list = map.get(material);
    if (list) list.push(mesh);
    else map.set(material, [mesh]);
  };
  const frontWidth = high[0] - low[0];
  const frontHeight = high[1] - low[1];
  // The body is everything but the handles: what stands on the floor and should be centred.
  const body = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const grow = (p: Point3, reach: Point3 = [0, 0, 0]) => {
    for (let i = 0; i < 3; i++) {
      body.min[i] = Math.min(body.min[i]!, p[i]! - reach[i]!);
      body.max[i] = Math.max(body.max[i]!, p[i]! + reach[i]!);
    }
  };
  /** How far the end disc of a bar reaches along each axis: nothing along the bar, its radius across it. */
  const discReach = (from: Point3, to: Point3, radius: number): Point3 => {
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const length = Math.hypot(d[0]!, d[1]!, d[2]!);
    const r = d.map((value) => radius * Math.sqrt(Math.max(0, 1 - (length > 0 ? (value / length) ** 2 : 0))));
    return [r[0]!, r[1]!, r[2]!];
  };
  for (const instance of budgeted) {
    if (instance.kind === 'ring' || instance.kind === 'disc') {
      if (instance.role !== 'handle') {
        const extent = roundBounds(instance);
        grow(extent.min);
        grow(extent.max);
      }
      const mesh =
        instance.kind === 'ring'
          ? ringMesh(instance.frame, instance.radius, instance.tube, instance.start, instance.arc, instance.segments, instance.sides, instance.radiusV ?? instance.radius)
          : discMesh(instance.frame, instance.radiusU, instance.radiusV, instance.thickness, instance.sides, instance.dome ?? 0);
      push(plain, instance.material, mesh);
      continue;
    }
    if (instance.kind === 'frustum') {
      if (instance.role !== 'handle') {
        grow(instance.from, discReach(instance.from, instance.to, instance.radiusFrom));
        grow(instance.to, discReach(instance.from, instance.to, instance.radiusTo));
      }
      const mesh =
        instance.section === 'square'
          ? squareBarMesh(instance.from, instance.to, instance.radiusFrom, instance.radiusTo)
          : frustumMesh(instance.from, instance.to, instance.radiusFrom, instance.radiusTo, instance.sides, instance.alongU === true);
      push(plain, instance.material, mesh);
      continue;
    }
    if (instance.role !== 'handle') {
      grow(instance.min);
      grow(instance.max);
    }
    const mesh = roundedBoxMesh(instance.min, instance.max, instance.bevel);
    const wantsPhoto = instance.photo && blueprint.frontPhoto !== null;
    if (wantsPhoto && reflective.get(instance.material)) {
      once({ code: 'PHOTO_ON_REFLECTIVE', part: instance.part, detail: 'a reflective material never takes the photo texture' });
    }
    if (!wantsPhoto || reflective.get(instance.material)) {
      push(plain, instance.material, mesh);
      continue;
    }
    const { front, rest } = splitFrontFaces(mesh);
    // Project the declared front rectangle onto the front faces; glTF's V runs down the image.
    for (let v = 0; v < front.positions.length / 3; v++) {
      front.uvs[v * 2] = (front.positions[v * 3]! - low[0]) / frontWidth;
      front.uvs[v * 2 + 1] = 1 - (front.positions[v * 3 + 1]! - low[1]) / frontHeight;
    }
    push(photo, instance.material, front);
    push(plain, instance.material, rest);
  }

  const groups: BlueprintMeshGroup[] = [];
  for (const material of materialIds) {
    const a = plain.get(material);
    if (a) groups.push({ material, photo: false, mesh: mergeMeshData(a) });
    const b = photo.get(material);
    if (b) groups.push({ material, photo: true, mesh: mergeMeshData(b) });
  }

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const group of groups) {
    triangles += group.mesh.indices.length / 3;
    for (let i = 0; i < group.mesh.positions.length; i++) {
      const axis = i % 3;
      const value = group.mesh.positions[i]!;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
  if (groups.length === 0) {
    issues.push({ code: 'EMPTY', detail: 'the blueprint builds no geometry' });
    return { groups, triangles: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] }, issues, instances: budgeted };
  }
  const declared = [size.width, size.height, size.depth];
  const built = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const ratios = built.map((extent, i) => extent / declared[i]!);
  if (ratios.some((ratio) => ratio < UNDERFILL)) {
    const text = ratios.map((ratio, i) => `${['width', 'height', 'depth'][i]} ${(ratio * 100).toFixed(0)}%`).join(', ');
    issues.push({ code: 'BOUNDS_UNDERFILLED', detail: `the model fills ${text} of the declared size` });
  }
  if (Number.isFinite(body.min[1]!)) {
    if (body.min[1]! > FLOOR_GAP) {
      issues.push({ code: 'NOT_ON_FLOOR', detail: `the lowest part starts ${(body.min[1]! * 1000).toFixed(0)} mm above the floor` });
    }
    const off = [0, 2].map((i) => (body.min[i]! + body.max[i]!) / 2 / declared[i === 0 ? 0 : 2]!);
    if (off.some((share) => Math.abs(share) > OFF_CENTRE)) {
      const text = off.map((share, i) => `${(share * 100).toFixed(0)}% of the ${i === 0 ? 'width to the right' : 'depth to the front'}`).join(', ');
      issues.push({ code: 'OFF_CENTRE', detail: `the model's centre is ${text} of the box's centre` });
    }
  }
  return { groups, triangles, bounds: { min, max }, issues, instances: budgeted };
}
