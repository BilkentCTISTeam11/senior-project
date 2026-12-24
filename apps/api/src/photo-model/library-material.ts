/**
 * OC-30 step 1 (finish `f4`): what the finish needs of a `LibraryMaterial` row (spec S2, S6, S7), as plain data. The rows
 * live in the database (`library_material`); the loop or the offline tool reads one, fetches its runtime maps through the
 * sha256-checked cache (`library-store.ts`) and hands both to the pure finish. Nothing here reads storage.
 */

import type { FinishPattern } from './photo-pattern';
import type { GrainDirection } from './grain-direction';

export type LibrarySource = 'POLYHAVEN' | 'AMBIENTCG' | 'GENERATED' | 'PARAMETRIC';
export type LibraryTintMode = 'GAIN' | 'TWO_POINT' | 'FIXED' | 'FACTOR';
/** The grain rule a class follows (C §2.1, §4.3): wood, brushed metal, weaves along the part's long axis; fabric vertical. */
export type LibraryGrainRule = 'LONG_AXIS' | 'VERTICAL' | null;
/** The 15 classes of C §2.1. */
export const LIBRARY_CLASSES = ['wood', 'laminate', 'lacquer', 'stone', 'ceramic', 'concrete', 'fabric', 'leather', 'weave', 'metal', 'glass', 'mirror', 'plastic', 'rug', 'other'] as const;
export type LibraryClass = (typeof LIBRARY_CLASSES)[number];

/** The glTF extensions a row asks for. None is ever marked required. */
export interface LibraryExtensions {
  /** `KHR_materials_specular` factor (matte fabrics 0.25). */
  specular?: number;
  /** `KHR_materials_sheen`: colour = min(1, k × the tint target), roughness. */
  sheen?: { k: number; roughness: number };
  /** `KHR_materials_clearcoat` (factor 1) with this coat roughness. */
  clearcoat?: { roughness: number };
  /** `KHR_materials_transmission` + `_ior` + `_volume` (glass). */
  transmission?: { factor: number; ior: number; thicknessMm: number; attenuation?: [number, number, number]; attenuationDistanceM?: number };
}

/** The row's parameters (`params` json). */
export interface LibraryParams {
  roughness: number;
  metallic: number;
  normalScale: number;
  /** GAIN: how much of the asset's own per-channel variation is kept (0 fabric … 0.6 wood). */
  chromaKeep: number;
  /** GAIN: match the photo's contrast (wood, stone). */
  contrastMatch: boolean;
  grainRule: LibraryGrainRule;
  /** Metals, glass, mirror and parametric rows that take no photo colour: their base colour (linear). */
  baseLinear?: [number, number, number];
  /** FACTOR rows that take the photo colour as their base colour factor. */
  takesColour?: boolean;
  /** TWO_POINT: the base's L* band, the vein colour (linear) and whether the veins are lighter or darker than the base. */
  twoPoint?: { baseBand: [number, number]; vein: [number, number, number]; polarity: 'LIGHT' | 'DARK' };
  /** The colour a material takes when no region gave one (`NO_REGION`, architect A7), linear. */
  defaultLinear: [number, number, number];
  /** A row that has an alpha (opacity) map: `alphaMode` MASK at this cutoff. */
  alphaCutoff?: number;
  extensions: LibraryExtensions;
  /** A generated map's generator name and seed (GENERATED rows). */
  generator?: { name: string; version: number; seed: number };
}

/** What the finish reads of a row. */
export interface LibraryMaterialRow {
  slug: string;
  /** The row's revision (a changed asset or parameter makes a new revision; the slug is stable). */
  revision: number;
  /** The library release tag the revision belongs to (`v1`). */
  libraryVersion: string;
  source: LibrarySource;
  sourceAssetId: string | null;
  class: LibraryClass;
  family: string;
  tintMode: LibraryTintMode;
  repeatWidthMm: number;
  repeatHeightMm: number;
  /** The colour map's streak angle (0 across, 90 down); null isotropic. */
  grainAngleDeg: number | null;
  /** `logContrast` of the runtime colour map (null without one). */
  contrast: number | null;
  params: LibraryParams;
}

/** One library material on one GLB material (`AgentFinishInput.library`). */
export interface AgentFinishLibraryInput {
  /** The GLB material's name (the slot). */
  material: string;
  row: LibraryMaterialRow;
  /** The runtime maps' bytes as stored (colour JPEG 1024, normal JPEG/PNG 512, metallic-roughness JPEG 512). */
  maps: { colour?: Uint8Array; normal?: Uint8Array; mr?: Uint8Array };
  /**
   * OC-30 step 2: the tint's target as the pick decided it from the guarded regions (`material-pick.ts`). Used after a pin and a
   * revised colour, in place of measuring the regions again. Absent (the offline tools): measured from `colourRegions`.
   */
  reference?: { origin: 'measured' | 'revised' | 'NO_REGION' | 'NO_REGION_DECLARED'; linear: [number, number, number]; photoContrast: number | null; calm?: true; view?: number; pile?: [number, number, number]; metal?: [number, number, number]; spread?: 'REGION_SPREAD_PAIR' | 'REGION_SPREAD' };
  /** OC-30 step 6b: which way the grain runs, by facing (`MaterialPick.grain`). Absent: along each part's longer side. */
  grain?: GrainDirection;
  /** OC-35 (`sc-5g`): the pattern of the product's own photo, in place of the row's maps. */
  pattern?: FinishPattern;
  /** The repeat's scale (0.5–2; absent 1). */
  scale?: number;
  /** A quarter turn of the pattern (absent 0). */
  rotationDeg?: 0 | 90;
}

export const LIBRARY_SCALE_MIN = 0.5;
export const LIBRARY_SCALE_MAX = 2;
