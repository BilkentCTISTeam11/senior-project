import { captureKeyAncestors, resolveCaptureKey } from './index';

/** Catalogue slugs are a soft contract: admins can rename them. Null stops parent fallback. */
export const CAPTURE_CATEGORY_SLUG: Readonly<Record<string, string | null>> = Object.freeze({
  'seating.sofa': 'kanepe',
  'seating.corner_sofa': 'kanepe',
  'seating.sofa_bed': 'kanepe',
  'seating.armchair': 'koltuk',
  'seating.recliner': 'koltuk',
  'seating.lounge_chair': 'berjer',
  'seating.chair': 'sandalye',
  'seating.stool': 'tabure',
  'seating.bar_stool': 'tabure',
  'seating.pouf': 'puf',
  seating: 'oturma-grubu',
  'seating.bench': 'oturma-grubu',
  'tables.dining': 'yemek-masasi',
  'tables.bar': 'yemek-masasi',
  'tables.coffee': 'sehpa',
  'tables.side': 'sehpa',
  'tables.console': 'konsol-dresuar',
  'storage.sideboard': 'konsol-dresuar',
  tables: 'masalar',
  'storage.bookcase': 'kitaplik',
  'storage.shelf': 'kitaplik',
  'storage.wall_shelf': 'duvar-rafi',
  'storage.tv_unit': 'tv-unitesi',
  'storage.wall_unit': 'tv-unitesi',
  'storage.chest_of_drawers': 'sifonyer',
  'storage.display_cabinet': 'vitrin',
  'storage.wardrobe': 'gardirop',
  'storage.built_in_wardrobe': 'gardirop',
  storage: 'depolama',
  'storage.cabinet': 'dolap',
  'beds.bed': 'yatak',
  'beds.base': 'yatak',
  'beds.headboard': 'yatak',
  'beds.nightstand': 'komodin',
  beds: 'yatak-odasi',
  'beds.dressing_table': 'yatak-odasi',
  'appliances.refrigerator': 'buzdolabi',
  'appliances.freezer': 'buzdolabi',
  'appliances.oven': 'firin',
  'appliances.range': 'firin',
  'appliances.hob': 'ocak',
  'appliances.range_hood': 'davlumbaz',
  'appliances.dishwasher': 'bulasik-makinesi',
  'appliances.washing_machine': 'camasir-makinesi',
  'appliances.dryer': 'kurutma-makinesi',
  'appliances.microwave': 'mikrodalga',
  'utilities.water_dispenser': 'su-sebili',
  appliances: 'beyaz-esya',
  'climate.air_conditioner': 'klima',
  'climate.radiator': 'petek',
  'climate.combi_boiler': 'kombi',
  'climate.water_heater': 'termosifon',
  'climate.ceiling_fan': 'tavan-vantilatoru',
  climate: 'iklimlendirme',
  'lighting.chandelier': 'avize-sarkit',
  'lighting.pendant': 'avize-sarkit',
  'lighting.ceiling': 'plafonyer',
  'lighting.spotlight': 'spot',
  'lighting.track': 'ray-spot',
  'lighting.led_strip': 'led-serit',
  'lighting.floor_lamp': 'lambader',
  'lighting.table_lamp': 'masa-lambasi',
  'lighting.wall_sconce': 'duvar-aplik',
  lighting: 'aydinlatma',
  'bathroom.vanity_unit': 'lavabo-dolabi',
  'bathroom.basin': 'lavabo-dolabi',
  'bathroom.tall_cabinet': 'lavabo-dolabi',
  'bathroom.mirror_cabinet': 'aynali-dolap',
  'bathroom.toilet': 'klozet',
  'bathroom.shower_enclosure': 'dusakabin',
  'bathroom.shower_tray': 'dusakabin',
  'bathroom.towel_rail': 'havlupan',
  'bathroom.faucet': 'batarya',
  'bathroom.shower_set': 'batarya',
  bathroom: 'banyo',
  'textiles.curtain': 'perde',
  'textiles.blind': 'stor',
  'textiles.curtain_rod': 'kornis',
  'textiles.rug': 'hali',
  'textiles.runner': 'hali',
  'decor.wall_art': 'tablo',
  'decor.mirror': 'ayna',
  'decor.plant': 'bitki',
  decor: 'dekorasyon',
  'decor.vase': 'vazo-obje',
  'decor.clock': 'duvar-saati',
  'electronics.television': 'televizyon',
  electronics: 'elektronik',
  'entrance.coat_rack': 'ayakkabilik-portmanto',
  'entrance.shoe_cabinet': 'ayakkabilik-portmanto',
  'entrance.hall_unit': 'ayakkabilik-portmanto',
  'office.desk': 'calisma-masasi',
  'office.chair': 'calisma-koltugu',
  office: 'ofis',
  'kids.bed': 'cocuk-karyolasi',
  'kids.bunk_bed': 'ranza',
  'kids.crib': 'besik',
  kids: 'cocuk-odasi',
  'openings.door': 'kapi',
  'openings.entrance_door': 'kapi',
  'openings.glass_door': 'kapi',
  'openings.sliding_door': 'kapi',
  'openings.balcony_door': 'kapi',
  'openings.window': 'pencere',
  'openings.roof_window': 'pencere',
  'surfaces.wall.wallpaper': 'duvar-kagidi',
  'bathroom.bathtub': 'kuvet',
  'climate.ac_outdoor_unit': null,
  'climate.fireplace': null,
  'climate.heater': null,
  'climate.fan': 'vantilator',
  'appliances.small': 'kucuk-ev-aleti',
  'electronics.speaker': 'ses-sistemi',
  'electronics.computer': 'bilgisayar-yazici',
  'electronics.projector': null,
});

