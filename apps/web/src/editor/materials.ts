/**
 * Platform material library (FR-DSN-06/07). Keys are stored in the scene document;
 * the visual definition lives here so the contract stays renderer-agnostic.
 * Textures are generated procedurally in the browser (see three/surfaceTextures.ts) —
 * no texture downloads, deterministic, seamless.
 */
import {
  CABINET_MATERIAL_KEYS,
  WORKTOP_DEFAULT_MATERIAL_KEY,
  WORKTOP_MATERIAL_KEYS,
  type CabinetMaterialKey,
  type MaterialSlot,
  type WorktopMaterialKey,
  deltaE2000,
} from '@keyif/scene-engine';
import { type ColorHex } from '@keyif/scene-schema';

export type SurfaceKind =
  | 'planks'
  | 'herringbone'
  | 'tiles'
  | 'marble'
  | 'carpet'
  | 'concrete'
  | 'paint'
  | 'brick'
  | 'stripes'
  | 'damask'
  | 'geometric'
  | 'floral';

export interface SurfaceSpec {
  kind: SurfaceKind;
  /** Metres covered by one texture repeat (UVs are in metres). */
  tile: number;
  /** Secondary colour: grout / mortar / stripe / ornament. */
  accent?: string;
  /** Cell size in metres for tiles / bricks / planks. */
  cell?: number;
}

/** Wall library category, used by the wall panel's filter chips (floor materials leave it unset). */
export type MaterialGroup = 'paint' | 'brick' | 'wallpaper';

export interface MaterialDef {
  key: string;
  /** i18n key under editor.materials.* */
  nameKey: string;
  color: string;
  roughness: number;
  metalness?: number;
  /** Simple stripe pattern for the floor-plan view. */
  pattern?: 'planks' | 'tiles' | 'none';
  group?: MaterialGroup;
  surface: SurfaceSpec;
}

export const FLOOR_MATERIALS: MaterialDef[] = [
  {
    key: 'floor/oak-light',
    nameKey: 'oakLight',
    color: '#d9b98a',
    roughness: 0.7,
    pattern: 'planks',
    surface: { kind: 'planks', tile: 1.6, cell: 0.16 },
  },
  {
    key: 'floor/oak-dark',
    nameKey: 'oakDark',
    color: '#8a5a33',
    roughness: 0.65,
    pattern: 'planks',
    surface: { kind: 'planks', tile: 1.6, cell: 0.16 },
  },
  {
    key: 'floor/walnut',
    nameKey: 'walnut',
    color: '#5b3a24',
    roughness: 0.6,
    pattern: 'planks',
    surface: { kind: 'planks', tile: 1.6, cell: 0.2 },
  },
  {
    key: 'floor/herringbone-oak',
    nameKey: 'herringboneOak',
    color: '#c9a276',
    roughness: 0.65,
    pattern: 'planks',
    surface: { kind: 'herringbone', tile: 1.2, cell: 0.15 },
  },
  {
    key: 'floor/grey-laminate',
    nameKey: 'greyLaminate',
    color: '#9a9590',
    roughness: 0.75,
    pattern: 'planks',
    surface: { kind: 'planks', tile: 1.6, cell: 0.2 },
  },
  {
    key: 'floor/white-tile',
    nameKey: 'whiteTile',
    color: '#e9e6e0',
    roughness: 0.3,
    pattern: 'tiles',
    surface: { kind: 'tiles', tile: 1.2, cell: 0.6, accent: '#cfc9c0' },
  },
  {
    key: 'floor/anthracite-tile',
    nameKey: 'anthraciteTile',
    color: '#4a4a4a',
    roughness: 0.4,
    pattern: 'tiles',
    surface: { kind: 'tiles', tile: 1.2, cell: 0.6, accent: '#2f2f2f' },
  },
  {
    key: 'floor/marble-white',
    nameKey: 'marbleWhite',
    color: '#efece7',
    roughness: 0.2,
    pattern: 'tiles',
    surface: { kind: 'marble', tile: 1.6, cell: 0.8, accent: '#b9b3ad' },
  },
  {
    key: 'floor/concrete',
    nameKey: 'concrete',
    color: '#b3b0aa',
    roughness: 0.85,
    pattern: 'none',
    surface: { kind: 'concrete', tile: 2 },
  },
  {
    key: 'floor/carpet-beige',
    nameKey: 'carpetBeige',
    color: '#c8b9a0',
    roughness: 1,
    pattern: 'none',
    surface: { kind: 'carpet', tile: 2 },
  },
];

