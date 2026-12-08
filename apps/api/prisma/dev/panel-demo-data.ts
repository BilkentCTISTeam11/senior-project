/**
 * S4-01 §3: the data of the panel demo store (`renoda-ornek-magaza`), pure and deterministic. The script
 * (`seed-panel-demo-vendor.ts`) writes it; the unit tests check it without a database.
 *
 * Licences: every model is a file of the repository's seed register `seed/assets/LICENSES.md`: Kenney Furniture Kit
 * (CC0 1.0) or a model generated in code by this repository (CC0 1.0, no upstream). No ABO / Açık Katalog item. Each
 * product's single image is rendered from its own model by `render-panel-demo-images.ts` into
 * `seed/assets/panel-demo-images/<slug>.jpg` (S4-01 amendment 11), so it carries the model's licence.
 */
import {
  emptyScene,
  rectangularRoomPolygon,
  RoomDocumentSchema,
  SceneDocumentSchema,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX, PANEL_DEMO_VENDOR_SLUGS } from '../../src/common/demo-vendors';

export const PANEL_DEMO_SLUG = PANEL_DEMO_VENDOR_SLUGS[0]!;
export const PANEL_DEMO_COMPANY_NAME = 'Renoda Örnek Mağaza';
export const PANEL_DEMO_DEFAULT_OWNER_EMAIL = 'ornek-magaza@renoda.invalid';
export const PANEL_DEMO_OWNER_NAME = 'Örnek Mağaza Yetkilisi';
export const PANEL_DEMO_PLAN_CODE = 'vendor_pro_monthly';
/** Obviously not a real tax number (ten zeros). */
export const PANEL_DEMO_TAX_ID = '0000000000';
export const PANEL_DEMO_DESCRIPTION =
  'Renoda’nın tanıtım görselleri için hazırlanmış örnek mağaza. Gerçek satış yapmaz; ürünler ve mesajlar örnektir.';
export const PANEL_DEMO_PRODUCT_PREFIX = 'ornek-';
/**
 * Products an earlier version of this seed created and the current list no longer has. A rerun soft-deletes exactly these
 * (on the demo store only); a product the demo user creates in the panel (e.g. "Örnek Masa" → `ornek-masa`) is never touched,
 * even though it shares the `ornek-` prefix.
 */
export const PANEL_DEMO_RETIRED_SLUGS: readonly string[] = [
  'ornek-defne-kose-kanepe',
  'ornek-ada-tekli-koltuk',
  'ornek-cinar-yan-sehpa',
  'ornek-pina-masa-lambasi',
  'ornek-kumsal-tv-unitesi',
];

export const PANEL_DEMO_LOCATION = {
  name: 'Renoda Örnek Mağaza – Kadıköy',
  address: 'Örnek Caddesi No: 1 (örnek adres)',
  city: 'İstanbul',
  district: 'Kadıköy',
  latitude: 40.9903,
  longitude: 29.0286,
} as const;

type Anchor = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
type Fixture = 'NONE' | 'FLOOR_LAMP' | 'TABLE_LAMP' | 'SPOT' | 'LED_STRIP';

/**
 * Camera of the product render (`render-panel-demo-images.ts`): a 3/4 front view for furniture, a higher camera for flat
 * floor items (rugs), a front view slightly off-axis (16° to the side, 6° up, so depth and folds read) for wall-bound
 * products (curtains, windows, doors).
 */
export type PanelDemoView = 'three-quarter' | 'high' | 'front';

/**
 * The opening spec of a door or window, as `prisma/seed/surfaces.ts` writes it for the seed's `kapi` / `pencere`
 * products (DOOR + SINGLE_LEAF, WINDOW + FIXED; the optional dimensions stay null).
 */
export interface PanelDemoOpening {
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'FIXED';
}

