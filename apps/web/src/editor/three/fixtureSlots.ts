import { Box3, BufferGeometry, Color, Float32BufferAttribute, type Material, Matrix3, Mesh, type MeshStandardMaterial, type Object3D, Vector2, Vector3 } from 'three';
import { RENDER_BULBS_MAX } from '@keyif/scene-engine';
import { BULB_NODE, localCentres, registerCupCentres } from '../render/renderBulbs';
import { readMap, texelAt } from './mappedColour';
import { luminairePart } from './fixtureParts';

function geometrySubset(geometry: BufferGeometry, indices: number[]) {
  const vertices = [...new Set(indices)];
  const remap = new Map(vertices.map((v, i) => [v, i]));
  const part = new BufferGeometry();
  part.setIndex(indices.map((v) => remap.get(v)!));
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const size = attribute.itemSize;
    const buffer = new Float32Array(vertices.length * size);
    vertices.forEach((v, i) => {
      for (let c = 0; c < size; c++) buffer[i * size + c] = attribute.getComponent(v, c);
    });
    part.setAttribute(name, new Float32BufferAttribute(buffer, size));
  }
  return part;
}

/**
 * Shadow visibility is per mesh in both Three renderers. An exporter can place glass and metal in
 * different material groups of one mesh. Separate those slots on the instance before cloning its
 * materials, keeping the same scene graph for WebGL, atlas binding and the render clone.
 * Ordinary GLTF primitives, rigs, incomplete draw ranges and unrecognized groups remain untouched.
 */
export function splitFixtureSlots(instance: Object3D): BufferGeometry[] {
  const owned: BufferGeometry[] = [];
  const meshes: Mesh<BufferGeometry, Material[]>[] = [];
  instance.traverse((o) => {
    if (o instanceof Mesh && o.type === 'Mesh' && Array.isArray(o.material) &&
      o.material.length > 1 && o.geometry?.groups.length && !Object.keys(o.geometry.morphAttributes).length) {
      meshes.push(o as Mesh<BufferGeometry, Material[]>);
    }
  });
  for (const mesh of meshes) {
    const { geometry, material } = mesh;
    const position = geometry.getAttribute('position');
    if (!position) continue;
    const count = geometry.index?.count ?? position.count;
    if (geometry.drawRange.start !== 0 || geometry.drawRange.count < count || count > 600_000) continue;
    const slots = new Map<number, number[]>();
    let cursor = 0;
    for (const group of [...geometry.groups].sort((a, b) => a.start - b.start)) {
      const slot = group.materialIndex ?? 0;
      if (!material[slot] || cursor !== group.start || group.count % 3 || group.count <= 0 ||
        cursor + group.count > count) break;
      let indices = slots.get(slot);
      if (!indices) slots.set(slot, (indices = []));
      for (let i = cursor; i < cursor + group.count; i++) indices.push(geometry.index?.getX(i) ?? i);
      cursor += group.count;
    }
    if (cursor !== count || new Set([...slots.keys()].map((i) => luminairePart(mesh.name, material[i]))).size < 2) continue;
    if ([...slots.values()].some((indices) => indices.some((i) => !Number.isInteger(i) || i < 0 || i >= position.count))) continue;

    // Preserve the original transform, named bulb anchor and existing children. Each new child
    // has an identity transform. Compact attributes give correct per-slot bounds and centroids.
    const parent = mesh as Mesh;
    let first = true;
    for (const [slot, indices] of slots) {
      const part = geometrySubset(geometry, indices);
      owned.push(part);
      if (first) {
        first = false;
        parent.geometry = part;
        parent.material = material[slot]!;
      } else {
        const child = new Mesh(part, material[slot]);
        child.name = mesh.name + '-slot-' + slot;
        child.renderOrder = mesh.renderOrder;
        child.layers.mask = mesh.layers.mask;
        parent.add(child);
      }
    }
  }
  return owned;
}

