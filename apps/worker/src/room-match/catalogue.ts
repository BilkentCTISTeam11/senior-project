import type { ProxyTemplate } from '@keyif/scene-engine';
import type { AnchorType } from '@keyif/scene-schema';
import type { MatchDb } from './db.js';
import type { Lab } from './core/colour.js';
import type { OpeningProduct } from './core/openings.js';
import { Gallery, type Product } from './core/score.js';
import { EMBEDDING_SOURCES } from './licence.js';

/**
 * The matcher's read-only view of the catalogue (M9-4 §3.4). Every column read here is granted by name in infra/matcher-db-role.sql; a new column
 * needs a new grant. Plain parameterised SQL on the matcher's own pool; nothing is written, and no product name, description, price or URL is read
 * (the proposal carries ids and numbers only).
 */
export interface CatalogueData {
  /** ACTIVE, not taken down, vendor APPROVED, OBJECT (not a bundle) with a current VALIDATED GLB, in the categories asked for. */
  products: Product[];
  /** The slug tree: parent slug -> child slugs (a root group also matches its children at 0.6). */
  childrenOf: Map<string, string[]>;
  /** Dominant colour of the product's first image that has one (Lab). */
  colours: Map<string, Lab>;
  proxyTemplates: ProxyTemplate[];
  /** S6: how many of `products` disagree with their validated GLB's bounds by more than 5 % and are therefore scored with the GLB bounds (counted on the run, never dropped silently). */
  boundsMismatch: number;
  /** Changes when a product or the vector table changes: stored on the run (`catalogue_version`). */
  version: string;
}

export interface CatalogueReader {
  load(slugsOf: (childrenOf: ReadonlyMap<string, readonly string[]>) => ReadonlySet<string>): Promise<CatalogueData>;
  /**
   * M9-4 P2: the live door and window products with their opening spec (`kapi`, `pencere` and children). Optional so a reader without it (a test
   * fake) simply has none; the engine calls it only for a room that has a door or window.
   */
  openingProducts?(): Promise<OpeningProduct[]>;
  /** Photo vectors of the given products for one (model, revision): the gallery of a group. */
  gallery(productIds: readonly string[], model: string, revision: string): Promise<Gallery>;
}

/**
 * products.width/height/depth should agree with the validated asset's mesh bounds within 5 % (the reference's gate, `gates.bounds_agree`, which EXCLUDES a product
 * that does not). This production reader does not drop it (audit 2026-11-15 S6): one of the two numbers is wrong and the measured bounds of the validated file are the
 * ones the user sees in the editor, so such a product is scored with the GLB bounds (`dimsFromGlb`) instead of vanishing (a 1.9 m GLB sofa that fits a 2.1 m scan
 * was a grey box because its declared size said 2.28 m). The reference gate itself (`rankGroup` on `boundsOk: false`, the golden test) is unchanged, and such a
 * product is never AUTO (core/size-auto.ts).
 */
export const BOUNDS_AGREEMENT = 0.05;
export function boundsAgree(dims: readonly number[], bounds: ReadonlyArray<number | null>): boolean {
  if (bounds.some((b) => b === null || !(b > 0))) return true; // the reference keeps a product whose asset has no measured bounds
  return dims.every((d, i) => Number.isFinite(d) && Math.abs(d - bounds[i]!) <= BOUNDS_AGREEMENT * bounds[i]! + 1e-12);
}

const CATEGORY_SQL = 'SELECT parent.slug AS parent, child.slug AS child FROM categories child JOIN categories parent ON parent.id = child.parent_id';

const PRODUCT_SQL = `
  SELECT DISTINCT ON (p.id) p.id, p.width, p.height, p.depth, p.anchor_type::text AS anchor, c.slug, p.updated_at,
         a.bounds_width, a.bounds_height, a.bounds_depth, fm.family_id
  FROM products p
  JOIN categories c ON c.id = p.category_id
  JOIN vendor_profiles vp ON vp.id = p.vendor_id AND vp.status = 'APPROVED'
  JOIN assets_3d a ON a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED'
  LEFT JOIN product_family_members fm ON fm.product_id = p.id
  WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND p.kind = 'OBJECT' AND p.is_bundle = false
    AND c.slug = ANY($1::text[])
  ORDER BY p.id, a.version DESC, fm.family_id`; // a product in several families: the first by id, like the reference

