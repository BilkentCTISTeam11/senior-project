import {
  MeshDepthMaterial,
  MeshDistanceMaterial,
  Vector4,
  type Intersection,
  type Material,
  type Mesh,
  type Object3D,
  type Raycaster,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { RECESS_MAX_CUTOUTS, recessMaskContainsPoint, type RecessCutout } from '@keyif/scene-engine';

/**
 * CV2-09b2: per-instance shader discard for depth-1 rectangular openings. The cutout descriptors come from 09a2's
 * `recessCutoutsByHost` through the 09b1 selector; nothing here orders, slices or decides policy. The discard
 * predicate is `recessMaskContainsPoint` translated one to one (inclusive edges, no extra epsilon), and CPU picking
 * calls that very function. No stencil, clipping planes, CSG or host GLB edits: the host geometry stays intact.
 */

/** Part of every patched program's cache key; the cutout count and poses are uniforms, never part of the key. */
export const RECESS_PROGRAM_KEY = `recess-mask-v1-${RECESS_MAX_CUTOUTS}`;

/** Per-instance uniform objects: owned by one host instance, shared only by that instance's own materials. */
export interface RecessUniforms {
  count: { value: number };
  /** Per opening: cx, cz, hx, hz. */
  a: { value: Vector4[] };
  /** Per opening: cos(rotationY), sin(rotationY), yMin, yMax. */
  b: { value: Vector4[] };
}

export interface RecessState {
  uniforms: RecessUniforms;
  /** What CPU picking filters against; always the cutouts last written to the uniforms. */
  cutouts: readonly RecessCutout[];
  /** Depth/distance materials created or cloned for this instance; disposed with it. */
  owned: Material[];
  /** Mesh materials the patch cannot be applied to; the caller refuses to show an uncut bowl. */
  unsupported: number;
  /** Programs whose shader text did not contain the expected anchor (never expected for built-in materials). */
  patchFailures: number;
}

export function createRecessState(): RecessState {
  const vectors = () => Array.from({ length: RECESS_MAX_CUTOUTS }, () => new Vector4());
  return {
    uniforms: { count: { value: 0 }, a: { value: vectors() }, b: { value: vectors() } },
    cutouts: [],
    owned: [],
    unsupported: 0,
    patchFailures: 0,
  };
}

/**
 * Write the descriptors into the uniform arrays in place (no allocation). The caller passes exactly the cutouts
 * the feed returned; the capacity of the fixed arrays is the engine's cap, so a longer list is a caller bug and
 * is not drawn at all rather than truncated here.
 */
export function writeRecessCutouts(state: RecessState, cutouts: readonly RecessCutout[]): boolean {
  if (cutouts.length > RECESS_MAX_CUTOUTS) {
    state.cutouts = [];
    state.uniforms.count.value = 0;
    return false;
  }
  state.cutouts = cutouts;
  state.uniforms.count.value = cutouts.length;
  for (let i = 0; i < cutouts.length; i++) {
    const cutout = cutouts[i]!;
    state.uniforms.a.value[i]!.set(cutout.cx, cutout.cz, cutout.hx, cutout.hz);
    state.uniforms.b.value[i]!.set(Math.cos(cutout.rotationY), Math.sin(cutout.rotationY), cutout.yMin, cutout.yMax);
  }
  return true;
}

/**
 * The shader predicate evaluated on the CPU from the packed uniform values, in the same operation order as the
 * GLSL below. Used by the shared truth-table test to pin GLSL and `recessMaskContainsPoint` to one definition.
 */
export function packedMaskContains(a: Vector4, b: Vector4, x: number, y: number, z: number): boolean {
  if (y < b.z || y > b.w) return false;
  const dx = x - a.x;
  const dz = z - a.y;
  return Math.abs(dx * b.x - dz * b.y) <= a.z && Math.abs(dx * b.y + dz * b.x) <= a.w;
}

const FRAGMENT_DECLARATIONS = `varying vec3 vRecessWorld;
uniform int uRecessCount;
uniform vec4 uRecessA[${RECESS_MAX_CUTOUTS}];
uniform vec4 uRecessB[${RECESS_MAX_CUTOUTS}];
`;

/** Translation of `recessMaskContainsPoint`: band test, then the rotated-rectangle test, inclusive. */
export const RECESS_DISCARD_GLSL = `for ( int recessIndex = 0; recessIndex < ${RECESS_MAX_CUTOUTS}; recessIndex ++ ) {
	if ( recessIndex >= uRecessCount ) break;
	vec4 recessA = uRecessA[ recessIndex ];
	vec4 recessB = uRecessB[ recessIndex ];
	if ( vRecessWorld.y < recessB.z || vRecessWorld.y > recessB.w ) continue;
	float recessDx = vRecessWorld.x - recessA.x;
	float recessDz = vRecessWorld.z - recessA.y;
	if ( abs( recessDx * recessB.x - recessDz * recessB.y ) <= recessA.z && abs( recessDx * recessB.y + recessDz * recessB.x ) <= recessA.w ) discard;
}
`;

/**
 * The varying is generated here from the transformed (skinned/morphed) position and the real model matrix, so it
 * does not depend on Three's conditional `worldPosition` defines and carries nested GLTF node transforms.
 */
const VERTEX_BODY = `
vec4 recessLocal = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	recessLocal = batchingMatrix * recessLocal;
#endif
#ifdef USE_INSTANCING
	recessLocal = instanceMatrix * recessLocal;
#endif
vRecessWorld = ( modelMatrix * recessLocal ).xyz;
`;

const MAIN = 'void main() {';
const PROJECT_VERTEX = '#include <project_vertex>';

/** Splice the discard into a program's shader sources; returns false (sources untouched) when an anchor is absent. */
export function patchRecessShader(
  shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> },
  uniforms: RecessUniforms,
): boolean {
  if (!shader.vertexShader.includes(MAIN) || !shader.vertexShader.includes(PROJECT_VERTEX) || !shader.fragmentShader.includes(MAIN))
    return false;
  shader.uniforms.uRecessCount = uniforms.count;
  shader.uniforms.uRecessA = uniforms.a;
  shader.uniforms.uRecessB = uniforms.b;
  shader.vertexShader = shader.vertexShader
    .replace(MAIN, `varying vec3 vRecessWorld;\n${MAIN}`)
    .replace(PROJECT_VERTEX, `${PROJECT_VERTEX}${VERTEX_BODY}`);
  shader.fragmentShader = FRAGMENT_DECLARATIONS + shader.fragmentShader.replace(MAIN, `${MAIN}\n${RECESS_DISCARD_GLSL}`);
  return true;
}

