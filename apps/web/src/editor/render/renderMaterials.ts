import {
  type Color,
  DoubleSide,
  LinearSRGBColorSpace,
  type Material,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type Texture,
} from 'three';
import { bakedProbeGate } from '../three/bakedProbe';
import { fixtureGlowBase } from '../three/fixtureEmission';
import { isGlassMaterial } from '../three/glassMaterial';
import { RECESS_PROGRAM_KEY } from '../three/recessMaterials';
import { restOpacityOf } from './renderTags';

/**
 * LV-8i-1b: material normalisation for the tracer. Every material of the render scene is a NEW MeshStandard/Physical instance (the live
 * materials are never touched). Table:
 * - MeshStandard / MeshPhysical: cloned; fade state restored (shell `base` / `renderRest`, item fade `itemOpacity`), editor metal
 *   changes undone (`renderOriginal`), selection-highlight emissive cleared.
 * - MeshBasic / MeshLambert / MeshPhong: MeshStandard with the same colour, map, alphaMap, opacity, side (roughness 0.9 / 0.9 / 0.5).
 * - glass (the live detection, `isGlassMaterial`): MeshPhysical, transmission 1, ior 1.5, thickness 0 (thin), opaque flags.
 * - anything else (Toon, Matcap, Normal, Depth, Shader, Line, ...): a neutral MeshStandard and an `unsupported` entry.
 * - a recess shader patch (`recessMaterials.ts`) is not carried over (clone drops the hooks): the host stays uncut and it is reported.
 */

export type UnsupportedKind = 'recess-cutout' | 'material' | 'object-type' | 'skinned-mesh' | 'coplanar' | 'loading-placeholder' | 'housing-missing';
export interface RenderUnsupported {
  kind: UnsupportedKind;
  /** Placed-item id or captured id when the object belongs to one. */
  itemId?: string;
  name: string;
  detail: string;
}

/** LV-8i: `SurfaceMaterial`'s selection-highlight emissive (RoomShell); the highlight is an editor cue, never light. */
export const SELECTION_EMISSIVE_HEX = 0x34d399;
/** LV-8i: the neutral stand-in for a material the tracer cannot take. */
export const NEUTRAL_COLOUR = '#bdb8b0';
export const GLASS_IOR = 1.5;
/** LV-8i v1 look choice: a lit non-metal shade is thinly translucent so it does not look dead; the analytic light does the lighting. */
export const SHADE_TRANSMISSION = 0.35;
export const SHADE_MIN_ROUGHNESS = 0.6;
/** LV-8i: a lamp's own "Glow" / disc surface shows this luminance (nits) times the light colour, a fixed cap: the analytic light lights the room, never this emissive. */
export const GLOW_NITS = 2000;

export interface MaterialContext {
  meshName: string;
  itemId?: string;
  /** A curtain's meshes keep their opacity (stochastic pass-through in the tracer) instead of becoming glass. */
  noGlass: boolean;
  unsupported: RenderUnsupported[];
  stats: { converted: number; basic: number; glass: number; highlightsCleared: number; restored: number; metalsRestored: number };
}

type Flagged = Material & Record<string, unknown>;