export const WALL_MATERIALS: MaterialDef[] = [
  {
    key: 'wall/paint-white',
    nameKey: 'paintWhite',
    group: 'paint',
    color: '#f3f0ea',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-cream',
    nameKey: 'paintCream',
    group: 'paint',
    color: '#efe3cf',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-sage',
    nameKey: 'paintSage',
    group: 'paint',
    color: '#b9c4b1',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-terracotta',
    nameKey: 'paintTerracotta',
    group: 'paint',
    color: '#c9856a',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-navy',
    nameKey: 'paintNavy',
    group: 'paint',
    color: '#3b4a63',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-charcoal',
    nameKey: 'paintCharcoal',
    group: 'paint',
    color: '#4d4a47',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/brick-white',
    nameKey: 'brickWhite',
    group: 'brick',
    color: '#e4dcd2',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#cfc6ba' },
  },
  {
    key: 'wall/brick-terracotta',
    nameKey: 'brickTerracotta',
    group: 'brick',
    color: '#b86f52',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#d9cbb8' },
  },
  {
    key: 'wall/wallpaper-stripe-sage',
    nameKey: 'wallpaperStripeSage',
    group: 'wallpaper',
    color: '#e3e8de',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'stripes', tile: 0.6, accent: '#b9c4b1' },
  },
  {
    key: 'wall/wallpaper-damask-cream',
    nameKey: 'wallpaperDamaskCream',
    group: 'wallpaper',
    color: '#efe6d6',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'damask', tile: 0.6, accent: '#d6c7a8' },
  },
  {
    key: 'wall/wallpaper-geo-navy',
    nameKey: 'wallpaperGeoNavy',
    group: 'wallpaper',
    color: '#34425a',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'geometric', tile: 0.5, accent: '#c8a45c' },
  },
  {
    key: 'wall/wallpaper-floral-blush',
    nameKey: 'wallpaperFloralBlush',
    group: 'wallpaper',
    color: '#f1e3df',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'floral', tile: 0.8, accent: '#c9856a' },
  },
  // Appended after the original 12 on purpose: saved scenes reference keys, never positions,
  // but the panel's "All" view keeps the historical order.
  {
    key: 'wall/paint-beige',
    nameKey: 'paintBeige',
    group: 'paint',
    color: '#d9c9b0',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-greige',
    nameKey: 'paintGreige',
    group: 'paint',
    color: '#b5ada2',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-light-grey',
    nameKey: 'paintLightGrey',
    group: 'paint',
    color: '#d0d1d2',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-dark-grey',
    nameKey: 'paintDarkGrey',
    group: 'paint',
    color: '#6f7378',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-sand',
    nameKey: 'paintSand',
    group: 'paint',
    color: '#dcbf8c',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-mustard',
    nameKey: 'paintMustard',
    group: 'paint',
    color: '#c9a227',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-brick-red',
    nameKey: 'paintBrickRed',
    group: 'paint',
    color: '#a4503b',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-coffee',
    nameKey: 'paintCoffee',
    group: 'paint',
    color: '#6b4a37',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-olive',
    nameKey: 'paintOlive',
    group: 'paint',
    color: '#8b8b4e',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-forest',
    nameKey: 'paintForest',
    group: 'paint',
    color: '#2f4a3a',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-sky',
    nameKey: 'paintSky',
    group: 'paint',
    color: '#b7cde0',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-petrol',
    nameKey: 'paintPetrol',
    group: 'paint',
    color: '#2a5f6b',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-blush',
    nameKey: 'paintBlush',
    group: 'paint',
    color: '#e8cfc8',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-rose',
    nameKey: 'paintRose',
    group: 'paint',
    color: '#c48b91',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-burgundy',
    nameKey: 'paintBurgundy',
    group: 'paint',
    color: '#6d2b3a',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-lavender',
    nameKey: 'paintLavender',
    group: 'paint',
    color: '#bfb5d3',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/brick-grey',
    nameKey: 'brickGrey',
    group: 'brick',
    color: '#a19e9a',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#7d7a76' },
  },
  {
    key: 'wall/brick-brown',
    nameKey: 'brickBrown',
    group: 'brick',
    color: '#7a5240',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#c9b9a3' },
  },
  {
    key: 'wall/wallpaper-stripe-blue',
    nameKey: 'wallpaperStripeBlue',
    group: 'wallpaper',
    color: '#dfe6ee',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'stripes', tile: 0.6, accent: '#7f9bb8' },
  },
  {
    key: 'wall/wallpaper-damask-grey',
    nameKey: 'wallpaperDamaskGrey',
    group: 'wallpaper',
    color: '#cfcdc9',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'damask', tile: 0.6, accent: '#9f9c96' },
  },
  {
    key: 'wall/wallpaper-floral-butter',
    nameKey: 'wallpaperFloralButter',
    group: 'wallpaper',
    color: '#f0e4bd',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'floral', tile: 0.8, accent: '#c9a227' },
  },
  {
    key: 'wall/wallpaper-geo-forest',
    nameKey: 'wallpaperGeoForest',
    group: 'wallpaper',
    color: '#2f5443',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'geometric', tile: 0.5, accent: '#c8a45c' },
  },
];

