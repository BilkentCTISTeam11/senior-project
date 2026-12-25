import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type UseQueryOptions,
} from '@tanstack/react-query';
import { api } from '../api/client';
import { type ProductCardFamily, type ProductFamilyDetail } from './family';

/** CV2-16b1a: a SURFACE is priced per m² or per litre. */
export type SurfacePriceUnit = 'M2' | 'LITRE';

/** OC-43: what a set saves against its pieces bought singly today, worked out by the API. */
export interface SetOffer {
  partsTotal: number;
  saving: number;
  /** Whole percent, rounded down; null below 1%. */
  savingPercent: number | null;
}

export interface ProductCard {
  kind?: 'OBJECT' | 'SURFACE';
  id: string;
  slug: string;
  name: string;
  price: number;
  currency: string;
  /** CV2-16b1a: an importer's estimate ("Tahmini"); absent on older payloads. */
  priceIndicative?: boolean;
  /** S5: a display product (Renoda Açık Katalog / ABO, CC BY 4.0): shown, never sold, quoted or inquired about. */
  displayOnly: boolean;
  /** CV2-16b1a: a SURFACE's unit; null for an object, absent on older payloads. */
  priceUnit?: SurfacePriceUnit | null;
  width: number;
  depth: number;
  height: number;
  anchorType: string;
  thumbnailUrl: string | null;
  images: { url: string; width: number | null; height: number | null }[];
  has3d: boolean;
  /** CV2-07a: may go on a wall as well as on the floor or a surface (a TV, a wall cabinet). */
  mountable: boolean;
  carriesItems: boolean;
  /** task 19: a set of other products placed together with one click in the editor. */
  isBundle: boolean;
  bundleItemCount: number;
  /** OC-43: null without a saving; absent on older payloads. */
  setOffer?: SetOffer | null;
  averageScore: number;
  reviewCount: number;
  vendor: { id: string; slug: string; companyName: string };
  category: { id: string; slug: string; name: string };
  /** CV2-05v-2a: colour/material/size siblings; null (or absent on older payloads) without an effective family. */
  family?: ProductCardFamily | null;
  /**
   * MOD-4: the ACTIVE modular system this product belongs to; null without one or with the flag off. MOD-8: `series` is
   * set only on a `collapseSeries` listing (the card stands for the whole series); absent/null everywhere else.
   */
  modular: { systemId: string; slug: string; name: string; series?: ProductModularSeries | null } | null;
}

/** MOD-8: a finish of a series card (only finishes that build at least one preset). */
export interface ProductModularSeriesFinish {
  key: string;
  labelTr: string;
  labelEn: string;
  /** Lowercase #rrggbb, or null for a finish without a colour. */
  colourHex: string | null;
}

/** MOD-8: the series block of a collapsed modular card. */
export interface ProductModularSeries {
  /** Module keys with at least one visible mapped product. */
  moduleCount: number;
  /** At most six, in revision order. */
  finishes: ProductModularSeriesFinish[];
  /** All such finishes (for "+N"). */
  finishCount: number;
  /** Lowest matching module price (a module price, not a sofa price). */
  priceMin: number;
  currency: string;
}

export interface ProductPage {
  items: ProductCard[];
  page: number;
  pageSize: number;
  total: number;
  facets: { colours: string[]; materials: string[]; styles: string[]; cities: string[] };
  /** The typed query found nothing; these are the results of this near match. */
  correctedQuery?: string;
}

export interface ProductQuery {
  kind?: 'OBJECT' | 'SURFACE';
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  q?: string;
  category?: string;
  priceMin?: number;
  priceMax?: number;
  /** Largest product size in centimetres, compared with the product's own width, depth and height. */
  maxWidthCm?: number;
  maxDepthCm?: number;
  maxHeightCm?: number;
  colour?: string[];
  material?: string[];
  style?: string[];
  vendor?: string;
  city?: string;
  has3d?: boolean;
  anchorType?: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  /** CV2-07a: only products whose effective anchors include this one. */
  allowsAnchor?: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  /** CV2-07a: only wall-mountable products ("Montelenebilir"). */
  mountable?: boolean;
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'newest';
  page?: number;
  pageSize?: number;
}

