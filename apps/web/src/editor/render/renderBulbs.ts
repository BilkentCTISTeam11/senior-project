import { Box3, type BufferGeometry, type Mesh, type Object3D, Vector3 } from 'three';
import { RENDER_BULBS_MAX, type RenderLight, type RenderLighting, type RenderVec3 } from '@keyif/scene-engine';
import { luminairePart } from '../three/fixtureParts';

/** Authored anchor origins take precedence over inferred surface centres. Blender suffixes are supported. */
export const BULB_NODE = /^bulb(?:[._-]?\d+)?$/i;
const MERGE_DISTANCE_M = 0.012;
const geometryCentres = new WeakMap<BufferGeometry, Map<number, Vector3[]>>();

/** Single-atlas fittings can have several disconnected skins per cup. Retain their already
 * verified local centres on the owned geometry, also shared by the offline render clone. */
export function registerCupCentres(geometry: BufferGeometry, centres: Vector3[]): void {
  geometryCentres.set(geometry, new Map([[-1, centres]]));
}

/**
 * A shared GLB primitive can contain all five cups. Recover disconnected islands by welding coincident seams
 * on a single material slot. Work is bounded and cached in local space, even across model clones / dimmer edits.
 * If the topology is too large or fragmented, return one centre and let the engine's ring handle ambiguity.
 */
export function localCentres(geometry: BufferGeometry, slot: number): Vector3[] {
  let cache = geometryCentres.get(geometry);
  if (!cache) geometryCentres.set(geometry, (cache = new Map()));
  const hit = cache.get(slot);
  if (hit) return hit;
  const pos = geometry.getAttribute('position');
  if (!pos?.count) return [];
  const index = geometry.index;
  const count = index?.count ?? pos.count;
  const result: Vector3[] = [];
  cache.set(slot, result);
  if (count > 180_000 || pos.count > 100_000) {
    if (slot < 0) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox) result.push(geometry.boundingBox.getCenter(new Vector3()));
    }
    return result;
  }
  const ranges = slot < 0 ? [{ start: 0, count }] : geometry.groups.filter((g) => g.materialIndex === slot);
  const point = new Vector3();
  const parent = new Int32Array(pos.count).fill(-1);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const welded = new Map<string, number>();
  const id = (i: number): number => {
    const v = index ? index.getX(i) : i;
    if (!Number.isInteger(v) || v < 0 || v >= pos.count) return -1;
    if (parent[v] !== -1) return root(v);
    point.fromBufferAttribute(pos, v);
    if (!Number.isFinite(point.lengthSq())) return -1;
    const key = Math.round(point.x * 1e5) + ',' + Math.round(point.y * 1e5) + ',' + Math.round(point.z * 1e5);
    const existing = welded.get(key);
    if (existing === undefined) welded.set(key, v);
    parent[v] = existing ?? v;
    return root(v);
  };
  for (const range of ranges) {
    if (!Number.isInteger(range.start) || range.start < 0) return result;
    const end = Math.min(range.start + range.count, count);
    for (let i = range.start; i + 2 < end; i += 3) {
      const a = id(i);
      const b = id(i + 1);
      const c = id(i + 2);
      if (a < 0 || b < 0 || c < 0) return result;
      parent[b] = a;
      parent[c] = a;
    }
  }
  const boxes = new Map<number, Box3>();
  for (let v = 0; v < pos.count; v++) {
    if (parent[v] === -1) continue;
    const key = root(v);
    let box = boxes.get(key);
    if (!box) boxes.set(key, (box = new Box3()));
    box.expandByPoint(point.fromBufferAttribute(pos, v));
  }
  let largest = 0;
  for (const box of boxes.values()) largest = Math.max(largest, box.getSize(point).length());
  for (const box of boxes.values()) {
    if (box.getSize(point).length() >= largest * 0.25) result.push(box.getCenter(new Vector3()));
  }
  // Many tiny disconnected decorative faces do not constitute a measured bulb array.
  if (result.length > RENDER_BULBS_MAX * 4) result.length = 0;
  return result;
}

