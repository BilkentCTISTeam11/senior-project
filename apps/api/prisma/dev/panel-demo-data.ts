/**
 * S4-01 §3: the data of the panel demo store (`renoda-ornek-magaza`), pure and deterministic. The script
 * (`seed-panel-demo-vendor.ts`) writes it; the unit tests check it without a database.
 *
 * Licences: every model is a file of the repository's seed register `seed/assets/LICENSES.md` (Kenney Furniture Kit,
 * CC0 1.0). No ABO / Açık Katalog item. Images come from `seed/assets/images`, Renoda's own production per the owner's
 * decision of 2026-12-08 (S4-01 amendment 11); `IMAGE_LICENCE` records it.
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

export const PANEL_DEMO_LOCATION = {
  name: 'Renoda Örnek Mağaza – Kadıköy',
  address: 'Örnek Caddesi No: 1 (örnek adres)',
  city: 'İstanbul',
  district: 'Kadıköy',
  latitude: 40.9903,
  longitude: 29.0286,
} as const;

type Anchor = 'FLOOR' | 'SURFACE';
type Fixture = 'NONE' | 'FLOOR_LAMP' | 'TABLE_LAMP';

export interface PanelDemoProduct {
  slug: string;
  name: string;
  description: string;
  categorySlug: string;
  /** Price in TRY. */
  price: number;
  /**
   * Listed product dimensions in metres (the catalogue's width/depth/height, chosen for the listing). Not checked against
   * the model: the measured bounds are stored separately on the 3D asset (`inspectModel`).
   */
  width: number;
  depth: number;
  height: number;
  anchorType: Anchor;
  fixtureType: Fixture;
  materials: string[];
  colours: string[];
  styleTags: string[];
  /** Repository path of the model, relative to the repo root; listed in `seed/assets/LICENSES.md`. */
  sourceFile: string;
  /** The upstream file it was converted from (LICENSES.md "Source model"). */
  upstream: string;
  author: string;
  licence: string;
  /**
   * Product images, files of `seed/assets/images` (the image of the seed product that uses the same model). Per S4-01
   * amendment 11 (owner decision 2026-12-08) those images are Renoda's own production, see `IMAGE_LICENCE`.
   */
  images: string[];
  /** Provenance of `images` (`IMAGE_LICENCE`), null when the product has none. */
  imageLicence: string | null;
}

/** Provenance of `seed/assets/images`, as the owner stated it on 2026-12-08. */
export const IMAGE_LICENCE = "Renoda (owner's Blender renders), owner statement 2026-12-08";
/** Seed image size (`seed/assets/images` are 1200 x 900 JPEGs, as `prisma/seed/catalog.ts` records them). */
export const IMAGE_SIZE = { width: 1200, height: 900 } as const;

const KENNEY = { author: 'Kenney (Furniture Kit, https://kenney.nl/assets/furniture-kit)', licence: 'CC0 1.0' } as const;