/** Wall materials for one filter chip; `undefined` is "All" and keeps the library order. */
export function wallMaterialsInGroup(group?: MaterialGroup): MaterialDef[] {
  return group ? WALL_MATERIALS.filter((m) => m.group === group) : WALL_MATERIALS;
}

/** Category sections for the "All" picker, preserving order within each category. */
export function groupedWallMaterials(): { group: MaterialGroup; items: MaterialDef[] }[] {
  return (['paint', 'brick', 'wallpaper'] as const).map((group) => ({
    group,
    items: wallMaterialsInGroup(group),
  }));
}

/** What a scene without an explicit `ceiling` shows: the warm white every ceiling had before. */
export const DEFAULT_CEILING_KEY = 'ceiling/paint-warm-white';

/** Legacy ceiling definitions stay available so saved ceiling/* keys render exactly as saved. */
export const CEILING_MATERIALS: MaterialDef[] = [
  {
    key: DEFAULT_CEILING_KEY,
    nameKey: 'ceilingWarmWhite',
    color: '#f2eee7',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-cool-white',
    nameKey: 'ceilingCoolWhite',
    color: '#fafbfc',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-cream',
    nameKey: 'ceilingCream',
    color: '#ecdfc6',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-light-grey',
    nameKey: 'ceilingLightGrey',
    color: '#d4d5d6',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-sage',
    nameKey: 'ceilingSage',
    color: '#cdd8c8',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-blush',
    nameKey: 'ceilingBlush',
    color: '#ecd6d0',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/paint-sky',
    nameKey: 'ceilingSky',
    color: '#c6d9ea',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'ceiling/acoustic-anthracite',
    nameKey: 'ceilingAcoustic',
    color: '#3d3d3f',
    roughness: 1,
    pattern: 'none',
    surface: { kind: 'carpet', tile: 1 },
  },
  {
    key: 'ceiling/wood-veneer',
    nameKey: 'ceilingWoodVeneer',
    color: '#b98b5e',
    roughness: 0.7,
    pattern: 'none',
    surface: { kind: 'planks', tile: 1.2, cell: 0.12 },
  },
  {
    key: 'ceiling/pattern-damask',
    nameKey: 'ceilingDamask',
    color: '#efe6d6',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'damask', tile: 0.6, accent: '#d6c7a8' },
  },
  {
    key: 'ceiling/pattern-geometric',
    nameKey: 'ceilingGeometric',
    color: '#ebe7df',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'geometric', tile: 0.5, accent: '#c8a45c' },
  },
];