/** A fixture with a single texture may have no named nodes. Accept only a repeated set of
 * similarly spaced, near-level, pale islands around a dark support. A white shade, chrome trim,
 * a central highlight or an unreadable texture alone is never enough to relabel a product. */
function repeatedRing(points: Vector3[]): boolean {
  const n = points.length;
  if (n < 3 || n > RENDER_BULBS_MAX) return false;
  const middle = points.reduce((sum, v) => sum.add(v), new Vector3()).divideScalar(n);
  const offsets = points.map((v) => v.clone().sub(middle));
  const radius = offsets.map((v) => Math.hypot(v.x, v.z));
  const outer = Math.max(...radius);
  if (!(outer > 0) || Math.min(...radius) < outer * 0.58 || offsets.some((v) => Math.abs(v.y) > outer * 0.28)) return false;
  const angles = offsets.map((v) => Math.atan2(v.z, v.x)).sort((a, b) => a - b);
  const spacing = 2 * Math.PI / n;
  return angles.every((a, i) => Math.abs((angles[i + 1] ?? angles[0]! + 2 * Math.PI) - a - spacing) < spacing * 0.45);
}

/** A flared opal cup may have two separate shells and a fragmented inner bulb. A repeated
 * horizontal layout is the evidence for a fitting. Never turn the number of skins into a lamp count. */
function cupLayout(mesh: Mesh, white: number[], inner: number[], dark: number[]) {
  const position = mesh.geometry.getAttribute('position');
  const shells = new BufferGeometry();
  shells.setAttribute('position', position);
  shells.setIndex(white);
  mesh.updateWorldMatrix(true, false);
  const points = localCentres(shells, -1).map((v) => v.clone().applyMatrix4(mesh.matrixWorld));
  shells.dispose();
  if (points.length < 3) return [];
  const size = new Box3().setFromPoints(points).getSize(new Vector3());
  const span = Math.max(size.x, size.z);
  const cups: Vector3[] = [];
  const layers: number[] = [];
  for (const p of points) {
    const i = cups.findIndex((q) => Math.hypot(p.x - q.x, p.z - q.z) < span * 0.05);
    if (i < 0) {
      cups.push(p);
      layers.push(1);
    } else {
      if (Math.abs(cups[i]!.y - p.y) > span * 0.18 || layers[i]! >= 3) return [];
      layers[i] = layers[i]! + 1;
      cups[i]!.lerp(p, 1 / layers[i]!);
    }
  }
  if (!repeatedRing(cups)) return [];

  // Partition by the nearest cup, keeping stray bright highlights on the housing. Use the
  // emitting core's own bounds when present in every cup, otherwise use the white glass bounds.
  let spacing = Infinity;
  for (const p of cups) for (const q of cups) {
    if (p !== q) spacing = Math.min(spacing, Math.hypot(p.x - q.x, p.z - q.z));
  }
  const corners = [new Vector3(), new Vector3(), new Vector3()];
  const collect = (indices: number[]) => {
    const boxes = cups.map(() => new Box3());
    let kept = 0;
    for (let i = 0; i < indices.length; i += 3) {
      for (let j = 0; j < 3; j++) corners[j]!.fromBufferAttribute(position, indices[i + j]!).applyMatrix4(mesh.matrixWorld);
      const index = cups.findIndex((p) => corners.every((v) =>
        Math.abs(p.y - v.y) < spacing * 0.7 && (p.x - v.x) ** 2 + (p.z - v.z) ** 2 < (spacing * 0.49) ** 2));
      if (index < 0) dark.push(indices[i]!, indices[i + 1]!, indices[i + 2]!);
      else {
        for (const v of corners) boxes[index]!.expandByPoint(v);
        for (let j = 0; j < 3; j++) indices[kept++] = indices[i + j]!;
      }
    }
    indices.length = kept;
    return boxes;
  };
  const glass = collect(white);
  if (glass.some((b) => b.isEmpty())) return [];
  const bulbs = collect(inner);
  const bounds = bulbs.every((b) => !b.isEmpty() && b.getSize(size).length() > spacing * 0.04) ? bulbs : glass;
  const centres = bounds.map((box) => box.getCenter(new Vector3()));
  if (!repeatedRing(centres) || mesh.matrixWorld.determinant() === 0) return [];
  return centres.map((centre) => mesh.worldToLocal(centre));
}

