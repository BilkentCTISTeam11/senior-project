import { Box3, type Mesh, type Object3D, Vector3 } from 'three';
import { RENDER_BULBS_MAX, type RenderLight, type RenderLighting, type RenderVec3 } from '@keyif/scene-engine';

/**
 * LV-9 Faz 1b: where a multi-bulb fixture emits. The engine gives a chandelier a fallback ring (`bulbRing`, bulbSource RING); when the
 * product's model says where its bulbs are, those points win (bulbSource GLB). Catalogue rule (docs/tasks/LV-9-lighting-faz1.md §1b):
 * - name each bulb's node `bulb_01` … `bulb_NN` (an empty or the bulb mesh itself; its origin is the emitting point);
 * - name the emitting materials or meshes `lamp*`, `glass*`, `glow*` or `diffuser*` (they glow and never shadow their own light);
 * - a model without bulb nodes but with two or more `Glow` meshes uses the Glow meshes' centres.
 * At most `RENDER_BULBS_MAX` points (the tracer loops over every light per sample).
 */
export const BULB_NODE = /^bulb[_-]?\d*$/i;
/** LV-9 1b: the meshes of a GLB-bulb fixture that stop shadowing (the rest of the body, arms and canopy, keeps its shadows). */
export const EMITTING_PART = /lamp|bulb|glass|glow|diffuser/i;

const worldPoint = (o: Object3D): RenderVec3 => {
  const p = new Vector3().setFromMatrixPosition(o.matrixWorld);
  return [p.x, p.y, p.z];
};

/** The bulb points a fixture's model carries, or null when it carries none (fewer than two Glow meshes count as none). */
export function glbBulbPoints(group: Object3D): RenderVec3[] | null {
  group.updateWorldMatrix(true, true);
  const nodes: Object3D[] = [];
  group.traverse((o) => {
    if (BULB_NODE.test(o.name)) nodes.push(o);
  });
  // A bulb node inside another bulb node (a mesh under its empty) is the same bulb.
  const outer = nodes.filter((n) => !nodes.some((m) => m !== n && isAncestor(m, n)));
  if (outer.length > 0) return outer.slice(0, RENDER_BULBS_MAX).map(worldPoint);
  const glows: Mesh[] = [];
  group.traverse((o) => {
    if ((o as Mesh).isMesh && o.name === 'Glow') glows.push(o as Mesh);
  });
  if (glows.length < 2) return null;
  return glows.slice(0, RENDER_BULBS_MAX).map((m) => {
    const c = new Box3().setFromObject(m).getCenter(new Vector3());
    return [c.x, c.y, c.z];
  });
}

function isAncestor(a: Object3D, b: Object3D): boolean {
  for (let p = b.parent; p; p = p.parent) if (p === a) return true;
  return false;
}

/** The inventory with each placed multi-bulb fixture's bulbs taken from its model where the model has them. */
export function withGlbBulbs(lighting: RenderLighting, itemGroups: ReadonlyMap<string, Object3D>): RenderLighting {
  let changed = false;
  const lights = lighting.lights.map((light): RenderLight => {
    if (light.captured || !light.bulbs) return light;
    const group = itemGroups.get(light.id);
    const points = group ? glbBulbPoints(group) : null;
    if (!points) return light;
    changed = true;
    return { ...light, bulbs: points, bulbSource: 'GLB' };
  });
  return changed ? { ...lighting, lights } : lighting;
}