type Compile = (parameters: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
type CacheKey = () => string;
const hooked = new WeakSet<Material>();

/**
 * Compose the discard with whatever hook/cache key the material already carries. The previous callbacks are read
 * here, before anything replaces them, and the previous cache key is evaluated against the previous hook so the
 * composed signature is `previous | recess` and never depends on the wrapper's own source text.
 */
function hookMaterial(material: Material, state: RecessState): void {
  if (hooked.has(material)) return;
  hooked.add(material);
  const previousCompile = material.onBeforeCompile as Compile;
  const previousKey = material.customProgramCacheKey as CacheKey;
  material.onBeforeCompile = (parameters, renderer) => {
    previousCompile.call(material, parameters, renderer);
    if (!patchRecessShader(parameters as never, state.uniforms)) state.patchFailures++;
  };
  material.customProgramCacheKey = () => {
    const current = material.onBeforeCompile;
    material.onBeforeCompile = previousCompile as Material['onBeforeCompile'];
    try {
      return `${previousKey.call(material)}|${RECESS_PROGRAM_KEY}`;
    } finally {
      material.onBeforeCompile = current;
    }
  };
  material.needsUpdate = true;
}

const SUPPORTED = [
  'isMeshStandardMaterial',
  'isMeshPhysicalMaterial',
  'isMeshBasicMaterial',
  'isMeshLambertMaterial',
  'isMeshPhongMaterial',
  'isMeshToonMaterial',
  'isMeshMatcapMaterial',
  'isMeshNormalMaterial',
] as const;
/** Built-in mesh materials share Three's chunk layout; a hand-written ShaderMaterial does not, so it is refused. */
export const isRecessSupportedMaterial = (material: Material): boolean =>
  SUPPORTED.some((flag) => (material as unknown as Record<string, unknown>)[flag] === true);

/**
 * An owned shadow-pass material carrying the discard. An existing custom one is cloned (its own hook and cache
 * key captured first, because `Material.clone` does not guarantee callbacks) and then composed; otherwise a
 * default depth/distance material is created, exactly what Three would have used for this mesh.
 */
function ownedShadowMaterial(existing: Material | undefined, kind: 'depth' | 'distance', state: RecessState): Material {
  let material: Material;
  if (existing) {
    const compile = existing.onBeforeCompile;
    const key = existing.customProgramCacheKey;
    material = existing.clone();
    material.onBeforeCompile = compile;
    material.customProgramCacheKey = key;
  } else material = kind === 'depth' ? new MeshDepthMaterial() : new MeshDistanceMaterial();
  hookMaterial(material, state);
  state.owned.push(material);
  return material;
}

const filtered = new WeakMap<Object3D, () => void>();

/**
 * How a raycast hit is tested against an opening. `band` is exactly the geometry the shader hides (the real triangles
 * of the host). `above` is for the stand-in boxes (touch hit box, proxy meshes): their top is the bounding-box height,
 * which can be higher than the opening's support top (backsplash, upstand), so any hit over the opening's rectangle at or
 * above the band floor is dropped, with no upper bound. Both reuse the 09a2 rectangle math.
 */
export type RecessPickMode = 'band' | 'above';

export function recessOpeningHit(cutout: RecessCutout, point: { x: number; y: number; z: number }, mode: RecessPickMode): boolean {
  if (mode === 'band') return recessMaskContainsPoint(cutout, point);
  if (point.y < cutout.yMin) return false;
  // Same rectangle test, with the height clamped into the band so only the XZ rectangle decides.
  return recessMaskContainsPoint(cutout, { x: point.x, y: Math.min(point.y, cutout.yMax), z: point.z });
}

/**
 * Drop host intersections that fall in an opening, so the recessed guest behind it can be picked. `cutouts()` is read at
 * every raycast. Returns the restore function, which leaves the object exactly as it was (an own `raycast` is put back,
 * an inherited one is not shadowed by a leftover own property).
 */
export function filterRecessRaycast(object: Object3D, cutouts: () => readonly RecessCutout[], mode: RecessPickMode = 'band'): () => void {
  filtered.get(object)?.();
  const hadOwn = Object.prototype.hasOwnProperty.call(object, 'raycast');
  const original = object.raycast;
  object.raycast = function (this: Object3D, raycaster: Raycaster, intersects: Intersection[]) {
    const active = cutouts();
    if (active.length === 0) {
      original.call(this, raycaster, intersects);
      return;
    }
    const start = intersects.length;
    original.call(this, raycaster, intersects);
    let keep = start;
    for (let index = start; index < intersects.length; index++) {
      const hit = intersects[index]!;
      if (!active.some((cutout) => recessOpeningHit(cutout, hit.point, mode))) intersects[keep++] = hit;
    }
    intersects.length = keep;
  };
  const restore = () => {
    if (hadOwn) object.raycast = original;
    else delete (object as Partial<Pick<Object3D, 'raycast'>>).raycast;
    filtered.delete(object);
  };
  filtered.set(object, restore);
  return restore;
}

/**
 * Whether the static lamp shadow maps need re-rendering after a cutout write. Pose-only changes while a drag or a
 * pick preview is moving are skipped (touch lamp maps are cube-map passes; Lights.tsx refreshes once when the drag
 * ends, and a confirmed preview changes the scene). First write, any change of the opening count (add, delete, undo,
 * cancel, preview appearing or leaving) and every change outside a drag/pick refresh at once.
 */
export function shouldRefreshLampShadows(change: { first: boolean; countChanged: boolean; dragging: boolean; picking: boolean }): boolean {
  return change.first || change.countChanged || !(change.dragging || change.picking);
}

export interface RecessInstall {
  /** Disposes the owned depth/distance materials and restores the picking; shared geometry/textures are never touched. */
  dispose(): void;
}

/**
 * Install the discard on every mesh below `root` (the root itself included): its colour materials (arrays too), owned
 * depth/distance materials for the shadow passes and the CPU raycast filter. `root`'s materials must already be
 * per-instance clones; unsupported material types are counted in `state.unsupported` and left untouched.
 */
export function installRecessMasks(root: Object3D, state: RecessState, options: { pick?: RecessPickMode } = {}): RecessInstall {
  const restores: (() => void)[] = [];
  const originals = new Map<Mesh, { depth: Material | undefined; distance: Material | undefined }>();
  const meshes: Mesh[] = [];
  root.traverse((object) => {
    if ((object as Mesh).isMesh) meshes.push(object as Mesh);
  });
  state.unsupported = 0;
  for (const mesh of meshes) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let supported = true;
    for (const material of materials) {
      if (!material || !isRecessSupportedMaterial(material)) {
        state.unsupported++;
        supported = false;
      }
    }
    if (!supported) continue;
    for (const material of materials) hookMaterial(material, state);
    if (mesh.castShadow) {
      originals.set(mesh, { depth: mesh.customDepthMaterial as Material | undefined, distance: mesh.customDistanceMaterial as Material | undefined });
      mesh.customDepthMaterial = ownedShadowMaterial(mesh.customDepthMaterial, 'depth', state);
      mesh.customDistanceMaterial = ownedShadowMaterial(mesh.customDistanceMaterial, 'distance', state) as MeshDistanceMaterial;
    }
    restores.push(filterRecessRaycast(mesh, () => state.cutouts, options.pick ?? 'band'));
  }
  return {
    dispose() {
      for (const restore of restores) restore();
      // A custom shadow material the mesh arrived with is put back; one we created is dropped.
      for (const [mesh, original] of originals) {
        mesh.customDepthMaterial = original.depth as never;
        mesh.customDistanceMaterial = original.distance as never;
      }
      for (const material of state.owned) material.dispose();
      state.owned.length = 0;
    },
  };
}

/** The materials of every mesh below `root`, flattened; used to dispose per-instance clones. */
export function materialsOf(root: Object3D): Material[] {
  const found = new Set<Material>();
  root.traverse((object) => {
    const material = (object as Mesh).material as Material | Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => found.add(m));
    else if (material) found.add(material);
  });
  return [...found];
}