export interface StoreLocation {
  id: string;
  name: string;
  address: string;
  city: string;
  district: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface ProductDetail {
  commerceAvailable?: boolean;
  commerceVariantIds?: string[];
  commerceFulfillmentMode?: 'STOCKED' | 'MADE_TO_ORDER';
  kind?: 'OBJECT' | 'SURFACE';
  /** CV2-18: leaf category slug; absent on an older API. */
  categorySlug?: string;
  /** CV2-04g: the server-resolved recess depth (m; 0 or absent = ordinary) and the current VALIDATED asset's flange shape, for the "asma tavan gerektirir" line. */
  resolvedRecessDepth?: number;
  currentValidatedAsset?: { recessShape?: string | null } | null;
  /** A SURFACE's spec (CV2-03r); null for an object. */
  surface?: {
    priceUnit: SurfacePriceUnit;
    paintHex?: string | null;
    paintCode?: string | null;
  } | null;
  id: string;
  slug: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  /** CV2-16b1a: an importer's estimate ("Tahmini"); absent on older payloads. */
  priceIndicative?: boolean;
  /** S5: a display product (Renoda Açık Katalog / ABO, CC BY 4.0): shown, never sold, quoted or inquired about. */
  displayOnly: boolean;
  /** PRO-V1-25: a sample can be requested from a client project now; absent on an older API. */
  offersSamples?: boolean;
  width: number;
  depth: number;
  height: number;
  anchorType: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  fixtureType: string;
  carriesItems: boolean;
  materials: string[];
  colours: string[];
  styleTags: string[];
  externalUrl: string | null;
  averageScore: number;
  reviewCount: number;
  images: { id: string; url: string; width: number | null; height: number | null }[];
  variants: {
    id: string;
    name: string;
    type: 'MATERIAL' | 'COLOUR' | 'FINISH';
    value: string;
    priceDelta: number;
    available: boolean;
  }[];
  asset: {
    id: string;
    version: number;
    tier: string;
    glbUrl: string | null;
    /** CV2-15: the 1024 derivative (≤ 25k triangles) the product viewers open on; returned by detailBySlug. */
    mobileGlbUrl?: string | null;
    usdzUrl: string | null;
    thumbnailUrl: string | null;
    triangleCount: number | null;
  } | null;
  vendor: {
    id: string;
    slug: string;
    companyName: string;
    description: string | null;
    websiteUrl: string | null;
    averageRating: number;
    ratingCount: number;
    /** F15: `inquiry: false` hides the "ask the vendor" action. */
    contactPrefs?: { inquiry?: boolean; directions?: boolean; website?: boolean };
    locations: StoreLocation[];
  };
  category: {
    id: string;
    slug: string;
    name: string;
    parent: { slug: string; name: string } | null;
  };
  otherFromVendor: ProductCard[];
  /** CV2-05v-2a: the visible picker members of this product's family (each with its own price, size and mount). */
  family?: ProductFamilyDetail | null;
  /** MOD-4: the ACTIVE modular system this product belongs to; null without one or with the flag off. */
  modular: { systemId: string; slug: string; name: string } | null;
  /** task 19: this product is a set — placed together with one click in the editor. */
  isBundle: boolean;
  /** Every piece of the set; `bundleMembers` holds the public ones only. Absent on older payloads. */
  bundleItemCount?: number;
  /** OC-43: null without a saving; absent on older payloads. */
  setOffer?: SetOffer | null;
  bundleMembers: {
    offsetX: number;
    offsetY: number;
    offsetZ: number;
    rotationDelta: number;
    product: {
      id: string;
      slug: string;
      name: string;
      width: number;
      depth: number;
      height: number;
      price: number;
      thumbnailUrl: string | null;
    };
  }[];
}

export interface VendorProfile {
  id: string;
  slug: string;
  companyName: string;
  description: string | null;
  websiteUrl: string | null;
  contactEmail: string | null;
  averageRating: number;
  ratingCount: number;
  productCount: number;
  locations: StoreLocation[];
  products: ProductCard[];
}

export interface MapMarker {
  id: string;
  name: string;
  address: string;
  city: string;
  district: string | null;
  latitude: number;
  longitude: number;
  vendor: { id: string; slug: string; companyName: string; productCount: number };
}

export function toSearchParams(q: ProductQuery): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  return p;
}