export interface PanelDemoProduct {
  slug: string;
  name: string;
  description: string;
  categorySlug: string;
  /** Price in TRY. */
  price: number;
  /**
   * Listed product dimensions in metres (the catalogue's width/depth/height, chosen for the listing). Not checked against
   * the model: the measured bounds are stored separately on the 3D asset (`inspectModel`). Wall-bound products copy the
   * seed product of the same model (`seed/catalog.json`).
   */
  width: number;
  depth: number;
  height: number;
  anchorType: Anchor;
  fixtureType: Fixture;
  materials: string[];
  colours: string[];
  styleTags: string[];
  /** Doors and windows (`kapi`, `pencere`): the opening spec the seed writes; null otherwise. */
  opening: PanelDemoOpening | null;
  /** Curtains (`perde`): the curtain type the seed writes (`DEMO_CURTAIN_TYPES`); null otherwise. */
  curtainType: 'SHEER' | 'DRAPE' | 'BLACKOUT' | null;
  /** Repository path of the model, relative to the repo root; listed in `seed/assets/LICENSES.md`. */
  sourceFile: string;
  /** Kenney: the upstream file it was converted from (LICENSES.md "Source model"); generated: the generator script. */
  upstream: string;
  author: string;
  /** As the register states it: `CC0 1.0` (Kenney) or `CC0 1.0 (generated)`. */
  licence: string;
  /** Render camera (see `PanelDemoView`). */
  view: PanelDemoView;
  /**
   * Render only: yaw in degrees that turns the model's front to the camera. The Kenney files of `seed/assets/models` have
   * their front on -Z (180); the proxy meshes and the generated models have it on +Z (0). Checked on the renders.
   */
  renderTurn: 0 | 180;
  /** The product's single image, rendered from `sourceFile`: `seed/assets/panel-demo-images/<slug>.jpg`. */
  image: string;
  /** Provenance of `image`: rendered from the model, so the model's licence. */
  imageLicence: string;
}

/** Directory of the rendered product images, relative to the repo root. */
export const PANEL_DEMO_IMAGES_DIR = 'seed/assets/panel-demo-images';
/** Rendered image size (`render-panel-demo-images.ts`). */
export const IMAGE_SIZE = { width: 1200, height: 900 } as const;

const KENNEY = { author: 'Kenney (Furniture Kit, https://kenney.nl/assets/furniture-kit)', licence: 'CC0 1.0' } as const;
/** Models built in code by `generateBuildingElementModels.ts` (LICENSES.md "Procedurally generated models (task 18)"). */
const GENERATED = {
  upstream: 'apps/api/prisma/seed/generateBuildingElementModels.ts',
  author: 'Renoda (generated in code, no upstream)',
  licence: 'CC0 1.0 (generated)',
} as const;
const NOT_OPENING = { opening: null, curtainType: null } as const;
const DOOR: PanelDemoOpening = { openingType: 'DOOR', operation: 'SINGLE_LEAF' };
const WINDOW: PanelDemoOpening = { openingType: 'WINDOW', operation: 'FIXED' };

