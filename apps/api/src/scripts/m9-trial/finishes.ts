import type { MaterialRef, OpeningFinish, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import {
  OPENING_PRODUCT_TOLERANCE,
  effectiveFit,
  productFitsOpening,
  roomOpenings,
} from '@keyif/scene-engine';
import type { ApiLike } from './kitchen';

/**
 * Trial finishes the editor sets by hand, wired into the copy (opt-in): door products on the room's doors (`--doors`) and a
 * catalogue surface product as the floor (`--floor`). Pure builders plus thin API loaders; nothing here writes anything.
 *
 * Ports kept in step with the editor by hand:
 *   - `withOpeningProduct`   apps/web/src/editor/editor.store.ts (the finish keeps its style/colour, a product replaces the old one)
 *   - the door picker        apps/web/src/editor/sheets/OpeningProductPicker.tsx (category `kapi`, 3D, available, same opening type;
 *                            "fits" = `productFitsOpening`, frame-inclusive product width/height within `OPENING_PRODUCT_TOLERANCE`)
 *   - `productSurfaceRef`    apps/web/src/editor/surfaceProducts.ts (floor = `{ key: <old key>, productId, variantId? }`)
 * The editor's picker also offers products that do NOT fit and then resizes the ROOM opening to the product (a room PATCH). The
 * room is shared with the owner's other designs, so the trial never does that: such a door is skipped, with the size it would need.
 */

// ---------------------------------------------------------------- doors

export const DEFAULT_DOOR_STYLE = 'amerikan-panel';
/** A door opening at least this wide is a double door: only a DOUBLE_LEAF product can take it. */
export const DOUBLE_DOOR_MIN_WIDTH = 1.2;

/** A catalogue door as `GET /products/batch` returns it (the fields the choice reads). */
export interface DoorProduct {
  id: string;
  slug: string;
  name: string;
  /** Frame-inclusive outer size, metres (what the editor's `productFitsOpening` compares). */
  width: number;
  height: number;
  price?: number;
  available?: boolean;
  asset?: { glbUrl?: string | null } | null;
  opening?: {
    openingType: 'DOOR' | 'WINDOW';
    operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
    clearWidth?: number | null;
    clearHeight?: number | null;
    sillHeight?: number | null;
    stackHint?: 'LEFT' | 'RIGHT' | null;
  } | null;
}

export interface DoorRow {
  openingId: string;
  wallIndex: number | null;
  offset: number;
  width: number;
  height: number;
  status: 'bound' | 'skipped';
  reason: string;
  productId: string | null;
  productName: string | null;
  slug: string | null;
}

const cm = (m: number) => `${Math.round(m * 100)}`;

/** The editor's `withOpeningProduct`: the finish of `openingId` gets the product, any style/colour already set stays. */
export function withOpeningProduct(
  scene: SceneDocument,
  openingId: string,
  product: { productId: string; variantId?: string },
): SceneDocument {
  const existing = scene.openings ?? [];
  const { productId: _p, variantId: _v, ...rest } =
    existing.find((o) => o.openingId === openingId) ?? { openingId };
  const next: OpeningFinish = {
    ...rest,
    openingId,
    productId: product.productId,
    ...(product.variantId ? { variantId: product.variantId } : {}),
  };
  return { ...scene, openings: [...existing.filter((o) => o.openingId !== openingId), next] };
}

/** Distance of a door product's clear width (else its outer width) from the opening's width: the "nearest size" rank. */
const sizeGap = (p: DoorProduct, width: number): number =>
  Math.abs((p.opening?.clearWidth ?? p.width) - width);

/**
 * One row per DOOR opening of the room (windows are left alone). The choice follows the editor's door picker: an available 3D door
 * product of the opening's type whose slug contains `style`, with the leaf count the opening needs, that FITS the opening within
 * `tolerance` (default: the editor's 5 cm); among those the nearest clear width. A door the editor could only fill by resizing the
 * opening, a double door without a double-leaf product, and a door that already has a product are skipped with the reason.
 */
export function bindDoors(
  room: RoomDocument,
  scene: SceneDocument,
  products: readonly DoorProduct[],
  options: { style?: string; tolerance?: number } = {},
): { scene: SceneDocument; rows: DoorRow[] } {
  const style = (options.style ?? DEFAULT_DOOR_STYLE).toLowerCase();
  const tolerance = options.tolerance ?? OPENING_PRODUCT_TOLERANCE;
  const wallOf = (id: string): number | null => room.openings.find((o) => o.id === id)?.wallIndex ?? null;
  const rows: DoorRow[] = [];
  let next = scene;
  for (const opening of roomOpenings(room)) {
    if (opening.type !== 'DOOR') continue;
    const row: DoorRow = {
      openingId: opening.id,
      wallIndex: wallOf(opening.id),
      offset: opening.offset,
      width: opening.width,
      height: opening.height,
      status: 'skipped',
      reason: '',
      productId: null,
      productName: null,
      slug: null,
    };
    rows.push(row);
    const label = `${cm(opening.width)}x${cm(opening.height)} cm`;
    if ((next.openings ?? []).some((f) => f.openingId === opening.id && f.productId)) {
      row.reason = 'the design already has a door product on it; kept';
      continue;
    }
    const operation = opening.width >= DOUBLE_DOOR_MIN_WIDTH ? 'DOUBLE_LEAF' : 'SINGLE_LEAF';
    const usable = products.filter(
      (p) =>
        p.available !== false &&
        p.opening?.openingType === 'DOOR' &&
        Boolean(p.asset?.glbUrl) &&
        p.slug.toLowerCase().includes(style),
    );
    const ofKind = usable.filter((p) => p.opening?.operation === operation);
    if (!ofKind.length) {
      row.reason =
        operation === 'DOUBLE_LEAF'
          ? `double door opening (${label}): no DOUBLE_LEAF "${style}" door product (single-leaf products do not fit it)`
          : `no available 3D SINGLE_LEAF door product with "${style}" in its slug (${usable.length} other "${style}" doors)`;
      continue;
    }
    const fits = ofKind
      .filter((p) => productFitsOpening(p, opening, tolerance))
      .sort(
        (a, b) =>
          sizeGap(a, opening.width) - sizeGap(b, opening.width) ||
          a.slug.localeCompare(b.slug),
      );
    const best = fits[0];
    if (!best) {
      const nearest = [...ofKind].sort(
        (a, b) => sizeGap(a, opening.width) - sizeGap(b, opening.width) || a.slug.localeCompare(b.slug),
      )[0]!;
      const fit = effectiveFit(
        { openingType: 'DOOR', operation: nearest.opening!.operation },
        nearest,
        opening,
      );
      row.reason =
        `no "${style}" door within ${cm(tolerance)} cm of the ${label} opening: the editor would resize the room opening ` +
        `to ${cm(nearest.width)}x${cm(nearest.height)} cm (${nearest.slug}, off by ${fit.dWidth >= 0 ? '+' : ''}${cm(fit.dWidth)}/${fit.dHeight >= 0 ? '+' : ''}${cm(fit.dHeight)} cm); ` +
        'the trial never edits the shared room';
      continue;
    }
    next = withOpeningProduct(next, opening.id, { productId: best.id });
    row.status = 'bound';
    row.productId = best.id;
    row.productName = best.name;
    row.slug = best.slug;
    row.reason = `fits ${label} (product ${cm(best.width)}x${cm(best.height)} cm, clear width ${best.opening?.clearWidth ? cm(best.opening.clearWidth) : '-'} cm)`;
  }
  return { scene: next, rows };
}

/** The category listing then the batch, the way the editor's picker loads doors (3D only; the batch carries `opening`). */
export async function loadDoorProducts(api: ApiLike): Promise<DoorProduct[]> {
  const ids = await listProductIds(api, 'kapi');
  return (await batchProducts<DoorProduct>(api, ids)).filter((p) => p.opening?.openingType === 'DOOR');
}

async function listProductIds(api: ApiLike, category: string, extra = ''): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await api.call<{ items: { id: string }[]; total: number }>(
      'GET',
      `/products?category=${encodeURIComponent(category)}&pageSize=60&page=${page}${extra}`,
      { anonymous: true },
    );
    out.push(...res.items.map((i) => i.id));
    if (!res.items.length || out.length >= res.total) break;
  }
  return out;
}