export function inferChandelierCups(instance: Object3D): BufferGeometry[] {
  const meshes: Mesh[] = [];
  let anchored = false;
  instance.traverse((node) => {
    if (BULB_NODE.test(node.name)) anchored = true;
    if (node instanceof Mesh) meshes.push(node);
  });
  if (anchored || meshes.length !== 1) return [];
  const mesh = meshes[0]!;
  if (mesh.type !== 'Mesh' || Array.isArray(mesh.material) || Object.keys(mesh.geometry.morphAttributes).length) return [];
  const material = mesh.material as MeshStandardMaterial;
  const map = material.map;
  if (!material.isMeshStandardMaterial || !map || map.channel !== 0 ||
    luminairePart(mesh.name, material, true) !== 'housing' || (material.metalness >= 0.5 && !material.metalnessMap)) return [];
  const source = mesh.geometry;
  const uv = source.getAttribute('uv');
  const pos = source.getAttribute('position');
  const count = source.index?.count ?? pos?.count ?? 0;
  if (!pos || !uv || uv.count !== pos.count || !count || count > 180_000 || count % 3 ||
      source.drawRange.start || source.drawRange.count < count) return [];
  const colour = readMap(map);
  if (!colour) return [];
  const metallic = material.metalnessMap;
  const metal = metallic && metallic.channel === 0 ? readMap(metallic) : null;
  if (material.metalness >= 0.5 && !metal) return [];
  const texturePoint = new Vector2();
  const matrix = new Matrix3();
  const pixel = new Color();
  const mask = material.emissiveMap;
  const emission = mask?.channel === 0 ? readMap(mask) : null;
  const inner: number[] = [];
  const white: number[] = [];
  const dark: number[] = [];
  let darkTriangles = 0;
  const vertex = (i: number) => source.index?.getX(i) ?? i;
  for (let i = 0; i < count; i += 3) {
    const a = vertex(i);
    const b = vertex(i + 1);
    const c = vertex(i + 2);
    if (Math.min(a, b, c) < 0 || Math.max(a, b, c) >= pos.count || !Number.isInteger(a + b + c)) return [];
    texturePoint.set((uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3, (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3);
    texelAt(map, colour, texturePoint, matrix, pixel).multiply(material.color);
    const low = Math.min(pixel.r, pixel.g, pixel.b);
    const high = Math.max(pixel.r, pixel.g, pixel.b);
    if (high < 0.2) darkTriangles++;
    const pale = low > 0.26 && low >= high * 0.62;
    const metalness = metallic && metal ? material.metalness * texelAt(metallic, metal, texturePoint, matrix, pixel).b : material.metalness;
    if (mask && emission) texelAt(mask, emission, texturePoint, matrix, pixel);
    const lit = mask && emission && Math.max(pixel.r, pixel.g, pixel.b) > 0.05;
    (lit ? inner : pale && metalness < 0.45 ? white : dark).push(a, b, c);
  }
  if (white.length < 36 || darkTriangles < 4 || dark.length < count * 0.05) return [];
  const centres = cupLayout(mesh, white, inner, dark);
  if (!centres.length) return [];
  const opal = geometrySubset(source, white.concat(inner));
  registerCupCentres(opal, centres);
  const housing = geometrySubset(source, dark);
  mesh.geometry = housing;
  mesh.userData.inferredHousing = true;
  const child = new Mesh(opal, material);
  child.name = 'inferred-opal-cups';
  child.userData.inferredOpal = true;
  child.renderOrder = mesh.renderOrder;
  child.layers.mask = mesh.layers.mask;
  mesh.add(child);
  return [housing, opal];
}
