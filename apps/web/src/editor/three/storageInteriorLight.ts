/**
 * CV3-09r-6 — the open-state interior light of a storage item, with no real-time light per item:
 *  - interior lift: while a module is open its carcass material (shell, shelves, dividers) gets a soft emissive term of its own
 *    colour (or grain map), stronger for dark finishes, so an open dark wardrobe is not a black hole. Emissive ignores the baked
 *    cavity occlusion, so the lift brightens exactly the shaded inside. The Render view drops it (`interiorLift`): its tracer
 *    lights the cavity itself.
 *    Only the inside glows: faces on the module's outer box that face outwards (the carcass outer sides, top, bottom, back and the
 *    front edges) keep no emissive (`liftShell`, a shader mask in object space against the static carcass box).
 *  - LED strips (option `interior.led`): the `LED_STRIP` parts draw in one warm emissive material (one draw per module), and the
 *    lift is raised by `INTERIOR_LIFT.led` while the option is on.
 */
import { type Box3, type Material, type MeshStandardMaterial, Vector3, type WebGLProgramParametersWithUniforms } from 'three';

/** Emissive intensity of the lift: `min` for a white carcass, `max` for a black one; `led` is added with the LED option on. */
export const INTERIOR_LIFT = { min: 0.05, max: 0.22, led: 0.12 } as const;

// CV3-10-2: the LED look lives in `ledLook.ts` (one look for storage, wall and recess strips); re-exported so storage callers stay unchanged.
export { LED_LOOK, createLedMaterial } from './ledLook';

/** The lift for a carcass of this luminance (0..1). */
export function interiorLiftIntensity(luminance: number, led: boolean): number {
  const lum = Math.min(1, Math.max(0, luminance));
  return INTERIOR_LIFT.min + (INTERIOR_LIFT.max - INTERIOR_LIFT.min) * (1 - lum) + (led ? INTERIOR_LIFT.led : 0);
}

/**
 * S7-07d D3: the lift intensity of an already lifted carcass (the `interior.led` raise follows the LED switch AND the bake gate). A
 * uniform only: the material is not rebuilt. No-op for a material `applyInteriorLift` did not make.
 */
export function setInteriorLift(material: MeshStandardMaterial, luminance: number, led: boolean): void {
  if ((material.userData as Record<string, unknown>).interiorLift !== true) return;
  material.emissiveIntensity = interiorLiftIntensity(luminance, led);
}

/** Turns a (fresh, unshared) carcass material into the open-state one: emissive of its own colour, tagged for the Render view. */
export function applyInteriorLift(material: MeshStandardMaterial, luminance: number, led: boolean): MeshStandardMaterial {
  if (material.map) {
    material.emissive.set('#ffffff');
    material.emissiveMap = material.map;
  } else material.emissive.copy(material.color);
  material.emissiveIntensity = interiorLiftIntensity(luminance, led);
  (material.userData as Record<string, unknown>).interiorLift = true;
  maskOuterFaces(material);
  return material;
}

/** Program cache key part of the outer-face mask. */
export const LIFT_MASK_PROGRAM_KEY = 'cv3-09r-6-lift-mask';
/** Tolerance (m) of a fragment lying on the outer box plane. */
const LIFT_MASK_EPS = 0.0005;

type LiftUniforms = { uLiftMin: { value: Vector3 }; uLiftMax: { value: Vector3 } };
const liftUniforms = new WeakMap<Material, LiftUniforms>();

const LIFT_VERTEX_DECL = 'varying vec3 vLiftPos;\nvarying vec3 vLiftNormal;\n';
const LIFT_FRAGMENT_DECL = 'uniform vec3 uLiftMin;\nuniform vec3 uLiftMax;\nvarying vec3 vLiftPos;\nvarying vec3 vLiftNormal;\n';
/** After `emissivemap_fragment`: an outward face on the box plane keeps no emissive. */
export const LIFT_MASK_GLSL = `vec3 liftN = normalize( vLiftNormal );
bvec3 liftLo = lessThan( vLiftPos, uLiftMin + ${LIFT_MASK_EPS.toFixed(4)} );
bvec3 liftHi = greaterThan( vLiftPos, uLiftMax - ${LIFT_MASK_EPS.toFixed(4)} );
bool liftOuter = ( liftLo.x && liftN.x < -0.5 ) || ( liftHi.x && liftN.x > 0.5 ) || ( liftLo.y && liftN.y < -0.5 ) || ( liftHi.y && liftN.y > 0.5 ) || ( liftLo.z && liftN.z < -0.5 ) || ( liftHi.z && liftN.z > 0.5 );
if ( liftOuter ) totalEmissiveRadiance = vec3( 0.0 );
`;

const MAIN = 'void main() {';
const BEGIN_VERTEX = '#include <begin_vertex>';
const EMISSIVE_FRAGMENT = '#include <emissivemap_fragment>';

/** Splice the outer-face mask into a program's sources; false (sources untouched) when an anchor is absent. */
export function patchLiftMaskShader(shader: Pick<WebGLProgramParametersWithUniforms, 'vertexShader' | 'fragmentShader' | 'uniforms'>, uniforms: LiftUniforms): boolean {
  if (!shader.vertexShader.includes(MAIN) || !shader.vertexShader.includes(BEGIN_VERTEX) || !shader.fragmentShader.includes(MAIN) || !shader.fragmentShader.includes(EMISSIVE_FRAGMENT)) return false;
  shader.vertexShader = shader.vertexShader.replace(MAIN, `${LIFT_VERTEX_DECL}${MAIN}`).replace(BEGIN_VERTEX, `${BEGIN_VERTEX}\nvLiftPos = transformed;\nvLiftNormal = objectNormal;`);
  shader.fragmentShader = shader.fragmentShader.replace(MAIN, `${LIFT_FRAGMENT_DECL}${MAIN}`).replace(EMISSIVE_FRAGMENT, `${EMISSIVE_FRAGMENT}\n${LIFT_MASK_GLSL}`);
  Object.assign(shader.uniforms, uniforms);
  return true;
}

/** Wrap the material's compile hook (edge band etc. kept) with the mask; the box starts unbounded (nothing masked) until `setLiftShell`. */
function maskOuterFaces(material: MeshStandardMaterial): void {
  const uniforms: LiftUniforms = { uLiftMin: { value: new Vector3(-1e6, -1e6, -1e6) }, uLiftMax: { value: new Vector3(1e6, 1e6, 1e6) } };
  liftUniforms.set(material, uniforms);
  const previousCompile = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (parameters, renderer) => {
    previousCompile.call(material, parameters, renderer);
    patchLiftMaskShader(parameters, uniforms);
  };
  material.customProgramCacheKey = () => {
    const current = material.onBeforeCompile;
    material.onBeforeCompile = previousCompile;
    try {
      return `${previousKey.call(material)}|${LIFT_MASK_PROGRAM_KEY}`;
    } finally {
      material.onBeforeCompile = current;
    }
  };
}

/** The module's outer box (object space of the static carcass mesh): faces on it that face outwards get no lift. */
export function setLiftShell(material: Material, box: Box3): void {
  const uniforms = liftUniforms.get(material);
  if (!uniforms || box.isEmpty()) return;
  uniforms.uLiftMin.value.copy(box.min);
  uniforms.uLiftMax.value.copy(box.max);
}
