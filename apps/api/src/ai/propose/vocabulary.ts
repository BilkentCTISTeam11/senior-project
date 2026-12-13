import type { RoomType } from '../../generated/prisma/client';

/**
 * Closed vocabularies for the proposal prompts (AI-04). Categories come from the seeded category tree
 * (`prisma/seed/catalog-v2-tree.json`; `vocabulary.spec.ts` fails when they drift), colours from the catalogue colour facet
 * dictionary (`@keyif/catalog-manifest` `COLOUR_FACET_TOKENS`), styles from the live catalogue (cached, with a built-in fallback).
 */
export type Layer = 'FLOOR' | 'WALL' | 'CEILING' | 'DOOR' | 'WINDOW' | 'LIGHTING' | 'APPLIANCE' | 'TEXTILE' | 'FURNITURE';
export type BudgetKey = 'floor' | 'wall' | 'ceiling' | 'openings' | 'lighting' | 'furniture' | 'appliance' | 'textile';

/** slug -> [parent slug, Turkish name]; every category of the seed tree, including the grouping parents. */
export const CATEGORY_TREE: Readonly<Record<string, readonly [string | null, string]>> = {
  "oturma-grubu": [null, "Oturma"],
  "kanepe": ["oturma-grubu", "Kanepe"],
  "koltuk": ["oturma-grubu", "Koltuk"],
  "berjer": ["oturma-grubu", "Berjer"],
  "puf": ["oturma-grubu", "Puf ve Bench"],
  "moduler-kanepe": ["oturma-grubu", "Modüler Kanepe"],
  "armut-koltuk": ["oturma-grubu", "Armut Koltuk"],
  "set": ["oturma-grubu", "Oturma Takımı"],
  "masalar": [null, "Masa"],
  "yemek-masasi": ["masalar", "Yemek Masası"],
  "sehpa": ["masalar", "Orta Sehpa"],
  "yan-sehpa": ["masalar", "Yan Sehpa"],
  "calisma-masasi": ["masalar", "Çalışma Masası"],
  "toplanti-masasi": ["masalar", "Toplantı Masası"],
  "bar-arabasi": ["masalar", "Bar Arabası"],
  "sandalyeler": [null, "Sandalye"],
  "sandalye": ["sandalyeler", "Yemek Sandalyesi"],
  "calisma-koltugu": ["sandalyeler", "Çalışma Koltuğu"],
  "misafir-sandalyesi": ["sandalyeler", "Misafir Sandalyesi"],
  "tabure": ["sandalyeler", "Tabure ve Bar Taburesi"],
  "yatak-odasi": [null, "Yatak Odası"],
  "yatak": ["yatak-odasi", "Yatak"],
  "komodin": ["yatak-odasi", "Komodin"],
  "gardirop": ["yatak-odasi", "Gardırop"],
  "sifonyer": ["yatak-odasi", "Şifonyer"],
  "makyaj-masasi": ["yatak-odasi", "Makyaj Masası"],
  "yatak-basligi": ["yatak-odasi", "Yatak Başlığı"],
  "depolama": [null, "Depolama"],
  "kitaplik": ["depolama", "Kitaplık"],
  "duvar-rafi": ["depolama", "Duvar Rafı"],
  "tv-unitesi": ["depolama", "TV Ünitesi"],
  "vitrin": ["depolama", "Vitrin"],
  "ayakkabilik-portmanto": ["depolama", "Ayakkabılık ve Portmanto"],
  "konsol-dresuar": ["depolama", "Konsol ve Dresuar"],
  "dolap": ["depolama", "Çok Amaçlı Dolap"],
  "aydinlatma": [null, "Aydınlatma"],
  "avize-sarkit": ["aydinlatma", "Avize ve Sarkıt"],
  "plafonyer": ["aydinlatma", "Plafonyer"],
  "spot": ["aydinlatma", "Spot"],
  "ray-spot": ["aydinlatma", "Ray Spot"],
  "panel-armatur": ["aydinlatma", "Panel Armatür"],
  "lambader": ["aydinlatma", "Lambader"],
  "masa-lambasi": ["aydinlatma", "Masa Lambası"],
  "duvar-aplik": ["aydinlatma", "Duvar Apliği"],
  "led-serit": ["aydinlatma", "LED Şerit"],
  "dekorasyon": [null, "Tekstil ve Dekor"],
  "hali": ["dekorasyon", "Halı"],
  "perde": ["dekorasyon", "Perde"],
  "stor": ["dekorasyon", "Stor ve Jaluzi"],
  "ayna": ["dekorasyon", "Ayna"],
  "tablo": ["dekorasyon", "Tablo"],
  "bitki": ["dekorasyon", "Bitki ve Saksı"],
  "vazo-obje": ["dekorasyon", "Vazo ve Obje"],
  "duvar-saati": ["dekorasyon", "Duvar Saati"],
  "kutu-sepet": ["dekorasyon", "Kutu, Sepet ve Çöp Kutusu"],
  "beyaz-esya": [null, "Beyaz Eşya ve Ev Aletleri"],
  "buzdolabi": ["beyaz-esya", "Buzdolabı"],
  "firin": ["beyaz-esya", "Fırın"],
  "ocak": ["beyaz-esya", "Ocak"],
  "davlumbaz": ["beyaz-esya", "Davlumbaz"],
  "bulasik-makinesi": ["beyaz-esya", "Bulaşık Makinesi"],
  "mikrodalga": ["beyaz-esya", "Mikrodalga Fırın"],
  "camasir-makinesi": ["beyaz-esya", "Çamaşır Makinesi"],
  "kurutma-makinesi": ["beyaz-esya", "Kurutma Makinesi"],
  "su-sebili": ["beyaz-esya", "Su Sebili"],
  "kucuk-ev-aleti": ["beyaz-esya", "Küçük Ev Aleti"],
  "supurge": ["beyaz-esya", "Süpürge"],
  "elektronik": [null, "Elektronik"],
  "televizyon": ["elektronik", "Televizyon"],
  "monitor": ["elektronik", "Monitör"],
  "bilgisayar-yazici": ["elektronik", "Bilgisayar ve Yazıcı"],
  "ses-sistemi": ["elektronik", "Ses Sistemi"],
  "guvenlik-dedektor": ["elektronik", "Güvenlik ve Dedektör"],
  "iklimlendirme": [null, "İklimlendirme"],
  "klima": ["iklimlendirme", "Klima"],
  "petek": ["iklimlendirme", "Petek"],
  "kombi": ["iklimlendirme", "Kombi"],
  "termosifon": ["iklimlendirme", "Termosifon"],
  "tavan-vantilatoru": ["iklimlendirme", "Tavan Vantilatörü"],
  "vantilator": ["iklimlendirme", "Vantilatör"],
  "banyo": [null, "Banyo"],
  "lavabo-dolabi": ["banyo", "Lavabo Dolabı"],
  "aynali-dolap": ["banyo", "Aynalı Dolap"],
  "klozet": ["banyo", "Klozet"],
  "dusakabin": ["banyo", "Duşakabin"],
  "kuvet": ["banyo", "Küvet"],
  "havlupan": ["banyo", "Havlupan"],
  "batarya": ["banyo", "Batarya"],
  "lavabo": ["banyo", "Lavabo"],
  "mutfak": [null, "Mutfak"],
  "mutfak-dolabi": ["mutfak", "Mutfak Dolabı"],
  "tezgah": ["mutfak", "Tezgah"],
  "evye": ["mutfak", "Evye"],
  "ofis": [null, "Ofis"],
  "yazi-tahtasi": ["ofis", "Yazı ve Pano Tahtası"],
  "bolme-paneli": ["ofis", "Bölme Paneli"],
  "bahce-balkon": [null, "Bahçe ve Balkon"],
  "bahce-mobilyasi": ["bahce-balkon", "Bahçe Mobilyası"],
  "semsiye-tente": ["bahce-balkon", "Şemsiye ve Tente"],
  "cocuk-odasi": [null, "Çocuk ve Oyun"],
  "cocuk-karyolasi": ["cocuk-odasi", "Çocuk Karyolası"],
  "ranza": ["cocuk-odasi", "Ranza"],
  "besik": ["cocuk-odasi", "Beşik"],
  "cocuk-mobilyasi": ["cocuk-odasi", "Çocuk Mobilyası ve Oyun"],
  "yapi-elemanlari": [null, "Yapı Elemanları"],
  "kapi": ["yapi-elemanlari", "Kapı"],
  "pencere": ["yapi-elemanlari", "Pencere"],
  "kornis": ["yapi-elemanlari", "Korniş ve Perde Rayı"],
  "yuzey-malzemeleri": [null, "Yüzey Malzemeleri"],
  "boya": ["yuzey-malzemeleri", "Boya"],
  "parke": ["yuzey-malzemeleri", "Parke ve Laminat"],
  "fayans": ["yuzey-malzemeleri", "Fayans ve Seramik"],
  "duvar-kagidi": ["yuzey-malzemeleri", "Duvar Kağıdı"],
};

