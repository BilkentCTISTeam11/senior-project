import { useThree } from '@react-three/fiber';
import { type ExteriorMode, resolveExterior } from '@keyif/scene-engine';
import { useLayoutEffect } from 'react';
import { CanvasTexture, Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, RGBAFormat, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { CABINET_FINISH_LOOKS, cabinetFinishOf, type CabinetMaterialDef, type CabinetLook } from '../materials';
import { useEditorStore } from '../editor.store';
import { editorEnvironment } from './editorEnvironment';
import { displayBase } from './displayRig';
import { applyGlassFresnel } from './glassMaterial';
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
 * CV3-09r-4: the same grain as fine relief. Same random sequence as `paintGrain`, so the relief lines sit exactly under the colour lines.
 * The light lines (every fourth) are slightly raised ridges, the dark ones pores cut into the surface; a faint per-pixel fibre noise
 * runs on top. Returns the height in 0..1 per pixel, canvas row order (row 0 on top; the caller flips it like a canvas texture).
 */
function paintRelief(size: number, seed: number): Float32Array {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Float32Array(0);
  const r = rng(seed);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  // Same draws, same order, as `paintGrain`: the bands are broad swells, the lines ridges (light) and pores (dark).
  for (let band = 0; band < 6; band++) {
    const swell = (r() - 0.5) * 0.08;
    ctx.fillStyle = shade('#808080', swell * 1.5);
    const y = r() * size;
    const h = size * (0.04 + r() * 0.1);
    ctx.fillRect(0, y, size, h);
    if (y + h > size) ctx.fillRect(0, y - size, size, h);
  }
  ctx.lineWidth = 1.2;
  for (let line = 0; line < 48; line++) {
    ctx.strokeStyle = rgba(line % 4 === 0 ? '#ffffff' : '#000000', 0.25 + r() * 0.35);
    // paintGrain draws `0.04 + r() * 0.07` for the alpha: one draw each, so the sequence stays in step.
    const y = r() * size;
    const amp = 1 + r() * 4;
    const freq = 1 + Math.floor(r() * 3);
    const phase = r() * Math.PI * 2;
    for (const offset of [-size, 0, size]) grainLine(ctx, size, y + offset, amp, freq, phase);
  }
  const pixels = ctx.getImageData(0, 0, size, size)?.data;
  if (!pixels) return new Float32Array(0);
  const noise = rng(seed ^ 0x9e3779b9);
  const height = new Float32Array(size * size);
  for (let i = 0; i < height.length; i++) {
    // Fine fibre noise on top of the lines.
    height[i] = Math.min(1, Math.max(0, pixels[i * 4]! / 255 + (noise() - 0.5) * 0.05));
  }
  return height;
}

/** Roughness of the relief texture: its mean (the material's roughness is divided by it, so the finish keeps its overall roughness) and spread. */
export const RELIEF_ROUGHNESS_MEAN = 0.85;
const RELIEF_ROUGHNESS_SPREAD = 0.22;
/** Strength of the bump (height differences per pixel are small; the grain must read as texture, not as ridges). */
export const WOOD_BUMP_SCALE = 0.8;

/**
 * CV3-09r-4: the shared fine-relief map of a wood key, one RGBA texture: R = height (the bump map), G = roughness (the roughness map;
 * pores and low spots rougher, ridges a touch smoother). Same seed as the colour grain, same repeat; cached beside it, one per key for
 * the whole scene (never per item, never disposed by a material). 512² on every device: the owner wants the same look on a phone, and
 * the cost is about 1.4 MB per wood key with its mips (a handful of keys in a scene).
 */
export function cabinetReliefMap(key: string, def: CabinetMaterialDef): Texture | null {
  if (!def.grain) return null;
  const id = `relief:${key}`;
  const cached = grains.get(id);
  if (cached) return cached;
  const height = paintRelief(CABINET_GRAIN_SIZE, seedOf(key));
  if (!height.length) return null;
  const data = new Uint8Array(height.length * 4);
  for (let i = 0; i < height.length; i++) {
    const h = height[i]!;
    // Canvas row 0 is the top (v = 1) in a CanvasTexture; a data texture has row 0 at v = 0, so the rows go in reversed.
    const row = Math.floor(i / CABINET_GRAIN_SIZE);
    const o = ((CABINET_GRAIN_SIZE - 1 - row) * CABINET_GRAIN_SIZE + (i % CABINET_GRAIN_SIZE)) * 4;
    data[o] = Math.round(h * 255);
    data[o + 1] = Math.round(255 * Math.min(1, Math.max(0, RELIEF_ROUGHNESS_MEAN + (0.5 - h) * RELIEF_ROUGHNESS_SPREAD * 2)));
    data[o + 2] = 0;
    data[o + 3] = 255;
  }
  const map = new DataTexture(data, CABINET_GRAIN_SIZE, CABINET_GRAIN_SIZE, RGBAFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.repeat.set(1 / def.grain.tile, 1 / def.grain.tile);
  map.needsUpdate = true;
  grains.set(id, map);
  return map;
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
  // CV3-09r-4: wood gets the fine relief (bump) and a roughness map from the same grain; a fluted front keeps its flute normal map.
  const relief = look.key && !look.def.cane && !normalMap && map ? cabinetReliefMap(look.key, look.def) : null;
  const seeThrough = look.def.opacity !== undefined;
  const finishClass = cabinetFinishOf(look.key ?? '', look.def);
  const finish = CABINET_FINISH_LOOKS[finishClass];
  const material = new MeshStandardMaterial({
    // The grain map carries the colour; a flat key is its colour alone.
    color: map ? '#ffffff' : look.def.color,
    map,
    ...(normalMap ? { normalMap } : {}),
    ...(relief ? { bumpMap: relief, bumpScale: WOOD_BUMP_SCALE, roughnessMap: relief } : {}),
    roughness: relief ? Math.min(1, look.def.roughness / RELIEF_ROUGHNESS_MEAN) : look.def.roughness,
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
    // CV3-09r-7: a mirror stays a mirror in the Render view (the tracer reflects the scene itself); every other class goes back to plain.
    const mirror = finishClass === 'mirror';
    data.renderOriginal = { metalness: mirror ? (finish.metalness ?? 1) : material.metalness, envMapIntensity: material.envMapIntensity };
    data.cabinetEnvIntensity = finish.envIntensity;
    data.cabinetAlbedo = albedo;
    material.envMap = environment;
    material.envMapIntensity = cabinetEnvStrength(finish.envIntensity, albedo, 'SUN');
    if (finish.roughness !== undefined) material.roughness = relief ? Math.min(1, finish.roughness / RELIEF_ROUGHNESS_MEAN) : finish.roughness;
    if (finish.metalness !== undefined) material.metalness = finish.metalness;
    // CV3-09r-7: see-through glass shows the room reflection at grazing angles (one shared program, no texture, no draw call).
    if (seeThrough) applyGlassFresnel(material, look.def.opacity ?? 1);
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
  // S1-03a: the display rig's base as a share of the day's (1 by day, 0.5 at night).
  const ratio = displayBase(mode);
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