export const CAPTURE_CATEGORY_SLUGS: readonly string[] = Object.freeze([
  ...new Set(Object.values(CAPTURE_CATEGORY_SLUG).filter((slug): slug is string => slug !== null)),
]);

/**
 * M9 suggestion (match) table, CV2-22 section 6.1. These entries make a detected key suggest catalogue
 * products only; they never turn editor replace on, so none of them may be added to CAPTURE_CATEGORY_SLUG.
 * Read it through `matchCategoryForCaptureKey`. Same soft-contract rule as above: admins can rename slugs.
 */
export const MATCH_ONLY_CATEGORY_SLUG: Readonly<Record<string, string>> = Object.freeze({
  kitchen: 'mutfak',
  'kitchen.base_cabinet': 'mutfak-dolabi',
  'kitchen.wall_cabinet': 'mutfak-dolabi',
  'kitchen.tall_cabinet': 'mutfak-dolabi',
  'kitchen.island': 'mutfak-dolabi',
  // Anchor exception: kitchen.countertop is SURFACE, tezgah is FLOOR (checked by the anchor-parity test).
  'kitchen.countertop': 'tezgah',
  // A bar counter matches the countertop leaf, not banko-kasa (CV2-22 decision 7).
  'kitchen.bar_counter': 'tezgah',
  'kitchen.sink': 'evye',
  'textiles.cushion': 'kirlent',
  // Today these resolve to `dekorasyon` through the editor `decor` fallback; the editor stays unchanged.
  'decor.sculpture': 'vazo-obje',
  'decor.candle': 'vazo-obje',
  // Live content sits in `sehpa` / `yatak-odasi` (these leaves are empty), so the editor keeps
  // tables.side -> sehpa and beds.dressing_table -> yatak-odasi. Move both to the editor table once the
  // importer fills yan-sehpa / makyaj-masasi.
  'tables.side': 'yan-sehpa',
  'beds.dressing_table': 'makyaj-masasi',
  // The editor keeps `yatak`: yatak-basligi is FLOOR-only after narrowing and the key is WALL.
  'beds.headboard': 'yatak-basligi',
});

export interface CaptureCategoryTables {
  readonly editor: Readonly<Record<string, string | null>>;
  readonly matchOnly: Readonly<Record<string, string>>;
}

const DEFAULT_TABLES: CaptureCategoryTables = {
  editor: CAPTURE_CATEGORY_SLUG,
  matchOnly: MATCH_ONLY_CATEGORY_SLUG,
};

const has = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

/**
 * Editor table lookup (replace flow, proxy picker, convertProxyMeshes). Undefined means no catalogue
 * product replaces this key. Never use this for M9 matching: call `matchCategoryForCaptureKey`.
 */
export function catalogCategoryForCaptureKey(key: string): string | undefined {
  const canonical = resolveCaptureKey(key);
  for (const candidate of [canonical, ...captureKeyAncestors(canonical)]) {
    if (has(CAPTURE_CATEGORY_SLUG, candidate)) return CAPTURE_CATEGORY_SLUG[candidate] ?? undefined;
  }
  return undefined;
}

/**
 * M9 match lookup (CV2-22 section 6.1). Walks `[canonical, ...ancestors]` level by level from the key
 * outward; at each level the match-only table is read first, then the editor table (an editor `null`
 * stops the walk as it does for `catalogCategoryForCaptureKey`). The first hit wins, so a key's own
 * editor entry beats a match-only entry of its namespace, and a match-only entry on the key itself
 * beats its own editor entry. `tables` lets tests inject synthetic tables.
 */
export function matchCategoryForCaptureKey(
  key: string,
  tables: CaptureCategoryTables = DEFAULT_TABLES,
): string | undefined {
  const canonical = resolveCaptureKey(key);
  for (const candidate of [canonical, ...captureKeyAncestors(canonical)]) {
    if (has(tables.matchOnly, candidate)) return tables.matchOnly[candidate];
    if (has(tables.editor, candidate)) return tables.editor[candidate] ?? undefined;
  }
  return undefined;
}

/**
 * Match-only keys (parent F16): no editor replace slug but a match slug, plus the small-decor `decor.*` keys (parent 3.5 L0: CHOOSE at most, never AUTO).
 * The one definition the calibration page labels with and the matcher's AUTO test uses.
 */
export function isMatchOnlyCaptureKey(key: string): boolean {
  return key.toLowerCase().startsWith('decor.') || (catalogCategoryForCaptureKey(key) === undefined && matchCategoryForCaptureKey(key) !== undefined);
}