/** Never selectable: rails are scene data created by the solver; `set` is a bundle category (bundles are not candidates). */
const EXCLUDED = new Set(['kornis', 'set']);
const parents = new Set(Object.values(CATEGORY_TREE).map(([parent]) => parent));

/** Surface categories and the targets they may serve, default first. */
export const SURFACE_CATEGORIES: Readonly<Record<string, readonly ('FLOOR' | 'WALL' | 'CEILING')[]>> = {
  parke: ['FLOOR'],
  fayans: ['WALL', 'FLOOR'],
  boya: ['WALL', 'CEILING'],
  'duvar-kagidi': ['WALL'],
};

/** Leaf categories the model may plan, sorted (a stable enum keeps the provider's grammar cache warm). */
export const CATEGORY_SLUGS: readonly [string, ...string[]] = Object.keys(CATEGORY_TREE)
  .filter((slug) => !parents.has(slug) && !EXCLUDED.has(slug))
  .sort() as [string, ...string[]];

const topOf = (slug: string): string => {
  let current = slug;
  for (let i = 0; i < 6; i++) {
    const parent = CATEGORY_TREE[current]?.[0];
    if (!parent) return current;
    current = parent;
  }
  return current;
};

/** Layer from the category tree; the model's own opinion is never asked for or trusted. Unknown slugs are FURNITURE. */
export function layerOf(slug: string, surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING'): Layer {
  if (slug === 'kapi') return 'DOOR';
  if (slug === 'pencere') return 'WINDOW';
  const surface = SURFACE_CATEGORIES[slug];
  if (surface) return (surfaceTarget ?? surface[0]!) as Layer;
  const top = topOf(slug);
  if (top === 'aydinlatma') return 'LIGHTING';
  if (top === 'beyaz-esya' || top === 'elektronik' || top === 'iklimlendirme') return 'APPLIANCE';
  if (top === 'dekorasyon') return 'TEXTILE';
  return 'FURNITURE';
}

