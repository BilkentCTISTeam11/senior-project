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

/**
 * OC-36 (L1 audit of all 2,872 rows): the category lists above hid by one word ("outdoor" is said of indoor plaster and oak
 * planks too) and gave "floor" rows the class wood (asphalt among them). The source's own category path says what the surface
 * IS, so stored rows are classified by it. Visible: what a piece of furniture, a wall, a floor or a ceiling of a home is made
 * of. Hidden: ground, roads, cliffs, rubble, roofs, bark, whole facades, signs, food and objects that are not a surface.
 */
export interface StoredClass { class: LibraryClass; family: string; familyTr: string; visible: boolean; hiddenReason: string | null }
type Rule = [prefix: string, cls: LibraryClass, family: string, familyTr: string];
/** Poly Haven's path; the longest prefix wins. Not listed: hidden. */
const PATHS: Rule[] = [
  ['Brick & Block/Clay Brick', 'ceramic', 'brick', 'Tuğla'],
  ['Ceramic', 'ceramic', 'tiles', 'Karo'], ['Ceramic/Terracotta', 'ceramic', 'terracotta', 'Terracotta'], ['Ceramic/Terrazzo & Mosaic', 'stone', 'terrazzo', 'Terrazzo'],
  ['Concrete/Cast Walls & Floors', 'concrete', 'concrete', 'Beton'], ['Concrete/Plaster & Stucco', 'concrete', 'plaster', 'Sıva'], ['Concrete/Plaster & Stucco/Painted Plaster', 'concrete', 'painted plaster', 'Boyalı sıva'],
  ['Metal', 'metal', 'metal', 'Metal'],
  ['Paper & Card/Wallpaper', 'other', 'wallpaper', 'Duvar kâğıdı'],
  ['Plastic & Rubber', 'plastic', 'plastic', 'Plastik'], ['Plastic & Rubber/Foam', 'other', 'foam', 'Sünger'], ['Plastic & Rubber/Rubber', 'plastic', 'rubber', 'Kauçuk'], ['Plastic & Rubber/Vinyl & Linoleum', 'plastic', 'vinyl', 'Vinil'],
  ['Stone/Slabs & Tiles', 'stone', 'stone', 'Taş'], ['Stone/Slabs & Tiles/Marble', 'stone', 'marble', 'Mermer'],
  ['Textiles & Leather', 'fabric', 'fabric', 'Kumaş'], ['Textiles & Leather/Leather', 'leather', 'leather', 'Deri'], ['Textiles & Leather/Carpet & Matting', 'rug', 'carpet', 'Halı'],
  ['Wood/Boards & Planks', 'wood', 'planks', 'Ahşap'], ['Wood/Engineered Wood', 'wood', 'engineered wood', 'Ahşap levha'], ['Wood/Veneer', 'wood', 'wood', 'Ahşap'],
];
/** ambientCG categories the first table hid although they suit an interior. */
const ACG_INTERIOR: Record<string, [LibraryClass, string, string]> = {
  Bricks: ['ceramic', 'brick', 'Tuğla'], 'Painted Bricks': ['ceramic', 'painted brick', 'Boyalı tuğla'], 'Glazed Terracotta': ['ceramic', 'glazed terracotta', 'Sırlı terracotta'], Clay: ['ceramic', 'clay', 'Kil'],
  'Painted Plaster': ['concrete', 'painted plaster', 'Boyalı sıva'], Paint: ['lacquer', 'paint', 'Boya'], Wallpaper: ['other', 'wallpaper', 'Duvar kâğıdı'], 'Office Ceiling': ['other', 'ceiling panel', 'Tavan paneli'],
  'Painted Metal': ['metal', 'painted metal', 'Boyalı metal'], 'Sheet Metal': ['metal', 'sheet metal', 'Sac'], 'Diamond Plate': ['metal', 'diamond plate', 'Baklavalı sac'], 'Corrugated Steel': ['metal', 'corrugated steel', 'Oluklu sac'],
  Foil: ['metal', 'foil', 'Folyo'], Grate: ['metal', 'grate', 'Izgara'], Net: ['weave', 'net', 'File'], 'Wood Siding': ['wood', 'wood siding', 'Ahşap kaplama'], Ivory: ['other', 'ivory', 'Fildişi görünümü'], Styrofoam: ['plastic', 'styrofoam', 'Köpük'],
};
/** Said by the asset's own name: outdoors whatever its material. */
const OUTDOOR_NAME = /\b(roof|roofing|road|pavement|paving|crosswalk|street|cliff|castle|fort|aerial|mossy?|bark|barn door|patio|cobblestone|rubble)\b/i;

/** Null: the row's own category says nothing new; the first table's answer stands. */
export function classifyStored(source: string, category: string | null, nameEn: string): StoredClass | null {
  if (!category) return null;
  const hidden = (reason: string): StoredClass => ({ class: 'other', family: (category.split('/')[1] ?? category).toLowerCase(), familyTr: '', visible: false, hiddenReason: reason });
  if (source === 'AMBIENTCG') {
    const hit = ACG_INTERIOR[category];
    return hit ? { class: hit[0], family: hit[1], familyTr: hit[2], visible: true, hiddenReason: null } : null;
  }
  if (source !== 'POLYHAVEN') return null;
  const hit = PATHS.filter(([prefix]) => category === prefix || category.startsWith(`${prefix}/`)).sort((a, b) => b[0].length - a[0].length)[0];
  if (!hit) return hidden('not a surface of furniture or a home');
  if (OUTDOOR_NAME.test(nameEn)) return { class: hit[1], family: hit[2], familyTr: hit[3], visible: false, hiddenReason: 'exterior by its name' };
  return { class: hit[1], family: hit[2], familyTr: hit[3], visible: true, hiddenReason: null };
}
