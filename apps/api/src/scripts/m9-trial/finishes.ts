import type {
  MaterialRef,
  OpeningFinish,
  RoomDocument,
  RoomOpening,
  SceneDocument,
  StructureOpening,
} from '@keyif/scene-schema';
import {
  OPENING_PRODUCT_TOLERANCE,
  effectiveFit,
  productFitsOpening,
  roomOpenings,
} from '@keyif/scene-engine';
import type { ApiLike } from './kitchen';

/**
 * Trial finishes the editor sets by hand, wired into the copy (opt-in): door products on the room's doors (`--doors`), window
 * products on its windows (`--windows`) and a
 * catalogue surface product as the floor (`--floor`). Pure builders plus thin API loaders; nothing here writes anything.
 *
 * Ports kept in step with the editor by hand:
 *   - `withOpeningProduct`   apps/web/src/editor/editor.store.ts (the finish keeps its style/colour, a product replaces the old one)
 *   - the door picker        apps/web/src/editor/sheets/OpeningProductPicker.tsx (category `kapi`, 3D, available, same opening type;
 *                            "fits" = `productFitsOpening`, frame-inclusive product width/height within `OPENING_PRODUCT_TOLERANCE`)
 *   - `productSurfaceRef`    apps/web/src/editor/surfaceProducts.ts (floor = `{ key: <old key>, productId, variantId? }`)
 * The editor's picker offers products that do NOT fit too, and `pick` resizes the ROOM opening to the product whenever the size
 * differs by more than 1 mm (a room PATCH), so even a door inside the tolerance changes the opening there. The room is shared with
 * the owner's other designs, so the trial never does that: a door within the tolerance is bound with its size delta reported (the
 * opening keeps its own size), anything farther off is skipped with the size it would need.
 */

// ---------------------------------------------------------------- doors

export const DEFAULT_DOOR_STYLE = 'amerikan-panel';
/** A balcony door product is recognised by this slug fragment (`pvc-balkon-kapisi-beyaz-80-220-cm-..`, category `kapi`). */
export const BALCONY_DOOR_SLUG = 'balkon';
export const isBalconyDoor = (p: { slug: string }): boolean => p.slug.toLowerCase().includes(BALCONY_DOOR_SLUG);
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
  /** `effectiveFit` state of the bound product (EXACT within 1 mm per axis, else FIT within the tolerance); null when skipped. */
  fit: 'EXACT' | 'FIT' | null;
  /** Product minus opening, metres (outer sizes), for the bound product, else for the nearest candidate; null when none. */
  dWidth: number | null;
  dHeight: number | null;
  /** The bound product needs a swing / stack side the opening does not have (the editor sets a default on pick). */
  needsSwing: boolean | null;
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

const signed = (m: number) => `${m >= 0 ? '+' : ''}${cm(m)}`;

interface Ranked {
  product: DoorProduct;
  fit: ReturnType<typeof effectiveFit>;
  /** |dW| + |dH|, the outer-size distance the editor's fit works on. */
  gap: number;
  exact: boolean;
}

/** `effectiveFit` of a candidate against the opening, ranked EXACT first, then by the smallest |dW|+|dH|, then slug. */
const rankFits = (
  products: readonly DoorProduct[],
  opening: RoomOpening | StructureOpening,
  openingType: 'DOOR' | 'WINDOW' = 'DOOR',
): Ranked[] =>
  products
    .map((product) => {
      const fit = effectiveFit(
        { ...product.opening!, openingType },
        product,
        opening,
      );
      return { product, fit, gap: Math.abs(fit.dWidth) + Math.abs(fit.dHeight), exact: fit.state === 'EXACT' };
    })
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) || a.gap - b.gap || a.product.slug.localeCompare(b.product.slug),
    );

/**
 * One row per DOOR opening of the room (windows are left alone). The choice follows the editor's door picker: an available 3D door
 * product of the opening's type whose slug contains `style`, with the leaf count the opening needs, that FITS the opening
 * (`productFitsOpening`: outer width AND height within `tolerance`, default the editor's 5 cm). Candidates are ranked the way the
 * editor fits them: EXACT first, then the smallest |dWidth|+|dHeight| of the outer sizes. A door the editor could only fill by
 * resizing the opening far off, a double door without a double-leaf product, and a door that already has a product are skipped
 * with the reason. The editor resizes the opening on any size difference over 1 mm; the trial leaves the opening alone and reports
 * the deltas (and `needsSwing`) instead. `balconyStyle` (`--balcony-door-style`) also offers the balcony door products (slug contains
 * `balkon`) whose slug contains it, for any DOOR opening and whatever the leaf count; a balcony product that matches `style`
 * itself is exempt from the leaf rule too; regular doors win over a balcony door that fits. Off by default.
 */
