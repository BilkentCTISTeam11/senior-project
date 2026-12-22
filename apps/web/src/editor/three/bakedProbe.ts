import { type Material, ShaderChunk, Vector3, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from 'three';

/**
 * S7-07b — the live side of the baked reflection probe: a shader patch on the bound PBR materials.
 *
 * - §8 B2: the hook is installed once per material and never removed. It wraps (does not replace) the material's existing
 *   `onBeforeCompile` / `customProgramCacheKey` (edge band, glass Fresnel, recess, LED glow, storage light) and reads a module
 *   `WeakMap` gate: while a material is bound its key is `previous|baked-probe-v1` and its program carries the patches;
 *   unbound, the key is exactly the previous one and the hook adds nothing. Binding only flips the gate and sets
 *   `needsUpdate`; the flag never lives in `userData` (`Material.copy` would copy it).
 * - §8 S1: under `USE_LIGHTMAP` the diffuse IBL is weighted by metalness after `lights_fragment_maps` (the lightmap is the
 *   diffuse; zeroing it would also kill the multiscatter specular of rough metals).
 * - §8 S2: glass and transmissive materials get a specular-only define (own key suffix): no diffuse IBL at all.
 * - §8 S3/S4: the reflection vector is box-projected on an oriented box (yaw about +Y), inserted after the unique anchor in
 *   `envmap_physical_pars_fragment`. World position comes from `vViewPosition`; no varying is added. Near-zero ray
 *   components are guarded. A fragment outside the box is clamped onto it (review: no seam at the boundary; the spec's
 *   5 cm fallback to the unprojected vector is replaced).
 */

/** Part of the program cache key: bump when the GLSL below changes. */
export const BAKED_PROBE_PROGRAM_KEY = 'baked-probe-v1';
/** S2: extra key part of the specular-only (glass) variant. */
export const BAKED_PROBE_SPECULAR_KEY = 'specular-only';
/** S2: the define that turns the diffuse IBL off entirely. */
export const BAKED_PROBE_SPECULAR_DEFINE = 'BAKED_PROBE_SPECULAR_ONLY';

/** The anchors the patch splices at, in three r186's sources. A test pins them so an upgrade fails loudly. */
export const BAKED_PROBE_ANCHORS = {
  lightsMaps: '#include <lights_fragment_maps>',
  envmapPars: '#include <envmap_physical_pars_fragment>',
  reflect: 'reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );',
} as const;

const MARKER = '// S7-07b baked probe';

/** S1/S2: appended after `#include <lights_fragment_maps>`. */
export const BAKED_PROBE_DIFFUSE_GLSL = `${MARKER}: diffuse IBL
#if defined( ${BAKED_PROBE_SPECULAR_DEFINE} )
	iblIrradiance = vec3( 0.0 );
#elif defined( USE_LIGHTMAP ) && defined( STANDARD )
	iblIrradiance *= material.metalness;
#endif
`;

/** S3/S4: uniforms and the projection, placed before the (inlined) `envmap_physical_pars_fragment` chunk. */
export const BAKED_PROBE_PARS_GLSL = `${MARKER}: box projection
uniform vec3 bakedProbePos;
uniform vec3 bakedProbeBoxCenter;
uniform vec3 bakedProbeBoxHalf;
uniform float bakedProbeYaw;
vec3 bakedProbeToBox( const in vec3 v, const in float c, const in float s ) {
	return vec3( c * v.x + s * v.z, v.y, - s * v.x + c * v.z );
}
vec3 bakedProbeProject( const in vec3 dirWorld ) {
	vec3 worldPos = cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;
	float c = cos( bakedProbeYaw );
	float s = sin( bakedProbeYaw );
	// Clamped into the box (review): a fragment just outside it (a reveal, a skirting face) projects from the box face
	// instead of switching to the unprojected direction, so there is no seam at the box boundary.
	vec3 p = clamp( bakedProbeToBox( worldPos - bakedProbeBoxCenter, c, s ), - bakedProbeBoxHalf, bakedProbeBoxHalf );
	vec3 r = bakedProbeToBox( dirWorld, c, s );
	vec3 bound = mix( - bakedProbeBoxHalf, bakedProbeBoxHalf, step( 0.0, r ) );
	vec3 tAxis = vec3( 1.0e6 );
	if ( abs( r.x ) > 1.0e-5 ) tAxis.x = ( bound.x - p.x ) / r.x;
	if ( abs( r.y ) > 1.0e-5 ) tAxis.y = ( bound.y - p.y ) / r.y;
	if ( abs( r.z ) > 1.0e-5 ) tAxis.z = ( bound.z - p.z ) / r.z;
	float tHit = max( min( min( tAxis.x, tAxis.y ), tAxis.z ), 0.0 );
	vec3 q = p + r * tHit - bakedProbeToBox( bakedProbePos - bakedProbeBoxCenter, c, s );
	float qLength = length( q );
	if ( qLength < 1.0e-4 ) return dirWorld;
	q /= qLength;
	return vec3( c * q.x - s * q.z, q.y, s * q.x + c * q.z );
}
`;

/** S3: the one line inserted after the reflect anchor (the vector is in world space there). */
export const BAKED_PROBE_PROJECT_LINE = 'reflectVec = bakedProbeProject( reflectVec );';

export interface BakedProbeShaderOptions {
  specularOnly: boolean;
}

/** Splice the probe patches into a standard/physical program; false (sources untouched) when an anchor is absent. */
export function patchBakedProbeShader(
  shader: Pick<WebGLProgramParametersWithUniforms, 'fragmentShader'>,
  options: BakedProbeShaderOptions,
  chunk: string = ShaderChunk.envmap_physical_pars_fragment,
): boolean {
  const fragment = shader.fragmentShader;
  if (fragment.includes(MARKER)) return true;
  if (!fragment.includes(BAKED_PROBE_ANCHORS.lightsMaps) || !fragment.includes(BAKED_PROBE_ANCHORS.envmapPars)) return false;
  const at = chunk.indexOf(BAKED_PROBE_ANCHORS.reflect);
  if (at < 0 || chunk.indexOf(BAKED_PROBE_ANCHORS.reflect, at + 1) >= 0) return false;
  const patchedChunk = chunk.replace(BAKED_PROBE_ANCHORS.reflect, `${BAKED_PROBE_ANCHORS.reflect}\n${BAKED_PROBE_PROJECT_LINE}`);
  const define = options.specularOnly ? `#define ${BAKED_PROBE_SPECULAR_DEFINE}\n` : '';
  shader.fragmentShader =
    define +
    fragment
      .replace(BAKED_PROBE_ANCHORS.envmapPars, () => `${BAKED_PROBE_PARS_GLSL}${patchedChunk}`)
      .replace(BAKED_PROBE_ANCHORS.lightsMaps, () => `${BAKED_PROBE_ANCHORS.lightsMaps}\n${BAKED_PROBE_DIFFUSE_GLSL}`);
  return true;
}

export type BakedProbeVec3 = readonly [number, number, number];

/** The probe's capture point and oriented projection box (world metres; yaw as in `BakeProbeRecord.box.yaw`). */
export interface BakedProbeVolume {
  position: BakedProbeVec3;
  center: BakedProbeVec3;
  halfExtents: BakedProbeVec3;
  yaw: number;
}

/** The gate value of a bound material. */
export interface BakedProbeGate {
  /** S2: glass / transmissive: no diffuse IBL. */
  specularOnly: boolean;
  volume: BakedProbeVolume;
  /** The material's `envMapIntensity` when bound: what a Render clone of a non-environment material goes back to. */
  previousEnvMapIntensity: number;
}

export interface BakedProbeUniforms {
  bakedProbePos: { value: Vector3 };
  bakedProbeBoxCenter: { value: Vector3 };
  bakedProbeBoxHalf: { value: Vector3 };
  bakedProbeYaw: { value: number };
}

type Compile = (this: Material, parameters: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
type CacheKey = (this: Material) => string;

const gates = new WeakMap<Material, BakedProbeGate>();
/**
 * Per-material uniform objects, created once and kept. three r186 replaces a material's uniform map with the one of its
 * LATEST new program compile and keeps it when it switches back to a cached program, so the hook adds these objects to
 * every compile (bound or not): a rebind that reuses the cached probe program then still finds them in the map.
 */
const uniformsByMaterial = new WeakMap<Material, BakedProbeUniforms>();
const HOOK = Symbol('bakedProbeHook');
type Branded<T> = T & { [HOOK]?: true };

/** The material's probe uniforms (created on first use). */
export function bakedProbeUniforms(material: Material): BakedProbeUniforms {
  let uniforms = uniformsByMaterial.get(material);
  if (!uniforms) {
    uniforms = {
      bakedProbePos: { value: new Vector3() },
      bakedProbeBoxCenter: { value: new Vector3() },
      bakedProbeBoxHalf: { value: new Vector3(1, 1, 1) },
      bakedProbeYaw: { value: 0 },
    };
    uniformsByMaterial.set(material, uniforms);
  }
  return uniforms;
}

/** The gate of a bound material, else undefined. */
export function bakedProbeGate(material: object | null | undefined): BakedProbeGate | undefined {
  return material ? gates.get(material as Material) : undefined;
}

/** B1: whether the probe owns this material's `envMap` / `envMapIntensity` now (the SUN/MOON writers skip it). */
export function isBakedProbeBound(material: object | null | undefined): boolean {
  return material ? gates.has(material as Material) : false;
}

/** Whether the material's current `onBeforeCompile` is the (permanent) probe hook. */
export function hasBakedProbeHook(material: Material): boolean {
  return (material.onBeforeCompile as Branded<Material['onBeforeCompile']>)[HOOK] === true;
}

/**
 * B2: installs the composed hook. Uses `this`, so a hook copied onto a clone (PlacedItemMesh carries own hooks over) gates
 * on the clone; a copied hook counts as installed. Returns true when it installed a hook now.
 *
 * When a later hook replaced or wrapped ours, the current hook carries no brand and the probe hook is installed again on
 * top. Both halves are idempotent, so a second copy in the chain is harmless: the patch is skipped when the marker is
 * already in the source, and the key suffix is added once.
 */
export function installBakedProbeHook(material: Material): boolean {
  if (hasBakedProbeHook(material)) return false;
  const previousCompile = material.onBeforeCompile as Compile;
  const previousKey = material.customProgramCacheKey as CacheKey;
  const compile: Branded<Compile> = function (this: Material, parameters, renderer) {
    previousCompile.call(this, parameters, renderer);
    // Always (review): see `uniformsByMaterial`. Uniforms a program does not declare are ignored by three.
    Object.assign(parameters.uniforms, bakedProbeUniforms(this));
    const gate = gates.get(this);
    if (gate) patchBakedProbeShader(parameters, { specularOnly: gate.specularOnly });
  };
  compile[HOOK] = true;
  const key: CacheKey = function (this: Material) {
    // The previous key is evaluated against the previous hook (three's default key is the hook's source text).
    const current = this.onBeforeCompile;
    this.onBeforeCompile = previousCompile as Material['onBeforeCompile'];
    let previous: string;
    try {
      previous = previousKey.call(this);
    } finally {
      this.onBeforeCompile = current;
    }
    const gate = gates.get(this);
    if (!gate || previous.includes(`|${BAKED_PROBE_PROGRAM_KEY}`)) return previous;
    return gate.specularOnly ? `${previous}|${BAKED_PROBE_PROGRAM_KEY}|${BAKED_PROBE_SPECULAR_KEY}` : `${previous}|${BAKED_PROBE_PROGRAM_KEY}`;
  };
  material.onBeforeCompile = compile as Material['onBeforeCompile'];
  material.customProgramCacheKey = key as Material['customProgramCacheKey'];
  return true;
}

/** Copies a volume into a material's uniforms (a uniform update only; no recompile). */
export function writeBakedProbeVolume(material: Material, volume: BakedProbeVolume): void {
  const u = bakedProbeUniforms(material);
  u.bakedProbePos.value.set(volume.position[0], volume.position[1], volume.position[2]);
  u.bakedProbeBoxCenter.value.set(volume.center[0], volume.center[1], volume.center[2]);
  u.bakedProbeBoxHalf.value.set(volume.halfExtents[0], volume.halfExtents[1], volume.halfExtents[2]);
  u.bakedProbeYaw.value = volume.yaw;
}

/** B2: opens the gate (installing the hook on first use). `envMap` / `envMapIntensity` are the binder's to set. */
export function bindBakedProbe(material: Material, gate: BakedProbeGate): void {
  const installed = installBakedProbeHook(material);
  const before = gates.get(material);
  gates.set(material, gate);
  writeBakedProbeVolume(material, gate.volume);
  if (installed || !before || before.specularOnly !== gate.specularOnly) material.needsUpdate = true;
}

/** B2: closes the gate; the next compile goes back to the previous key (three keeps that program, so no recompile). */
export function unbindBakedProbe(material: Material): void {
  if (!gates.delete(material)) return;
  material.needsUpdate = true;
}