export function fromSearchParams(p: URLSearchParams): ProductQuery {
  const list = (k: string) => p.get(k)?.split(',').filter(Boolean);
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  return {
    q: p.get('q') ?? undefined,
    category: p.get('category') ?? undefined,
    priceMin: num('priceMin'),
    priceMax: num('priceMax'),
    colour: list('colour'),
    material: list('material'),
    style: list('style'),
    vendor: p.get('vendor') ?? undefined,
    city: p.get('city') ?? undefined,
    has3d: p.get('has3d') === 'true' ? true : undefined,
    anchorType: (p.get('anchorType') as ProductQuery['anchorType']) ?? undefined,
    allowsAnchor: (p.get('allowsAnchor') as ProductQuery['allowsAnchor']) ?? undefined,
    mountable: p.get('mountable') === 'true' ? true : undefined,
    sort: (p.get('sort') as ProductQuery['sort']) ?? undefined,
    // CV2-16b1a: an explicit kind in the URL survives a reload/share (only the two known values).
    kind:
      p.get('kind') === 'OBJECT' || p.get('kind') === 'SURFACE'
        ? (p.get('kind') as ProductQuery['kind'])
        : undefined,
    page: num('page'),
  };
}

/**
 * CV2-16b1a §8 default listing: with neither a category, search text nor a vendor filter, a catalogue listing asks for
 * objects only, so surface finishes (the paint palette) do not flood the default grid (a vendor's own listing shows all of
 * its products, paints included). A caller's own `kind` always wins; paints stay
 * reachable through their category (Yüzey Malzemeleri → Boya), search and the editor's surface picker (`kind=SURFACE`).
 * The public API itself is unchanged (an absent `kind` lists both).
 */
export function withDefaultKind(query: ProductQuery): ProductQuery {
  if (query.kind || query.category?.trim() || query.q?.trim() || query.vendor?.trim()) return query;
  return { ...query, kind: 'OBJECT' };
}

/**
 * MOD-8: the `/products` request path. `collapseSeries` is a per-caller opt-in (shop grid/category, search results, the
 * editor's main add list), never part of `ProductQuery`, so it is not written into a page URL and facet, suggestion and
 * picker queries keep single modules.
 */
export function productsPath(query: ProductQuery, collapseSeries = false): string {
  const params = toSearchParams(withDefaultKind(query));
  if (collapseSeries) params.set('collapseSeries', 'true');
  return `/products?${params}`;
}

export const useProducts = (query: ProductQuery, options: { collapseSeries?: boolean; enabled?: boolean } = {}) => {
  const collapseSeries = options.collapseSeries === true;
  return useQuery({
    // MOD-8: the key carries the opt-in, so a collapsed and a per-module page never share a cache entry.
    queryKey: collapseSeries ? ['products', query, { collapseSeries }] : ['products', query],
    queryFn: () => api<ProductPage>(productsPath(query, collapseSeries)),
    placeholderData: keepPreviousData,
    enabled: options.enabled,
  });
};