const PRODUCTS: readonly Omit<PanelDemoProduct, 'image' | 'imageLicence'>[] = [
  // Kenney furniture: the ten pieces the sample designs place.
  {
    slug: 'ornek-lina-uclu-kanepe',
    name: 'Lina Üçlü Kanepe',
    description: 'Uzanma modüllü, ahşap ayaklı üç kişilik kanepe. Kumaş kılıfı çıkarılıp yıkanabilir.',
    categorySlug: 'kanepe', price: 46900, width: 1.9, depth: 0.86, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kumaş', 'kayın'], colours: ['mercan'], styleTags: ['modern', 'minimal'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/sofa.glb', upstream: 'loungeSofaLong.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-pera-berjer',
    name: 'Pera Berjer',
    description: 'Yüksek sırtlı, kolçaklı okuma berjeri. Kadife döşeme, masif ayaklar.',
    categorySlug: 'berjer', price: 18900, width: 0.82, depth: 0.88, height: 0.88, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kadife', 'kayın'], colours: ['mercan'], styleTags: ['klasik'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/armchair.glb', upstream: 'loungeChair.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-mira-orta-sehpa',
    name: 'Mira Orta Sehpa',
    description: 'Dikdörtgen tablalı, alt raflı orta sehpa. Meşe kaplama, mat cila.',
    categorySlug: 'sehpa', price: 9900, width: 1.0, depth: 0.65, height: 0.42, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['meşe kaplama'], colours: ['naturel meşe'], styleTags: ['iskandinav', 'minimal'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/coffee-table.glb', upstream: 'tableCoffee.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-nova-salon-halisi',
    name: 'Nova Salon Halısı',
    description: 'Kısa havlı, 200 × 300 cm salon halısı. Yıkanabilir, kaymaz tabanlı.',
    categorySlug: 'hali', price: 8750, width: 2.0, depth: 3.0, height: 0.015, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['polyester'], colours: ['mercan'], styleTags: ['modern'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/rug.glb', upstream: 'rugRectangle.obj', ...KENNEY, renderTurn: 180, view: 'high',
  },
  {
    slug: 'ornek-sevda-lambader',
    name: 'Sevda Lambader',
    description: 'Kumaş başlıklı, metal gövdeli lambader; ayak anahtarlı.',
    categorySlug: 'lambader', price: 5600, width: 0.52, depth: 0.52, height: 1.72, anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP',
    materials: ['metal', 'kumaş'], colours: ['krem', 'gümüş'], styleTags: ['modern'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/floor-lamp.glb', upstream: 'lampRoundFloor.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-asude-yemek-masasi',
    name: 'Asude Yemek Masası',
    description: '6 kişilik dikdörtgen yemek masası, 185 × 92 cm. Masif ayaklı, meşe kaplama tabla.',
    categorySlug: 'yemek-masasi', price: 32900, width: 1.85, depth: 0.92, height: 0.76, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['meşe kaplama', 'masif kayın'], colours: ['naturel meşe'], styleTags: ['iskandinav'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/dining-table.glb', upstream: 'table.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-ela-sandalye',
    name: 'Ela Sandalye',
    description: 'Minderli oturumu olan ahşap yemek sandalyesi.',
    categorySlug: 'sandalye', price: 4650, width: 0.48, depth: 0.52, height: 0.84, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kayın', 'kumaş'], colours: ['naturel', 'mercan'], styleTags: ['iskandinav'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/dining-chair.glb', upstream: 'chairCushion.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-ruya-cift-kisilik-karyola',
    name: 'Rüya Çift Kişilik Karyola',
    description: '160 × 200 cm yatak için başlıklı karyola. Döşemeli başlık, sağlam lamel taban.',
    categorySlug: 'yatak', price: 39900, width: 1.74, depth: 2.16, height: 1.08, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kumaş', 'mdf'], colours: ['naturel', 'mercan'], styleTags: ['modern'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/bed.glb', upstream: 'bedDouble.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-zeren-komodin',
    name: 'Zeren Komodin',
    description: 'Tek çekmeceli, ince ayaklı komodin; yumuşak kapanan ray.',
    categorySlug: 'komodin', price: 6200, width: 0.48, depth: 0.4, height: 0.55, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['mdf', 'meşe kaplama'], colours: ['naturel meşe'], styleTags: ['modern'], ...NOT_OPENING,
    sourceFile: 'seed/assets/models/nightstand.glb', upstream: 'cabinetBedDrawerTable.obj', ...KENNEY, renderTurn: 180, view: 'three-quarter',
  },
  {
    slug: 'ornek-yesil-salon-bitkisi',
    name: 'Yeşil Salon Bitkisi (yapay)',
    description: 'Ahşap saksıda yapay salon bitkisi, bakım gerektirmez.',
    categorySlug: 'bitki', price: 2350, width: 0.55, depth: 0.55, height: 1.2, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['ahşap', 'plastik'], colours: ['yeşil', 'naturel'], styleTags: ['doğal'], ...NOT_OPENING,
    sourceFile: 'seed/proxy-meshes/plant.glb', upstream: 'pottedPlant.glb', ...KENNEY, renderTurn: 0, view: 'three-quarter',
  },
  // Generated curtains (`perde`): WALL, curtain type as the seed's blackout-perde / tul-perde / desenli-perde.
  {
    slug: 'ornek-gece-karartma-perde',
    name: 'Gece Karartma Perde',
    description: 'Kalın dokulu karartma perde; dış ışığı büyük ölçüde keser. Yatak odası ve çalışma odası için.',
    categorySlug: 'perde', price: 1690, width: 1.6, depth: 0.12, height: 2.3, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['polyester'], colours: ['gri'], styleTags: ['modern', 'karartma'], opening: null, curtainType: 'BLACKOUT',
    sourceFile: 'seed/assets/models/curtain-blackout.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  {
    slug: 'ornek-sabah-tul-perde',
    name: 'Sabah Tül Perde',
    description: 'Yarı saydam tül perde; gün ışığını yumuşatır, mahremiyeti korur.',
    categorySlug: 'perde', price: 960, width: 1.6, depth: 0.06, height: 2.3, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['polyester tül'], colours: ['beyaz'], styleTags: ['zarif', 'aydınlık'], opening: null, curtainType: 'SHEER',
    sourceFile: 'seed/assets/models/curtain-sheer.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  {
    slug: 'ornek-bahar-fon-perde',
    name: 'Bahar Fon Perde',
    description: 'Derin pileli, dokulu kumaştan fon perde; ışığı yumuşatır ama tamamen kesmez.',
    categorySlug: 'perde', price: 1290, width: 1.6, depth: 0.1, height: 2.3, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['keten karışımı'], colours: ['adaçayı yeşili'], styleTags: ['dokulu', 'sıcak'], opening: null, curtainType: 'DRAPE',
    sourceFile: 'seed/assets/models/curtain-patterned.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  // Generated windows (`pencere`): WALL, opening WINDOW + FIXED as the seed's tek-kanat-pvc-pencere.
  {
    slug: 'ornek-tek-kanat-pencere',
    name: 'Tek Kanatlı PVC Pencere',
    description: 'Isı yalıtımlı çift camlı, tek kanatlı PVC pencere; 100 × 120 cm.',
    categorySlug: 'pencere', price: 5100, width: 1.0, depth: 0.06, height: 1.2, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['PVC', 'çift cam'], colours: ['beyaz'], styleTags: ['minimal', 'işlevsel'], opening: WINDOW, curtainType: null,
    sourceFile: 'seed/assets/models/window-single.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  {
    slug: 'ornek-cift-kanat-pencere',
    name: 'Çift Kanatlı Pencere',
    description: 'Orta kayıtlı çift kanatlı PVC pencere; 140 × 130 cm, salon ve yatak odası için.',
    categorySlug: 'pencere', price: 6750, width: 1.4, depth: 0.06, height: 1.3, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['PVC', 'çift cam'], colours: ['beyaz'], styleTags: ['klasik', 'ferah'], opening: WINDOW, curtainType: null,
    sourceFile: 'seed/assets/models/window-double.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  // Generated doors (`kapi`): WALL, opening DOOR + SINGLE_LEAF as the seed's beyaz-lake-ic-kapi.
  {
    slug: 'ornek-sade-lake-ic-kapi',
    name: 'Sade Lake İç Kapı',
    description: 'Düz yüzeyli beyaz lake iç kapı; 80 × 200 cm, MDF gövde.',
    categorySlug: 'kapi', price: 4450, width: 0.8, depth: 0.045, height: 2.0, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['MDF lake'], colours: ['beyaz'], styleTags: ['minimal', 'modern'], opening: DOOR, curtainType: null,
    sourceFile: 'seed/assets/models/door-flat.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  {
    slug: 'ornek-isik-camli-ic-kapi',
    name: 'Işık Camlı İç Kapı',
    description: 'Buzlu cam panelli iç kapı; koridora gün ışığı taşır. 80 × 200 cm.',
    categorySlug: 'kapi', price: 5350, width: 0.8, depth: 0.045, height: 2.0, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['MDF lake', 'temperli cam'], colours: ['koyu gri'], styleTags: ['modern', 'aydınlık'], opening: DOOR, curtainType: null,
    sourceFile: 'seed/assets/models/door-glazed.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
  {
    slug: 'ornek-klasik-panel-kapi',
    name: 'Klasik Panel Kapı',
    description: 'Kabartma panelli iç kapı; 90 × 205 cm, çalışma ve yatak odaları için.',
    categorySlug: 'kapi', price: 4890, width: 0.9, depth: 0.045, height: 2.05, anchorType: 'WALL', fixtureType: 'NONE',
    materials: ['MDF lake'], colours: ['açık gri'], styleTags: ['klasik', 'dayanıklı'], opening: DOOR, curtainType: null,
    sourceFile: 'seed/assets/models/door-paneled.glb', ...GENERATED, renderTurn: 0, view: 'front',
  },
];

/** Most products the demo store lists (S4-01: 15 at least, at most 18). */
export const PANEL_DEMO_MAX_PRODUCTS = 18;

/** The demo products. Names, descriptions and prices are the demo store's own (not the seed vendors' copy). */
export const PANEL_DEMO_PRODUCTS: readonly PanelDemoProduct[] = Object.freeze(
  PRODUCTS.map((p) => ({
    ...p,
    image: `${PANEL_DEMO_IMAGES_DIR}/${p.slug}.jpg`,
    imageLicence: `rendered from ${p.sourceFile} (same licence as the model)`,
  })),
);

/** Fixed ids where no natural key exists (S4-01 §3). Valid UUIDs; `5401` marks the task. */
const id = (n: number) => `5401de00-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export interface PanelDemoItem {
  productSlug: string;
  x: number;
  z: number;
  /** Radians about +Y; 0 = the model's front (+Z) faces +Z. */
  rotationY: number;
}

export interface PanelDemoMessage {
  id: string;
  from: 'customer' | 'vendor';
  body: string;
  sentAt: string;
  /** Null = not read by the other party. */
  readAt: string | null;
  /** The customer's first message carries the design (snapshot captured at `sentAt`). */
  attachDesign?: boolean;
}

export interface PanelDemoCustomer {
  key: string;
  email: string;
  name: string;
  homeId: string;
  levelId: string;
  spaceId: string;
  roomId: string;
  roomName: string;
  room: { width: number; depth: number; ceilingHeight: number };
  designId: string;
  designName: string;
  items: readonly PanelDemoItem[];
  threadId: string;
  /** The thread's product (one of the placed products). */
  threadProductSlug: string;
  messages: readonly PanelDemoMessage[];
}

const customerEmail = (n: number) => `ornek-musteri-${n}${PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX}`;

export const PANEL_DEMO_CUSTOMERS: readonly PanelDemoCustomer[] = Object.freeze([
  {
    key: 'ayse',
    email: customerEmail(1),
    name: 'Örnek Müşteri – Ayşe K.',
    homeId: id(0x101), levelId: id(0x102), spaceId: id(0x103), roomId: id(0x104), designId: id(0x105), threadId: id(0x106),
    roomName: 'Salon',
    room: { width: 5.0, depth: 4.2, ceilingHeight: 2.7 },
    designName: 'Örnek – Ayşe’nin salonu',
    items: [
      { productSlug: 'ornek-lina-uclu-kanepe', x: 2.5, z: 0.5, rotationY: 0 },
      { productSlug: 'ornek-nova-salon-halisi', x: 2.5, z: 2.1, rotationY: Math.PI / 2 },
      { productSlug: 'ornek-mira-orta-sehpa', x: 2.5, z: 1.95, rotationY: 0 },
      { productSlug: 'ornek-pera-berjer', x: 4.45, z: 2.1, rotationY: -Math.PI / 2 },
      { productSlug: 'ornek-sevda-lambader', x: 0.45, z: 0.45, rotationY: 0 },
    ],
    threadProductSlug: 'ornek-lina-uclu-kanepe',
    messages: [
      {
        id: id(0x111), from: 'customer', attachDesign: true,
        body: 'Örnek: Merhaba, salonum için Lina Üçlü Kanepe’yi düşünüyorum. Tasarımımı ekledim; kanepe bu duvara sığar mı, hangi kumaş renkleri var?',
        sentAt: '2026-12-01T09:12:00.000Z', readAt: '2026-12-01T10:02:00.000Z',
      },
      {
        id: id(0x112), from: 'vendor',
        body: 'Örnek: Merhaba Ayşe Hanım, tasarımınızı inceledik; 190 cm genişlikle duvara rahatça sığıyor. Bej, antrasit ve zeytin yeşili kumaşla üretebiliyoruz.',
        sentAt: '2026-12-01T11:40:00.000Z', readAt: '2026-12-01T11:52:00.000Z',
      },
      {
        id: id(0x113), from: 'customer',
        body: 'Örnek: Teşekkürler! Antrasit seçersem teslim süresi ne kadar olur?',
        sentAt: '2026-12-01T12:05:00.000Z', readAt: '2026-12-01T13:30:00.000Z',
      },
    ],
  },
  {
    key: 'mehmet',
    email: customerEmail(2),
    name: 'Örnek Müşteri – Mehmet T.',
    homeId: id(0x201), levelId: id(0x202), spaceId: id(0x203), roomId: id(0x204), designId: id(0x205), threadId: id(0x206),
    roomName: 'Yatak Odası',
    room: { width: 4.0, depth: 3.6, ceilingHeight: 2.6 },
    designName: 'Örnek – Yatak odası',
    items: [
      { productSlug: 'ornek-ruya-cift-kisilik-karyola', x: 2.0, z: 1.1, rotationY: 0 },
      { productSlug: 'ornek-zeren-komodin', x: 0.8, z: 0.22, rotationY: 0 },
      { productSlug: 'ornek-zeren-komodin', x: 3.2, z: 0.22, rotationY: 0 },
      { productSlug: 'ornek-yesil-salon-bitkisi', x: 3.6, z: 3.2, rotationY: 0 },
    ],
    threadProductSlug: 'ornek-ruya-cift-kisilik-karyola',
    messages: [
      {
        id: id(0x211), from: 'customer', attachDesign: true,
        body: 'Örnek: İyi günler, yatak odası tasarımımı paylaşıyorum. Rüya karyola ile iki Zeren komodini birlikte alırsam fiyat ne olur?',
        sentAt: '2026-12-03T14:20:00.000Z', readAt: '2026-12-03T15:10:00.000Z',
      },
      {
        id: id(0x212), from: 'vendor',
        body: 'Örnek: İyi günler Mehmet Bey, üç ürün için toplam fiyatı ve teslim tarihini hazırladık. Mağazamıza uğrarsanız kumaş örneklerini de görebilirsiniz.',
        sentAt: '2026-12-03T16:45:00.000Z', readAt: '2026-12-03T18:02:00.000Z',
      },
    ],
  },
  {
    key: 'elif',
    email: customerEmail(3),
    name: 'Örnek Müşteri – Elif S.',
    homeId: id(0x301), levelId: id(0x302), spaceId: id(0x303), roomId: id(0x304), designId: id(0x305), threadId: id(0x306),
    roomName: 'Yemek Odası',
    room: { width: 4.4, depth: 3.8, ceilingHeight: 2.7 },
    designName: 'Örnek – Yemek odası',
    items: [
      { productSlug: 'ornek-asude-yemek-masasi', x: 2.2, z: 1.9, rotationY: 0 },
      { productSlug: 'ornek-ela-sandalye', x: 1.75, z: 1.0, rotationY: 0 },
      { productSlug: 'ornek-ela-sandalye', x: 2.65, z: 1.0, rotationY: 0 },
      { productSlug: 'ornek-ela-sandalye', x: 2.2, z: 2.8, rotationY: Math.PI },
      { productSlug: 'ornek-yesil-salon-bitkisi', x: 0.45, z: 0.45, rotationY: 0 },
    ],
    threadProductSlug: 'ornek-asude-yemek-masasi',
    messages: [
      {
        id: id(0x311), from: 'customer', attachDesign: true,
        body: 'Örnek: Merhaba, yemek odama Asude masayı ve Ela sandalyeleri yerleştirdim. Masa 6 kişi için uygun mu?',
        sentAt: '2026-12-05T19:30:00.000Z', readAt: '2026-12-06T09:05:00.000Z',
      },
      {
        id: id(0x312), from: 'vendor',
        body: 'Örnek: Merhaba Elif Hanım, Asude 185 cm uzunluğuyla 6 kişiyi rahat ağırlıyor. Sandalyeleri istediğiniz sayıda ekleyebilirsiniz.',
        sentAt: '2026-12-06T09:20:00.000Z', readAt: '2026-12-06T10:11:00.000Z',
      },
      {
        id: id(0x313), from: 'customer',
        body: 'Örnek: Harika, 6 sandalyeyle birlikte montaj dahil fiyat alabilir miyim?',
        sentAt: '2026-12-06T10:24:00.000Z', readAt: null,
      },
    ],
  },
]);

/**
 * The room document: a no-opening rectangle built with the shared `rectangularRoomPolygon` (scene-schema, the quick
 * configurator's helper), source `CONFIGURATOR_RECT`, parsed so every default is filled in.
 */
export function panelDemoRoomDocument(room: PanelDemoCustomer['room']): RoomDocument {
  return RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(room.width, room.depth),
    ceilingHeight: room.ceilingHeight,
    openings: [],
    capturedObjects: [],
  });
}

/** The design scene; `productIds` maps a demo slug to its database id (known only after the product upsert). */
export function panelDemoScene(customer: PanelDemoCustomer, productIds: ReadonlyMap<string, string>): SceneDocument {
  const items = customer.items.map((item, index) => {
    const productId = productIds.get(item.productSlug);
    if (!productId) throw new Error(`No product id for ${item.productSlug}`);
    return {
      id: `ornek-${customer.key}-${index + 1}`,
      productId,
      variantId: null,
      assetVersion: 1,
      position: { x: item.x, y: 0, z: item.z },
      rotationY: item.rotationY,
      anchor: 'FLOOR' as const,
    };
  });
  return SceneDocumentSchema.parse({ ...emptyScene(customer.roomId), items });
}

/** Axis-aligned footprint of a placed item (rotation by a multiple of 90°). */
export function footprintOf(item: PanelDemoItem): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const product = PANEL_DEMO_PRODUCTS.find((p) => p.slug === item.productSlug);
  if (!product) throw new Error(`Unknown demo product ${item.productSlug}`);
  const quarter = Math.round(item.rotationY / (Math.PI / 2));
  const turned = Math.abs(quarter) % 2 === 1;
  const w = turned ? product.depth : product.width;
  const d = turned ? product.width : product.depth;
  return { minX: item.x - w / 2, maxX: item.x + w / 2, minZ: item.z - d / 2, maxZ: item.z + d / 2 };
}