async function batchProducts<T>(api: ApiLike, ids: readonly string[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 50)
    out.push(
      ...(await api.call<T[]>(
        'GET',
        `/products/batch?ids=${encodeURIComponent(ids.slice(i, i + 50).join(','))}`,
        { anonymous: true },
      )),
    );
  return out;
}

// ---------------------------------------------------------------- floor

export interface SurfaceVariant {
  id: string;
  name: string;
  type?: string;
  /** For a MATERIAL variant: its colour-map URL (or a `#rrggbb`). */
  value?: string | null;
  available?: boolean;
}

/** A catalogue surface product as `GET /products/batch` returns it. */
export interface SurfaceProduct {
  id: string;
  slug: string;
  name: string;
  kind?: string;
  available?: boolean;
  categorySlug?: string;
  surface?: { targets: string[]; colorMapUrl?: string | null; paintHex?: string | null } | null;
  variants?: SurfaceVariant[];
}

export interface FloorChoice {
  ref: MaterialRef;
  product: SurfaceProduct;
  variant: SurfaceVariant | null;
}

/**
 * The editor's floor pick (`SurfaceCatalog.pick` -> `productSurfaceRef`): only an available SURFACE product whose targets include
 * FLOOR is offered, and the new ref keeps the old library key as its fallback. `variant` is a name substring (an available variant).
 */
