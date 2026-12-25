import { pickCurrentValidated, productPlacement } from '@keyif/scene-engine';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InteractionType, Prisma, type AnchorType, type FamilyAxis, type CurtainType, type ProductKind, type ProductOpeningSpec, type ProductParamSpec, type ProductSurfaceSpec, type SurfacePriceUnit } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { paramSpecOf } from './param-spec';
import { curtainSpecOf } from './curtain-spec';
import { lightSpecOfProduct } from './light-spec';
import { PrismaService } from '../prisma/prisma.service';
import { type ProductQueryDto, ProductSort } from './dto/product-query.dto';
import { publicContactPrefs } from './contact-prefs';
import { allowsAnchorSql, mountableSql, PLACEMENT_CATEGORY_SELECT, publicPlacement } from './placement';
import { cardPriceUnit, IMPORT_VENDOR_SELECT, isPriceIndicative } from './price-indicative';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly, type DisplayOnlyInput } from './display-only';
import {
  type ProductCardFamily,
  collapsedCountSql,
  collapsedIdsSql,
  editorFamilyInfo,
  familiesForCards,
  familyForDetail,
  familyForProductId,
  otherFromVendorIds,
} from './product-families.query';
import { type ProductModularSeries, seriesForSystems } from './modular-series';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_WHERE } from './public-where';
import { canOfferSamples } from './sample-offer';
import { sceneProductIds } from './scene-product-ids';
import { setOffers, type SetOffer } from './set-offer';
import { demoVendorsBlocked, isHiddenDemoVendorSlug } from '../common/demo-vendors';
import { PLATFORM_BINDING_SELECT, placeable, TEMPLATE_REF_SELECT, toTemplateRef } from '../config-lines/template-visibility';
import { drapeFieldsOf, type AssetDrapeColumns } from './drape';
import { assembleRecess, currentValidatedAssetOf, CEILING_RECESS_INPUT, CEILING_RECESS_SQL, hasCeilingRecess, NOT_CEILING_RECESS_INPUT } from './recess';
import { catalogRoomType } from './catalog-room-type';
import { resolveVisibleProduct } from './slug-redirect';
import { commerceAvailability } from '../commerce/listing';

export { PUBLIC_WHERE };

export interface ProductCard {
  kind: ProductKind;
  id: string;
  slug: string;
  name: string;
  price: number;
  currency: string;
  /** CV2-16b1a: the price is an importer's estimate ("Tahmini"): the vendor is importer-bound. */
  priceIndicative: boolean;
  /** S5: shown, never sold, quoted or inquired about (catalog/display-only.ts). */
  displayOnly: boolean;
  /** CV2-16b1a: a SURFACE's unit (per m² or per litre); null for an object. */
  priceUnit: SurfacePriceUnit | null;
  width: number;
  depth: number;
  height: number;
  anchorType: string;
  allowedAnchors: AnchorType[];
  mountable: boolean;
  carriesItems: boolean;
  /** CV2-09a1: the category may host recessed guests; a card carries no resolved depth. */
  acceptsRecessed: boolean;
  thumbnailUrl: string | null;
  images: { url: string; width: number | null; height: number | null }[];
  has3d: boolean;
  /** A bundle (task 19) is placeable — has3d is true for it — even though it has no asset of its own. */
  isBundle: boolean;
  bundleItemCount: number;
  /** OC-43: what the set saves against its pieces bought singly; null for any other product and for a set without a saving. */
  setOffer: SetOffer | null;
  averageScore: number;
  reviewCount: number;
  vendor: { id: string; slug: string; companyName: string };
  category: { id: string; slug: string; name: string };
  /** CV2-05v-2a: the product's family (colour/material/size siblings), or null when it has none or fewer than two are visible. */
  family: ProductCardFamily | null;
  /** MOD-4: the ACTIVE modular system this product is a module of, or null (always null while MODULAR_ENABLED is off). */
  modular: ProductCardModular | null;
}

/** MOD-4 §2: public identity of the product's ACTIVE modular system. */
export interface ProductModular {
  systemId: string;
  slug: string;
  name: string;
}

/**
 * MOD-8 §6.2: a card's modular block. `series` is set only on the cards of a `GET /products` page with the series collapse on
 * (`collapseSeries` and MODULAR_ENABLED); every other card path (favorites, home, vendor page, "other from vendor", AI
 * candidates) carries null. The editor batch and the detail keep the plain `ProductModular`.
 */
export interface ProductCardModular extends ProductModular {
  series: ProductModularSeries | null;
}

/** Hydration context of a page of cards: the list predicate (family `matches`, series price) and the MOD-8 series switch. */
export interface CardContext {
  where: Prisma.Sql;
  /** MOD-8: fill `modular.series`; only `list()` sets it, and only with the series collapse actually on. */
  series?: boolean;
}