/** The ceiling key to draw: the scene's own when the library knows it, otherwise the default. */
export function resolveCeilingKey(key?: string): string {
  return CEILING_MATERIALS.some((m) => m.key === key) || WALL_MATERIALS.some((m) => m.key === key)
    ? key!
    : DEFAULT_CEILING_KEY;
}

/**
 * LV-8 ADR-1 §4.1: the library key an older client shows for a free colour: the built-in of the same surface class
 * (`floor/*`, `wall/paint-*`, ceiling) nearest by CIEDE2000; the first of equal distance wins (library order).
 */
export function nearestBuiltinKey(colorHex: ColorHex, target: 'FLOOR' | 'WALL' | 'CEILING'): string {
  const pool = target === 'FLOOR' ? FLOOR_MATERIALS : target === 'CEILING' ? CEILING_MATERIALS : WALL_MATERIALS.filter((m) => m.group === 'paint');
  let best = pool[0]!;
  let bestDelta = Infinity;
  for (const material of pool) {
    const delta = deltaE2000(colorHex, material.color as ColorHex);
    if (delta < bestDelta) {
      best = material;
      bestDelta = delta;
    }
  }
  return best.key;
}

export function materialByKey(key: string): MaterialDef {
  return (
    FLOOR_MATERIALS.find((m) => m.key === key) ??
    WALL_MATERIALS.find((m) => m.key === key) ??
    CEILING_MATERIALS.find((m) => m.key === key) ??
    FLOOR_MATERIALS[0]!
  );
}

// ───────────────────────── cabinet materials (CV3-02 §7) ─────────────────────────

/**
 * How a cabinet material key is drawn. Flat paint, gloss and metal keys are a colour and a roughness with no texture;
 * wood keys add a 512² procedural grain (three/cabinetMaterials.ts), shared per key, while the materials themselves are
 * made per module instance so item fade and recess masks stay per module.
 */
export interface CabinetMaterialDef {
  color: string;
  roughness: number;
  metalness?: number;
  /** Wood: metres covered by one repeat of the grain texture (UVs are in metres, U along the grain). */
  grain?: { tile: number };
  /** See-through (glass); such a slot casts no shadow. */
  opacity?: number;
  /** CV3-09 §7.3: a tiling normal map of vertical flutes, one per `pitch` metres across the door (generated once per pitch, shared). */
  fluted?: { pitch: number };
  /** CV3-09 §7.3: the woven cane map on the recessed panel (`Part.inset`), shared. */
  cane?: true;
  /** CV3-09r-1: how the surface reflects (see `CABINET_FINISH_LOOKS`); derived from the key and roughness when a def does not name it. */
  finish?: CabinetFinish;
}

/** CV3-09r-1: the surface classes of a configured item (kitchen and storage). Each one has its own reflection settings. */
export type CabinetFinish = 'matte' | 'satin' | 'gloss' | 'wood' | 'metal' | 'brushed' | 'glass' | 'mirror';

/**
 * CV3-09r-1: what the finish class changes once the room environment is on the material. `envIntensity` is the day strength of the
 * soft reflection (night scales it with the base light); `roughness` / `metalness`, when given, replace the def's own values while
 * the environment is on (without one a metal would render near-black, so a material with no environment keeps the def's values).
 */
export interface CabinetFinishLook {
  envIntensity: number;
  roughness?: number;
  metalness?: number;
}