/** Door and window products: as PRODUCT_SQL plus the 1:1 opening spec (`product_opening_specs`, columns granted by name). */
const OPENING_PRODUCT_SQL = `
  SELECT DISTINCT ON (p.id) p.id, p.width, p.height, s.opening_type::text AS opening_type, s.operation::text AS operation,
         s.clear_width, s.clear_height, s.sill_height, s.stack_hint, s.slide_mode::text AS slide_mode
  FROM products p
  JOIN categories c ON c.id = p.category_id
  JOIN vendor_profiles vp ON vp.id = p.vendor_id AND vp.status = 'APPROVED'
  JOIN assets_3d a ON a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED'
  JOIN product_opening_specs s ON s.product_id = p.id
  WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND p.kind = 'OBJECT' AND p.is_bundle = false
    AND c.slug = ANY($1::text[])
  ORDER BY p.id, a.version DESC`;

/** The catalogue roots of door and window products; their child categories are included. */
export const OPENING_ROOT_SLUGS = ['kapi', 'pencere'] as const;

interface OpeningProductRow {
  id: string; width: number; height: number; opening_type: string; operation: string;
  clear_width: number | null; clear_height: number | null; sill_height: number | null; stack_hint: string | null; slide_mode: string | null;
}

const COLOUR_SQL = `
  SELECT DISTINCT ON (pi.product_id) pi.product_id, v.lab
  FROM product_images pi
  JOIN product_image_vectors v ON v.image_id = pi.id AND v.model = $1 AND v.revision = $2 AND v.source = ANY($4::text[])
  WHERE pi.product_id = ANY($3::text[]) AND v.lab IS NOT NULL
  ORDER BY pi.product_id, pi.sort_order, pi.id`;

const VECTOR_COUNT_SQL = 'SELECT count(*)::text AS n FROM product_image_vectors WHERE model = $1 AND revision = $2 AND source = ANY($3::text[])';

const PROXY_SQL = `
  SELECT t.id, t.code, c.slug AS category_slug, t.capture_keys, t.anchor_type::text AS anchor, t.fixture_type::text AS fixture,
         t.bounds_width, t.bounds_depth, t.bounds_height, t.width_min_cm, t.width_max_cm, t.depth_min_cm, t.depth_max_cm, t.height_min_cm, t.height_max_cm
  FROM proxy_mesh_templates t LEFT JOIN categories c ON c.id = t.category_id
  WHERE t.status = 'ACTIVE'`;

const GALLERY_SQL = `
  SELECT pi.product_id, pi.id AS image_id, pi.sort_order, v.vec::real[] AS vec
  FROM product_images pi
  JOIN product_image_vectors v ON v.image_id = pi.id AND v.model = $1 AND v.revision = $2 AND v.source = ANY($4::text[])
  WHERE pi.product_id = ANY($3::text[])
  ORDER BY pi.product_id, pi.sort_order, pi.id`;

interface ProductRow {
  id: string; width: number; height: number; depth: number; anchor: string; slug: string; updated_at: Date;
  bounds_width: number | null; bounds_height: number | null; bounds_depth: number | null; family_id: string | null;
}