export interface ProductPage {
  items: ProductCard[];
  page: number;
  pageSize: number;
  total: number;
  /** Facet counts for the filter surface (computed on the unfiltered-by-that-facet set would be ideal; v1 = current result set). */
  facets: { colours: string[]; materials: string[]; styles: string[]; cities: string[] };
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * MOD-4 §2: the ACTIVE modular system of each product, in one query for the whole set. With MODULAR_ENABLED off the
   * query is skipped (no DB hit); DRAFT and HIDDEN systems are never named. A product maps to at most one system.
   */
  async modularByProductIds(ids: string[]): Promise<Map<string, ProductModular>> {
    const out = new Map<string, ProductModular>();
    if (ids.length === 0 || !this.config.get('MODULAR_ENABLED')) return out;
    const rows = await this.prisma.modularSystemProduct.findMany({
      // Only publicly visible products name a system (the editor batch also returns withdrawn ones).
      where: { productId: { in: ids }, system: { status: 'ACTIVE' }, product: PUBLIC_PRODUCT_INPUT },
      select: { productId: true, system: { select: { id: true, slug: true, name: true } } },
      // MOD-1b allows one system per product (partial uniques + one_system trigger); the order only keeps this deterministic.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (const r of rows) if (!out.has(r.productId)) out.set(r.productId, { systemId: r.system.id, slug: r.system.slug, name: r.system.name });
    return out;
  }

  /**
   * Public listing: raw SQL for search/filter/sort over ids, Prisma for hydration.
   * `internal` is for server-side callers that page through a result and do not use the aggregates (AI-02): a skipped
   * count answers `total: 0` and skipped facets answer empty arrays. HTTP callers never pass it.
   */
  async list(q: ProductQueryDto, internal: { skipCount?: boolean; skipFacets?: boolean } = {}): Promise<ProductPage> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 24;
    const conditions: Prisma.Sql[] = [PUBLIC_WHERE];
    // CV2-04g §9.1: while the recess flag is off, recessed ceiling spots (CIRCLE) are not offered.
    if (!this.config.get('RECESS_ENABLED')) conditions.push(Prisma.sql`NOT ${CEILING_RECESS_SQL}`);
    const query = q.q?.trim();

    if (query) conditions.push(Prisma.sql`p."searchVector" @@ keyif_search_query(${query})`);
    if (q.category) {
      // One slug, or several comma-separated (the editor's Dekorasyon section lists decoration
      // plus curtains, spots and LED strips); each includes its descendants.
      const slugs = q.category.split(',').map((slug) => slug.trim()).filter(Boolean);
      conditions.push(Prisma.sql`p.category_id IN (
        WITH RECURSIVE sub AS (
          SELECT id FROM categories WHERE slug = ANY(${slugs})
          UNION ALL
          SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id
        ) SELECT id FROM sub)`);
    }
    // CV2-03r: absent `kind` lists both kinds (objects and surface finishes); a caller that wants one sends it.
    if (q.kind) conditions.push(Prisma.sql`p.kind = ${q.kind}::"ProductKind"`);
    if (q.surfaceTarget)
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM product_surface_specs ss WHERE ss.product_id = p.id AND ${q.surfaceTarget}::"SurfaceTarget" = ANY(ss.targets))`,
      );
    if (q.roomType) {
      conditions.push(Prisma.sql`p.category_id IN (
        WITH RECURSIVE tagged AS (
          SELECT id, parent_id FROM categories WHERE ${catalogRoomType(q.roomType)}::"RoomType" = ANY(room_types)
        ), descendants AS (
          SELECT id FROM tagged
          UNION
          SELECT c.id FROM categories c JOIN descendants d ON c.parent_id = d.id
        ), ancestors AS (
          SELECT id, parent_id FROM tagged
          UNION
          SELECT c.id, c.parent_id FROM categories c JOIN ancestors a ON a.parent_id = c.id
        ) SELECT id FROM descendants UNION SELECT id FROM ancestors)`);
    }
    // Chat dimensions arrive in centimetres; catalogue dimensions are metres (CON-07).
    if (q.maxWidthCm !== undefined) conditions.push(Prisma.sql`p.width <= ${q.maxWidthCm / 100}`);
    if (q.maxDepthCm !== undefined) conditions.push(Prisma.sql`p.depth <= ${q.maxDepthCm / 100}`);
    if (q.maxHeightCm !== undefined) conditions.push(Prisma.sql`p.height <= ${q.maxHeightCm / 100}`);
    if (q.priceMin !== undefined) conditions.push(Prisma.sql`p.price >= ${q.priceMin}`);
    if (q.priceMax !== undefined) conditions.push(Prisma.sql`p.price <= ${q.priceMax}`);
    if (q.colour?.length) conditions.push(Prisma.sql`p.colours && ${q.colour}::text[]`);
    if (q.material?.length) conditions.push(Prisma.sql`p.materials && ${q.material}::text[]`);
    if (q.style?.length) conditions.push(Prisma.sql`p.style_tags && ${q.style}::text[]`);
    if (q.vendor) conditions.push(Prisma.sql`v.slug = ${q.vendor}`);
    if (q.city) {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM store_locations sl WHERE sl.vendor_id = v.id AND tr_fold(sl.city) = tr_fold(${q.city}))`,
      );
    }
    if (q.has3d) {
      // A bundle (task 19) has no asset of its own — every member does — so it counts as
      // "placeable" here too, the same way CatalogSheet's `has3d: true` filter already treats it.
      conditions.push(
        Prisma.sql`(p.is_bundle OR EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED'))`,
      );
    }
    // CV2-07a: wall-or-floor/surface products, and the effective-set filter for 07b's replace sheet.
    if (q.mountable !== undefined)
      conditions.push(q.mountable ? mountableSql() : Prisma.sql`NOT ${mountableSql()}`);
    if (q.allowsAnchor) conditions.push(allowsAnchorSql(q.allowsAnchor));
    if (q.anchorType) conditions.push(Prisma.sql`p.anchor_type = ${q.anchorType}::"AnchorType"`);

    const where = Prisma.join(conditions, ' AND ');
    const sort = q.sort ?? ProductSort.RELEVANCE;
    // MOD-8 §2.1/§6.1: the series collapse is opt-in per request and ignored while MODULAR_ENABLED is off, so the SQL, the
    // query count and the response are then exactly the CV2-05v-2b ones.
    const series = q.collapseSeries === true && this.config.get('MODULAR_ENABLED');

    const [idRows, countRows, facetRows] = await Promise.all([
      // CV2-05v-2b: filters run per member, then the page is one representative per family (collapsedIdsSql orders it; every order
      // ends in the member id so OFFSET paging is stable) and `total` counts families once.
      // MOD-8: with `series` the modules of one ACTIVE system are one group too (`gid = coalesce(system, family, id)`).
      this.prisma.$queryRaw<{ id: string }[]>(
        collapsedIdsSql({ where, sort, query, limit: pageSize, offset: (page - 1) * pageSize, ...(series ? { series } : {}) }),
      ),
      internal.skipCount
        ? Promise.resolve([] as { count: bigint }[])
        : this.prisma.$queryRaw<{ count: bigint }[]>(series ? collapsedCountSql(where, { series }) : collapsedCountSql(where)),
      internal.skipFacets
        ? Promise.resolve([] as { colours: string[]; materials: string[]; styles: string[]; cities: string[] }[])
        : this.prisma.$queryRaw<
        { colours: string[]; materials: string[]; styles: string[]; cities: string[] }[]
      >(Prisma.sql`
        SELECT
          coalesce(array_agg(DISTINCT c) FILTER (WHERE c IS NOT NULL), '{}') AS colours,
          coalesce(array_agg(DISTINCT m) FILTER (WHERE m IS NOT NULL), '{}') AS materials,
          coalesce(array_agg(DISTINCT s) FILTER (WHERE s IS NOT NULL), '{}') AS styles,
          coalesce(array_agg(DISTINCT sl.city) FILTER (WHERE sl.city IS NOT NULL), '{}') AS cities
        FROM products p
        JOIN vendor_profiles v ON v.id = p.vendor_id
        LEFT JOIN LATERAL unnest(p.colours) c ON true
        LEFT JOIN LATERAL unnest(p.materials) m ON true
        LEFT JOIN LATERAL unnest(p.style_tags) s ON true
        LEFT JOIN store_locations sl ON sl.vendor_id = v.id
        WHERE ${where}`),
    ]);

    const ids = idRows.map((r) => r.id);
    const items = ids.length ? await this.cardsByIds(ids, series ? { where, series } : { where }) : [];
    const facets = facetRows[0] ?? { colours: [], materials: [], styles: [], cities: [] };
    return { items, page, pageSize, total: Number(countRows[0]?.count ?? 0), facets };
  }

  /** Every caller renders these publicly (catalog, favorites, "other from vendor", vendor page), so
   *  an id for a draft, deleted or unapproved-vendor product is silently dropped rather than shown. */
  async cardsByIds(ids: string[], ctx?: CardContext): Promise<ProductCard[]> {
    const [rows, families, modular] = await Promise.all([
      this.prisma.product.findMany({
        where: { id: { in: ids }, ...PUBLIC_PRODUCT_INPUT, ...(this.config.get('RECESS_ENABLED') ? {} : NOT_CEILING_RECESS_INPUT) },
        include: {
          vendor: { select: { id: true, slug: true, companyName: true, ...IMPORT_VENDOR_SELECT } },
          ...DISPLAY_ONLY_PRODUCT_SELECT,
          surface: { select: { priceUnit: true } },
          category: { select: { ...PLACEMENT_CATEGORY_SELECT, id: true, name: true } },
          images: { orderBy: { sortOrder: 'asc' }, select: { url: true, width: true, height: true } },
          assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { id: true, isCurrent: true, status: true }, orderBy: { version: 'desc' }, take: 1 },
          _count: { select: { bundleMembers: true } },
        },
      }),
      // CV2-05v-2a: one batched family query for the whole page (never per card).
      familiesForCards(this.prisma, ids, ctx?.where),
      this.modularByProductIds(ids),
    ]);
    // MOD-8 §2.2: the series blocks of the page's systems, two queries for the whole page (none without `series`; with the flag
    // off `modular` is empty, so nothing is read either).
    const byId = new Map(rows.map((r) => [r.id, r]));
    const [seriesBlocks, offers] = await Promise.all([
      ctx?.series ? this.seriesBlocks(ids, byId, modular, ctx.where) : new Map<string, ProductModularSeries>(),
      // OC-43: one batched lookup for the sets of the page (no query without one).
      setOffers(this.prisma, rows.filter((r) => r.isBundle).map((r) => r.id)),
    ]);
    return ids
      .flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      })
      .map((p) => ({
        kind: p.kind,
        id: p.id,
        slug: p.slug,
        name: p.name,
        price: Number(p.price),
        currency: p.currency,
        priceIndicative: isPriceIndicative(p.vendor),
        displayOnly: isDisplayOnly(p),
        priceUnit: cardPriceUnit(p.kind, p.surface),
        width: p.width,
        depth: p.depth,
        height: p.height,
        anchorType: p.anchorType,
        ...publicPlacement(p, p.category.placementRule),
        thumbnailUrl: p.images[0]?.url ?? null,
        images: p.images,
        has3d: p.kind === 'OBJECT' && (pickCurrentValidated(p.assets) !== null || p.isBundle),
        isBundle: p.isBundle,
        bundleItemCount: p._count.bundleMembers,
        setOffer: offers.get(p.id) ?? null,
        averageScore: Number(p.averageScore),
        reviewCount: p.reviewCount,
        vendor: { id: p.vendor.id, slug: p.vendor.slug, companyName: p.vendor.companyName },
        category: { id: p.category.id, slug: p.category.slug, name: p.category.name },
        family: families.get(p.id) ?? null,
        modular: this.cardModular(modular.get(p.id), seriesBlocks),
      }));
  }

  /**
   * MOD-8 §2.2: the series blocks of a series-collapsed page. Each system's representative is its card on the page (one per
   * system after the collapse); the mapping read uses the listing's own visibility, recess gate included (CV2-04g §9.1).
   */
  private seriesBlocks(
    ids: readonly string[],
    byId: ReadonlyMap<string, { price: Prisma.Decimal; currency: string }>,
    modular: ReadonlyMap<string, ProductModular>,
    where: Prisma.Sql,
  ): Promise<Map<string, ProductModularSeries>> {
    const representatives = new Map<string, { price: number; currency: string }>();
    for (const id of ids) {
      const m = modular.get(id);
      const row = byId.get(id);
      if (m && row && !representatives.has(m.systemId)) representatives.set(m.systemId, { price: Number(row.price), currency: row.currency });
    }
    const visible = this.config.get('RECESS_ENABLED') ? PUBLIC_WHERE : Prisma.sql`${PUBLIC_WHERE} AND NOT ${CEILING_RECESS_SQL}`;
    return seriesForSystems(this.prisma, representatives, where, visible);
  }

  /** MOD-8: a card's modular block; `series` stays null outside a series-collapsed page. */
  private cardModular(m: ProductModular | undefined, series: ReadonlyMap<string, ProductModularSeries>): ProductCardModular | null {
    return m ? { ...m, series: series.get(m.systemId) ?? null } : null;
  }

  /**
   * AI-02: tag hydration for a bounded id set the public listing already returned (at most 60). It is not a
   * search: it only reads the three tag arrays a ProductCard omits, under the same public visibility rules,
   * and an id that has since become hidden is simply absent from the result.
   */
  async aiCandidateTagsByIds(
    ids: string[],
    options: { specs?: boolean } = {},
  ): Promise<{ id: string; materials: string[]; colours: string[]; styleTags: string[]; opening?: ProductOpeningSpec | null; curtain?: { curtainType: CurtainType } | null }[]> {
    if (ids.length === 0) return [];
    return this.prisma.product.findMany({
      where: { id: { in: ids }, ...PUBLIC_PRODUCT_INPUT },
      // AI-37: the chat also reads a door/window/curtain spec (one join each, only when asked for).
      select: { id: true, materials: true, colours: true, styleTags: true, ...(options.specs ? { opening: true, curtain: true } : {}) },
    });
  }

  /** The common shape `editorBatch` needs from a product row — shared by the top-level products
   *  and, one level deep, by a bundle's own member products (task 19; no nested bundles). */
  private toEditorProduct(p: {
    kind: string;
    surface: ProductSurfaceSpec | null;
    opening: ProductOpeningSpec | null;
    curtain: { curtainType: CurtainType } | null;
    lightSpec?: import('../generated/prisma/client').ProductLightSpec | null;
    paramSpec: ProductParamSpec | null;
    id: string;
    slug: string;
    name: string;
    price: Prisma.Decimal;
    currency: string;
    width: number;
    depth: number;
    height: number;
    anchorType: AnchorType;
    fixtureType: string;
    status: string;
    deletedAt: Date | null;
    takenDownAt: Date | null;
    isTestListing: boolean;
    isBundle: boolean;
    categoryId: string;
    category: {
      slug: string;
      placementRule: {
        allowedAnchors: AnchorType[];
        carriesItems: boolean;
        acceptsRecessed: boolean;
        defaultRecessDepth: number | null;
        softHostGuests: string[];
        softHostSeatFraction: number | null;
      } | null;
    };
    images: { url: string }[];
    vendor: { id: string; slug: string; companyName: string; status: string; isTest: boolean; catalogImportVendor?: { id: string } | null };
    catalogSourceProduct: DisplayOnlyInput['catalogSourceProduct'];
    catalogSourceModel: DisplayOnlyInput['catalogSourceModel'];
    variants: {
      id: string;
      name: string;
      type: string;
      value: string;
      priceDelta: Prisma.Decimal;
      available: boolean;
    }[];
    assets: ({
      id: string;
      version: number;
      tier: string;
      glbUrl: string | null;
      mobileGlbUrl: string | null;
      heightMap: Prisma.JsonValue;
      boundsWidth: number | null;
      boundsDepth: number | null;
      boundsHeight: number | null;
      isCurrent: boolean;
      status: string;
      recessDepth: number | null;
      recessShape: string | null;
    } & AssetDrapeColumns)[];
  }, recessOn: boolean) {
    // A SURFACE has no 3D model: asset null, assetVersions [] (CV2-03r; its spec carries the appearance).
    const object = p.kind === 'OBJECT';
    const assets = object ? p.assets : [];
    const current = assets.find((a) => a.isCurrent) ?? assets[0] ?? null;
    const { currentValidated, ...recess } = assembleRecess({ enabled: recessOn && object, isBundle: p.isBundle, rule: p.category.placementRule, assets });
    return {
      kind: p.kind,
      surface: p.surface,
      opening: p.opening,
      curtain: curtainSpecOf(p.curtain, p.category.slug),
      lightSpec: lightSpecOfProduct(p.lightSpec, p.fixtureType, p.category.slug, currentValidated?.recessShape),
      paramSpec: paramSpecOf(p.paramSpec),
      id: p.id,
      slug: p.slug,
      name: p.name,
      price: Number(p.price),
      currency: p.currency,
      priceIndicative: isPriceIndicative(p.vendor),
      displayOnly: isDisplayOnly(p),
      width: p.width,
      depth: p.depth,
      height: p.height,
      anchorType: p.anchorType,
      ...productPlacement(p, p.category.placementRule),
      fixtureType: p.fixtureType,
      categorySlug: p.category.slug,
      /** CV3-01b §6.4: a template slot accepts guests by category id. */
      categoryId: p.categoryId,
      thumbnailUrl: p.images[0]?.url ?? null,
      available:
        p.status === 'ACTIVE' &&
        !p.deletedAt &&
        !p.takenDownAt &&
        // S5: a test listing or a test vendor's product is not offered either (catalog/public-where.ts).
        !p.isTestListing &&
        !p.vendor.isTest &&
        p.vendor.status === 'APPROVED' &&
        // In production a demo vendor (development seed or the panel demo store) is never available (common/demo-vendors.ts).
        !(demoVendorsBlocked() && isHiddenDemoVendorSlug(p.vendor.slug)),
      isBundle: p.isBundle,
      vendor: { id: p.vendor.id, slug: p.vendor.slug, companyName: p.vendor.companyName },
      variants: p.variants.map((v) => ({
        id: v.id,
        name: v.name,
        type: v.type,
        value: v.value,
        priceDelta: Number(v.priceDelta),
        available: v.available,
      })),
      asset: current
        ? {
            id: current.id,
            version: current.version,
            tier: current.tier,
            glbUrl: current.glbUrl,
            mobileGlbUrl: current.mobileGlbUrl,
            heightMap: current.heightMap,
            boundsWidth: current.boundsWidth,
            boundsDepth: current.boundsDepth,
            boundsHeight: current.boundsHeight,
            // A fallback (non-current) version exposes no raw recess metadata: only the current row's counts.
            recessDepth: current.isCurrent ? current.recessDepth : null,
            recessShape: current.isCurrent ? current.recessShape : null,
            // CV2-24: like the recess fields, only the current row exposes its drape and fold.
            ...(current.isCurrent ? drapeFieldsOf(current) : { drape: null, fold: null }),
          }
        : null,
      /** CV2-09a1: the strict isCurrent && VALIDATED row (never the legacy fallback above); null when none. */
      currentValidatedAsset: currentValidatedAssetOf(currentValidated),
      ...recess,
      /** Every validated version, so a design pinned to an older assetVersion can still resolve its file (FR-AST-07). */
      assetVersions: assets.map((a) => ({ version: a.version, glbUrl: a.glbUrl, mobileGlbUrl: a.mobileGlbUrl })),
    };
  }

  /**
   * Editor lookup by ids. Deleted/inactive products are still returned (existing designs must keep
   * rendering, FR-VND-02) but flagged `available: false` so the editor can say so. A bundle product
   * (task 19) additionally carries its members' own full shape (one level, no nested bundles) so
   * `addBundle` can place each one without a second round trip.
   */
  async editorBatch(ids: string[], options: { placement?: 'new' | 'saved' } = {}) {
    if (ids.length === 0) return [];
    const recessOn = this.config.get('RECESS_ENABLED');
    // CV2-04g §9.1: while the recess flag is off a recessed ceiling spot (or a bundle with such a member) is not offered. New
    // placement is the DEFAULT (fail-safe: hide); a saved design's ids pass `placement=saved` and still resolve it, inert.
    const hideRecessShaped = options.placement !== 'saved' && !recessOn;
    const memberInclude = {
      surface: true,
      opening: true,
      curtain: true,
      lightSpec: true,
      paramSpec: true,
      vendor: { select: { id: true, slug: true, companyName: true, status: true, isTest: true, ...IMPORT_VENDOR_SELECT } },
      ...DISPLAY_ONLY_PRODUCT_SELECT,
      category: { select: PLACEMENT_CATEGORY_SELECT },
      images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
      variants: { orderBy: { sortOrder: 'asc' as const } },
      assets: { where: { status: 'VALIDATED' as const }, orderBy: { version: 'desc' as const } },
    };
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids } },
      include: {
        ...memberInclude,
        // CV3-01b §3.3 platform binding plus CV2-16b1a import binding (priceIndicative), as the member include has it.
        vendor: { select: { id: true, slug: true, companyName: true, status: true, isTest: true, ...IMPORT_VENDOR_SELECT, ...PLATFORM_BINDING_SELECT } },
        configTemplate: { select: TEMPLATE_REF_SELECT },
        bundleMembers: {
          orderBy: { sortOrder: 'asc' },
          include: { memberProduct: { include: memberInclude } },
        },
      },
    });
    const offered = hideRecessShaped
      ? rows.filter((p) => !hasCeilingRecess(p.assets) && !p.bundleMembers.some((m) => hasCeilingRecess(m.memberProduct.assets)))
      : rows;
    // CV2-05v-2a: one grouped query for the requested ids; bundle members and non-members carry null/0.
    const [family, modular, offers] = await Promise.all([
      editorFamilyInfo(this.prisma, offered.map((r) => r.id)),
      this.modularByProductIds(offered.map((r) => r.id)),
      setOffers(this.prisma, offered.filter((r) => r.isBundle).map((r) => r.id)),
    ]);
    // A bundle's members stay OBJECTs (bundle_members_object_parents); a SURFACE id is returned as itself.
    return offered.map((p) => ({
      ...this.toEditorProduct(p, recessOn),
      // CV3-01b §5: a template product carries its small mutable template facts (not once deleted: it is then unknown
      // to the editor, as to the save path); the §3.3 allow-list makes a platform product of an ACTIVE line available.
      // Review S5: a DRAFT line is unpublished, so its line id and revision are not served (`configTemplate: null`).
      ...(p.configTemplate && !p.deletedAt
        ? { configTemplate: p.configTemplate.line.status === 'DRAFT' ? null : toTemplateRef(p.configTemplate), available: placeable(p) }
        : {}),
      familyId: family.get(p.id)?.familyId ?? null,
      familyAxis: (family.get(p.id)?.familyAxis ?? null) as FamilyAxis | null,
      familyMemberCount: family.get(p.id)?.familyMemberCount ?? 0,
      modular: modular.get(p.id) ?? null,
      ...(p.isBundle && p.bundleMembers.length > 0
        ? {
            setOffer: offers.get(p.id) ?? null,
            bundleMembers: p.bundleMembers.map((m) => ({
              offsetX: m.offsetX,
              offsetY: m.offsetY,
              offsetZ: m.offsetZ,
              rotationDelta: m.rotationDelta,
              product: this.toEditorProduct(m.memberProduct, recessOn),
            })),
          }
        : {}),
    }));
  }

  /**
   * `GET /products/batch` (GENEL-25): what `editorBatch` finds, for a caller who may see it. An available product is for everybody;
   * any other one (draft, withdrawn, taken down, test, store not approved) only for an account whose own design holds it, so that
   * design keeps rendering (FR-VND-02). The status cannot tell whether a product was ever public. Server-side callers use `editorBatch`.
   */
  async publicBatch(ids: string[], options: { placement?: 'new' | 'saved' }, userId?: string) {
    const rows = await this.editorBatch(ids, options);
    const hidden = rows.filter((p) => !p.available).map((p) => p.id);
    const own = userId && hidden.length > 0 ? await this.idsInOwnDesigns(userId, hidden) : new Set<string>();
    return rows
      .filter((p) => p.available || own.has(p.id))
      // A set is placed whole or not at all: with a piece that is not public it names no piece, and the editor refuses it.
      .map((p) => (p.bundleMembers?.some((m) => !m.product.available) ? { ...p, bundleMembers: [] } : p));
  }

  /** Which of `ids` (of existing rows) the caller's live designs refer to: items, finishes, doors and windows. */
  private async idsInOwnDesigns(userId: string, ids: string[]): Promise<Set<string>> {
    // The text match only narrows the rows; a design counts by its own references, not by a text that happens to hold an id.
    const designs = await this.prisma.$queryRaw<{ scene: unknown }[]>`
      SELECT scene FROM designs WHERE user_id = ${userId} AND deleted_at IS NULL AND scene::text LIKE ANY(${ids.map((id) => `%${id}%`)})`;
    const held = new Set<string>();
    for (const { scene } of designs) {
      const parsed = SceneDocumentSchema.safeParse(scene);
      if (parsed.success) for (const id of sceneProductIds(parsed.data)) held.add(id);
    }
    return new Set(ids.filter((id) => held.has(id)));
  }

  /** `GET /products/:id/family`: the lazy family read (null without an effective family). */
  async familyById(productId: string) {
    // CV2-04g §9.1: no family for a recessed ceiling spot while the flag is off.
    if (!this.config.get('RECESS_ENABLED') && (await this.prisma.product.count({ where: { id: productId, ...CEILING_RECESS_INPUT } })) > 0) return null;
    return familyForProductId(this.prisma, productId);
  }

  /** FR-CAT-03: product detail incl. media, variants, current asset, vendor block + locations, vendor's other listings. */
  async detailBySlug(slug: string, viewerUserId?: string) {
    // CV2-17 §5.1: one statement resolves the live slug, else a former slug, under the public visibility rule (200 with the
    // canonical `slug`; the clients replace the URL). Every miss costs that one query and is 404 like an unknown slug.
    const visible = PUBLIC_PRODUCT_INPUT;
    const resolved = await resolveVisibleProduct(this.prisma, slug);
    const p = resolved ? await this.loadDetail({ id: resolved.id, ...visible }) : null;
    // CV2-04g §9.1: with the flag off a recessed ceiling spot is not offered (a saved design resolves its ids via editorBatch).
    if (!p || (!this.config.get('RECESS_ENABLED') && hasCeilingRecess(p.assets))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    return this.detailOf(p, viewerUserId);
  }

  /** Public AI detail lookup. It intentionally records neither a view nor a user interaction. */
  async detailForAiById(id: string) {
    const p = await this.loadDetail({ id, ...PUBLIC_PRODUCT_INPUT });
    if (!p || (!this.config.get('RECESS_ENABLED') && hasCeilingRecess(p.assets))) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    }
    return { ...await this.detailOf(p, undefined, false), stock: p.stock, leadTimeDays: p.leadTimeDays, brand: p.brand };
  }

  private loadDetail(where: Prisma.ProductWhereInput) {
    return this.prisma.product.findFirst({
      where,
      include: {
        surface: true,
        opening: true,
        curtain: true,
        lightSpec: true,
        paramSpec: true,
        ...DISPLAY_ONLY_PRODUCT_SELECT,
        vendor: {
          select: {
            id: true,
            slug: true,
            companyName: true,
            description: true,
            websiteUrl: true,
            averageRating: true,
            ratingCount: true,
            contactPrefs: true,
            ...IMPORT_VENDOR_SELECT,
            locations: {
              // Oldest store first, so "the vendor's first store" is stable across requests.
              orderBy: { createdAt: 'asc' },
              select: {
                id: true,
                name: true,
                address: true,
                city: true,
                district: true,
                latitude: true,
                longitude: true,
              },
            },
          },
        },
        category: {
          select: {
            id: true,
            ...PLACEMENT_CATEGORY_SELECT,
            name: true,
            parent: { select: { slug: true, name: true } },
          },
        },
        images: { orderBy: { sortOrder: 'asc' } },
        variants: { where: { available: true }, orderBy: { sortOrder: 'asc' } },
        assets: { where: { isCurrent: true, status: 'VALIDATED' }, orderBy: { version: 'desc' }, take: 1 },
        // A piece that is not public (draft, taken down, deleted) is counted, never described.
        _count: { select: { bundleMembers: true } },
        bundleMembers: {
          where: { memberProduct: PUBLIC_PRODUCT_INPUT },
          orderBy: { sortOrder: 'asc' },
          include: {
            memberProduct: {
              select: {
                id: true,
                kind: true,
                slug: true,
                name: true,
                width: true,
                depth: true,
                height: true,
                price: true,
                images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
              },
            },
          },
        },
      },
    });
  }

  private async detailOf(p: NonNullable<Awaited<ReturnType<ProductsService['loadDetail']>>>, viewerUserId?: string, recordView = true) {
    // CV2-05v-2b: one card per family, never the product's own family.
    const others = await otherFromVendorIds(this.prisma, p.vendorId, p.id, 6);
    const [otherCards, family, modular, offers, commerce] = await Promise.all([
      others.length ? this.cardsByIds(others) : [],
      familyForDetail(this.prisma, p.id),
      this.modularByProductIds([p.id]),
      setOffers(this.prisma, p.isBundle ? [p.id] : []),
      recordView && this.config.get('COMMERCE_ENABLED') === 'on' ? commerceAvailability(this.prisma, p.id) : undefined,
    ]);

    // FR-REC-06: log the view (member) and bump the denormalised counter; fire-and-forget.
    if (recordView) void this.prisma.product
      .update({ where: { id: p.id }, data: { viewCount: { increment: 1 } } })
      .catch(() => undefined);
    if (recordView && viewerUserId) {
      void this.prisma.interactionEvent
        .create({ data: { userId: viewerUserId, productId: p.id, type: InteractionType.VIEW } })
        .catch(() => undefined);
    }

    // A SURFACE has no 3D model; its `surface` spec is the appearance (CV2-03r).
    const object = p.kind === 'OBJECT';
    const assets = object ? p.assets : [];
    const asset = assets[0];
    const { currentValidated, ...recess } = assembleRecess({ enabled: this.config.get('RECESS_ENABLED') && object, isBundle: p.isBundle, rule: p.category.placementRule, assets });
    const { catalogImportVendor: _importVendor, ...vendor } = p.vendor;
    // S5: a display product offers no contact route, even to an old client that does not read `displayOnly`.
    const displayOnly = isDisplayOnly(p);
    const contactPrefs = publicContactPrefs(vendor.contactPrefs);
    return {
      kind: p.kind,
      categorySlug: p.category.slug,
      surface: p.surface,
      opening: p.opening,
      curtain: curtainSpecOf(p.curtain, p.category.slug),
      lightSpec: lightSpecOfProduct(p.lightSpec, p.fixtureType, p.category.slug, currentValidated?.recessShape),
      paramSpec: paramSpecOf(p.paramSpec),
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      price: Number(p.price),
      currency: p.currency,
      priceIndicative: isPriceIndicative(p.vendor),
      displayOnly,
      // PRO-V1-25: the same rule as at the send; both loaders of this method already ask for a public product.
      offersSamples: this.config.get('SAMPLE_REQUESTS_ENABLED') && contactPrefs.inquiry && canOfferSamples(p),
      ...commerce,
      width: p.width,
      depth: p.depth,
      height: p.height,
      anchorType: p.anchorType,
      ...publicPlacement(p, p.category.placementRule),
      fixtureType: p.fixtureType,
      materials: p.materials,
      colours: p.colours,
      styleTags: p.styleTags,
      externalUrl: displayOnly ? null : p.externalUrl,
      averageScore: Number(p.averageScore),
      reviewCount: p.reviewCount,
      images: p.images.map((i) => ({ id: i.id, url: i.url, width: i.width, height: i.height })),
      // The contract's fields only: stock, minimum stock, SKU and lead time are the vendor's.
      variants: p.variants.map((v) => ({
        id: v.id,
        productId: v.productId,
        name: v.name,
        type: v.type,
        value: v.value,
        priceDelta: Number(v.priceDelta),
        available: v.available,
        sortOrder: v.sortOrder,
      })),
      asset: asset
        ? {
            id: asset.id,
            version: asset.version,
            tier: asset.tier,
            glbUrl: asset.glbUrl,
            mobileGlbUrl: asset.mobileGlbUrl,
            heightMap: asset.heightMap,
            boundsWidth: asset.boundsWidth,
            boundsDepth: asset.boundsDepth,
            boundsHeight: asset.boundsHeight,
            recessDepth: asset.recessDepth,
            recessShape: asset.recessShape,
            ...drapeFieldsOf(asset),
            usdzUrl: asset.usdzUrl,
            thumbnailUrl: asset.thumbnailUrl,
            triangleCount: asset.triangleCount,
          }
        : null,
      currentValidatedAsset: currentValidatedAssetOf(currentValidated),
      ...recess,
      vendor: { ...vendor, contactPrefs: displayOnly ? { ...contactPrefs, inquiry: false, website: false } : contactPrefs, averageRating: Number(vendor.averageRating) },
      category: {
        id: p.category.id,
        slug: p.category.slug,
        name: p.category.name,
        parent: p.category.parent,
      },
      otherFromVendor: otherCards,
      family,
      modular: modular.get(p.id) ?? null,
      isBundle: p.isBundle,
      /** Every piece of the set, as on the card; `bundleMembers` may hold fewer (the public ones only). */
      bundleItemCount: p.isBundle ? p._count.bundleMembers : 0,
      setOffer: offers.get(p.id) ?? null,
      bundleMembers: p.isBundle
        ? p.bundleMembers.map((m) => ({
            offsetX: m.offsetX,
            offsetY: m.offsetY,
            offsetZ: m.offsetZ,
            rotationDelta: m.rotationDelta,
            product: {
              id: m.memberProduct.id,
              slug: m.memberProduct.slug,
              name: m.memberProduct.name,
              width: m.memberProduct.width,
              depth: m.memberProduct.depth,
              height: m.memberProduct.height,
              price: Number(m.memberProduct.price),
              thumbnailUrl: m.memberProduct.images[0]?.url ?? null,
            },
          }))
        : [],
    };
  }
}