export function bindDoors(
  room: RoomDocument,
  scene: SceneDocument,
  products: readonly DoorProduct[],
  options: { style?: string; tolerance?: number; balconyStyle?: string } = {},
): { scene: SceneDocument; rows: DoorRow[] } {
  const style = (options.style ?? DEFAULT_DOOR_STYLE).toLowerCase();
  const balconyStyle = options.balconyStyle?.toLowerCase();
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
      fit: null,
      dWidth: null,
      dHeight: null,
      needsSwing: null,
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
        p.available === true &&
        p.opening?.openingType === 'DOOR' &&
        Boolean(p.asset?.glbUrl) &&
        (p.slug.toLowerCase().includes(style) ||
          (balconyStyle !== undefined && isBalconyDoor(p) && p.slug.toLowerCase().includes(balconyStyle))),
    );
    // A balcony door product takes the opening by size alone (the single-leaf balcony doors are offered for a wide balcony opening too).
    const ofKind = usable.filter((p) => isBalconyDoor(p) || p.opening?.operation === operation);
    if (!ofKind.length) {
      row.reason =
        operation === 'DOUBLE_LEAF'
          ? `double door opening (${label}): no DOUBLE_LEAF "${style}" door product (single-leaf products do not fit it)`
          : `no available 3D SINGLE_LEAF door product with "${style}" in its slug (${usable.length} other "${style}" doors)`;
      continue;
    }
    const ranked = rankFits(ofKind, opening);
    // The regular doors first; a balcony door is only the fallback when none of them fits.
    const best =
      ranked.find((r) => !isBalconyDoor(r.product) && productFitsOpening(r.product, opening, tolerance)) ??
      ranked.find((r) => productFitsOpening(r.product, opening, tolerance));
    if (!best) {
      const nearest = ranked[0]!;
      row.dWidth = nearest.fit.dWidth;
      row.dHeight = nearest.fit.dHeight;
      row.reason =
        `no "${style}" door within ${cm(tolerance)} cm (outer width and height) of the ${label} opening: nearest is ` +
        `${nearest.product.slug} ${cm(nearest.product.width)}x${cm(nearest.product.height)} cm (off by ${signed(nearest.fit.dWidth)}/${signed(nearest.fit.dHeight)} cm); ` +
        'the editor would resize the room opening to the product, the trial never edits the shared room';
      continue;
    }
    const { product, fit } = best;
    next = withOpeningProduct(next, opening.id, { productId: product.id });
    row.status = 'bound';
    row.fit = best.exact ? 'EXACT' : 'FIT';
    row.dWidth = fit.dWidth;
    row.dHeight = fit.dHeight;
    row.needsSwing = fit.needsSwing;
    row.productId = product.id;
    row.productName = product.name;
    row.slug = product.slug;
    row.reason =
      `${row.fit} ${label}: ${isBalconyDoor(product) ? 'BALCONY door ' : ''}product ${cm(product.width)}x${cm(product.height)} cm (dW ${signed(fit.dWidth)} / dH ${signed(fit.dHeight)} cm)` +
      `${fit.needsSwing ? ', needs a swing side (editor sets one on pick)' : ''}` +
      `${best.exact ? '' : '; the editor would resize the opening to the product, the trial keeps its size'}`;
  }
  return { scene: next, rows };
}

/**
 * The door list the editor's picker builds (`OpeningProductPicker`: category `kapi`, `kind=OBJECT`, `has3d=true`), then the batch.
 * The listing collapses each product family (door size/colour siblings) to ONE representative, so every family card is expanded
 * with `GET /products/:id/family` and all its members go into the batch. A fitting size sibling is therefore never missed.
 * The batch is filtered like the picker does: `available` and an opening spec of type DOOR.
 */
export const loadDoorProducts = (api: ApiLike): Promise<DoorProduct[]> => loadOpeningProducts(api, 'kapi', 'DOOR');

/** The same for the window picker (category `pencere`, opening type WINDOW). */
export const loadWindowProducts = (api: ApiLike): Promise<DoorProduct[]> => loadOpeningProducts(api, 'pencere', 'WINDOW');

