import { Box3, Color, type Material, type Mesh, type Object3D, Vector3 } from 'three';
import type { CapturedObject } from '@keyif/scene-schema';

interface MaterialVariant {
  materials: Map<Material, Material>;
  references: number;
  cached: boolean;
  disposed: boolean;
}
interface PreparedTemplate {
  source: Object3D;
  bounds: Box3;
  colours: Map<string, MaterialVariant>;
}
const templates = new Map<string, PreparedTemplate>();
const materialLru = new Map<MaterialVariant, { template: PreparedTemplate; colour: string }>();
const MATERIAL_CACHE_LIMIT = 64;
const noRaycast = () => null;

function disposeUnused(variant: MaterialVariant) {
  if (variant.cached || variant.references || variant.disposed) return;
  for (const material of variant.materials.values()) material.dispose();
  variant.disposed = true;
}
function evict(variant: MaterialVariant) {
  const owner = materialLru.get(variant);
  owner?.template.colours.delete(owner.colour);
  materialLru.delete(variant);
  variant.cached = false;
  disposeUnused(variant);
}
/** Colours enter/leave Three's linear space only at the boundary of the sRGB mix. */
export function desaturateCapturedColour(colour: Color): Color {
  return colour
    .clone()
    .convertLinearToSRGB()
    .lerp(new Color().setRGB(128 / 255, 128 / 255, 128 / 255), 0.2)
    .convertSRGBToLinear();
}

/** Bounds are measured once; the global colour LRU holds at most 64 variants. */
export function prepareCapturedProxy(id: string, source: Object3D, colour?: string) {
  let entry = templates.get(id);
  if (!entry || entry.source !== source) {
    if (entry) for (const variant of [...entry.colours.values()]) evict(variant);
    entry = { source, bounds: new Box3().setFromObject(source), colours: new Map() };
    templates.set(id, entry);
  }
  const size = entry.bounds.getSize(new Vector3());
  if (![size.x, size.y, size.z].every((axis) => Number.isFinite(axis) && axis > 0))
    throw new Error('Unmeasurable proxy');
  const colourKey = colour ?? '';
  let variant = entry.colours.get(colourKey);
  if (!variant) {
    const materials = new Map<Material, Material>();
    const originals = new Set<Material>();
    source.traverse((node) => {
      const mesh = node as Mesh;
      if (mesh.isMesh)
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
          originals.add(material);
    });
    const hasTint = [...originals].some((material) => material.name === 'Tint');
    for (const material of originals) {
      const clone = material.clone() as Material & { color?: Color };
      clone.opacity = 1;
      clone.transparent = false;
      clone.depthWrite = true;
      // GLTFLoader represents MASK via alphaTest; preserve that explicit cutout.
      clone.alphaTest = material.alphaTest > 0 ? material.alphaTest : 0;
      if (clone.color) {
        if (colour && (!hasTint || material.name === 'Tint')) clone.color.set(colour);
        clone.color.copy(desaturateCapturedColour(clone.color));
      }
      materials.set(material, clone);
    }
    variant = { materials, references: 0, cached: true, disposed: false };
    entry.colours.set(colourKey, variant);
  }
  materialLru.delete(variant);
  materialLru.set(variant, { template: entry, colour: colourKey });
  while (materialLru.size > MATERIAL_CACHE_LIMIT) evict(materialLru.keys().next().value!);
  const selectedVariant = variant;
  const scene = source.clone(true);
  scene.traverse((node) => {
    node.raycast = noRaycast;
    node.castShadow = false;
    const mesh = node as Mesh;
    if (mesh.isMesh)
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map((material) => selectedVariant.materials.get(material)!)
        : selectedVariant.materials.get(mesh.material)!;
  });
  return {
    scene,
    bounds: entry.bounds,
    // Evicted clones still used by mounted objects are disposed after their last instance unmounts.
    retain: () => {
      selectedVariant.disposed = false;
      selectedVariant.references++;
      return () => {
        selectedVariant.references--;
        disposeUnused(selectedVariant);
      };
    },
  };
}

/** Translate the measured box to bottom-centre before the enclosing captured yaw rotation. */
export function fitCapturedProxy(
  bounds: Box3,
  object: Pick<CapturedObject, 'width' | 'height' | 'depth'>,
) {
  const size = bounds.getSize(new Vector3());
  const centre = bounds.getCenter(new Vector3());
  const scale: [number, number, number] = [
    object.width / size.x,
    object.height / size.y,
    object.depth / size.z,
  ];
  const position: [number, number, number] = [
    -centre.x * scale[0],
    -bounds.min.y * scale[1],
    -centre.z * scale[2],
  ];
  return { scale, position };
}

/**
 * M9-1c: which model a captured object shows. A server-built `generatedModel.url` wins over the proxy template; the proxy
 * template (then the plain box) is also the fallback when the generated GLB fails to load.
 */
export type CapturedModelChoice =
  | { kind: 'generated'; url: string; fit: 'UNIFORM' | 'BOX' }
  | { kind: 'template' }
  | { kind: 'box' };
export function chooseCapturedModel(
  object: Pick<CapturedObject, 'generatedModel'>,
  template: unknown,
): CapturedModelChoice {
  const generated = object.generatedModel;
  if (generated?.url) return { kind: 'generated', url: generated.url, fit: generated.fit };
  return template ? { kind: 'template' } : { kind: 'box' };
}

/**
 * Placement of a generated GLB inside the enclosing captured-yaw group. BOX stretches to the captured box (existing
 * non-uniform fit). UNIFORM keeps the GLB's own proportions: the offline tool already scaled it uniformly to the
 * captured box's dominant axis, so the scale is exactly 1 and only the bottom-centre translation is applied.
 */
export function fitGeneratedModel(
  bounds: Box3,
  object: Pick<CapturedObject, 'width' | 'height' | 'depth'>,
  fit: 'UNIFORM' | 'BOX',
) {
  if (fit === 'BOX') return fitCapturedProxy(bounds, object);
  const centre = bounds.getCenter(new Vector3());
  const scale: [number, number, number] = [1, 1, 1];
  const position: [number, number, number] = [-centre.x, -bounds.min.y, -centre.z];
  return { scale, position };
}

/** Clone a generated GLB scene for one object: shared materials (textures are baked), no picking. */
export function prepareGeneratedModel(source: Object3D) {
  const bounds = new Box3().setFromObject(source);
  const size = bounds.getSize(new Vector3());
  if (![size.x, size.y, size.z].every((axis) => Number.isFinite(axis) && axis > 0))
    throw new Error('Unmeasurable generated model');
  const scene = source.clone(true);
  scene.traverse((node) => {
    node.raycast = noRaycast;
    node.castShadow = false;
  });
  return { scene, bounds };
}

/** Dev-only load timing: a suspended component remounts, so the clock is module-level, started once per url. */
const generatedLoadStart = new Map<string, number>();
export function startGeneratedLoadClock(url: string): void {
  if (!generatedLoadStart.has(url)) generatedLoadStart.set(url, performance.now());
}
export function generatedLoadElapsedMs(url: string): number {
  const start = generatedLoadStart.get(url);
  generatedLoadStart.delete(url);
  return start === undefined ? 0 : Math.round(performance.now() - start);
}
