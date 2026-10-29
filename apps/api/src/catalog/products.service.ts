import { pickCurrentValidated, productPlacement } from '@keyif/scene-engine';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InteractionType, Prisma, type AnchorType, type ProductKind, type ProductOpeningSpec, type ProductSurfaceSpec } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { type ProductQueryDto, ProductSort } from './dto/product-query.dto';
import { publicContactPrefs } from './contact-prefs';
import { allowsAnchorSql, mountableSql, PLACEMENT_CATEGORY_SELECT } from './placement';
import { assembleRecess, currentValidatedAssetOf } from './recess';

export interface ProductCard {
  kind: ProductKind;
  id: string;
  slug: string;
  name: string;
  price: number;
  currency: string;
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
  averageScore: number;
  reviewCount: number;
  vendor: { id: string; slug: string; companyName: string };
  category: { id: string; slug: string; name: string };
}

export interface ProductPage {
  items: ProductCard[];
  page: number;
  pageSize: number;
  total: number;
  /** Facet counts for the filter surface (computed on the unfiltered-by-that-facet set would be ideal; v1 = current result set). */
  facets: { colours: string[]; materials: string[]; styles: string[]; cities: string[] };
}

// A product an admin took down (A11) is hidden everywhere public, whatever its own status is.
export const PUBLIC_WHERE = Prisma.sql`p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND v.status = 'APPROVED'`;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Public listing: raw SQL for search/filter/sort over ids, Prisma for hydration.
   * `internal` is for server-side callers that page through a result and do not use the aggregates (AI-02): a skipped
   * count answers `total: 0` and skipped facets answer empty arrays. HTTP callers never pass it.
   */
  async list(q: ProductQueryDto, internal: { skipCount?: boolean; skipFacets?: boolean } = {}): Promise<ProductPage> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 24;
    const conditions: Prisma.Sql[] = [PUBLIC_WHERE];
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
          SELECT id, parent_id FROM categories WHERE ${q.roomType}::"RoomType" = ANY(room_types)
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
    // `p.id` closes every ordering: seeded/imported rows share created_at and place/view counts, and
    // without a total order OFFSET paging returns some rows twice and never reaches others.
    const orderBy =
      sort === ProductSort.PRICE_ASC
        ? Prisma.sql`p.price ASC, p.created_at DESC, p.id ASC`
        : sort === ProductSort.PRICE_DESC
          ? Prisma.sql`p.price DESC, p.created_at DESC, p.id ASC`
          : sort === ProductSort.NEWEST
            ? Prisma.sql`p.created_at DESC, p.id ASC`
            : query
              ? Prisma.sql`ts_rank_cd(p."searchVector", keyif_search_query(${query})) DESC, p.created_at DESC, p.id ASC`
              : Prisma.sql`p.place_count DESC, p.view_count DESC, p.created_at DESC, p.id ASC`;

    const [idRows, countRows, facetRows] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT p.id FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        WHERE ${where} ORDER BY ${orderBy} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
      internal.skipCount
        ? Promise.resolve([] as { count: bigint }[])
        : this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
        SELECT count(*)::bigint AS count FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE ${where}`),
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
    const items = ids.length ? await this.cardsByIds(ids) : [];
    const facets = facetRows[0] ?? { colours: [], materials: [], styles: [], cities: [] };
    return { items, page, pageSize, total: Number(countRows[0]?.count ?? 0), facets };
  }

  /** Every caller renders these publicly (catalog, favorites, "other from vendor", vendor page), so
   *  an id for a draft, deleted or unapproved-vendor product is silently dropped rather than shown. */
  async cardsByIds(ids: string[]): Promise<ProductCard[]> {
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null, vendor: { status: 'APPROVED' } },
      include: {
        vendor: { select: { id: true, slug: true, companyName: true } },
        category: { select: { ...PLACEMENT_CATEGORY_SELECT, id: true, name: true } },
        images: { orderBy: { sortOrder: 'asc' }, select: { url: true, width: true, height: true } },
        assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { id: true, isCurrent: true, status: true }, orderBy: { version: 'desc' }, take: 1 },
        _count: { select: { bundleMembers: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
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
        width: p.width,
        depth: p.depth,
        height: p.height,
        anchorType: p.anchorType,
        ...productPlacement(p, p.category.placementRule),
        thumbnailUrl: p.images[0]?.url ?? null,
        images: p.images,
        has3d: p.kind === 'OBJECT' && (pickCurrentValidated(p.assets) !== null || p.isBundle),
        isBundle: p.isBundle,
        bundleItemCount: p._count.bundleMembers,
        averageScore: Number(p.averageScore),
        reviewCount: p.reviewCount,
        vendor: p.vendor,
        category: { id: p.category.id, slug: p.category.slug, name: p.category.name },
      }));
  }

  /**
   * AI-02: tag hydration for a bounded id set the public listing already returned (at most 60). It is not a
   * search: it only reads the three tag arrays a ProductCard omits, under the same public visibility rules,
   * and an id that has since become hidden is simply absent from the result.
   */
  async aiCandidateTagsByIds(ids: string[]): Promise<{ id: string; materials: string[]; colours: string[]; styleTags: string[] }[]> {
    if (ids.length === 0) return [];
    return this.prisma.product.findMany({
      where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } },
      select: { id: true, materials: true, colours: true, styleTags: true },
    });
  }

  /** The common shape `editorBatch` needs from a product row — shared by the top-level products
   *  and, one level deep, by a bundle's own member products (task 19; no nested bundles). */
  private toEditorProduct(p: {
    kind: string;
    surface: ProductSurfaceSpec | null;
    opening: ProductOpeningSpec | null;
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
    isBundle: boolean;
    category: {
      slug: string;
      placementRule: {
        allowedAnchors: AnchorType[];
        carriesItems: boolean;
        acceptsRecessed: boolean;
        defaultRecessDepth: number | null;
      } | null;
    };
    images: { url: string }[];
    vendor: { id: string; slug: string; companyName: string; status: string };
    variants: {
      id: string;
      name: string;
      type: string;
      value: string;
      priceDelta: Prisma.Decimal;
      available: boolean;
    }[];
    assets: {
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
    }[];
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
      id: p.id,
      slug: p.slug,
      name: p.name,
      price: Number(p.price),
      currency: p.currency,
      width: p.width,
      depth: p.depth,
      height: p.height,
      anchorType: p.anchorType,
      ...productPlacement(p, p.category.placementRule),
      fixtureType: p.fixtureType,
      categorySlug: p.category.slug,
      thumbnailUrl: p.images[0]?.url ?? null,
      available: p.status === 'ACTIVE' && !p.deletedAt && !p.takenDownAt && p.vendor.status === 'APPROVED',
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
  async editorBatch(ids: string[]) {
    if (ids.length === 0) return [];
    const recessOn = this.config.get('RECESS_ENABLED');
    const memberInclude = {
      surface: true,
      opening: true,
      vendor: { select: { id: true, slug: true, companyName: true, status: true } },
      category: { select: PLACEMENT_CATEGORY_SELECT },
      images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
      variants: { orderBy: { sortOrder: 'asc' as const } },
      assets: { where: { status: 'VALIDATED' as const }, orderBy: { version: 'desc' as const } },
    };
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids } },
      include: {
        ...memberInclude,
        bundleMembers: {
          orderBy: { sortOrder: 'asc' },
          include: { memberProduct: { include: memberInclude } },
        },
      },
    });
    // A bundle's members stay OBJECTs (bundle_members_object_parents); a SURFACE id is returned as itself.
    return rows.map((p) => ({
      ...this.toEditorProduct(p, recessOn),
      ...(p.isBundle && p.bundleMembers.length > 0
        ? {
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

  /** FR-CAT-03: product detail incl. media, variants, current asset, vendor block + locations, vendor's other listings. */
  async detailBySlug(slug: string, viewerUserId?: string) {
    const p = await this.prisma.product.findFirst({
      where: { slug, status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' } },
      include: {
        surface: true,
        opening: true,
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
            locations: {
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
        bundleMembers: {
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
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });

    const others = await this.prisma.product.findMany({
      where: { vendorId: p.vendorId, id: { not: p.id }, status: 'ACTIVE', deletedAt: null, takenDownAt: null },
      orderBy: { placeCount: 'desc' },
      take: 6,
      select: { id: true },
    });
    const otherCards = others.length ? await this.cardsByIds(others.map((o) => o.id)) : [];

    // FR-REC-06: log the view (member) and bump the denormalised counter; fire-and-forget.
    void this.prisma.product
      .update({ where: { id: p.id }, data: { viewCount: { increment: 1 } } })
      .catch(() => undefined);
    if (viewerUserId) {
      void this.prisma.interactionEvent
        .create({ data: { userId: viewerUserId, productId: p.id, type: InteractionType.VIEW } })
        .catch(() => undefined);
    }

    // A SURFACE has no 3D model; its `surface` spec is the appearance (CV2-03r).
    const object = p.kind === 'OBJECT';
    const assets = object ? p.assets : [];
    const asset = assets[0];
    const { currentValidated, ...recess } = assembleRecess({ enabled: this.config.get('RECESS_ENABLED') && object, isBundle: p.isBundle, rule: p.category.placementRule, assets });
    return {
      kind: p.kind,
      surface: p.surface,
      opening: p.opening,
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      price: Number(p.price),
      currency: p.currency,
      width: p.width,
      depth: p.depth,
      height: p.height,
      anchorType: p.anchorType,
      ...productPlacement(p, p.category.placementRule),
      fixtureType: p.fixtureType,
      materials: p.materials,
      colours: p.colours,
      styleTags: p.styleTags,
      externalUrl: p.externalUrl,
      averageScore: Number(p.averageScore),
      reviewCount: p.reviewCount,
      images: p.images.map((i) => ({ id: i.id, url: i.url, width: i.width, height: i.height })),
      variants: p.variants.map((v) => ({ ...v, priceDelta: Number(v.priceDelta) })),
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
            usdzUrl: asset.usdzUrl,
            thumbnailUrl: asset.thumbnailUrl,
            triangleCount: asset.triangleCount,
          }
        : null,
      currentValidatedAsset: currentValidatedAssetOf(currentValidated),
      ...recess,
      vendor: { ...p.vendor, contactPrefs: publicContactPrefs(p.vendor.contactPrefs), averageRating: Number(p.vendor.averageRating) },
      category: {
        id: p.category.id,
        slug: p.category.slug,
        name: p.category.name,
        parent: p.category.parent,
      },
      otherFromVendor: otherCards,
      isBundle: p.isBundle,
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