async function loadOpeningProducts(
  api: ApiLike,
  category: 'kapi' | 'pencere',
  openingType: 'DOOR' | 'WINDOW',
): Promise<DoorProduct[]> {
  const cards = await listCards(api, category, '&kind=OBJECT&has3d=true');
  const ids = new Set<string>();
  for (const card of cards) {
    ids.add(card.id);
    // `family: null` is a standalone product; an absent field (older payload) is looked up to be safe.
    if (card.family === null) continue;
    const family = await api.call<{ members?: { productId: string }[] } | null>(
      'GET',
      `/products/${encodeURIComponent(card.id)}/family`,
      { anonymous: true },
    );
    for (const m of family?.members ?? []) ids.add(m.productId);
  }
  return (await batchProducts<DoorProduct>(api, [...ids])).filter(
    (p) => p.available === true && p.opening?.openingType === openingType,
  );
}

// ---------------------------------------------------------------- windows

export const DEFAULT_WINDOW_STYLE = 'beyaz';
/** A window opening wider than this prefers a DOUBLE_LEAF product, then FIXED; a narrower one TILT_TURN, then FIXED. */
export const DOUBLE_WINDOW_MIN_WIDTH = 1.2;

export interface WindowRow extends DoorRow {
  /** The opening's sill as scanned, metres (kept: the trial never edits the room). */
  sillHeight: number;
  /** The product spec's sill, metres; null when the spec has none or no candidate was found. */
  specSillHeight: number | null;
  sillNote: string;
}

type Operation = NonNullable<DoorProduct['opening']>['operation'];

const windowOperations = (width: number): readonly Operation[] =>
  width > DOUBLE_WINDOW_MIN_WIDTH ? ['DOUBLE_LEAF', 'FIXED'] : ['TILT_TURN', 'FIXED'];

/**
 * One row per WINDOW opening, the same pattern as `bindDoors`: an available 3D window product (category `pencere`, spec type
 * WINDOW) whose slug contains `style` (default `beyaz`), in the operation tiers of `windowOperations` (wider than 1.2 m:
 * DOUBLE_LEAF, then FIXED; otherwise TILT_TURN, then FIXED). Within the first tier that has a product within `tolerance` (outer width
 * AND height, `productFitsOpening`) the best `effectiveFit` wins: EXACT first, then the smallest |dW|+|dH|. A misfit is skipped with the
 * size the editor would resize the opening to; the trial never edits the shared room. The sill: this branch's editor takes the spec
 * sill on pick, main keeps a window's current one; the trial keeps the scanned sill either way and reports both.
 */
