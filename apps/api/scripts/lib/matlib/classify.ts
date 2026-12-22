/**
 * OC-30 step 1 (spec S4 "Classify", "Size"; D21): the automatic mapping from the sources' categories and tags to our class,
 * family, visibility and default repeat, for assets the starter pool does not curate (the full run, L1). Skipped: overlay
 * maps that are not materials. Hidden by default (kept, an admin can show them): terrain, ground, road and the like.
 * L1's audit of 100 random rows checks this table; it is a first version.
 */
import type { LibraryClass } from '../../../src/photo-model/library-material';

export interface Classified { class: LibraryClass; family: string; visible: boolean; hiddenReason: string | null; skip: string | null; repeatMm: number; scaleEstimated: boolean }

/** ambientCG categories (as in `acg-index.json`'s `cat`). */
const ACG: Record<string, [LibraryClass, string, number] | 'HIDDEN' | 'SKIP'> = {
  Wood: ['wood', 'wood', 1000], WoodFloor: ['wood', 'wood floor', 1000], 'Wood Floor': ['wood', 'wood floor', 1000], Planks: ['wood', 'planks', 1000], Bamboo: ['wood', 'bamboo', 1000],
  Chipboard: ['wood', 'chipboard', 1000], Cork: ['wood', 'cork', 500], PaintedWood: ['wood', 'painted wood', 1000], 'Painted Wood': ['wood', 'painted wood', 1000], Plywood: ['wood', 'plywood', 1000],
  Fabric: ['fabric', 'fabric', 300], Carpet: ['rug', 'carpet', 400], Leather: ['leather', 'leather', 400], Wicker: ['weave', 'wicker', 250], Rope: ['weave', 'rope', 250], Tatami: ['weave', 'tatami', 500],
  Marble: ['stone', 'marble', 1500], Onyx: ['stone', 'onyx', 1500], Travertine: ['stone', 'travertine', 1500], Granite: ['stone', 'granite', 1000], Terrazzo: ['stone', 'terrazzo', 600],
  Concrete: ['concrete', 'concrete', 1500], Plaster: ['concrete', 'plaster', 1500], Porcelain: ['ceramic', 'porcelain', 600], Tiles: ['ceramic', 'tiles', 1000],
  Metal: ['metal', 'metal', 300], MetalPlates: ['metal', 'metal plates', 1000], 'Metal Plates': ['metal', 'metal plates', 1000], Plastic: ['plastic', 'plastic', 300], Rubber: ['plastic', 'rubber', 300],
  Paper: ['other', 'paper', 300], Cardboard: ['other', 'cardboard', 300], Foam: ['other', 'foam', 300], AcousticFoam: ['other', 'acoustic foam', 500],
  PavingStones: 'HIDDEN', 'Paving Stones': 'HIDDEN', Bricks: 'HIDDEN', Ground: 'HIDDEN', Rock: 'HIDDEN', Rocks: 'HIDDEN', Asphalt: 'HIDDEN', Snow: 'HIDDEN', Gravel: 'HIDDEN', Grass: 'HIDDEN',
  Moss: 'HIDDEN', Bark: 'HIDDEN', Road: 'HIDDEN', RoadLines: 'HIDDEN', Sign: 'HIDDEN', Ice: 'HIDDEN', Lava: 'HIDDEN', Sand: 'HIDDEN', Roofing: 'HIDDEN', Facade: 'HIDDEN', Fence: 'HIDDEN',
  'Surface Imperfections': 'SKIP', SurfaceImperfections: 'SKIP', Fingerprints: 'SKIP', Smear: 'SKIP', Scratches: 'SKIP', Footsteps: 'SKIP', Decal: 'SKIP',
};
/** Poly Haven categories, the first that matches wins. */
const PH: [string, LibraryClass | 'HIDDEN', string][] = [
  ['terrain', 'HIDDEN', ''], ['outdoor', 'HIDDEN', ''], ['road', 'HIDDEN', ''], ['rock', 'HIDDEN', ''], ['brick', 'HIDDEN', ''],
  ['wood', 'wood', 'wood'], ['fabric', 'fabric', 'fabric'], ['leather', 'leather', 'leather'], ['metal', 'metal', 'metal'], ['marble', 'stone', 'marble'],
  ['stone', 'stone', 'stone'], ['concrete', 'concrete', 'concrete'], ['plaster', 'concrete', 'plaster'], ['tiles', 'ceramic', 'tiles'], ['floor', 'wood', 'floor'],
];

export function classifyAmbientCg(category: string): Classified {
  const hit = ACG[category] ?? ACG[category.replace(/\s+/g, '')];
  if (hit === 'SKIP') return { class: 'other', family: category.toLowerCase(), visible: false, hiddenReason: null, skip: 'not a surface material (overlay map)', repeatMm: 1000, scaleEstimated: true };
  if (hit === 'HIDDEN' || hit === undefined) {
    return { class: 'other', family: category.toLowerCase(), visible: false, hiddenReason: hit === 'HIDDEN' ? 'terrain or exterior' : 'category not mapped', skip: null, repeatMm: 1000, scaleEstimated: true };
  }
  return { class: hit[0], family: hit[1], visible: true, hiddenReason: null, skip: null, repeatMm: hit[2], scaleEstimated: true };
}

export function classifyPolyHaven(categories: readonly string[], dimensionsMm: readonly number[] | undefined): Classified {
  const cats = categories.map((c) => c.toLowerCase());
  const repeat = dimensionsMm && dimensionsMm[0]! > 0 ? Math.round(dimensionsMm[0]!) : 1000;
  for (const [key, cls, family] of PH) {
    if (!cats.some((c) => c.includes(key))) continue;
    if (cls === 'HIDDEN') return { class: 'other', family: key, visible: false, hiddenReason: 'terrain or exterior', skip: null, repeatMm: repeat, scaleEstimated: !(dimensionsMm && dimensionsMm[0]! > 0) };
    return { class: cls, family, visible: true, hiddenReason: null, skip: null, repeatMm: repeat, scaleEstimated: !(dimensionsMm && dimensionsMm[0]! > 0) };
  }
  return { class: 'other', family: cats[0] ?? 'other', visible: false, hiddenReason: 'category not mapped', skip: null, repeatMm: repeat, scaleEstimated: !(dimensionsMm && dimensionsMm[0]! > 0) };
}