function unique(points: Vector3[]): RenderVec3[] {
  const found: Vector3[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.lengthSq()) || found.some((p) => p.distanceTo(point) < MERGE_DISTANCE_M)) continue;
    found.push(point);
  }
  return found.map((p) => [p.x, p.y, p.z]);
}

/** Positions in metres, evaluated after the complete placed-item transform including rotation and scale. */
function bulbLayout(group: Object3D): { bulbs: RenderVec3[]; bulbSource: 'GLB' | 'SURFACE' } | null {
  group.updateWorldMatrix(true, true);
  const nodes: Object3D[] = [];
  const meshes: Mesh[] = [];
  group.traverse((o) => {
    if (BULB_NODE.test(o.name)) nodes.push(o);
    if ((o as Mesh).isMesh && o.name !== 'fixture-disc') meshes.push(o as Mesh);
  });
  // Keep the outermost numbered anchor along each single chain. A wrapper over several
  // independently named bulbs is never an emitter, even when the wrapper itself is numbered.
  const parent = new Map<Object3D, Object3D>();
  const children = new Map<Object3D, number>();
  for (const node of nodes) {
    for (let p = node.parent; p && p !== group.parent; p = p.parent) {
      if (!BULB_NODE.test(p.name)) continue;
      parent.set(node, p);
      children.set(p, (children.get(p) ?? 0) + 1);
      break;
    }
  }
  const anchors = nodes.filter((n) => !children.has(n)).map((leaf) => {
    let chosen = leaf;
    for (let p = parent.get(leaf); p && children.get(p) === 1; p = parent.get(p)) {
      if (/\d/.test(p.name)) chosen = p;
    }
    return chosen;
  });
  const points = unique(anchors.map((n) => new Vector3().setFromMatrixPosition(n.matrixWorld)));
  if (points.length >= 2) return { bulbs: points.slice(0, RENDER_BULBS_MAX), bulbSource: 'GLB' };
  const emitting: Vector3[] = [];
  const shades: Vector3[] = [];
  for (const mesh of meshes) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.forEach((material, i) => {
      const role = mesh.userData.inferredOpal ? 'emitter' : luminairePart(mesh.name, material);
      if (role === 'housing' || !mesh.geometry) return;
      const centres = localCentres(mesh.geometry, Array.isArray(mesh.material) ? i : -1);
      for (const centre of centres) (role === 'shade' ? shades : emitting).push(centre.clone().applyMatrix4(mesh.matrixWorld));
    });
  }
  for (const candidates of [unique(emitting), unique(shades)]) {
    if (candidates.length >= 2 && candidates.length <= RENDER_BULBS_MAX) return { bulbs: candidates, bulbSource: 'SURFACE' };
  }
  // A generic wrapper or a single "Glow" at the pivot is not a replacement for five bulbs.
  return points.length === 1 && nodes.length === 1 && /\d/.test(nodes[0]!.name) ? { bulbs: points, bulbSource: 'GLB' } : null;
}

export function glbBulbPoints(group: Object3D): RenderVec3[] | null {
  return bulbLayout(group)?.bulbs ?? null;
}

export function resolveBulbPositions(inventory: readonly RenderLight[], modelOf: (id: string) => Object3D | undefined) {
  return inventory.map((light): RenderLight => {
    if (light.captured || !light.bulbs) return light;
    const group = modelOf(light.id);
    const layout = group ? bulbLayout(group) : null;
    return layout ? { ...light, ...layout } : light;
  });
}

export function withGlbBulbs(lighting: RenderLighting, itemGroups: ReadonlyMap<string, Object3D>): RenderLighting {
  const lights = resolveBulbPositions(lighting.lights, (id) => itemGroups.get(id));
  return lights.some((l, i) => l !== lighting.lights[i]) ? { ...lighting, lights } : lighting;
}
