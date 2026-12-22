import type { Material } from 'three';

/**
 * Task 57-B: whether a model's mesh is glass, so it casts no sun shadow and a fitted door product
 * counts as glazed (its window fill turns on, its leaf caster gets a hole). Pure, so it can be
 * unit-tested on plain objects.
 *
 * Glass is a material with transmission, a clearly see-through one (transparent, opacity < 0.9), or
 * a material or mesh named for it. Names are split into words first (camelCase, digits, `_`, `-`,
 * spaces), so "WindowPane" and "DoorCam" count while a door's "Panel" or a "Camera" does not. A
 * glass word followed by a frame word ("Cam_Frame", "GlassFrame", "CamCerceve") names the frame
 * around the glass, so it does not count: a false "glass" would let a whole opaque door's worth of
 * sun through, while a missed pane only keeps a door darker, so the rule errs toward opaque.
 */
const GLASS_WORDS = new Set(['glass', 'glazing', 'glazed', 'pane', 'panes', 'cam', 'cami']);
const FRAME_WORDS = new Set([
  'frame',
  'frames',
  'framing',
  'border',
  'trim',
  'edge',
  'handle',
  'seal',
  'gasket',
  'cerceve',
  'çerçeve',
  'kasa',
  'kenar',
]);

export interface GlassCandidate {
  name?: string;
  transparent?: boolean;
  opacity?: number;
  transmission?: number;
}

/** "WindowPane_02" → ["window", "pane", "02"]; Turkish dotless/dotted i fold to "i" ("KAPI CAMI" → kapi, cami). */
export function nameWords(name: string): string[] {
  return name
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .split(/[^\p{L}\d]+|(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase().replace(/ı/g, 'i').replace(/i\u0307/g, 'i'));
}

export function isGlassName(name: string): boolean {
  const words = nameWords(name);
  const glass = words.findIndex((w) => GLASS_WORDS.has(w) || w.startsWith('glass') || w.startsWith('glaz'));
  if (glass < 0) return false;
  return !words.slice(glass + 1).some((w) => FRAME_WORDS.has(w));
}

export function isGlassMaterial(material: GlassCandidate | null | undefined, meshName = ''): boolean {
  if (isGlassName(meshName)) return true;
  if (!material) return false;
  if ((material.transmission ?? 0) > 0) return true;
  if (material.transparent && (material.opacity ?? 1) < 0.9) return true;
  return isGlassName(material.name ?? '');
}

/**
 * CV3-09r-7: Fresnel on see-through cabinet glass (vitrine and kitchen glass doors). A pane of real glass reflects about 4 % head-on
 * and almost everything at a grazing angle. The standard material already weights its room reflection (the shared environment) by
 * Schlick's Fresnel, but a pane with opacity 0.3 shows only 30 % of whatever it draws, so the grazing reflection was lost. The patch
 * raises the alpha towards opaque with Schlick's term `(1 - n·v)^5` and drops the diffuse part by the same term, so at a grazing angle
 * the pane shows the reflection (not a milky tint) and head-on stays as clear as before.
 *
 * The raise is relative (`alpha * mix(1, 1 / base, F)`), so a faded item (item fade lowers `opacity`) stays faded at grazing angles too.
 * Night needs nothing here: the reflection is the environment's, whose strength the night cut already lowers. The per-pane `base`
 * (the tint's own opacity) is a uniform, so every patched pane shares one program (the cache key below names the version). No
 * texture, no draw call. The Render view's tracer never sees this: it turns glass into a transmissive Physical material.
 */
export const GLASS_FRESNEL_PROGRAM_KEY = 'cabinet-glass-fresnel-v1';
const OPAQUE_FRAGMENT = '#include <opaque_fragment>';
export const GLASS_FRESNEL_GLSL = `float glassF = pow( 1.0 - saturate( dot( normal, geometryViewDir ) ), 5.0 );
outgoingLight -= totalDiffuse * glassF;
diffuseColor.a = min( 1.0, diffuseColor.a * mix( 1.0, glassEdgeGain, glassF ) );
`;

/** Splice the Fresnel term into a standard-material program; false (sources untouched) when the anchor is absent. */
export function patchGlassFresnelShader(shader: { fragmentShader: string }): boolean {
  if (!shader.fragmentShader.includes(OPAQUE_FRAGMENT)) return false;
  shader.fragmentShader = `uniform float glassEdgeGain;\n${shader.fragmentShader.replace(OPAQUE_FRAGMENT, `${GLASS_FRESNEL_GLSL}${OPAQUE_FRAGMENT}`)}`;
  return true;
}

/** Give a see-through pane (its own opacity `baseOpacity`, > 0) the grazing-angle reflection. */
export function applyGlassFresnel(material: Material, baseOpacity: number): void {
  const gain = 1 / Math.max(0.05, Math.min(1, baseOpacity));
  material.onBeforeCompile = (parameters) => {
    if (patchGlassFresnelShader(parameters)) parameters.uniforms.glassEdgeGain = { value: gain };
  };
  material.customProgramCacheKey = () => GLASS_FRESNEL_PROGRAM_KEY;
  (material.userData as Record<string, unknown>).glassFresnel = gain;
}
