import { useThree } from '@react-three/fiber';
import { type ExteriorMode, INTERIOR_BASE_DAY, interiorBaseIntensity, resolveExterior } from '@keyif/scene-engine';
import { useLayoutEffect } from 'react';
import { CanvasTexture, Color, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { CABINET_FINISH_LOOKS, cabinetFinishOf, type CabinetMaterialDef, type CabinetLook } from '../materials';
import { useEditorStore } from '../editor.store';
import { editorEnvironment } from './editorEnvironment';
import { applyEdgeBand } from './edgeBand';
import { grainLine, rgba, rng, shade } from './surfaceTextures';

/**
 * CV3-02 §7 — cabinet materials in the editor. Wood keys get a 512² procedural grain texture, painted once and shared
 * by every module that uses the key; flat keys have no texture. Materials are made per module instance (one per slot):
 * item fade writes their opacity and recess masks hook their shaders, so two modules never share one. They share the
 * compiled program, so this costs no extra draw call or shader compile.
 */
export const CABINET_GRAIN_SIZE = 512;
const grains = new Map<string, Texture>();
// Dev: a hot-replaced module would otherwise leak the old textures until a reload (CV3-02b review 9).
import.meta.hot?.dispose(() => {
  grains.forEach((texture) => texture.dispose());
  grains.clear();
});

const seedOf = (key: string) => [...key].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0, 7);

/** Long, gently wavy grain lines along U (canvas x), seamless both ways; the colour is painted in. */
function paintGrain(ctx: CanvasRenderingContext2D, size: number, def: CabinetMaterialDef, seed: number): void {
  const r = rng(seed);
  ctx.fillStyle = def.color;
  ctx.fillRect(0, 0, size, size);
  // Broad bands of slightly lighter and darker wood, then fine dark and light lines.
  for (let band = 0; band < 6; band++) {
    ctx.fillStyle = shade(def.color, (r() - 0.5) * 0.08);
    const y = r() * size;
    const h = size * (0.04 + r() * 0.1);
    ctx.fillRect(0, y, size, h);
    if (y + h > size) ctx.fillRect(0, y - size, size, h);
  }
  ctx.lineWidth = 1.2;
  for (let line = 0; line < 48; line++) {
    ctx.strokeStyle = rgba(line % 4 === 0 ? '#ffffff' : '#000000', 0.04 + r() * 0.07);
    const y = r() * size;
    const amp = 1 + r() * 4;
    // Integer frequencies keep each line seamless along U; the copies keep it seamless across.
    const freq = 1 + Math.floor(r() * 3);
    const phase = r() * Math.PI * 2;
    for (const offset of [-size, 0, size]) grainLine(ctx, size, y + offset, amp, freq, phase);
  }
}

/**
 * The shared grain map of a wood key: null for a flat key, or when the browser gives no 2D canvas this time (not
 * remembered, so a later module tries again).
 */
export function cabinetGrainMap(key: string, def: CabinetMaterialDef): Texture | null {
  if (!def.grain) return null;
  const cached = grains.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = CABINET_GRAIN_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintGrain(ctx, CABINET_GRAIN_SIZE, def, seedOf(key));
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  map.repeat.set(1 / def.grain.tile, 1 / def.grain.tile);
  grains.set(key, map);
  return map;
}

/** CV3-09 §7.3: one period of vertical flutes as a normal map; V runs across the door (flat fronts have U along their height). Shared per pitch. */
export function flutedNormalMap(pitch: number): Texture | null {
  const id = `fluted:${pitch}`;
  const cached = grains.get(id);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  for (let y = 0; y < 64; y++) {
    // A half-round rib: the normal leans with the slope of sin(phase) across the pitch.
    const slope = Math.cos((y / 64) * Math.PI * 2);
    ctx.fillStyle = `rgb(128, ${Math.round(128 + slope * 90)}, 235)`;
    ctx.fillRect(0, y, 4, 1);
  }
  const map = new CanvasTexture(canvas);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.repeat.set(1, 1 / pitch);
  grains.set(id, map);
  return map;
}

/** CV3-09 §7.3: a woven cane lattice (diagonal strands over a dark ground), one repeat per 60 mm. Shared. */
export function caneMap(def: CabinetMaterialDef): Texture | null {
  const cached = grains.get('cane');
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = shade(def.color, -0.35);
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = def.color;
  ctx.lineWidth = 7;
  for (const offset of [-64, 0, 64]) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + 64, 64);
    ctx.moveTo(offset + 64, 0);
    ctx.lineTo(offset, 64);
    ctx.stroke();
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.repeat.set(1 / 0.06, 1 / 0.06);
  grains.set('cane', map);
  return map;
}

/**
 * CV3-09r-1: the room environment of this renderer for cabinet and storage materials (kitchen included), the same shared prefiltered
 * texture the catalogue metals use (`editorEnvironment`, cached per renderer, never disposed by a material). Null when the renderer
 * cannot build one; the materials then keep their plain values.
 */
export function useCabinetEnvironment(): Texture | null {
  const gl = useThree((s) => s.gl);
  // Looked up on every render (a WeakMap read), not memoised: after a context restore `rebuildEditorEnvironment` replaces the
  // texture, and a memo would hand the disposed one to the next materials built.
  try {
    return editorEnvironment(gl);
  } catch {
    return null;
  }
}