export function bindWindows(
  room: RoomDocument,
  scene: SceneDocument,
  products: readonly DoorProduct[],
  options: { style?: string; tolerance?: number } = {},
): { scene: SceneDocument; rows: WindowRow[] } {
  const style = (options.style ?? DEFAULT_WINDOW_STYLE).toLowerCase();
  const tolerance = options.tolerance ?? OPENING_PRODUCT_TOLERANCE;
  const wallOf = (id: string): number | null => room.openings.find((o) => o.id === id)?.wallIndex ?? null;
  const rows: WindowRow[] = [];
  let next = scene;
  for (const opening of roomOpenings(room)) {
    if (opening.type !== 'WINDOW') continue;
    const row: WindowRow = {
      openingId: opening.id,
      wallIndex: wallOf(opening.id),
      offset: opening.offset,
      width: opening.width,
      height: opening.height,
      status: 'skipped',
      reason: '',
      fit: null,
      dWidth: null,
      dHeight: null,
      needsSwing: null,
      productId: null,
      productName: null,
      slug: null,
      sillHeight: opening.sillHeight,
      specSillHeight: null,
      sillNote: '',
    };
    rows.push(row);
    const label = `${cm(opening.width)}x${cm(opening.height)} cm`;
    const sillNote = (spec: number | null | undefined): string => {
      row.specSillHeight = spec ?? null;
      return (
        `sill ${cm(opening.sillHeight)} cm as scanned (kept)` +
        (spec == null
          ? ''
          : Math.abs(spec - opening.sillHeight) <= 1e-3
            ? ', same as the product spec'
            : `, product spec ${cm(spec)} cm (the editor on this branch takes the spec sill, main keeps the opening's current one)`)
      );
    };
    if ((next.openings ?? []).some((f) => f.openingId === opening.id && f.productId)) {
      row.reason = 'the design already has a window product on it; kept';
      row.sillNote = sillNote(null);
      continue;
    }
    const tiers = windowOperations(opening.width);
    const usable = products.filter(
      (p) =>
        p.available === true &&
        p.opening?.openingType === 'WINDOW' &&
        Boolean(p.asset?.glbUrl) &&
        p.slug.toLowerCase().includes(style) &&
        tiers.includes(p.opening.operation),
    );
    if (!usable.length) {
      row.reason = `no available 3D ${tiers.join('/')} window product with "${style}" in its slug (${label} opening)`;
      row.sillNote = sillNote(null);
      continue;
    }
    let best: Ranked | undefined;
    for (const operation of tiers) {
      best = rankFits(
        usable.filter((p) => p.opening?.operation === operation),
        opening,
        'WINDOW',
      ).find((r) => productFitsOpening(r.product, opening, tolerance));
      if (best) break;
    }
    if (!best) {
      const nearest = rankFits(usable, opening, 'WINDOW')[0]!;
      row.dWidth = nearest.fit.dWidth;
      row.dHeight = nearest.fit.dHeight;
      row.reason =
        `no "${style}" ${tiers.join('/')} window within ${cm(tolerance)} cm (outer width and height) of the ${label} opening: nearest is ` +
        `${nearest.product.slug} ${cm(nearest.product.width)}x${cm(nearest.product.height)} cm (off by ${signed(nearest.fit.dWidth)}/${signed(nearest.fit.dHeight)} cm); ` +
        `the editor would resize the opening to ${cm(nearest.product.width)}x${cm(nearest.product.height)} cm, the trial never edits the shared room`;
      row.sillNote = sillNote(nearest.product.opening?.sillHeight);
      continue;
    }
    const { product, fit } = best;
    next = withOpeningProduct(next, opening.id, { productId: product.id });
    row.status = 'bound';
    row.fit = best.exact ? 'EXACT' : 'FIT';
    row.dWidth = fit.dWidth;
    row.dHeight = fit.dHeight;
    row.needsSwing = fit.needsSwing;
    row.productId = product.id;
    row.productName = product.name;
    row.slug = product.slug;
    row.sillNote = sillNote(product.opening?.sillHeight);
    row.reason =
      `${row.fit} ${label}: ${product.opening?.operation} product ${cm(product.width)}x${cm(product.height)} cm (dW ${signed(fit.dWidth)} / dH ${signed(fit.dHeight)} cm)` +
      `${best.exact ? '' : `; the editor would resize the opening to ${cm(product.width)}x${cm(product.height)} cm, the trial keeps its size`}; ${row.sillNote}`;
  }
  return { scene: next, rows };
}

interface ListCard {
  id: string;
  family?: unknown;
}

async function listCards(api: ApiLike, category: string, extra = ''): Promise<ListCard[]> {
  const out: ListCard[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await api.call<{ items: ListCard[]; total: number }>(
      'GET',
      `/products?category=${encodeURIComponent(category)}&pageSize=60&page=${page}${extra}`,
      { anonymous: true },
    );
    out.push(...res.items);
    if (!res.items.length || out.length >= res.total) break;
  }
  return out;
}

const listProductIds = async (api: ApiLike, category: string, extra = ''): Promise<string[]> =>
  (await listCards(api, category, extra)).map((c) => c.id);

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
  if (product.kind !== 'SURFACE' || product.available !== true || !product.surface?.targets.includes('FLOOR'))
    throw new Error(
      `${product.slug} is not an available floor surface product (kind ${product.kind ?? '?'}, targets ${product.surface?.targets.join(',') ?? 'none'})`,
    );
  let chosen: SurfaceVariant | null = null;
  if (variant) {
    const needle = variant.toLowerCase();
    const matches = (product.variants ?? []).filter(
      (v) => v.available === true && v.name.toLowerCase().includes(needle),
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
    (p) => p.kind === 'SURFACE' && p.available === true && p.surface?.targets.includes('FLOOR'),
  );
  const jobs: { slug: string; name: string; variant: string | null; url: string | null }[] = [];
  for (const p of products) {
    jobs.push({ slug: p.slug, name: p.name, variant: null, url: p.surface?.colorMapUrl ?? null });
    for (const v of p.variants ?? [])
      if (v.available === true && v.value)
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