export const CABINET_FINISH_LOOKS: Readonly<Record<CabinetFinish, CabinetFinishLook>> = {
  matte: { envIntensity: 0.3 },
  satin: { envIntensity: 0.45 },
  gloss: { envIntensity: 0.8, roughness: 0.15 },
  wood: { envIntensity: 0.35 },
  metal: { envIntensity: 0.7, roughness: 0.3, metalness: 0.9 },
  // CV3-09r-5: handle hardware (bar, knob, gola meshes) as brushed metal: fully metallic, so its colour tints the room reflection
  // (steel, gold, bronze, black), and rougher than the polished rails so the highlight spreads along the bar like a brushed
  // finish. No texture: the smooth bar normals carry the look; same program as every other cabinet material.
  brushed: { envIntensity: 0.9, roughness: 0.38, metalness: 1 },
  // CV3-09r-7: glass reflects the room fully at grazing angles (Fresnel, `applyGlassFresnel`) and about 4 % head-on, so it takes the
  // full strength; the mirror is a real mirror: fully metallic, near-zero roughness, its pale colour the silvering's tint. The mirror
  // keeps these in the Render view too (`renderOriginal`), so the tracer also sees a mirror.
  glass: { envIntensity: 1 },
  mirror: { envIntensity: 1, roughness: 0.02, metalness: 1 },
};

/** The finish class of a catalogue key: handles are brushed metal, rails metal, glass is glass, grain is wood, the rest by roughness. */
export function cabinetFinishOf(key: string, def: CabinetMaterialDef): CabinetFinish {
  if (def.finish) return def.finish;
  if (key.startsWith('handle.')) return 'brushed';
  if (key.startsWith('metal.')) return 'metal';
  if (key.startsWith('glass.') || def.opacity !== undefined) return 'glass';
  if (def.grain) return 'wood';
  if (def.roughness <= 0.3) return 'gloss';
  return def.roughness <= 0.6 ? 'satin' : 'matte';
}

const WOOD_TILE = 0.8;

/** CV3-04 §5: a cabinet slot or the run worktop. */
export type CabinetLookSlot = MaterialSlot | 'worktop';