/**
 * AI-07 E10e-w: a door/window product category (its layer is DOOR or WINDOW; today `kapi` and `pencere`, both hard-coded in
 * {@link layerOf}, so a new opening category needs a `layerOf` edit first). Curtains and blinds are TEXTILE, not openings.
 */
export const isOpeningCategory = (slug: string): boolean => {
  const layer = layerOf(slug);
  return layer === 'DOOR' || layer === 'WINDOW';
};

export const budgetKeyOf = (layer: Layer): BudgetKey =>
  ({
    FLOOR: 'floor', WALL: 'wall', CEILING: 'ceiling', DOOR: 'openings', WINDOW: 'openings',
    LIGHTING: 'lighting', FURNITURE: 'furniture', APPLIANCE: 'appliance', TEXTILE: 'textile',
  })[layer] as BudgetKey;

export const BUDGET_KEYS: readonly BudgetKey[] = ['floor', 'wall', 'ceiling', 'openings', 'lighting', 'furniture', 'appliance', 'textile'];

/** Fixed fallback split when the model's shares are all zero. Sums to 1. */
export const DEFAULT_BUDGET_SHARE: Readonly<Record<BudgetKey, number>> = {
  floor: 0.1, wall: 0.08, ceiling: 0.02, openings: 0.05, lighting: 0.1, furniture: 0.5, appliance: 0.05, textile: 0.1,
};

export const isSurfaceCategory = (slug: string): boolean => slug in SURFACE_CATEGORIES;

export const ROOM_TYPES = [
  'BATHROOM', 'BEDROOM', 'DINING', 'ENTRANCE', 'GARDEN', 'HALLWAY', 'KIDS', 'KITCHEN', 'LAUNDRY', 'LIVING', 'OFFICE', 'OUTDOOR', 'RETAIL', 'STUDY', 'TERRACE', 'WC',
] as const satisfies readonly RoomType[];