export function makeCatalogueReader(db: MatchDb, embedding: { model: string; revision: string }): CatalogueReader {
  return {
    async load(slugsOf) {
      const tree = await db.query<{ parent: string; child: string }>(CATEGORY_SQL);
      const childrenOf = new Map<string, string[]>();
      for (const r of tree.rows) (childrenOf.get(r.parent) ?? childrenOf.set(r.parent, []).get(r.parent)!).push(r.child);
      const slugs = [...slugsOf(childrenOf)];
      const rows = slugs.length ? (await db.query<ProductRow>(PRODUCT_SQL, [slugs])).rows : [];
      const products: Product[] = rows.map((r) => {
        const declared = [Number(r.width), Number(r.height), Number(r.depth)] as const;
        const bounds = [r.bounds_width, r.bounds_height, r.bounds_depth];
        const measured = bounds.every((b) => b !== null && Number.isFinite(Number(b)) && Number(b) > 0);
        if (!boundsAgree(declared, bounds) && measured) {
          return {
            productId: r.id, slug: r.slug, familyId: r.family_id, dims: [Number(bounds[0]), Number(bounds[1]), Number(bounds[2])] as const, anchor: r.anchor,
            boundsOk: true, dimsFromGlb: true,
          };
        }
        return { productId: r.id, slug: r.slug, familyId: r.family_id, dims: declared, anchor: r.anchor, boundsOk: boundsAgree(declared, bounds) };
      });
      const colours = new Map<string, Lab>();
      if (products.length) {
        const lab = await db.query<{ product_id: string; lab: number[] | null }>(COLOUR_SQL, [embedding.model, embedding.revision, products.map((p) => p.productId), EMBEDDING_SOURCES]);
        for (const r of lab.rows) if (r.lab?.length === 3) colours.set(r.product_id, [r.lab[0]!, r.lab[1]!, r.lab[2]!]);
      }
      const proxy = await db.query<ProxyRow>(PROXY_SQL);
      const vectors = await db.query<{ n: string }>(VECTOR_COUNT_SQL, [embedding.model, embedding.revision, EMBEDDING_SOURCES]);
      const newest = rows.reduce((m, r) => Math.max(m, new Date(r.updated_at).getTime()), 0);
      return {
        products, childrenOf, colours, boundsMismatch: products.filter((p) => p.dimsFromGlb).length,
        proxyTemplates: proxy.rows.map((t) => ({
          id: t.id, code: t.code, categorySlug: t.category_slug, captureKeys: t.capture_keys ?? [], anchorType: t.anchor as AnchorType, fixtureType: t.fixture,
          bounds: { w: t.bounds_width, d: t.bounds_depth, h: t.bounds_height },
          ranges: { widthMinCm: t.width_min_cm, widthMaxCm: t.width_max_cm, depthMinCm: t.depth_min_cm, depthMaxCm: t.depth_max_cm, heightMinCm: t.height_min_cm, heightMaxCm: t.height_max_cm },
          glbUrl: '',
        })),
        version: `${newest}.${products.length}.${vectors.rows[0]?.n ?? '0'}`,
      };
    },

    async openingProducts() {
      const tree = await db.query<{ parent: string; child: string }>(CATEGORY_SQL);
      // The roots and every descendant (the editor's picker lists a root with all its leaves).
      const slugs = new Set<string>(OPENING_ROOT_SLUGS);
      for (let grew = true; grew;) {
        grew = false;
        for (const r of tree.rows) if (slugs.has(r.parent) && !slugs.has(r.child)) { slugs.add(r.child); grew = true; }
      }
      const rows = (await db.query<OpeningProductRow>(OPENING_PRODUCT_SQL, [[...slugs]])).rows;
      return rows
        .filter((r) => (r.opening_type === 'DOOR' || r.opening_type === 'WINDOW') && Number(r.width) > 0 && Number(r.height) > 0)
        .map((r): OpeningProduct => ({
          productId: r.id, width: Number(r.width), height: Number(r.height),
          spec: {
            openingType: r.opening_type as 'DOOR' | 'WINDOW', operation: r.operation as OpeningProduct['spec']['operation'],
            clearWidth: r.clear_width, clearHeight: r.clear_height, sillHeight: r.sill_height,
            stackHint: r.stack_hint === 'LEFT' || r.stack_hint === 'RIGHT' ? r.stack_hint : null,
            slideMode: r.slide_mode === 'SURFACE' || r.slide_mode === 'POCKET' || r.slide_mode === 'IN_FRAME' ? r.slide_mode : null,
          },
        }));
    },

    async gallery(productIds, model, revision) {
      if (!productIds.length) return Gallery.fromRows([]);
      const res = await db.query<{ product_id: string; image_id: string; sort_order: number; vec: number[] }>(GALLERY_SQL, [model, revision, [...productIds], EMBEDDING_SOURCES]);
      return Gallery.fromRows(res.rows.map((r) => ({ productId: r.product_id, imageId: r.image_id, sortOrder: r.sort_order, vec: Float32Array.from(r.vec) })));
    },
  };
}

interface ProxyRow {
  id: string; code: string; category_slug: string | null; capture_keys: string[] | null; anchor: string; fixture: string;
  bounds_width: number; bounds_depth: number; bounds_height: number;
  width_min_cm: number; width_max_cm: number; depth_min_cm: number; depth_max_cm: number; height_min_cm: number; height_max_cm: number;
}
