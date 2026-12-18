import type { Material, Mesh, Object3D } from 'three';

/** LV-10: pairs are per-render clones. The user's live materials and shared GLTF cache never change. */
const pairs = new WeakMap<Material, { matte: Material; original: Material }>();

export function pairProbeMaterial(matte: Material, original: Material): void {
  const pair = { matte, original };
  pairs.set(matte, pair);
  pairs.set(original, pair);
}

/**
 * The atlas estimates diffuse irradiance on a temporary matte receiver. A camera looking at the same object
 * must see its PBR material. Change bindings only at pass boundaries, including multi-material objects.
 */
export function selectProbeMaterials(root: Object3D, probe: boolean): boolean {
  let changed = false;
  const switchSlot = (m: Material) => {
    const pair = pairs.get(m);
    if (!pair) return m;
    const next = probe ? pair.original : pair.matte;
    if (next !== m) changed = true;
    return next;
  };
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(switchSlot) : switchSlot(mesh.material);
  });
  return changed;
}