const safeUserData = (userData: Record<string, unknown>): Record<string, unknown> => {
  try {
    return JSON.parse(JSON.stringify(userData)) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** LV-8i: whether the material carries the recess discard patch (its program key is composed with `RECESS_PROGRAM_KEY`). */
export function isRecessPatched(material: Material): boolean {
  try {
    return material.customProgramCacheKey().includes(RECESS_PROGRAM_KEY);
  } catch {
    return false;
  }
}

function restoreFade(m: MeshStandardMaterial, source: Material): boolean {
  const ud = source.userData as Record<string, unknown>;
  if (typeof ud.itemOpacity === 'number') {
    m.opacity = ud.itemOpacity;
    m.transparent = ud.itemTransparent === true;
    m.depthWrite = ud.itemDepthWrite === undefined ? true : ud.itemDepthWrite === true;
    return true;
  }
  // LV-8i: the slab rim (`normalised`) is opaque whenever its wall is at rest; the fade only makes it transparent while the wall leaves.
  if (ud.normalised === true) {
    m.opacity = 1;
    m.transparent = false;
    m.depthWrite = true;
    return true;
  }
  const rest = restOpacityOf(ud);
  if (rest === undefined) return false;
  m.opacity = rest;
  // A stored resting `transparent` (a fitted GLB material, `applyAlpha`) wins over the opacity rule.
  const stored = (ud.renderRest as { transparent?: unknown } | undefined)?.transparent;
  m.transparent = typeof stored === 'boolean' ? stored : rest < 0.999;
  const storedDepth = (ud.renderRest as { depthWrite?: unknown } | undefined)?.depthWrite;
  m.depthWrite = typeof storedDepth === 'boolean' ? storedDepth : rest >= 0.999 ? true : m.depthWrite;
  return true;
}

function copyCommon(target: MeshStandardMaterial, source: Flagged, roughness: number): MeshStandardMaterial {
  const colour = source.color as Color | undefined;
  if (colour?.isColor) target.color.copy(colour);
  target.map = (source.map as Texture | null | undefined) ?? null;
  target.alphaMap = (source.alphaMap as Texture | null | undefined) ?? null;
  target.opacity = source.opacity;
  target.transparent = source.transparent;
  target.side = source.side;
  target.vertexColors = source.vertexColors;
  target.alphaTest = source.alphaTest;
  target.roughness = roughness;
  target.metalness = 0;
  target.name = source.name;
  return target;
}

function standardClone(source: MeshStandardMaterial, ctx: MaterialContext): MeshStandardMaterial {
  const m = source.clone();
  const saved = safeUserData(source.userData);
  m.userData = saved;
  if (restoreFade(m, source)) ctx.stats.restored++;
  // S7-07b nit: the baked probe is a live-view stand-in; the clone copied its cube, the tracer must not see it.
  const probe = bakedProbeGate(source);
  if (probe) {
    m.envMap = null;
    m.envMapIntensity = probe.previousEnvMapIntensity;
  }
  const original = source.userData.renderOriginal as { metalness?: number; envMapIntensity?: number } | undefined;
  if (original) {
    if (typeof original.metalness === 'number') m.metalness = original.metalness;
    if (typeof original.envMapIntensity === 'number') m.envMapIntensity = original.envMapIntensity;
    m.envMap = null;
    ctx.stats.metalsRestored++;
  }
  // S7-07a §9 item 6: the baked camera scales a lit fixture's live glow; the render and the bake see the unscaled intensity.
  const glowBase = fixtureGlowBase(source);
  if (glowBase !== undefined) m.emissiveIntensity = glowBase;
  if (m.emissive.getHex() === SELECTION_EMISSIVE_HEX && m.emissiveIntensity > 0) {
    m.emissiveIntensity = 0;
    ctx.stats.highlightsCleared++;
  }
  // CV3-09r-6: the open-interior lift is a raster stand-in for fill light; the tracer lights the cavity itself.
  if (source.userData.interiorLift === true) {
    m.emissiveIntensity = 0;
    m.emissiveMap = null;
  }
  // CV3-09r-3: the baked cavity occlusion is a raster stand-in; the tracer lights the cavity itself, so it never sees the vertex colour.
  if (source.userData.bakedAo === true) m.vertexColors = false;
  // S7-05: strip any active WebGL baked lightmap so path-traced renders and re-bakes are never double-lit.
  m.lightMap = null;
  m.lightMapIntensity = 1;
  // LV-8i: the tracer ignores these; clearing them keeps a lint of the output honest.
  m.polygonOffset = false;
  return m;
}

/** LV-8i: a thin glass pane: Physical, full transmission, ior 1.5, thickness 0, the tint kept as the colour, opaque render flags. */
export function toGlass(source: MeshStandardMaterial): MeshPhysicalMaterial {
  const glass = new MeshPhysicalMaterial();
  glass.name = source.name;
  glass.color.copy(source.color);
  glass.map = source.map;
  glass.normalMap = source.normalMap;
  glass.roughness = Math.min(source.roughness, 0.1);
  glass.metalness = 0;
  glass.side = source.side === DoubleSide ? DoubleSide : source.side;
  const own = (source as Partial<MeshPhysicalMaterial>).transmission;
  glass.transmission = own !== undefined && own > 0 ? own : 1;
  glass.ior = GLASS_IOR;
  glass.thickness = 0;
  glass.opacity = 1;
  glass.transparent = false;
  glass.depthWrite = true;
  return glass;
}

function neutral(source: Flagged): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: NEUTRAL_COLOUR, roughness: 0.9, metalness: 0, name: source.name });
}