export function floorChoice(
  current: MaterialRef,
  product: SurfaceProduct,
  variant?: string,
): FloorChoice {
  if (product.kind !== 'SURFACE' || product.available === false || !product.surface?.targets.includes('FLOOR'))
    throw new Error(
      `${product.slug} is not an available floor surface product (kind ${product.kind ?? '?'}, targets ${product.surface?.targets.join(',') ?? 'none'})`,
    );
  let chosen: SurfaceVariant | null = null;
  if (variant) {
    const needle = variant.toLowerCase();
    const matches = (product.variants ?? []).filter(
      (v) => v.available !== false && v.name.toLowerCase().includes(needle),
    );
    if (matches.length !== 1)
      throw new Error(
        `--floor-variant "${variant}" matches ${matches.length} of ${product.slug}'s variants (${(product.variants ?? []).map((v) => v.name).join(', ') || 'none'})`,
      );
    chosen = matches[0]!;
  }
  return {
    ref: { key: current.key, productId: product.id, ...(chosen ? { variantId: chosen.id } : {}) },
    product,
    variant: chosen,
  };
}

export const withFloor = (scene: SceneDocument, ref: MaterialRef): SceneDocument => ({
  ...scene,
  floor: { ...ref },
});

/** `GET /products/:slug` for the id, then the batch for what the editor shows (available, surface, variants). */
export async function loadSurfaceBySlug(api: ApiLike, slug: string): Promise<SurfaceProduct> {
  const detail = await api.call<{ id: string }>('GET', `/products/${encodeURIComponent(slug)}`, {
    anonymous: true,
  });
  const [product] = await batchProducts<SurfaceProduct>(api, [detail.id]);
  if (!product) throw new Error(`product ${slug} is not in the catalogue batch (unavailable or hidden)`);
  return product;
}

export interface Lightness {
  /** 0 (black) .. 100 (white), Rec. 709 weights on the sRGB mean. */
  l: number;
  hex: string;
}

export interface FloorSuggestion {
  slug: string;
  name: string;
  variant: string | null;
  lightness: Lightness | null;
}

export type MeasureColour = (url: string) => Promise<Lightness | null>;

export function lightnessOfRgb(r: number, g: number, b: number): Lightness {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const [R, G, B] = [c(r), c(g), c(b)];
  return {
    l: Math.round(((0.2126 * R + 0.7152 * G + 0.0722 * B) / 255) * 1000) / 10,
    hex: `#${[R, G, B].map((v) => v.toString(16).padStart(2, '0')).join('')}`,
  };
}

/** Mean colour of an image (`sharp`, loaded on use); an unreachable or undecodable map is null (sorted last). */
export const measureImageColour: MeasureColour = async (url) => {
  try {
    if (/^#[0-9a-f]{6}$/i.test(url))
      return lightnessOfRgb(
        parseInt(url.slice(1, 3), 16),
        parseInt(url.slice(3, 5), 16),
        parseInt(url.slice(5, 7), 16),
      );
    if (!/^https?:\/\//.test(url)) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const { default: sharp } = await import('sharp');
    const stats = await sharp(Buffer.from(await res.arrayBuffer())).removeAlpha().toColourspace('srgb').stats();
    const [r, g, b] = stats.channels.map((ch) => ch.mean);
    return r === undefined || g === undefined || b === undefined ? null : lightnessOfRgb(r, g, b);
  } catch {
    return null;
  }
};

/**
 * The local `parke` products (and their available colour variants) by lightness of the mean colour of their colour map, lightest
 * first. A hint for choosing `--floor` (the owner's salon has a light grey laminate); the editor shows no such list.
 */
export async function suggestFloors(
  api: ApiLike,
  measure: MeasureColour = measureImageColour,
  category = 'parke',
): Promise<FloorSuggestion[]> {
  const products = (await batchProducts<SurfaceProduct>(api, await listProductIds(api, category))).filter(
    (p) => p.kind === 'SURFACE' && p.available !== false && p.surface?.targets.includes('FLOOR'),
  );
  const jobs: { slug: string; name: string; variant: string | null; url: string | null }[] = [];
  for (const p of products) {
    jobs.push({ slug: p.slug, name: p.name, variant: null, url: p.surface?.colorMapUrl ?? null });
    for (const v of p.variants ?? [])
      if (v.available !== false && v.value)
        jobs.push({ slug: p.slug, name: p.name, variant: v.name, url: v.value });
  }
  const out: FloorSuggestion[] = [];
  for (let i = 0; i < jobs.length; i += 6)
    out.push(
      ...(await Promise.all(
        jobs.slice(i, i + 6).map(async (j) => ({
          slug: j.slug,
          name: j.name,
          variant: j.variant,
          lightness: j.url ? await measure(j.url) : null,
        })),
      )),
    );
  return out.sort(
    (a, b) =>
      (b.lightness?.l ?? -1) - (a.lightness?.l ?? -1) ||
      a.slug.localeCompare(b.slug) ||
      (a.variant ?? '').localeCompare(b.variant ?? ''),
  );
}
