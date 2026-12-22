/**
 * OC-30 step 1 (spec S5): the reviewed starter pool, curated by hand from C's spike (oc27-tmp/arch/C-materials.md §2,
 * §7) and the plan's §3.4. The curated entry overrides what the automatic classification would give (class, family,
 * names, tint mode, repeat, parameters). These rows are ingested as `INGESTED`, `aiPickable false`: only the owner's look at
 * the QA boards makes them `REVIEWED`.
 */
import type { LibraryClass, LibraryParams, LibrarySource, LibraryTintMode } from '../../../src/photo-model/library-material';

export interface CuratedEntry {
  slug: string;
  source: LibrarySource;
  /** Source asset id (`POLYHAVEN`/`AMBIENTCG`); the shared asset for a derived row. */
  assetId?: string;
  /** A second slug on the same asset (brushed brass and steel): the slug whose asset it shares. */
  derivedFrom?: string;
  class: LibraryClass;
  family: string;
  nameTr: string;
  nameEn: string;
  tags: string[];
  tintMode: LibraryTintMode;
  /** Real repeat (mm); Poly Haven's own size is used when absent. */
  repeatMm?: [number, number];
  /** The colour map's streak angle when the measured one is not accepted (0 across, 90 down). */
  grainAngleDeg?: number | null;
  /** Leave the asset's colour map out (metals take a preset base). */
  noColour?: boolean;
  /** A generated map: the fluted-glass normal, or OC-34's black marble colour. */
  generated?: 'fluted-normal' | 'black-fine-marble';
  params: LibraryParams;
}

const wood = (roughness: number, normalScale: number, chromaKeep: number, defaultLinear: [number, number, number]): LibraryParams => ({
  roughness, metallic: 0, normalScale, chromaKeep, contrastMatch: true, grainRule: 'LONG_AXIS', defaultLinear, extensions: {},
});
const fabric = (defaultLinear: [number, number, number], over: Partial<LibraryParams> = {}): LibraryParams => ({
  roughness: 0.9, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: 'VERTICAL', defaultLinear, extensions: { specular: 0.25 }, ...over,
});
const plain = (roughness: number, defaultLinear: [number, number, number], over: Partial<LibraryParams> = {}): LibraryParams => ({
  roughness, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: null, defaultLinear, takesColour: true, extensions: {}, ...over,
});
const metal = (roughness: number, baseLinear: [number, number, number], over: Partial<LibraryParams> = {}): LibraryParams => ({
  roughness, metallic: 1, normalScale: 0.5, chromaKeep: 0, contrastMatch: false, grainRule: null, baseLinear, defaultLinear: baseLinear, extensions: {}, ...over,
});
const glass = (baseLinear: [number, number, number], over: Partial<LibraryParams['extensions']['transmission']> = {}): LibraryParams => ({
  roughness: 0.05, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: null, baseLinear, defaultLinear: baseLinear,
  extensions: { transmission: { factor: 1, ior: 1.5, thicknessMm: 4, ...over } },
});

/** OC-34 (R1): glass that scatters: a body of the photo's colour that lets a fifth of the light through. */
const frosted = (over: Partial<LibraryParams> = {}): LibraryParams => ({
  roughness: 0.3, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: null, defaultLinear: [0.66, 0.67, 0.64], takesColour: true,
  extensions: { transmission: { factor: 0.2, ior: 1.5, thicknessMm: 0 } }, ...over,
});