/** LV-8i: the render material for one live material, as the table in the file header says. */
export function toRenderMaterial(source: Material, ctx: MaterialContext): Material {
  const src = source as Flagged;
  if (isRecessPatched(source))
    ctx.unsupported.push({
      kind: 'recess-cutout',
      ...(ctx.itemId ? { itemId: ctx.itemId } : {}),
      name: ctx.meshName,
      detail: 'recess cut-out is a shader discard; the host surface is rendered uncut',
    });
  let out: Material;
  if (src.isMeshStandardMaterial) {
    out = standardClone(source as MeshStandardMaterial, ctx);
  } else if (src.isMeshBasicMaterial || src.isMeshLambertMaterial || src.isMeshPhongMaterial) {
    const rough = src.isMeshPhongMaterial ? 0.5 : src.isMeshBasicMaterial ? 1 : 0.9;
    const m = copyCommon(new MeshStandardMaterial(), src, rough);
    m.userData = safeUserData(source.userData);
    if (restoreFade(m, source)) ctx.stats.restored++;
    ctx.stats.basic++;
    // Marks a former unlit surface (a lamp's flush diffuser disc): the hand-over may give it the capped lamp glow.
    m.userData.renderFromBasic = true;
    out = m;
  } else {
    ctx.unsupported.push({ kind: 'material', ...(ctx.itemId ? { itemId: ctx.itemId } : {}), name: ctx.meshName, detail: `${source.type} replaced by a neutral MeshStandardMaterial` });
    out = neutral(src);
  }
  ctx.stats.converted++;
  const std = out as MeshStandardMaterial;
  // LV-8i: glass is detected AFTER the fade reset (a faded wall is transparent and < 0.9 opaque, exactly the glass rule).
  // A cut-out (alphaMap / alphaTest) stays a cut-out.
  if (!ctx.noGlass && std.isMeshStandardMaterial && !std.alphaMap && !(std.alphaTest > 0) && isGlassMaterial({ name: std.name, transparent: std.transparent, opacity: std.opacity, transmission: (std as Partial<MeshPhysicalMaterial>).transmission }, ctx.meshName)) {
    const glass = toGlass(std);
    glass.userData = std.userData;
    out.dispose();
    ctx.stats.glass++;
    return glass;
  }
  return out;
}

/** LV-8i v1 look: a thin translucent shade, Physical, transmission 0.35, roughness >= 0.6, opaque flags; the colour and maps stay. */
export function toTranslucentShade(source: MeshStandardMaterial): MeshPhysicalMaterial {
  const shade = new MeshPhysicalMaterial();
  shade.name = source.name;
  shade.color.copy(source.color);
  shade.map = source.map;
  shade.normalMap = source.normalMap;
  shade.side = source.side;
  shade.roughness = Math.max(SHADE_MIN_ROUGHNESS, source.roughness);
  shade.metalness = 0;
  shade.transmission = SHADE_TRANSMISSION;
  shade.ior = 1.5;
  shade.thickness = 0;
  shade.userData = { ...source.userData, renderShade: true };
  return shade;
}

/**
 * LV-9 1d: a lit lamp's glow surface shows its PHYSICAL luminance, `L = lumens / (pi * A)` over the glow meshes' world area, clamped to
 * this range (nits): a frosted 60 W bulb is ~25 000, an opal shade a few thousand. Before LV-9 every glow was the flat `GLOW_NITS`.
 */
export const GLOW_NITS_RANGE = { min: 500, max: 30_000 } as const;
/** LV-9 1d: the tracer's indirect clamp (`INDIRECT_CLAMP_NITS` in renderTracer.ts): an emissive surface adds at most this to bounce light. */
export const GLOW_INDIRECT_CAP_NITS = 2000;

export function glowNits(lumens: number, area: number): number {
  if (!(lumens > 0) || !(area > 0)) return GLOW_NITS;
  return Math.min(GLOW_NITS_RANGE.max, Math.max(GLOW_NITS_RANGE.min, lumens / (Math.PI * area)));
}

/**
 * LV-9 1d: the lumens the analytic light keeps once its glow surface also emits. The glow is not light-sampled, but its bounce share
 * (`pi * A * min(L, GLOW_INDIRECT_CAP_NITS)`) still reaches the room; that much comes off the analytic light, never more than half.
 */
export function analyticLumensWithGlow(lumens: number, area: number, nits: number): number {
  if (!(lumens > 0) || !(area > 0)) return lumens;
  return Math.max(0.5 * lumens, lumens - Math.PI * area * Math.min(nits, GLOW_INDIRECT_CAP_NITS));
}

/** LV-8i: a lamp-glow copy of a material: emissive = linear light colour x `nits` (default `GLOW_NITS`), intensity 1 (the level is in the colour). */
export function withGlow(source: MeshStandardMaterial, colour: readonly [number, number, number], nits: number = GLOW_NITS): MeshStandardMaterial {
  const m = source.clone();
  m.userData = { ...source.userData, renderGlow: true };
  m.emissive.setRGB(colour[0] * nits, colour[1] * nits, colour[2] * nits, LinearSRGBColorSpace);
  m.emissiveIntensity = 1;
  return m;
}
