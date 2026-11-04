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
