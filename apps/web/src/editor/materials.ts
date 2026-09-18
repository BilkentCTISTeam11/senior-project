/**
 * Platform material library (FR-DSN-06/07). Keys are stored in the scene document;
 * the visual definition lives here so the contract stays renderer-agnostic.
 * Procedural (colour + roughness) for the First Increment — no texture downloads.
 */
export interface MaterialDef {
  key: string;
  /** i18n key under editor.materials.* */
  nameKey: string;
  color: string;
  roughness: number;
  metalness?: number;
  /** Simple stripe pattern for planks/tiles drawn in the floor-plan view and as a canvas texture. */
  pattern?: 'planks' | 'tiles' | 'none';
}

export const FLOOR_MATERIALS: MaterialDef[] = [
  { key: 'floor/oak-light', nameKey: 'oakLight', color: '#d9b98a', roughness: 0.75, pattern: 'planks' },
  { key: 'floor/oak-dark', nameKey: 'oakDark', color: '#8a5a33', roughness: 0.7, pattern: 'planks' },
  { key: 'floor/walnut', nameKey: 'walnut', color: '#5b3a24', roughness: 0.65, pattern: 'planks' },
  { key: 'floor/grey-laminate', nameKey: 'greyLaminate', color: '#9a9590', roughness: 0.8, pattern: 'planks' },
  { key: 'floor/white-tile', nameKey: 'whiteTile', color: '#e9e6e0', roughness: 0.35, pattern: 'tiles' },
  { key: 'floor/anthracite-tile', nameKey: 'anthraciteTile', color: '#4a4a4a', roughness: 0.4, pattern: 'tiles' },
  { key: 'floor/carpet-beige', nameKey: 'carpetBeige', color: '#c8b9a0', roughness: 1, pattern: 'none' },
];

export const WALL_MATERIALS: MaterialDef[] = [
  { key: 'wall/paint-white', nameKey: 'paintWhite', color: '#f3f0ea', roughness: 0.95, pattern: 'none' },
  { key: 'wall/paint-cream', nameKey: 'paintCream', color: '#efe3cf', roughness: 0.95, pattern: 'none' },
  { key: 'wall/paint-sage', nameKey: 'paintSage', color: '#b9c4b1', roughness: 0.95, pattern: 'none' },
  { key: 'wall/paint-terracotta', nameKey: 'paintTerracotta', color: '#c9856a', roughness: 0.95, pattern: 'none' },
  { key: 'wall/paint-navy', nameKey: 'paintNavy', color: '#3b4a63', roughness: 0.95, pattern: 'none' },
  { key: 'wall/paint-charcoal', nameKey: 'paintCharcoal', color: '#4d4a47', roughness: 0.95, pattern: 'none' },
  { key: 'wall/brick-white', nameKey: 'brickWhite', color: '#e4dcd2', roughness: 0.9, pattern: 'tiles' },
];

export function materialByKey(key: string): MaterialDef {
  return FLOOR_MATERIALS.find((m) => m.key === key) ?? WALL_MATERIALS.find((m) => m.key === key) ?? FLOOR_MATERIALS[0]!;
}

/** FR-DSN-08 lighting presets: ambient + sun; a fixture item adds a point light at its position. */
export interface LightingDef {
  key: 'DAYLIGHT' | 'WARM_EVENING' | 'COOL_WHITE' | 'DIM';
  nameKey: string;
  ambient: number;
  sun: number;
  sunColor: string;
  fixtureColor: string;
  fixtureIntensity: number;
  background: string;
}

export const LIGHTING_PRESETS: LightingDef[] = [
  { key: 'DAYLIGHT', nameKey: 'daylight', ambient: 0.9, sun: 1.6, sunColor: '#fff6e6', fixtureColor: '#fff2d6', fixtureIntensity: 6, background: '#eef0f2' },
  { key: 'WARM_EVENING', nameKey: 'warmEvening', ambient: 0.45, sun: 0.4, sunColor: '#ffd9a8', fixtureColor: '#ffbd73', fixtureIntensity: 14, background: '#d9d2c8' },
  { key: 'COOL_WHITE', nameKey: 'coolWhite', ambient: 0.8, sun: 1.1, sunColor: '#e8f0ff', fixtureColor: '#e6f0ff', fixtureIntensity: 10, background: '#eaeef2' },
  { key: 'DIM', nameKey: 'dim', ambient: 0.25, sun: 0.15, sunColor: '#c9c9d8', fixtureColor: '#ffc27a', fixtureIntensity: 18, background: '#b8b4ae' },
];
