import {
  type Camera,
  DataTexture,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  RGBAFormat,
  type Texture,
  UnsignedByteType,
  Vector2,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { isEmissiveGlowMesh, isTransmissiveMesh } from '../bake/bakeReceivers';
import { renderTagOf, restOpacityOf } from '../render/renderTags';

/**
 * S7-07e — contact shadows in the walkthrough: forward GTAO (spec option A2).
 *
 * - `ScreenAoPass` (three's `GTAOPass`, output off, our own normal/depth pre-pass) produces a low-resolution AO texture.
 * - A permanent `onBeforeCompile` hook on the PBR materials multiplies the **indirect** light (lightmap, hemisphere/ambient,
 *   IBL, clearcoat/sheen indirect specular) by that texture after `#include <aomap_fragment>`, with three's own `aoMap` rule.
 *   Direct light is never occluded. No `EffectComposer`: MSAA, tone mapping, the `toneMapped = false` overlays and capture
 *   stay as they are.
 * - Review item 5: the hook is installed eagerly on desktop perspective canvases in every mode, gate closed (intensity 0,
 *   1×1 white maps), so entering the walkthrough changes uniforms only: no PBR recompile, no hold.
 * - Review item 2: the uniforms are module-wide shared objects assigned on every compile (three r186 keeps the uniform map of
 *   the latest new program when it switches back to a cached one).
 * - Owner, 2026-12-15: walkthrough only, before and after a bake; no extra light probe; no on/off switch.
 */

/** Part of the program cache key: bump when the GLSL below changes. */
export const SCREEN_AO_PROGRAM_KEY = 'screen-ao-v1';
/** The anchor the patch is appended to (three r186 `meshphysical` fragment). A test pins it. */
export const SCREEN_AO_ANCHOR = '#include <aomap_fragment>';
/** The anchor the uniforms and functions are placed before. */
export const SCREEN_AO_MAIN_ANCHOR = 'void main() {';
const MARKER = '// S7-07e screen AO';

/** Review item 6: AO never darkens indirect light below this factor. */
export const SCREEN_AO_FLOOR = 0.25;
/**
 * Review item 4: the depth-aware upsample ignores the AO when none of the four low-resolution taps lies within this relative
 * depth of the fragment (a surface missing from the pre-pass, or a silhouette): such a fragment gets no AO instead of a
 * neighbour's.
 */
export const SCREEN_AO_DEPTH_REJECT = 0.1;

const glslFloat = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`);

/** Uniforms and the upsample, placed before `void main()`. Names are unique (`ambientOcclusion`/`dotNV` already exist). */
export const SCREEN_AO_PARS_GLSL = `${MARKER}: pars
uniform sampler2D screenAoMap;
uniform sampler2D screenAoDepth;
uniform vec2 screenAoMapSize;
uniform vec2 screenAoBufferSize;
uniform float screenAoIntensity;
uniform float screenAoNear;
uniform float screenAoFar;
float screenAoViewDepth( const in float depth ) {
	return ( screenAoNear * screenAoFar ) / max( screenAoFar - depth * ( screenAoFar - screenAoNear ), 1.0e-6 );
}
float screenAoResolve() {
	vec2 screenAoSt = gl_FragCoord.xy / screenAoBufferSize * screenAoMapSize - 0.5;
	vec2 screenAoBase = floor( screenAoSt );
	vec2 screenAoF = screenAoSt - screenAoBase;
	ivec2 screenAoMax = max( ivec2( screenAoMapSize ) - 1, ivec2( 0 ) );
	float screenAoZ = screenAoViewDepth( gl_FragCoord.z );
	float screenAoSum = 0.0;
	float screenAoWeights = 0.0;
	float screenAoNearest = 1.0e6;
	for ( int screenAoK = 0; screenAoK < 4; screenAoK ++ ) {
		vec2 screenAoO = vec2( float( screenAoK & 1 ), float( screenAoK >> 1 ) );
		ivec2 screenAoT = clamp( ivec2( screenAoBase + screenAoO ), ivec2( 0 ), screenAoMax );
		float screenAoTapZ = screenAoViewDepth( texelFetch( screenAoDepth, screenAoT, 0 ).r );
		float screenAoRel = abs( screenAoTapZ - screenAoZ ) / max( screenAoZ, 1.0e-3 );
		screenAoNearest = min( screenAoNearest, screenAoRel );
		float screenAoBilinear = mix( 1.0 - screenAoF.x, screenAoF.x, screenAoO.x ) * mix( 1.0 - screenAoF.y, screenAoF.y, screenAoO.y );
		float screenAoW = ( screenAoBilinear + 1.0e-4 ) / ( screenAoRel + 1.0e-3 );
		screenAoSum += texelFetch( screenAoMap, screenAoT, 0 ).r * screenAoW;
		screenAoWeights += screenAoW;
	}
	if ( screenAoNearest > ${glslFloat(SCREEN_AO_DEPTH_REJECT)} || screenAoWeights <= 0.0 ) return 1.0;
	return clamp( screenAoSum / screenAoWeights, 0.0, 1.0 );
}
`;

/** Appended after `#include <aomap_fragment>`: three's `aoMap` rule, block-scoped (review item 3). */
export const SCREEN_AO_APPLY_GLSL = `${MARKER}: apply
{
	float screenAoValue = 1.0;
	if ( screenAoIntensity > 0.0 ) screenAoValue = max( mix( 1.0, screenAoResolve(), screenAoIntensity ), ${glslFloat(SCREEN_AO_FLOOR)} );
	reflectedLight.indirectDiffuse *= screenAoValue;
	#if defined( USE_CLEARCOAT )
		clearcoatSpecularIndirect *= screenAoValue;
	#endif
	#if defined( USE_SHEEN )
		sheenSpecularIndirect *= screenAoValue;
	#endif
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		float screenAoDotNV = saturate( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.indirectSpecular *= computeSpecularOcclusion( screenAoDotNV, screenAoValue, material.roughness );
	#endif
}
`;

/** Splices the patch into a standard/physical fragment; false (source untouched) when an anchor is missing or repeated. */
export function patchScreenAoShader(shader: Pick<WebGLProgramParametersWithUniforms, 'fragmentShader'>): boolean {
  const fragment = shader.fragmentShader;
  if (fragment.includes(MARKER)) return true;
  const once = (anchor: string) => {
    const at = fragment.indexOf(anchor);
    return at >= 0 && fragment.indexOf(anchor, at + 1) < 0;
  };
  if (!once(SCREEN_AO_ANCHOR) || !once(SCREEN_AO_MAIN_ANCHOR)) return false;
  shader.fragmentShader = fragment
    .replace(SCREEN_AO_MAIN_ANCHOR, () => `${SCREEN_AO_PARS_GLSL}${SCREEN_AO_MAIN_ANCHOR}`)
    .replace(SCREEN_AO_ANCHOR, () => `${SCREEN_AO_ANCHOR}\n${SCREEN_AO_APPLY_GLSL}`);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared uniforms

function whiteTexture(): DataTexture {
  const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  texture.needsUpdate = true;
  return texture;
}

/** The closed gate's maps: AO 1 everywhere, depth at the far plane. */
export const SCREEN_AO_WHITE: Texture = whiteTexture();

export interface ScreenAoUniforms {
  screenAoMap: { value: Texture };
  screenAoDepth: { value: Texture };
  screenAoMapSize: { value: Vector2 };
  screenAoBufferSize: { value: Vector2 };
  screenAoIntensity: { value: number };
  screenAoNear: { value: number };
  screenAoFar: { value: number };
}

/** One set for every patched program: one write updates them all (spec §4.1). */
export const screenAoUniforms: ScreenAoUniforms = {
  screenAoMap: { value: SCREEN_AO_WHITE },
  screenAoDepth: { value: SCREEN_AO_WHITE },
  screenAoMapSize: { value: new Vector2(1, 1) },
  screenAoBufferSize: { value: new Vector2(1, 1) },
  screenAoIntensity: { value: 0 },
  screenAoNear: { value: 0.1 },
  screenAoFar: { value: 100 },
};

/** Closes the gate: intensity 0 and the white maps (no recompile). */
export function closeScreenAoGate(): void {
  screenAoUniforms.screenAoIntensity.value = 0;
  screenAoUniforms.screenAoMap.value = SCREEN_AO_WHITE;
  screenAoUniforms.screenAoDepth.value = SCREEN_AO_WHITE;
  screenAoUniforms.screenAoMapSize.value.set(1, 1);
}

export interface ScreenAoFrame {
  map: Texture;
  depth: Texture;
  mapWidth: number;
  mapHeight: number;
  bufferWidth: number;
  bufferHeight: number;
  near: number;
  far: number;
  intensity: number;
}

/** Opens the gate for one frame's AO texture. */
export function writeScreenAoFrame(frame: ScreenAoFrame): void {
  const u = screenAoUniforms;
  u.screenAoMap.value = frame.map;
  u.screenAoDepth.value = frame.depth;
  u.screenAoMapSize.value.set(Math.max(1, frame.mapWidth), Math.max(1, frame.mapHeight));
  u.screenAoBufferSize.value.set(Math.max(1, frame.bufferWidth), Math.max(1, frame.bufferHeight));
  u.screenAoNear.value = frame.near;
  u.screenAoFar.value = frame.far;
  u.screenAoIntensity.value = Math.max(0, Math.min(1, frame.intensity));
}

// ---------------------------------------------------------------------------------------------------------------------
// The hook

type Compile = (this: Material, parameters: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => void;
type CacheKey = (this: Material) => string;

/** Live materials that receive AO. Keyed by the material, so a Render clone (a new material) never does. */
const targets = new WeakSet<Material>();
/** Materials whose hook chain holds ours (review item 11: detected anywhere in the chain, not only outermost). */
const hooked = new WeakSet<Material>();
const HOOK = Symbol('screenAoHook');
type Branded<T> = T & { [HOOK]?: true };

/** Whether the material carries the AO hook (anywhere in its chain, or a copied branded hook). */
export function hasScreenAoHook(material: Material): boolean {
  return hooked.has(material) || (material.onBeforeCompile as Branded<Material['onBeforeCompile']>)[HOOK] === true;
}

/** Whether this live material receives AO. */
export function isScreenAoTarget(material: Material): boolean {
  return targets.has(material);
}

/**
 * Installs the hook and marks the material as a target. Wraps the existing `onBeforeCompile` / `customProgramCacheKey`
 * (edge band, glass, recess, LED glow, storage light, baked probe), as `bakedProbe.ts` does. Both halves are idempotent: the
 * patch is skipped when its marker is already in the source and the key suffix is added once, so a second copy in the chain
 * (a later hook wrapped ours on a clone) is harmless. Returns true when it installed now.
 */
export function installScreenAoHook(material: Material): boolean {
  targets.add(material);
  if (hasScreenAoHook(material)) return false;
  const previousCompile = material.onBeforeCompile as Compile;
  const previousKey = material.customProgramCacheKey as CacheKey;
  const compile: Branded<Compile> = function (this: Material, parameters, renderer) {
    previousCompile.call(this, parameters, renderer);
    // Review item 2: always, target or not. Uniforms a program does not declare are ignored by three.
    Object.assign(parameters.uniforms, screenAoUniforms);
    if (targets.has(this)) patchScreenAoShader(parameters);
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
    if (!targets.has(this) || previous.includes(`|${SCREEN_AO_PROGRAM_KEY}`)) return previous;
    return `${previous}|${SCREEN_AO_PROGRAM_KEY}`;
  };
  material.onBeforeCompile = compile as Material['onBeforeCompile'];
  material.customProgramCacheKey = key as Material['customProgramCacheKey'];
  hooked.add(material);
  material.needsUpdate = true;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Classification

const isStandard = (m: Material): m is MeshStandardMaterial => (m as MeshStandardMaterial).isMeshStandardMaterial === true;

function materialsOf(mesh: Mesh): Material[] {
  const m = mesh.material as Material | Material[] | undefined;
  if (!m) return [];
  return Array.isArray(m) ? m : [m];
}

/** Whether an object or one of its ancestors is excluded from AO (render-excluded subtrees, the LED wash). */
function excludedSubtree(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (renderTagOf(o) === 'exclude' || o.userData.ledWash === true) return true;
  }
  return false;
}

/**
 * Review item 1: one predicate for "not drawn in the pre-pass" (casts no AO). Catches the selection outlines, the captured
 * objects' depth mask, see-through cabinets and the opening / ceiling-hole previews.
 */
export function hiddenFromScreenAoPrePass(mesh: Mesh): boolean {
  return excludedFromScreenAo(mesh, true);
}

/**
 * `live` adds the current opacity (a wall or item fading right now). Without it only resting properties count: what the hook
 * installer classifies by, so a wall faded in ORBIT when the hook is installed still receives AO in the walkthrough. A target
 * that is hidden from the pre-pass for a moment gets no AO from the shader's depth test (`SCREEN_AO_DEPTH_REJECT`).
 */
function excludedFromScreenAo(mesh: Mesh, live: boolean): boolean {
  if (mesh.userData.renderPlaceholder === 'loading' || mesh.userData.ledWash === true || renderTagOf(mesh) === 'exclude') return true;
  for (const m of materialsOf(mesh)) {
    const cutout = m as Material & { alphaMap?: Texture | null; transmission?: number; toneMapped?: boolean };
    if (m.depthWrite === false || m.colorWrite === false || m.toneMapped === false) return true;
    if ((cutout.transmission ?? 0) > 0 || m.alphaTest > 0 || cutout.alphaMap) return true;
    const rest = restOpacityOf(m.userData) ?? m.opacity;
    if (m.transparent && (rest < 0.5 || (live && m.opacity < 0.5))) return true;
  }
  return isTransmissiveMesh(mesh);
}

/**
 * Spec §4.4: the materials of a mesh that receive AO. Standard/physical, tone-mapped, opaque in the pre-pass sense; never
 * glass/transmissive, emissive glow, shades or basic materials. Invariant: a receiving mesh is drawn in the pre-pass.
 */
export function screenAoTargetsOf(mesh: Mesh): MeshStandardMaterial[] {
  if (mesh.userData.renderShade === true) return [];
  if (excludedFromScreenAo(mesh, false) || isEmissiveGlowMesh(mesh)) return [];
  const out: MeshStandardMaterial[] = [];
  for (const m of materialsOf(mesh)) {
    if (!isStandard(m) || m.toneMapped === false || m.userData?.renderShade === true) continue;
    out.push(m);
  }
  return out;
}

/** The material (or array) each mesh was last classified with: a mesh is examined again only when its material changes. */
const examined = new WeakMap<Mesh, unknown>();

/** Installs the hook on every target material under `root`; returns how many were installed now. */
export function installScreenAoHooksIn(root: Object3D): number {
  let installed = 0;
  root.traverse((object) => {
    if (!(object as Mesh).isMesh) return;
    const mesh = object as Mesh;
    if (examined.get(mesh) === mesh.material) return;
    examined.set(mesh, mesh.material);
    if (excludedSubtree(mesh)) return;
    for (const target of screenAoTargetsOf(mesh)) if (installScreenAoHook(target)) installed++;
  });
  return installed;
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings and activation

export interface ScreenAoSettings {
  /** World radius of the GTAO kernel (metres). */
  radius: number;
  /** How much of the AO is applied (0..1). */
  intensity: number;
}

/**
 * Spec §4.3 / review item 8. Unbaked: the large-scale contact is missing, so a wide kernel at full strength. Baked: the
 * lightmaps already hold the occlusion at 1.2–3 cm per texel, so a 2–3-texel kernel at half strength adds only the detail
 * below that. Not yet tuned on a real room (needs a deployed bake).
 */
export const SCREEN_AO_SETTINGS: Readonly<Record<'unbaked' | 'baked', ScreenAoSettings>> = Object.freeze({
  unbaked: Object.freeze({ radius: 0.35, intensity: 1 }),
  baked: Object.freeze({ radius: 0.07, intensity: 0.5 }),
});

export const screenAoSettings = (baked: boolean): ScreenAoSettings => SCREEN_AO_SETTINGS[baked ? 'baked' : 'unbaked'];

/** Spec T4: AO resolution scale against CSS pixels, and its pixel cap. */
export const SCREEN_AO_SCALE = 0.75;
export const SCREEN_AO_MAX_PIXELS = 1_500_000;

/** The AO target size for a CSS size: 0.75 × CSS pixels, capped at 1.5 MP (aspect kept), at least 1×1. */
export function screenAoSize(cssWidth: number, cssHeight: number): { width: number; height: number } {
  let width = Math.max(1, Math.round(cssWidth * SCREEN_AO_SCALE));
  let height = Math.max(1, Math.round(cssHeight * SCREEN_AO_SCALE));
  const pixels = width * height;
  if (pixels > SCREEN_AO_MAX_PIXELS) {
    const k = Math.sqrt(SCREEN_AO_MAX_PIXELS / pixels);
    width = Math.max(1, Math.floor(width * k));
    height = Math.max(1, Math.floor(height * k));
  }
  return { width, height };
}

export interface ScreenAoActivation {
  tier: 'desktop' | 'touch';
  mode: string;
  perspective: boolean;
  loopPaused: boolean;
  /** `?ao=0` in the address (dev, measurements). */
  disabledByQuery: boolean;
  /** Half-float colour targets are renderable. */
  halfFloatTargets: boolean;
  /** The session's perf guard or a producer failure switched AO off. */
  sessionDisabled: boolean;
  contextLost: boolean;
}

/** Spec §4.2 (owner O1/O3/O4): desktop walkthrough, perspective, live loop running, supported, not switched off. */
export function screenAoActive(a: ScreenAoActivation): boolean {
  return (
    a.tier === 'desktop' &&
    a.mode === 'WALKTHROUGH' &&
    a.perspective &&
    !a.loopPaused &&
    !a.disabledByQuery &&
    a.halfFloatTargets &&
    !a.sessionDisabled &&
    !a.contextLost
  );
}

/** Whether hooks are installed on this canvas at all (review item 5: desktop perspective canvases, every mode). */
export const screenAoHooksWanted = (tier: 'desktop' | 'touch', perspective: boolean, disabledByQuery: boolean): boolean =>
  tier === 'desktop' && perspective && !disabledByQuery;

export const screenAoDisabledByQuery = (search: string | undefined = typeof window === 'undefined' ? undefined : window.location.search): boolean =>
  search ? new URLSearchParams(search).get('ao') === '0' : false;

/** Session switch (perf guard trip, producer failure, incomplete framebuffer). Never comes back on until a reload. */
let sessionDisabled = false;
const sessionListeners = new Set<() => void>();
export const screenAoSessionDisabled = (): boolean => sessionDisabled;
export function disableScreenAoForSession(reason: string): void {
  if (sessionDisabled) return;
  sessionDisabled = true;
  closeScreenAoGate();
  if (import.meta.env?.DEV) console.info(`[screen-ao] off for this session: ${reason}`);
  for (const listener of sessionListeners) listener();
}
export function onScreenAoSessionChange(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}
/** Tests only. */
export function _resetScreenAoSession(): void {
  sessionDisabled = false;
  closeScreenAoGate();
}

// ---------------------------------------------------------------------------------------------------------------------
// Perf guard (review item 7)

/** A window's median frame interval above this (under 40 fps) counts as slow. */
export const SCREEN_AO_SLOW_MS = 25;
export const SCREEN_AO_WINDOW_MS = 2000;
/** Deltas longer than this are pauses (tab switch, model load, a compile), not frame cost. */
export const SCREEN_AO_IGNORE_DELTA_MS = 250;
/** The first second after activation is ignored (program compiles, the first AO frames). */
export const SCREEN_AO_WARMUP_MS = 1000;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/**
 * Median frame interval per 2 s window; two slow windows in a row trip it. Hidden-tab frames, deltas over 250 ms and the
 * first second after `start` are ignored.
 */
export class ScreenAoPerfGuard {
  private startedAt: number | null = null;
  private last: number | null = null;
  private windowStart: number | null = null;
  private deltas: number[] = [];
  private slowWindows = 0;
  tripped = false;

  start(now: number): void {
    this.startedAt = now;
    this.last = null;
    this.windowStart = null;
    this.deltas = [];
    this.slowWindows = 0;
  }

  /** One frame at `now` (ms). Returns true on the frame that trips the guard. */
  frame(now: number, hidden = false): boolean {
    if (this.tripped || this.startedAt === null) return false;
    const last = this.last;
    this.last = now;
    if (hidden || last === null || now - this.startedAt < SCREEN_AO_WARMUP_MS) return false;
    const delta = now - last;
    if (!(delta > 0) || delta > SCREEN_AO_IGNORE_DELTA_MS) return false;
    if (this.windowStart === null) this.windowStart = last;
    this.deltas.push(delta);
    if (now - this.windowStart < SCREEN_AO_WINDOW_MS) return false;
    const slow = this.deltas.length >= 10 && median(this.deltas) > SCREEN_AO_SLOW_MS;
    this.slowWindows = slow ? this.slowWindows + 1 : 0;
    this.deltas = [];
    this.windowStart = now;
    if (this.slowWindows >= 2) {
      this.tripped = true;
      return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// One frame (review item 9): the loop and capture share it

type Producer = (gl: WebGLRenderer, scene: Object3D, camera: Camera) => void;
let producer: Producer | null = null;
let producerOwner: object | null = null;
const producerListeners = new Set<() => void>();
const notifyProducer = () => {
  for (const listener of producerListeners) listener();
};

/**
 * The active AO layer registers its producer under an owner token; returns the unregister, or null when another owner holds
 * it. Review item 6: one instance at a time (only the owner mounts the priority-1 takeover).
 */
export function registerScreenAoProducer(next: Producer, owner: object = next): (() => void) | null {
  if (producer) return null;
  producer = next;
  producerOwner = owner;
  notifyProducer();
  return () => {
    if (producer !== next) return;
    producer = null;
    producerOwner = null;
    notifyProducer();
  };
}

export const screenAoProducerActive = (): boolean => producer !== null;
export const screenAoProducerOwner = (): object | null => producerOwner;
export function onScreenAoProducerChange(listener: () => void): () => void {
  producerListeners.add(listener);
  return () => producerListeners.delete(listener);
}

/** Renders one live frame: the AO producer (when active), then the scene to the screen. */
export function renderLiveFrame(gl: WebGLRenderer, scene: Object3D, camera: Camera): void {
  producer?.(gl, scene, camera);
  gl.setRenderTarget(null);
  gl.render(scene, camera);
}

// ---------------------------------------------------------------------------------------------------------------------
// Eager installation before a compile

/** Canvases that want hooks now (counted: a TOP_DOWN ⇄ perspective remount briefly has two). */
let hookCanvases = 0;
export function retainScreenAoHooks(): () => void {
  hookCanvases++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hookCanvases--;
  };
}

/**
 * Installs the hooks under `scene` when a desktop perspective canvas wants them. `BakedCamera` calls it before its
 * `compileAsync`, so the precompiled programs already carry the AO patch (no second compile on the first frame).
 */
export function prepareScreenAoHooks(scene: Object3D): number {
  return hookCanvases > 0 ? installScreenAoHooksIn(scene) : 0;
}