/**
 * A new material for one module's slot (`edgeBand`: the shader edge band of 09r-2, for geometry built with `edge`); the caller owns and disposes it (never the shared grain map or environment). With an
 * `environment` the material gets its finish class's soft reflection (and metal its metalness); the plain values are kept in
 * `userData.renderOriginal` so the Render view hand-over can restore them (the tracer has its own lighting).
 */
export function createCabinetMaterial(look: CabinetLook, environment: Texture | null = null, bakedAo = false, edgeBand = false): MeshStandardMaterial {
  const cane = look.def.cane ? caneMap(look.def) : null;
  const map = cane ?? (look.key ? cabinetGrainMap(look.key, look.def) : null);
  const normalMap = look.def.fluted ? flutedNormalMap(look.def.fluted.pitch) : null;
  const seeThrough = look.def.opacity !== undefined;
  const finish = CABINET_FINISH_LOOKS[cabinetFinishOf(look.key ?? '', look.def)];
  const material = new MeshStandardMaterial({
    // The grain map carries the colour; a flat key is its colour alone.
    color: map ? '#ffffff' : look.def.color,
    map,
    ...(normalMap ? { normalMap } : {}),
    roughness: look.def.roughness,
    metalness: look.def.metalness ?? 0,
    transparent: seeThrough,
    opacity: look.def.opacity ?? 1,
    depthWrite: !seeThrough,
  });
  if (bakedAo) {
    // CV3-09r-3: the geometry carries the cavity occlusion as vertex colour (its `color` attribute is always present, see `toGeometry`).
    // The Render view clears this again: its tracer lights the cavity itself.
    material.vertexColors = true;
    (material.userData as Record<string, unknown>).bakedAo = true;
  }
  // CV3-09r-2: a lighter band along every panel edge, drawn in the shader. One shared program; the geometry must carry `aEdge`.
  // See-through looks (glass, tinted panes) have no edge banding.
  if (edgeBand && !seeThrough) applyEdgeBand(material);
  if (environment) {
    // Only a diffuse surface glows with its colour; metal, mirror and glass reflect instead, so their colour is no albedo.
    const albedo = finish.metalness !== undefined || seeThrough ? 0 : colorLuminance(look.def.color);
    const data = material.userData as Record<string, unknown>;
    data.renderOriginal = { metalness: material.metalness, envMapIntensity: material.envMapIntensity };
    data.cabinetEnvIntensity = finish.envIntensity;
    data.cabinetAlbedo = albedo;
    material.envMap = environment;
    material.envMapIntensity = cabinetEnvStrength(finish.envIntensity, albedo, 'SUN');
    if (finish.roughness !== undefined) material.roughness = finish.roughness;
    if (finish.metalness !== undefined) material.metalness = finish.metalness;
  }
  return material;
}

/** Relative luminance (0 black, 1 white) of a CSS colour; a colour three.js cannot parse counts as mid grey. */
export function colorLuminance(css: string): number {
  const c = new Color();
  try {
    c.set(css);
  } catch {
    return 0.5;
  }
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** How much of its strength a light surface loses to the environment: little by day, a lot at night (the room is not lit then). */
const ALBEDO_ENV_CUT_DAY = 0.2;
const ALBEDO_ENV_CUT_NIGHT = 0.6;

/**
 * CV3-09m: strength of the room environment on one cabinet material. The environment lights the surface diffusely too, so a white
 * front catches the most of it and, with the fixed bright room, glowed at night. The strength follows the base light (squared at night,
 * since the lamps and the moon are far weaker than the fixed environment) and a light colour (high luminance) loses part of it.
 * By day only a mild albedo cut applies, so the 09r-1 look stays close. Pure; `baseStrength` is the finish class's day strength.
 */
export function cabinetEnvStrength(baseStrength: number, luminance: number, mode: ExteriorMode): number {
  const ratio = interiorBaseIntensity(mode) / INTERIOR_BASE_DAY;
  const night = mode === 'MOON';
  const lightFactor = ratio * ratio;
  const cut = night ? ALBEDO_ENV_CUT_NIGHT : ALBEDO_ENV_CUT_DAY;
  const lum = Math.min(1, Math.max(0, luminance));
  return baseStrength * lightFactor * (1 - cut * lum);
}

/** Day or night strength of the environment on cabinet materials: a uniform only, nothing is recompiled. */
export function setCabinetEnvIntensity(materials: Iterable<MeshStandardMaterial>, mode: ExteriorMode): void {
  for (const material of materials) {
    const data = material.userData as { cabinetEnvIntensity?: number; cabinetAlbedo?: number };
    if (data.cabinetEnvIntensity !== undefined) material.envMapIntensity = cabinetEnvStrength(data.cabinetEnvIntensity, data.cabinetAlbedo ?? 0.5, mode);
  }
}

/** Keeps the environment strength of a module's materials (a record or a map, as the callers hold them) on the room's day/night base light. */
export function useCabinetEnvIntensity(materials: Readonly<Record<string, MeshStandardMaterial | undefined>> | ReadonlyMap<string, MeshStandardMaterial>): void {
  const mode = useEditorStore((s) => (s.scene ? resolveExterior(s.scene.lighting).mode : 'SUN'));
  useLayoutEffect(() => {
    const all = [...(materials instanceof Map ? materials.values() : Object.values(materials))];
    setCabinetEnvIntensity(all.filter((m): m is MeshStandardMaterial => !!m), mode);
  }, [materials, mode]);
}
