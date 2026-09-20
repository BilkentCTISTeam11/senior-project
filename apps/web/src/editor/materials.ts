/**
 * Platform material library (FR-DSN-06/07). Keys are stored in the scene document;
 * the visual definition lives here so the contract stays renderer-agnostic.
 * Textures are generated procedurally in the browser (see three/surfaceTextures.ts) —
 * no texture downloads, deterministic, seamless.
 */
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

export interface MaterialDef {
  key: string;
  /** i18n key under editor.materials.* */
  nameKey: string;
  color: string;
  roughness: number;
  metalness?: number;
  /** Simple stripe pattern for the floor-plan view. */
  pattern?: 'planks' | 'tiles' | 'none';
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
    color: '#f3f0ea',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-cream',
    nameKey: 'paintCream',
    color: '#efe3cf',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-sage',
    nameKey: 'paintSage',
    color: '#b9c4b1',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-terracotta',
    nameKey: 'paintTerracotta',
    color: '#c9856a',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-navy',
    nameKey: 'paintNavy',
    color: '#3b4a63',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/paint-charcoal',
    nameKey: 'paintCharcoal',
    color: '#4d4a47',
    roughness: 0.95,
    pattern: 'none',
    surface: { kind: 'paint', tile: 2 },
  },
  {
    key: 'wall/brick-white',
    nameKey: 'brickWhite',
    color: '#e4dcd2',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#cfc6ba' },
  },
  {
    key: 'wall/brick-terracotta',
    nameKey: 'brickTerracotta',
    color: '#b86f52',
    roughness: 0.9,
    pattern: 'tiles',
    surface: { kind: 'brick', tile: 1, cell: 0.25, accent: '#d9cbb8' },
  },
  {
    key: 'wall/wallpaper-stripe-sage',
    nameKey: 'wallpaperStripeSage',
    color: '#e3e8de',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'stripes', tile: 0.6, accent: '#b9c4b1' },
  },
  {
    key: 'wall/wallpaper-damask-cream',
    nameKey: 'wallpaperDamaskCream',
    color: '#efe6d6',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'damask', tile: 0.6, accent: '#d6c7a8' },
  },
  {
    key: 'wall/wallpaper-geo-navy',
    nameKey: 'wallpaperGeoNavy',
    color: '#34425a',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'geometric', tile: 0.5, accent: '#c8a45c' },
  },
  {
    key: 'wall/wallpaper-floral-blush',
    nameKey: 'wallpaperFloralBlush',
    color: '#f1e3df',
    roughness: 0.9,
    pattern: 'none',
    surface: { kind: 'floral', tile: 0.8, accent: '#c9856a' },
  },
];

export function materialByKey(key: string): MaterialDef {
  return (
    FLOOR_MATERIALS.find((m) => m.key === key) ??
    WALL_MATERIALS.find((m) => m.key === key) ??
    FLOOR_MATERIALS[0]!
  );
}

/** FR-DSN-08 lighting presets: ambient + sun; a fixture item adds a point light at its position. */
export interface LightingDef {
  key: 'DAYLIGHT' | 'WARM_EVENING' | 'COOL_WHITE' | 'DIM';
  nameKey: string;
  ambient: number;
  sun: number;
  sunColor: string;
  sunDirection: [number, number, number];
  fixtureColor: string;
  fixtureIntensity: number;
  background: string;
}

export const LIGHTING_PRESETS: LightingDef[] = [
  {
    key: 'DAYLIGHT',
    nameKey: 'daylight',
    ambient: 0.9,
    sun: 1.6,
    sunColor: '#fff6e6',
    sunDirection: [0.45, 0.82, 0.35],
    fixtureColor: '#fff2d6',
    fixtureIntensity: 6,
    background: '#eef0f2',
  },
  {
    key: 'WARM_EVENING',
    nameKey: 'warmEvening',
    ambient: 0.45,
    sun: 0.4,
    sunColor: '#ffd9a8',
    sunDirection: [0.78, 0.3, 0.55],
    fixtureColor: '#ffbd73',
    fixtureIntensity: 14,
    background: '#d9d2c8',
  },
  {
    key: 'COOL_WHITE',
    nameKey: 'coolWhite',
    ambient: 0.8,
    sun: 1.1,
    sunColor: '#e8f0ff',
    sunDirection: [0.35, 0.88, -0.3],
    fixtureColor: '#e6f0ff',
    fixtureIntensity: 10,
    background: '#eaeef2',
  },
  {
    key: 'DIM',
    nameKey: 'dim',
    ambient: 0.25,
    sun: 0.15,
    sunColor: '#c9c9d8',
    sunDirection: [-0.4, 0.55, -0.7],
    fixtureColor: '#ffc27a',
    fixtureIntensity: 18,
    background: '#b8b4ae',
  },
];