const RAW_CABINET_MATERIALS: Readonly<Record<CabinetMaterialKey | WorktopMaterialKey, CabinetMaterialDef>> = {
  'front.white-matt': { color: '#f2f1ec', roughness: 0.85 },
  'front.white-gloss': { color: '#f7f7f5', roughness: 0.18 },
  'front.grey-light': { color: '#c9cbcc', roughness: 0.8 },
  'front.anthracite-matt': { color: '#3b3d40', roughness: 0.85 },
  'front.oak-light': { color: '#c8a77c', roughness: 0.65, grain: { tile: WOOD_TILE } },
  'front.walnut': { color: '#6b4a33', roughness: 0.55, grain: { tile: WOOD_TILE } },
  // CV3-05a5a: the owner-approved market options (flat colours; the two oaks share the procedural grain).
  'front.cream-matt': { color: '#e6dcc6', roughness: 0.85 },
  'front.greige-matt': { color: '#b9ad9c', roughness: 0.85 },
  'front.oak-grey': { color: '#9a8f82', roughness: 0.65, grain: { tile: WOOD_TILE } },
  'front.oak-dark': { color: '#8a6a47', roughness: 0.65, grain: { tile: WOOD_TILE } },
  'front.sage-matt': { color: '#8c9b84', roughness: 0.8 },
  'front.navy-matt': { color: '#2f3e55', roughness: 0.8 },
  'front.lake-white-silk': { color: '#f0efe9', roughness: 0.5 },
  'front.lake-black-matt': { color: '#232323', roughness: 0.75 },
  'front.lake-green-deep': { color: '#34493d', roughness: 0.5 },
  'front.lake-navy-deep': { color: '#1f2b3f', roughness: 0.5 },
  // CV3-09f: the add-only keys of the Renoda Dolap storage line (flat colours, no new textures or licences).
  'front.sand-matt': { color: '#cdbfa6', roughness: 0.85 },
  'front.mink-matt': { color: '#8a7a6d', roughness: 0.85 },
  'front.cashmere-matt': { color: '#b9a894', roughness: 0.85 },
  'front.lake-cream-matt': { color: '#ece0c8', roughness: 0.75 },
  'front.lake-cashmere-matt': { color: '#c4b4a0', roughness: 0.75 },
  'front.lake-gloss-anthracite': { color: '#2c2e31', roughness: 0.18 },
  'carcass.cream-gloss': { color: '#ece3cf', roughness: 0.3 },
  'carcass.sand-beige': { color: '#cdbfa6', roughness: 0.8 },
  'carcass.walnut': { color: '#6b4a33', roughness: 0.7 },
  'carcass.mink': { color: '#8a7a6d', roughness: 0.8 },
  'carcass.cashmere': { color: '#b9a894', roughness: 0.8 },
  'handle.knob-bronze': { color: '#7a5c3e', roughness: 0.45 },
  'handle.profile-bronze': { color: '#7a5c3e', roughness: 0.45 },
  'carcass.white': { color: '#f4f4f2', roughness: 0.8 },
  'carcass.anthracite': { color: '#3b3d40', roughness: 0.8 },
  'carcass.oak-light': { color: '#c8a77c', roughness: 0.7, grain: { tile: WOOD_TILE } },
  'carcass.grey-light': { color: '#cfd0d0', roughness: 0.8 },
  'carcass.black-matt': { color: '#232323', roughness: 0.75 },
  // Handles carry no metalness here: without an environment map metalness only removes the diffuse light and turns steel
  // near-black (CV3-02b review 1). Since CV3-09r-1 the `metal` finish adds the metalness together with the environment.
  'handle.bar-steel': { color: '#a7a9ac', roughness: 0.4 },
  'handle.bar-black': { color: '#1f1f1f', roughness: 0.45 },
  'handle.knob-steel': { color: '#a7a9ac', roughness: 0.4 },
  'handle.gola': { color: '#8c8f93', roughness: 0.4 },
  'handle.knob-black': { color: '#1f1f1f', roughness: 0.45 },
  'handle.bar-gold': { color: '#b8975a', roughness: 0.4 },
  'handle.bar-bronze': { color: '#7a5c3e', roughness: 0.45 },
  'handle.profile-black': { color: '#1f1f1f', roughness: 0.45 },
  // Push-open has no hardware; until its own geometry exists it is drawn as the closest handle (a bar), see 05a5a notes.
  'handle.push-open': { color: '#8c8f93', roughness: 0.4 },
  'glass.clear': { color: '#dfe9ec', roughness: 0.05, opacity: 0.3 },
  // CV3-09b1 (review R21): the storage `metal` slot (rails, tracks, glass-door frames). Kitchen modules emit no metal part, so
  // these are unused until the storage generators (09b2) exist; flat colours, not metallic (no environment map, as handles).
  'metal.chrome': { color: '#b4b7ba', roughness: 0.35 },
  'metal.black': { color: '#1f1f1f', roughness: 0.45 },
  'metal.bronze': { color: '#7a5c3e', roughness: 0.45 },
  // CV3-04 §5: the run worktop finishes (flat colours; oak shares the procedural grain, no new textures or licences).
  'worktop.white-stone': { color: '#e9e6df', roughness: 0.55 },
  'worktop.grey-concrete': { color: '#9b9a96', roughness: 0.8 },
  'worktop.oak': { color: '#b98b5a', roughness: 0.6, grain: { tile: WOOD_TILE } },
  'worktop.black-compact': { color: '#1d1d1f', roughness: 0.5 },
  'worktop.white-quartz': { color: '#f3f2ee', roughness: 0.3 },
  'worktop.dark-stone-lam': { color: '#5f6063', roughness: 0.6 },
  'worktop.oak-solid': { color: '#b0834f', roughness: 0.6, grain: { tile: WOOD_TILE } },
  'worktop.granite-grey': { color: '#6c6e70', roughness: 0.35 },
  'worktop.quartz-anthracite': { color: '#3a3b3d', roughness: 0.3 },
  'worktop.porcelain-marble': { color: '#ecebe6', roughness: 0.25 },
};

/** The catalogue defs with their finish class filled in (CV3-09r-1). */
export const CABINET_MATERIALS: Readonly<Record<CabinetMaterialKey | WorktopMaterialKey, CabinetMaterialDef>> = Object.fromEntries(
  Object.entries(RAW_CABINET_MATERIALS).map(([key, def]) => [key, { ...def, finish: cabinetFinishOf(key, def) }]),
) as Record<CabinetMaterialKey | WorktopMaterialKey, CabinetMaterialDef>;