export const ROOM_TYPE_LABEL_TR: Readonly<Record<(typeof ROOM_TYPES)[number], string>> = {
  BATHROOM: 'Banyo', BEDROOM: 'Yatak odası', DINING: 'Yemek odası', ENTRANCE: 'Giriş', GARDEN: 'Bahçe', TERRACE: 'Teras', HALLWAY: 'Koridor', KIDS: 'Çocuk odası', KITCHEN: 'Mutfak',
  LAUNDRY: 'Çamaşır odası', LIVING: 'Salon', OFFICE: 'Ofis', OUTDOOR: 'Dış mekan', RETAIL: 'Mağaza', STUDY: 'Çalışma odası', WC: 'WC',
};

/** The catalogue colour facet values (`@keyif/catalog-manifest` COLOUR_FACET_TOKENS), sorted. */
export const COLOUR_VOCABULARY: readonly [string, ...string[]] = [
  'antrasit', 'açık gri', 'açık meşe', 'bal meşe', 'bej', 'beyaz', 'ceviz', 'doğal ahşap', 'doğal meşe', 'ekru', 'fildişi', 'füme',
  'gri', 'hardal', 'kiremit', 'krem', 'kum', 'kırık beyaz', 'mat siyah', 'mavi', 'mavi-gri', 'mercan', 'meşe', 'opal', 'pirinç',
  'siyah', 'taş', 'terracotta', 'yeşil',
];

/**
 * The fixed, curated style vocabulary (closed enum, in code, sorted). It is the ONLY style list that is written into the
 * trusted system prompt. Vendor `style_tags` never define it: a tag may extend the output enum only when at least
 * `MIN_VENDORS_FOR_STYLE` distinct vendors use it, and then it is shown to the model inside the untrusted data block only.
 */
export const DEFAULT_STYLE_VOCABULARY: readonly [string, ...string[]] = [
  'klasik', 'minimalist', 'modern', 'rustik', 'sandinavyan', 'endüstriyel', 'bohem', 'country', 'japandi', 'vintage',
].sort() as [string, ...string[]];

/** Distinct vendors that must use a catalogue style tag before it may extend the curated vocabulary. */
export const MIN_VENDORS_FOR_STYLE = 3;
/** Plain words only: letters, digits, spaces and hyphens, at most 30 characters. */
export const PLAIN_STYLE_TAG = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,29}$/u;

/** Curated vocabulary plus the plain extra tags (normalised, de-duplicated), sorted: the closed enum of the brief stage. */
export function allowedStyles(extra: readonly string[]): [string, ...string[]] {
  const plain = extra.map((t) => t.normalize('NFKC').trim().toLowerCase()).filter((t) => PLAIN_STYLE_TAG.test(t));
  return [...new Set([...DEFAULT_STYLE_VOCABULARY, ...plain])].sort() as [string, ...string[]];
}

/**
 * The plain-paint wall keys (`group: 'paint'`) of the editor's material list (`apps/web/src/editor/materials.ts`); the spec
 * `vocabulary.spec.ts` reads that file and fails when the two lists drift. A baseboard colour must be one of these
 * (`BaseboardSchema`: it reuses the plain-paint wall materials), never a wallpaper or tile key. CV2-25: this constrains what the
 * model may PROPOSE only. A stored baseboard key is no longer limited to it (`skirting/*` finishes and product materials are
 * user choices); the composer leaves a baseboard with any skirting-v1 field or a `skirting/*` key untouched
 * (`isSkirtingBaseboard`). The `skirting/*` keys must never enter this list.
 */
export const PLAIN_PAINT_WALL_KEYS: readonly string[] = [
  'wall/paint-white', 'wall/paint-cream', 'wall/paint-sage', 'wall/paint-terracotta', 'wall/paint-navy', 'wall/paint-charcoal',
  'wall/paint-beige', 'wall/paint-greige', 'wall/paint-light-grey', 'wall/paint-dark-grey', 'wall/paint-sand', 'wall/paint-mustard',
  'wall/paint-brick-red', 'wall/paint-coffee', 'wall/paint-olive', 'wall/paint-forest', 'wall/paint-sky', 'wall/paint-petrol',
  'wall/paint-blush', 'wall/paint-rose', 'wall/paint-burgundy', 'wall/paint-lavender',
];

export const categoryNameTr = (slug: string): string => CATEGORY_TREE[slug]?.[1] ?? slug;