/** Search-as-you-type: the first few products for what is typed (nothing below two letters). */
export const useProductSuggestions = (q: string) =>
  useQuery({
    queryKey: ['products', 'suggest', q],
    queryFn: () =>
      api<ProductPage>(`/products?${toSearchParams(withDefaultKind({ q, pageSize: 5 }))}`),
    enabled: q.trim().length >= 2,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

/** The page after `last`, or `undefined` once its items cover the full result count. */
export const nextProductPage = (last: ProductPage): number | undefined =>
  last.page * last.pageSize < last.total ? last.page + 1 : undefined;

/** Same listing, loaded a page at a time (the in-editor catalog panel's "Daha fazla göster"). */
export const useInfiniteProducts = (
  query: Omit<ProductQuery, 'page'>,
  /**
   * Task 60-D: the editor catalogue keeps its pages longer so a reopen restores them without a refetch burst.
   * MOD-8: `collapseSeries` lists one card per modular series (opt-in per caller, see `productsPath`).
   */
  { collapseSeries = false, ...options }: {
    staleTime?: number;
    gcTime?: number;
    enabled?: boolean;
    collapseSeries?: boolean;
  } = {},
) =>
  useInfiniteQuery({
    queryKey: collapseSeries ? ['products', 'infinite', query, { collapseSeries }] : ['products', 'infinite', query],
    queryFn: ({ pageParam }) => api<ProductPage>(productsPath({ ...query, page: pageParam }, collapseSeries)),
    initialPageParam: 1,
    getNextPageParam: nextProductPage,
    placeholderData: keepPreviousData,
    ...options,
  });

/** Keeps the shown product only while the requested slug is one of ITS family members; any other slug starts clean. */
export const siblingPlaceholder =
  (slug: string | undefined) =>
  (previous: ProductDetail | undefined): ProductDetail | undefined =>
    previous && previous.family?.members.some((member) => member.slug === slug)
      ? previous
      : undefined;

export const useProduct = (slug: string | undefined) =>
  useQuery({
    queryKey: ['product', slug],
    queryFn: () => api<ProductDetail>(`/products/${slug}`),
    enabled: Boolean(slug),
    // CV2-05v-3a: picking a family option navigates to the sibling's slug; the page keeps the previous product on screen
    // (marked busy) instead of flashing a loader. Only for a sibling: any other navigation shows the normal loader.
    placeholderData: siblingPlaceholder(slug),
  });

export const useVendor = (slug: string | undefined) =>
  useQuery({
    queryKey: ['vendor', slug],
    queryFn: () => api<VendorProfile>(`/vendors/${slug}`, { anonymous: true }),
    enabled: Boolean(slug),
  });

const allMapLocationsQuery = {
  queryKey: ['map', 'locations', 'all'] as const,
  queryFn: () => api<MapMarker[]>('/map/locations', { anonymous: true }),
  staleTime: 5 * 60 * 1000,
};

export const useMapLocations = (params: { city?: string; category?: string; vendor?: string }) => {
  const filtered = Boolean(params.city || params.category || params.vendor);
  const options: UseQueryOptions<MapMarker[]> = filtered
    ? {
        queryKey: ['map', params],
        queryFn: () =>
          api<MapMarker[]>(`/map/locations?${toSearchParams(params)}`, { anonymous: true }),
        staleTime: 60_000,
        placeholderData: keepPreviousData,
      }
    : allMapLocationsQuery;
  return useQuery(options);
};

/** Shared unfiltered store list used by store-finder entry points and location choices. */
export const useAllMapLocations = <T = MapMarker[]>(select?: (rows: MapMarker[]) => T) =>
  useQuery({
    ...allMapLocationsQuery,
    select,
  });

export const formatPrice = (value: number, currency = 'TRY'): string =>
  new Intl.NumberFormat('tr-TR', { style: 'currency', currency, maximumFractionDigits: 0 }).format(
    value,
  );

/**
 * OC-43: one format for amounts that are read together (a set's price, its parts total and the saving): when any of them has kuruş,
 * all show two decimals, so they add up on the screen; whole lira stay without decimals.
 */
export function priceFormat(currency: string, ...amounts: number[]): (value: number) => string {
  const digits = amounts.some((amount) => Math.round(amount * 100) % 100 !== 0) ? 2 : 0;
  const format = new Intl.NumberFormat('tr-TR', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (value) => format.format(value);
}

/** The price of a product and, for a set with a saving, the two amounts beside it, in one format. */
export const offerPriceFormat = (p: { price: number; currency: string; setOffer?: SetOffer | null }): ((value: number) => string) =>
  p.setOffer ? priceFormat(p.currency, p.price, p.setOffer.partsTotal, p.setOffer.saving) : (value) => formatPrice(value, p.currency);

/** "/L" or "/m²" after a SURFACE price; empty for an object (priced per piece). */
export const priceUnitSuffix = (unit: SurfacePriceUnit | null | undefined): string =>
  unit === 'LITRE' ? '/L' : unit === 'M2' ? '/m²' : '';

export const formatDims = (p: { width: number; depth: number; height: number }): string =>
  `G ${Math.round(p.width * 100)} · D ${Math.round(p.depth * 100)} · Y ${Math.round(p.height * 100)} cm`;