/** What a slot shows when its finish names nothing drawable. */
export const CABINET_SLOT_DEFAULTS: Readonly<Record<CabinetLookSlot, CabinetMaterialKey | WorktopMaterialKey>> = {
  carcass: 'carcass.white',
  front: 'front.white-matt',
  handle: 'handle.bar-steel',
  glass: 'glass.clear',
  metal: 'metal.chrome',
  worktop: WORKTOP_DEFAULT_MATERIAL_KEY,
};

/** A slot's look: `key` names the shared texture (null for a flat colour from the option itself). */
export interface CabinetLook {
  key: CabinetMaterialKey | WorktopMaterialKey | null;
  def: CabinetMaterialDef;
}

const SLOT_KEYS: Readonly<Record<CabinetLookSlot, readonly string[]>> = { ...CABINET_MATERIAL_KEYS, worktop: WORKTOP_MATERIAL_KEYS };
const isSlotKey = (slot: CabinetLookSlot, key: string | undefined): key is CabinetMaterialKey | WorktopMaterialKey =>
  key !== undefined && SLOT_KEYS[slot].includes(key);

/**
 * The look of a slot for a line option entry: its `materialKey` when this renderer knows it for that slot, else the
 * entry's own `colourHex` as a flat colour on the slot default's surface, else the slot default.
 */
export function cabinetLookOf(slot: CabinetLookSlot, option?: { materialKey?: string; colourHex?: string }): CabinetLook {
  if (isSlotKey(slot, option?.materialKey)) return { key: option.materialKey, def: CABINET_MATERIALS[option.materialKey] };
  const fallback = CABINET_SLOT_DEFAULTS[slot];
  if (option?.colourHex) return { key: null, def: { ...CABINET_MATERIALS[fallback], color: option.colourHex } };
  return { key: fallback, def: CABINET_MATERIALS[fallback] };
}

// ───────────────────────── storage looks (CV3-09 §7.3) ─────────────────────────

/** Flute pitch of the `fluted` front style, metres. */
export const FLUTE_PITCH = 0.03;

/**
 * The storage-only looks that are not catalogue keys: the glass tints (`glassTint` option values map to `glass.<value>`), the
 * mirror and the cane inset. Flat colours or generated maps; no textures from outside, no licences.
 */
const STORAGE_LOOKS = {
  'glass.bronze': { color: '#b08a63', roughness: 0.05, opacity: 0.4, finish: 'glass' as const },
  'glass.fume': { color: '#4a5056', roughness: 0.05, opacity: 0.45, finish: 'glass' as const },
  'glass.mirror': { color: '#c9d3d8', roughness: 0.04, finish: 'mirror' as const },
  'front.cane': { color: '#d4b988', roughness: 0.8, cane: true as const, finish: 'matte' as const },
} as const satisfies Record<string, CabinetMaterialDef>;

/** The look of tinted glass: `clear` is the catalogue's `glass.clear`. */
export function glassTintLook(tint: string | undefined): CabinetLook {
  if (tint === 'bronze' || tint === 'fume') return { key: null, def: STORAGE_LOOKS[`glass.${tint}`] };
  return cabinetLookOf('glass');
}
export const mirrorLook = (): CabinetLook => ({ key: null, def: STORAGE_LOOKS['glass.mirror'] });
/** The cane inset takes the front's own colour behind the weave. */
export const caneLook = (): CabinetLook => ({ key: null, def: STORAGE_LOOKS['front.cane'] });
/** A front look with the flute relief (the colour and grain stay). */
export const flutedLook = (look: CabinetLook): CabinetLook => ({ key: look.key, def: { ...look.def, fluted: { pitch: FLUTE_PITCH } } });
/** The metal look of a `metal` option value (`chrome`, `black`, `bronze`); anything else is the default. */
export const metalLookOf = (value: string | undefined): CabinetLook => cabinetLookOf('metal', value ? { materialKey: `metal.${value}` } : undefined);