const PRODUCTS: readonly Omit<PanelDemoProduct, 'imageLicence'>[] = [
  {
    slug: 'ornek-lina-uclu-kanepe',
    name: 'Lina Üçlü Kanepe',
    description: 'Yumuşak minderli, ahşap ayaklı üç kişilik kanepe. Kumaş kılıfı çıkarılıp yıkanabilir.',
    categorySlug: 'kanepe', price: 46900, width: 1.9, depth: 0.86, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kumaş', 'kayın'], colours: ['bej'], styleTags: ['modern', 'minimal'],
    sourceFile: 'seed/assets/models/sofa.glb', upstream: 'loungeSofaLong.obj', ...KENNEY,
    images: ['mercan-ikili-kanepe-1.jpg'],
  },
  {
    slug: 'ornek-defne-kose-kanepe',
    name: 'Defne L Köşe Kanepe',
    description: 'Geniş oturumlu L köşe kanepe; köşe modülü sağa veya sola kurulabilir.',
    categorySlug: 'kanepe', price: 72500, width: 2.5, depth: 1.65, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kumaş', 'çam'], colours: ['antrasit'], styleTags: ['modern'],
    sourceFile: 'seed/proxy-meshes/corner-sofa.glb', upstream: 'loungeSofaCorner.glb', ...KENNEY,
    images: [],
  },
  {
    slug: 'ornek-pera-berjer',
    name: 'Pera Berjer',
    description: 'Yüksek sırtlı, kolçaklı okuma berjeri. Kadife döşeme, masif ayaklar.',
    categorySlug: 'berjer', price: 18900, width: 0.82, depth: 0.88, height: 0.88, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kadife', 'kayın'], colours: ['zeytin yeşili'], styleTags: ['klasik'],
    sourceFile: 'seed/assets/models/armchair.glb', upstream: 'loungeChair.obj', ...KENNEY,
    images: ['peri-keten-berjer-1.jpg'],
  },
  {
    slug: 'ornek-ada-tekli-koltuk',
    name: 'Ada Tekli Koltuk',
    description: 'Salon ve çalışma köşesi için kompakt tekli koltuk; keten görünümlü kumaş.',
    categorySlug: 'koltuk', price: 21400, width: 0.82, depth: 0.88, height: 0.88, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['keten'], colours: ['kum'], styleTags: ['iskandinav'],
    sourceFile: 'seed/assets/models/armchair.glb', upstream: 'loungeChair.obj', ...KENNEY,
    images: ['nisan-kadife-koltuk-1.jpg'],
  },
  {
    slug: 'ornek-mira-orta-sehpa',
    name: 'Mira Orta Sehpa',
    description: 'Dikdörtgen tablalı, alt raflı orta sehpa. Meşe kaplama, mat cila.',
    categorySlug: 'sehpa', price: 9900, width: 1.0, depth: 0.65, height: 0.42, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['meşe kaplama'], colours: ['naturel meşe'], styleTags: ['iskandinav', 'minimal'],
    sourceFile: 'seed/assets/models/coffee-table.glb', upstream: 'tableCoffee.obj', ...KENNEY,
    images: ['yuvarlak-mese-sehpa-1.jpg'],
  },
  {
    slug: 'ornek-cinar-yan-sehpa',
    name: 'Çınar Yan Sehpa',
    description: 'Kanepe ya da yatak yanına küçük kare yan sehpa.',
    categorySlug: 'yan-sehpa', price: 4300, width: 0.5, depth: 0.5, height: 0.5, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['ceviz kaplama'], colours: ['ceviz'], styleTags: ['modern'],
    sourceFile: 'seed/proxy-meshes/side-table.glb', upstream: 'sideTable.glb', ...KENNEY,
    images: [],
  },
  {
    slug: 'ornek-nova-salon-halisi',
    name: 'Nova Salon Halısı',
    description: 'Kısa havlı, 200 × 300 cm salon halısı. Yıkanabilir, kaymaz tabanlı.',
    categorySlug: 'hali', price: 8750, width: 2.0, depth: 3.0, height: 0.015, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['polyester'], colours: ['krem', 'gri'], styleTags: ['modern'],
    sourceFile: 'seed/assets/models/rug.glb', upstream: 'rugRectangle.obj', ...KENNEY,
    images: ['keten-dokulu-salon-halisi-1.jpg'],
  },
  {
    slug: 'ornek-sevda-lambader',
    name: 'Sevda Lambader',
    description: 'Kumaş başlıklı, metal gövdeli lambader; ayak anahtarlı.',
    categorySlug: 'lambader', price: 5600, width: 0.52, depth: 0.52, height: 1.72, anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP',
    materials: ['metal', 'kumaş'], colours: ['siyah', 'beyaz'], styleTags: ['modern'],
    sourceFile: 'seed/assets/models/floor-lamp.glb', upstream: 'lampRoundFloor.obj', ...KENNEY,
    images: ['yel-kavisli-lambader-1.jpg'],
  },
  {
    slug: 'ornek-pina-masa-lambasi',
    name: 'Pina Masa Lambası',
    description: 'Komodin ve çalışma masası için küçük masa lambası; sıcak beyaz ışık.',
    categorySlug: 'masa-lambasi', price: 1950, width: 0.28, depth: 0.28, height: 0.46, anchorType: 'SURFACE', fixtureType: 'TABLE_LAMP',
    materials: ['seramik', 'kumaş'], colours: ['beyaz'], styleTags: ['minimal'],
    sourceFile: 'seed/assets/models/table-lamp.glb', upstream: 'lampRoundTable.obj', ...KENNEY,
    images: ['minik-seramik-masa-lambasi-1.jpg'],
  },
  {
    slug: 'ornek-asude-yemek-masasi',
    name: 'Asude Yemek Masası',
    description: '6 kişilik dikdörtgen yemek masası, 185 × 92 cm. Masif ayaklı, meşe kaplama tabla.',
    categorySlug: 'yemek-masasi', price: 32900, width: 1.85, depth: 0.92, height: 0.76, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['meşe kaplama', 'masif kayın'], colours: ['naturel meşe'], styleTags: ['iskandinav'],
    sourceFile: 'seed/assets/models/dining-table.glb', upstream: 'table.obj', ...KENNEY,
    images: ['liman-alti-kisilik-yemek-masasi-1.jpg'],
  },
  {
    slug: 'ornek-ela-sandalye',
    name: 'Ela Sandalye',
    description: 'Minderli oturumu olan ahşap yemek sandalyesi.',
    categorySlug: 'sandalye', price: 4650, width: 0.48, depth: 0.52, height: 0.84, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kayın', 'kumaş'], colours: ['naturel', 'gri'], styleTags: ['iskandinav'],
    sourceFile: 'seed/assets/models/dining-chair.glb', upstream: 'chairCushion.obj', ...KENNEY,
    images: ['doruk-dosemeli-sandalye-1.jpg'],
  },
  {
    slug: 'ornek-ruya-cift-kisilik-karyola',
    name: 'Rüya Çift Kişilik Karyola',
    description: '160 × 200 cm yatak için başlıklı karyola. Döşemeli başlık, sağlam lamel taban.',
    categorySlug: 'yatak', price: 39900, width: 1.74, depth: 2.16, height: 1.08, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['kumaş', 'mdf'], colours: ['açık gri'], styleTags: ['modern'],
    sourceFile: 'seed/assets/models/bed.glb', upstream: 'bedDouble.obj', ...KENNEY,
    images: ['yalin-cift-kisilik-yatak-1.jpg'],
  },
  {
    slug: 'ornek-zeren-komodin',
    name: 'Zeren Komodin',
    description: 'İki çekmeceli komodin; yumuşak kapanan raylar.',
    categorySlug: 'komodin', price: 6200, width: 0.48, depth: 0.4, height: 0.55, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['mdf', 'meşe kaplama'], colours: ['beyaz', 'meşe'], styleTags: ['modern'],
    sourceFile: 'seed/assets/models/nightstand.glb', upstream: 'cabinetBedDrawerTable.obj', ...KENNEY,
    images: ['ceviz-cekmeceli-komodin-1.jpg'],
  },
  {
    slug: 'ornek-kumsal-tv-unitesi',
    name: 'Kumsal TV Ünitesi',
    description: '150 cm TV ünitesi; kapaklı dolap ve açık raf bölmesi.',
    categorySlug: 'tv-unitesi', price: 14800, width: 1.5, depth: 0.4, height: 0.55, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['mdf'], colours: ['beyaz'], styleTags: ['minimal'],
    sourceFile: 'seed/proxy-meshes/tv-unit.glb', upstream: 'cabinetTelevision.glb', ...KENNEY,
    images: [],
  },
  {
    slug: 'ornek-yesil-salon-bitkisi',
    name: 'Yeşil Salon Bitkisi (yapay)',
    description: 'Seramik saksıda yapay salon bitkisi, bakım gerektirmez.',
    categorySlug: 'bitki', price: 2350, width: 0.55, depth: 0.55, height: 1.2, anchorType: 'FLOOR', fixtureType: 'NONE',
    materials: ['seramik', 'plastik'], colours: ['yeşil', 'beyaz'], styleTags: ['doğal'],
    sourceFile: 'seed/proxy-meshes/plant.glb', upstream: 'pottedPlant.glb', ...KENNEY,
    images: [],
  },
];

/** The 15 demo products. Names, descriptions and prices are the demo store's own (not the seed vendors' copy). */
export const PANEL_DEMO_PRODUCTS: readonly PanelDemoProduct[] = Object.freeze(
  PRODUCTS.map((p) => ({ ...p, imageLicence: p.images.length ? IMAGE_LICENCE : null })),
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