export const STARTER_POOL: readonly CuratedEntry[] = [
  // Wood (9)
  { slug: 'wood.teak', source: 'POLYHAVEN', assetId: 'teak_veneer', class: 'wood', family: 'teak', nameTr: 'Tik', nameEn: 'Teak', tags: ['wood', 'teak', 'tik'], tintMode: 'GAIN', grainAngleDeg: 0, params: wood(0.5, 1, 0.6, [0.29, 0.16, 0.037]) },
  { slug: 'wood.walnut.streaky', source: 'POLYHAVEN', assetId: 'smoked_walnut_veneer', class: 'wood', family: 'walnut', nameTr: 'Ceviz (damarlı)', nameEn: 'Walnut, streaky', tags: ['wood', 'walnut', 'ceviz', 'laminate'], tintMode: 'GAIN', grainAngleDeg: 0, params: wood(0.4, 0.6, 0.6, [0.2, 0.11, 0.06]) },
  { slug: 'wood.walnut.natural', source: 'POLYHAVEN', assetId: 'walnut_veneer', class: 'wood', family: 'walnut', nameTr: 'Ceviz', nameEn: 'Walnut', tags: ['wood', 'walnut', 'ceviz'], tintMode: 'GAIN', params: wood(0.45, 0.8, 0.6, [0.2, 0.11, 0.06]) },
  { slug: 'wood.oak.rustic', source: 'POLYHAVEN', assetId: 'coated_pine', class: 'wood', family: 'oak', nameTr: 'Meşe (budaklı)', nameEn: 'Oak, rustic', tags: ['wood', 'oak', 'mese', 'knots'], tintMode: 'GAIN', grainAngleDeg: 0, params: wood(0.6, 0.6, 0.5, [0.45, 0.3, 0.15]) },
  { slug: 'wood.oak.light', source: 'POLYHAVEN', assetId: 'white_oak_veneer', class: 'wood', family: 'oak', nameTr: 'Açık meşe', nameEn: 'Oak, light', tags: ['wood', 'oak', 'mese'], tintMode: 'GAIN', grainAngleDeg: 90, params: wood(0.55, 1, 0.6, [0.55, 0.43, 0.27]) },
  { slug: 'wood.oak.natural', source: 'POLYHAVEN', assetId: 'oak_veneer_01', class: 'wood', family: 'oak', nameTr: 'Meşe', nameEn: 'Oak', tags: ['wood', 'oak', 'mese'], tintMode: 'GAIN', params: wood(0.55, 1, 0.6, [0.45, 0.3, 0.15]) },
  { slug: 'wood.maple', source: 'POLYHAVEN', assetId: 'white_maple_veneer', class: 'wood', family: 'maple', nameTr: 'Akçaağaç / kayın', nameEn: 'Maple / beech', tags: ['wood', 'maple', 'beech', 'kayin'], tintMode: 'GAIN', params: wood(0.5, 0.8, 0.6, [0.6, 0.48, 0.32]) },
  { slug: 'wood.pine', source: 'AMBIENTCG', assetId: 'Wood098', class: 'wood', family: 'pine', nameTr: 'Çam', nameEn: 'Pine', tags: ['wood', 'pine', 'cam', 'knots'], tintMode: 'GAIN', repeatMm: [1000, 1000], params: wood(0.6, 0.8, 0.5, [0.5, 0.35, 0.18]) },
  { slug: 'wood.dark', source: 'POLYHAVEN', assetId: 'dark_wood', class: 'wood', family: 'dark wood', nameTr: 'Koyu ahşap', nameEn: 'Dark wood', tags: ['wood', 'wenge', 'dark'], tintMode: 'GAIN', params: wood(0.45, 0.8, 0.6, [0.06, 0.035, 0.02]) },
  // Stone (4)
  { slug: 'stone.marble.black-veined', source: 'AMBIENTCG', assetId: 'Marble016', class: 'stone', family: 'marble', nameTr: 'Siyah damarlı mermer', nameEn: 'Black veined marble', tags: ['stone', 'marble', 'mermer', 'black'], tintMode: 'TWO_POINT', repeatMm: [1200, 1200], grainAngleDeg: null,
    params: { roughness: 0.12, metallic: 0, normalScale: 0.3, chromaKeep: 0, contrastMatch: false, grainRule: null, defaultLinear: [0.012, 0.012, 0.014], twoPoint: { baseBand: [3, 20], vein: [0.7, 0.7, 0.7], polarity: 'LIGHT' }, extensions: { clearcoat: { roughness: 0.03 } } } },
  { slug: 'stone.marble.black-fine', source: 'GENERATED', class: 'stone', family: 'marble', nameTr: 'Siyah mermer (ince damarlı)', nameEn: 'Black marble, fine veins', tags: ['stone', 'marble', 'mermer', 'black', 'marquina'], tintMode: 'FIXED', repeatMm: [1200, 1200], grainAngleDeg: null, generated: 'black-fine-marble',
    params: { roughness: 0.12, metallic: 0, normalScale: 1, chromaKeep: 0, contrastMatch: false, grainRule: null, defaultLinear: [0.013, 0.013, 0.013], extensions: { clearcoat: { roughness: 0.03 } }, generator: { name: 'black-fine-marble', version: 1, seed: 11 } } },
  { slug: 'stone.marble.white-grey', source: 'AMBIENTCG', assetId: 'Marble012', class: 'stone', family: 'marble', nameTr: 'Beyaz gri damarlı mermer', nameEn: 'White-grey marble', tags: ['stone', 'marble', 'mermer', 'white'], tintMode: 'TWO_POINT', repeatMm: [1200, 1200], grainAngleDeg: null,
    params: { roughness: 0.12, metallic: 0, normalScale: 0.3, chromaKeep: 0, contrastMatch: false, grainRule: null, defaultLinear: [0.72, 0.71, 0.69], twoPoint: { baseBand: [72, 94], vein: [0.22, 0.22, 0.23], polarity: 'DARK' }, extensions: { clearcoat: { roughness: 0.03 } } } },
  { slug: 'stone.marble.beige', source: 'AMBIENTCG', assetId: 'Marble014', class: 'stone', family: 'marble', nameTr: 'Bej mermer', nameEn: 'Beige marble', tags: ['stone', 'marble', 'mermer', 'beige'], tintMode: 'GAIN', repeatMm: [1200, 1200], grainAngleDeg: null,
    params: { roughness: 0.15, metallic: 0, normalScale: 0.3, chromaKeep: 0.8, contrastMatch: true, grainRule: null, defaultLinear: [0.6, 0.52, 0.4], extensions: { clearcoat: { roughness: 0.03 } } } },
  { slug: 'stone.travertine.beige', source: 'AMBIENTCG', assetId: 'Travertine003', class: 'stone', family: 'travertine', nameTr: 'Traverten', nameEn: 'Travertine', tags: ['stone', 'travertine', 'traverten'], tintMode: 'GAIN', repeatMm: [1200, 1200], grainAngleDeg: null,
    params: { roughness: 0.5, metallic: 0, normalScale: 0.6, chromaKeep: 0.8, contrastMatch: true, grainRule: 'LONG_AXIS', defaultLinear: [0.55, 0.47, 0.35], extensions: {} } },
  // Fabric (6)
  { slug: 'fabric.boucle', source: 'POLYHAVEN', assetId: 'curly_teddy_natural', class: 'fabric', family: 'boucle', nameTr: 'Buklet', nameEn: 'Bouclé', tags: ['fabric', 'boucle', 'buklet'], tintMode: 'GAIN', grainAngleDeg: null,
    params: fabric([0.62, 0.6, 0.53], { roughness: 0.95, normalScale: 1.5, grainRule: null, extensions: { specular: 0.25, sheen: { k: 0.6, roughness: 0.8 } } }) },
  { slug: 'fabric.woven.fine', source: 'AMBIENTCG', assetId: 'Fabric030', class: 'fabric', family: 'woven', nameTr: 'İnce dokuma kumaş', nameEn: 'Fine woven fabric', tags: ['fabric', 'woven', 'kumas'], tintMode: 'GAIN', repeatMm: [300, 300], grainAngleDeg: null, params: fabric([0.2, 0.2, 0.2]) },
  { slug: 'fabric.velvet', source: 'POLYHAVEN', assetId: 'velour_velvet', class: 'fabric', family: 'velvet', nameTr: 'Kadife', nameEn: 'Velvet', tags: ['fabric', 'velvet', 'kadife'], tintMode: 'GAIN', grainAngleDeg: null,
    params: fabric([0.05, 0.16, 0.14], { roughness: 1, extensions: { specular: 0.25, sheen: { k: 1.6, roughness: 0.35 } } }) },
  { slug: 'fabric.linen', source: 'POLYHAVEN', assetId: 'rough_linen', class: 'fabric', family: 'linen', nameTr: 'Keten', nameEn: 'Linen', tags: ['fabric', 'linen', 'keten'], tintMode: 'GAIN', grainAngleDeg: null, params: fabric([0.6, 0.55, 0.45]) },
  { slug: 'fabric.woven.coarse', source: 'AMBIENTCG', assetId: 'Fabric061', class: 'fabric', family: 'woven', nameTr: 'Kalın dokuma kumaş', nameEn: 'Coarse woven fabric', tags: ['fabric', 'woven', 'kumas', 'panama'], tintMode: 'GAIN', repeatMm: [300, 300], grainAngleDeg: null, params: fabric([0.3, 0.28, 0.25]) },
  { slug: 'fabric.chenille', source: 'AMBIENTCG', assetId: 'Fabric041', class: 'fabric', family: 'chenille', nameTr: 'Şönil', nameEn: 'Chenille', tags: ['fabric', 'chenille', 'sonil'], tintMode: 'GAIN', repeatMm: [300, 300], grainAngleDeg: null,
    params: fabric([0.3, 0.28, 0.25], { roughness: 0.95, extensions: { specular: 0.25, sheen: { k: 0.8, roughness: 0.6 } } }) },
  // Leather (4), weave (1)
  { slug: 'leather.smooth.brown', source: 'POLYHAVEN', assetId: 'brown_leather', class: 'leather', family: 'leather', nameTr: 'Kahverengi deri', nameEn: 'Brown leather', tags: ['leather', 'deri'], tintMode: 'GAIN', grainAngleDeg: null,
    params: { roughness: 0.45, metallic: 0, normalScale: 1, chromaKeep: 0.3, contrastMatch: false, grainRule: null, defaultLinear: [0.18, 0.08, 0.04], extensions: {} } },
  { slug: 'leather.smooth.black', source: 'AMBIENTCG', assetId: 'Leather026', class: 'leather', family: 'leather', nameTr: 'Siyah deri', nameEn: 'Black leather', tags: ['leather', 'deri', 'black'], tintMode: 'GAIN', repeatMm: [400, 400], grainAngleDeg: null,
    params: { roughness: 0.4, metallic: 0, normalScale: 1, chromaKeep: 0.3, contrastMatch: false, grainRule: null, defaultLinear: [0.02, 0.02, 0.02], extensions: {} } },
  { slug: 'leather.even', source: 'AMBIENTCG', assetId: 'Leather004', class: 'leather', family: 'leather', nameTr: 'Düz deri', nameEn: 'Even leather', tags: ['leather', 'deri', 'smooth'], tintMode: 'GAIN', repeatMm: [400, 400], grainAngleDeg: null,
    params: { roughness: 0.45, metallic: 0, normalScale: 0.5, chromaKeep: 0.3, contrastMatch: false, grainRule: null, defaultLinear: [0.46, 0.33, 0.22], extensions: {} } },
  // OC-34 (R10): the pearl is a part-metal base: it lights up with the room and keeps the leather's colour, where a gloss or a clearcoat only adds white.
  { slug: 'leather.pearl', source: 'AMBIENTCG', assetId: 'Leather004', derivedFrom: 'leather.even', class: 'leather', family: 'leather', nameTr: 'Sedefli deri', nameEn: 'Pearl leather', tags: ['leather', 'deri', 'pearl', 'sedef', 'metallic'], tintMode: 'GAIN', repeatMm: [400, 400], grainAngleDeg: null,
    params: { roughness: 0.42, metallic: 0.2, normalScale: 0.35, chromaKeep: 0.3, contrastMatch: false, grainRule: null, defaultLinear: [0.46, 0.33, 0.22], extensions: {} } },
  { slug: 'weave.rattan', source: 'AMBIENTCG', assetId: 'Wicker010A', class: 'weave', family: 'rattan', nameTr: 'Rattan hasır', nameEn: 'Rattan', tags: ['weave', 'rattan', 'hasir', 'wicker'], tintMode: 'GAIN', repeatMm: [250, 250],
    params: { roughness: 0.6, metallic: 0, normalScale: 1, chromaKeep: 0.5, contrastMatch: false, grainRule: 'LONG_AXIS', defaultLinear: [0.45, 0.32, 0.16], extensions: {} } },
  // Metal with maps (2)
  { slug: 'metal.brass.brushed', source: 'AMBIENTCG', assetId: 'Metal009', class: 'metal', family: 'brass', nameTr: 'Fırçalanmış pirinç', nameEn: 'Brushed brass', tags: ['metal', 'brass', 'pirinc', 'brushed'], tintMode: 'FACTOR', repeatMm: [300, 300], noColour: true, grainAngleDeg: 0,
    params: metal(0.32, [0.887, 0.789, 0.434], { grainRule: 'LONG_AXIS' }) },
  { slug: 'metal.steel.brushed', source: 'AMBIENTCG', assetId: 'Metal009', derivedFrom: 'metal.brass.brushed', class: 'metal', family: 'steel', nameTr: 'Fırçalanmış çelik', nameEn: 'Brushed steel', tags: ['metal', 'steel', 'celik', 'brushed'], tintMode: 'FACTOR', repeatMm: [300, 300], noColour: true, grainAngleDeg: 0,
    params: metal(0.3, [0.56, 0.57, 0.58], { grainRule: 'LONG_AXIS' }) },
  // Parametric and generated (12)
  { slug: 'metal.chrome', source: 'PARAMETRIC', class: 'metal', family: 'chrome', nameTr: 'Krom', nameEn: 'Chrome', tags: ['metal', 'chrome', 'krom'], tintMode: 'FACTOR', repeatMm: [100, 100], params: metal(0.05, [0.55, 0.556, 0.554]) },
  { slug: 'metal.gold.polished', source: 'PARAMETRIC', class: 'metal', family: 'gold', nameTr: 'Parlak altın', nameEn: 'Polished gold', tags: ['metal', 'gold', 'altin'], tintMode: 'FACTOR', repeatMm: [100, 100], params: metal(0.15, [1, 0.766, 0.336]) },
  { slug: 'metal.powder-coat', source: 'PARAMETRIC', class: 'metal', family: 'powder coat', nameTr: 'Elektrostatik boya', nameEn: 'Powder coat', tags: ['metal', 'powder coat', 'boya'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.55, [0.012, 0.012, 0.013]) },
  { slug: 'glass.clear', source: 'PARAMETRIC', class: 'glass', family: 'glass', nameTr: 'Şeffaf cam', nameEn: 'Clear glass', tags: ['glass', 'cam'], tintMode: 'FACTOR', repeatMm: [100, 100], params: glass([0.95, 0.97, 0.96]) },
  { slug: 'glass.smoked', source: 'PARAMETRIC', class: 'glass', family: 'glass', nameTr: 'Füme cam', nameEn: 'Smoked glass', tags: ['glass', 'cam', 'smoked', 'fume'], tintMode: 'FACTOR', repeatMm: [100, 100], params: glass([0.6, 0.6, 0.6], { attenuation: [0.35, 0.33, 0.3], attenuationDistanceM: 0.02 }) },
  { slug: 'glass.fluted', source: 'GENERATED', class: 'glass', family: 'fluted glass', nameTr: 'Oluklu cam', nameEn: 'Fluted glass', tags: ['glass', 'cam', 'fluted', 'reeded'], tintMode: 'FACTOR', repeatMm: [14, 14], grainAngleDeg: 90, generated: 'fluted-normal',
    params: { ...glass([0.9, 0.95, 0.93], { attenuation: [0.85, 0.95, 0.9], attenuationDistanceM: 1 }), roughness: 0.08, grainRule: 'VERTICAL', generator: { name: 'fluted-normal', version: 1, seed: 0 } } },
  { slug: 'glass.frosted', source: 'PARAMETRIC', class: 'glass', family: 'frosted glass', nameTr: 'Buzlu cam', nameEn: 'Frosted glass', tags: ['glass', 'cam', 'frosted', 'buzlu'], tintMode: 'FACTOR', repeatMm: [100, 100], params: frosted() },
  { slug: 'glass.fluted.frosted', source: 'GENERATED', class: 'glass', family: 'fluted glass', nameTr: 'Oluklu buzlu cam', nameEn: 'Fluted frosted glass', tags: ['glass', 'cam', 'fluted', 'reeded', 'frosted', 'buzlu'], tintMode: 'FACTOR', repeatMm: [14, 14], grainAngleDeg: 90, generated: 'fluted-normal',
    params: frosted({ normalScale: 0.6, grainRule: 'VERTICAL', generator: { name: 'fluted-normal', version: 1, seed: 0 } }) },
  { slug: 'mirror.silver', source: 'PARAMETRIC', class: 'mirror', family: 'mirror', nameTr: 'Ayna', nameEn: 'Mirror', tags: ['mirror', 'ayna'], tintMode: 'FACTOR', repeatMm: [100, 100], params: metal(0.02, [0.95, 0.95, 0.95]) },
  { slug: 'lacquer.gloss', source: 'PARAMETRIC', class: 'lacquer', family: 'lacquer', nameTr: 'Parlak lake', nameEn: 'Gloss lacquer', tags: ['lacquer', 'lake', 'gloss'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.18, [0.8, 0.8, 0.78], { extensions: { clearcoat: { roughness: 0.03 } } }) },
  { slug: 'lacquer.satin', source: 'PARAMETRIC', class: 'lacquer', family: 'lacquer', nameTr: 'Saten lake', nameEn: 'Satin lacquer', tags: ['lacquer', 'lake', 'satin'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.3, [0.8, 0.8, 0.78]) },
  { slug: 'lacquer.matt', source: 'PARAMETRIC', class: 'lacquer', family: 'lacquer', nameTr: 'Mat lake', nameEn: 'Matt lacquer', tags: ['lacquer', 'lake', 'matt'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.6, [0.8, 0.8, 0.78]) },
  { slug: 'melamine.matt', source: 'PARAMETRIC', class: 'laminate', family: 'melamine', nameTr: 'Mat melamin', nameEn: 'Matt melamine', tags: ['laminate', 'melamine', 'melamin'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.5, [0.8, 0.8, 0.78]) },
  { slug: 'plastic.matt', source: 'PARAMETRIC', class: 'plastic', family: 'plastic', nameTr: 'Mat plastik', nameEn: 'Matt plastic', tags: ['plastic', 'plastik'], tintMode: 'FACTOR', repeatMm: [100, 100], params: plain(0.45, [0.1, 0.1, 0.1]) },
];
