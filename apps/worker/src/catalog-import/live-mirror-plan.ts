/**
 * M9-1b live mirror: the pure planner. Snapshot data in, rows plan and digest out; no filesystem, no network, no database.
 * Row objects use the database column names of `live-mirror-sql.ts`, so the writer binds them as they are. Two placeholders are
 * resolved by the writer against the target database: `vendor_id` (the live vendor id, remapped when a vendor with that slug already
 * exists locally) and `category_slug` -> `category_id` (categories are matched by slug, spec section 1).
 */
import { createHash } from 'node:crypto';
import { OPENING_CATEGORY_TYPE } from '@keyif/catalog-manifest';
import type {
  CategoryNode,
  DetailRecord,
  ModelCreditDto,
  SnapshotData,
} from './live-mirror-input.js';
import { assertImportableCategory } from './reserved-categories.js';
import { canonical } from './live-mirror-sql.js';

export type Row = Record<string, unknown>;
export const LIVE_ASSET_ORIGIN = 'https://assets.renoda.app';
/** Fixed uuid5 namespace of this importer (random constant, not shared with the seed importer). */
export const MIRROR_NAMESPACE = '6d39c1a0-4f27-4b8e-9a53-0c71e2b5d948';
export const BATCH_PREFIX = 'm9-live-mirror-';
export const PRODUCT_CHUNK = 200;

export const sha256Hex = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');
export const md5Hex = (value: string) => createHash('md5').update(value, 'utf8').digest('hex');
export function uuid5(name: string, namespace: string = MIRROR_NAMESPACE): string {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(name, 'utf8')
    .digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** Ids of every provenance row: uuid5 over the table and the natural key. */
export const mirrorId = (table: string, key: string) => uuid5(`m9-live-mirror:${table}:${key}`);

export interface VendorPlan {
  id: string;
  slug: string;
  name: string;
  description: string;
  contactPrefs: unknown;
}
export interface CategoryPlan {
  id: string;
  slug: string;
  parentSlug: string | null;
  name: string;
  nameEn: string | null;
  roomTypes: string[];
  depth: number;
  sortOrder: number;
}
export interface ProductPlan {
  id: string;
  slug: string;
  kind: 'OBJECT' | 'SURFACE';
  vendorSlug: string;
  categorySlug: string;
  product: Row;
  images: Row[];
  asset: Row | null;
  variants: Row[];
  spec: Row | null;
  /** The `product_opening_specs` row of a door or window product. */
  openingSpec: Row | null;
  provenance: {
    sourceProduct: Row;
    model: Row | null;
    images: Row[];
    textures: Row[];
  } | null;
}
export interface FamilyPlan {
  family: Row;
  members: Row[];
}
export interface SkippedFamily {
  id: string;
  listedMembers: number;
  presentMembers: number;
}
export interface PlanCounts {
  products: { total: number; OBJECT: number; SURFACE: number };
  product_images: number;
  assets_3d: number;
  product_variants: number;
  product_surface_specs: number;
  product_opening_specs: number;
  vendors: number;
  categories: { inTree: number; usedByProducts: number };
  families: { planned: number; members: number; skipped: number };
  provenance: {
    catalog_source_products: number;
    catalog_source_models: number;
    catalog_source_images: number;
    catalog_source_textures: number;
    productsWithoutProvenance: number;
  };
}
export interface MirrorPlan {
  database: string;
  assetBase: string;
  snapshotDigest: string;
  fileSha256: SnapshotData['fileSha256'];
  vendors: VendorPlan[];
  categories: CategoryPlan[];
  products: ProductPlan[];
  families: FamilyPlan[];
  skippedFamilies: SkippedFamily[];
  /** Slugs of products that get no provenance rows (no credit record, e.g. the `renoda-blender` spots). */
  withoutProvenance: string[];
  usedCategorySlugs: string[];
  errors: string[];
  counts: PlanCounts;
  /** sha256 of the canonical plan (target database and asset base included); its first 12 hex is the apply ack. */
  digest: string;
}
export interface PlanOptions {
  database: string;
  /** Origin that replaces `https://assets.renoda.app` in every stored URL. */
  assetBase: string;
}
const MAX_ERRORS = 50;

/** Exactly the live asset origin, or a loopback http(s) origin (a local caching proxy); nothing else. */
export function normaliseAssetBase(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('asset_base_invalid');
  }
  const loopback =
    ['http:', 'https:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !(url.origin === LIVE_ASSET_ORIGIN || loopback)
  )
    throw new Error('asset_base_invalid');
  return url.origin;
}

function flattenCategories(nodes: CategoryNode[], parent: string | null, out: CategoryPlan[]) {
  nodes.forEach((n, index) => {
    out.push({
      id: n.id,
      slug: n.slug,
      parentSlug: parent,
      name: n.name,
      nameEn: n.nameEn,
      roomTypes: n.roomTypes,
      depth: n.depth,
      sortOrder: index,
    });
    flattenCategories(n.children, n.slug, out);
  });
  return out;
}

export function buildPlan(data: SnapshotData, options: PlanOptions): MirrorPlan {
  const assetBase = normaliseAssetBase(options.assetBase);
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < MAX_ERRORS) errors.push(message);
    else if (errors.length === MAX_ERRORS) errors.push('... more errors suppressed');
  };
  const unique = (label: string, values: string[]) => {
    const seen = new Set<string>();
    for (const v of values) {
      if (seen.has(v)) fail(`duplicate ${label}`);
      seen.add(v);
    }
  };

  // Snapshot self-consistency: the list and the detail records describe the same products.
  const detailSlugs = data.details.map((d) => d.detail.slug);
  if (
    data.listSlugs.length !== detailSlugs.length ||
    new Set(data.listSlugs).size !== data.listSlugs.length ||
    data.listSlugs.some((s) => !new Set(detailSlugs).has(s))
  )
    fail('list.jsonl and detail.jsonl do not describe the same slugs');
  if (data.details.some((d) => d.slug !== d.detail.slug))
    fail('detail slug differs from its line slug');

  const categories = flattenCategories(data.categories, null, []);
  const categorySlugs = new Set(categories.map((c) => c.slug));
  unique(
    'category slug',
    categories.map((c) => c.slug),
  );

  const rewrite = (url: string, context: string): string => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      fail(`${context}: url is not absolute`);
      return url;
    }
    if (parsed.origin !== LIVE_ASSET_ORIGIN) {
      fail(`${context}: unexpected host ${parsed.hostname}`);
      return url;
    }
    return `${assetBase}${parsed.pathname}${parsed.search}`;
  };
  const rewriteOpt = (url: string | null, context: string) => (url ? rewrite(url, context) : null);
  const keyOf = (url: string, context: string) => {
    try {
      return new URL(url).pathname.replace(/^\//, '');
    } catch {
      fail(`${context}: url is not absolute`);
      return url;
    }
  };

  const vendors = new Map<string, VendorPlan>();
  const products: ProductPlan[] = [];
  const productIds = new Set(data.details.map((d) => d.detail.id));
  const vendorOfProduct = new Map<string, string>();
  const productKindOf = new Map<string, 'OBJECT' | 'SURFACE'>();
  const familyDtos = new Map<string, NonNullable<DetailRecord['detail']['family']>>();
  const withoutProvenance: string[] = [];

  for (const record of data.details) {
    const d = record.detail;
    const where = `product ${d.slug}`;
    // Vendor (placeholder vendors are created from the first DTO that names them; a later disagreement is an error).
    const seenVendor = vendors.get(d.vendor.slug);
    if (!seenVendor)
      vendors.set(d.vendor.slug, {
        id: d.vendor.id,
        slug: d.vendor.slug,
        name: d.vendor.companyName,
        description: d.vendor.description ?? '',
        contactPrefs: d.vendor.contactPrefs ?? { inquiry: false },
      });
    else if (seenVendor.id !== d.vendor.id)
      fail(`${where}: vendor slug ${d.vendor.slug} has two ids`);
    vendorOfProduct.set(d.id, d.vendor.slug);
    productKindOf.set(d.id, d.kind);

    if (d.isBundle || (d.bundleMembers && d.bundleMembers.length))
      fail(`${where}: bundles are not supported`);
    if (!categorySlugs.has(d.categorySlug))
      fail(`${where}: category ${d.categorySlug} is not in the tree`);
    try {
      assertImportableCategory(d.categorySlug);
    } catch {
      fail(`${where}: category ${d.categorySlug} is reserved`);
    }
    if (d.kind === 'OBJECT' && (!d.asset || d.surface))
      fail(`${where}: an OBJECT needs a GLB asset and no surface`);
    if (d.kind === 'SURFACE' && (d.asset || !d.surface))
      fail(`${where}: a SURFACE needs a surface and no asset`);

    const product: Row = {
      id: d.id,
      kind: d.kind,
      vendor_id: d.vendor.id,
      category_id: null,
      category_slug: d.categorySlug,
      name: d.name,
      slug: d.slug,
      description: d.description,
      price: d.price,
      currency: d.currency,
      width: d.width,
      depth: d.depth,
      height: d.height,
      anchor_type: d.anchorType,
      fixture_type: d.fixtureType,
      materials: d.materials,
      colours: d.colours,
      style_tags: d.styleTags,
      external_url: d.externalUrl,
      average_score: d.averageScore,
      review_count: d.reviewCount,
      status: 'ACTIVE',
      is_bundle: false,
    };
    const images: Row[] = d.images.map((img, index) => ({
      id: img.id,
      product_id: d.id,
      url: rewrite(img.url, `${where} image ${index}`),
      object_key: keyOf(img.url, `${where} image ${index}`),
      width: img.width,
      height: img.height,
      sort_order: index,
    }));
    const a = d.asset;
    const asset: Row | null = a
      ? {
          id: a.id,
          product_id: d.id,
          tier: a.tier,
          source_format: 'GLB',
          glb_object_key: keyOf(a.glbUrl, `${where} glb`),
          glb_url: rewrite(a.glbUrl, `${where} glb`),
          mobile_glb_url: rewriteOpt(a.mobileGlbUrl, `${where} mobile glb`),
          usdz_url: rewriteOpt(a.usdzUrl, `${where} usdz`),
          thumbnail_url: rewriteOpt(a.thumbnailUrl, `${where} thumbnail`),
          triangle_count: a.triangleCount,
          bounds_width: a.boundsWidth,
          bounds_depth: a.boundsDepth,
          bounds_height: a.boundsHeight,
          height_map: a.heightMap ?? null,
          recess_depth: a.recessDepth,
          recess_shape: a.recessShape,
          drape_version: a.drape?.version ?? null,
          drape_side: a.drape?.side ?? null,
          drape_foot: a.drape?.foot ?? null,
          drape_down: a.drape?.down ?? null,
          drape_ref_w: a.drape?.refW ?? null,
          drape_ref_l: a.drape?.refL ?? null,
          fold_glb_url: a.fold ? rewrite(a.fold.glbUrl, `${where} fold glb`) : null,
          fold_mobile_glb_url: a.fold ? rewrite(a.fold.mobileGlbUrl, `${where} fold mobile glb`) : null,
          fold_bounds_width: a.fold?.boundsWidth ?? null,
          fold_bounds_depth: a.fold?.boundsDepth ?? null,
          fold_bounds_height: a.fold?.boundsHeight ?? null,
          fold_triangle_count: a.fold?.triangleCount ?? null,
          fold_file_size: a.fold?.fileSize ?? null,
          version: a.version,
          status: 'VALIDATED',
          is_current: true,
        }
      : null;
    const variants: Row[] = d.variants.map((v) => ({
      id: v.id,
      product_id: d.id,
      name: v.name,
      type: v.type,
      value: /^https?:\/\//.test(v.value)
        ? rewrite(v.value, `${where} variant ${v.name}`)
        : v.value,
      price_delta: v.priceDelta,
      available: v.available,
      sort_order: v.sortOrder,
      sku: v.sku,
      stock: v.stock,
      min_stock: v.minStock,
      lead_time_days: v.leadTimeDays,
    }));
    const s = d.surface;
    const spec: Row | null = s
      ? {
          product_id: d.id,
          targets: s.targets,
          price_unit: s.priceUnit,
          repeat_width: s.repeatWidth,
          repeat_height: s.repeatHeight,
          color_map_url: rewriteOpt(s.colorMapUrl, `${where} color map`),
          normal_map_url: rewriteOpt(s.normalMapUrl, `${where} normal map`),
          roughness_map_url: rewriteOpt(s.roughnessMapUrl, `${where} roughness map`),
          paint_hex: s.paintHex,
          paint_code: s.paintCode,
          coverage_m2_per_litre: s.coverageM2PerLitre,
          coats: s.coats,
          waste_pct: s.wastePct,
          pack_m2: s.packM2,
        }
      : null;

    const o = d.opening;
    // The gate the seed path applies (`openingSpecOf`, packages/catalog-manifest/src/opening.ts): a door/window leaf never goes in
    // without its spec, only those leaves carry one, the type follows the leaf, and the product hangs on a wall.
    const expectedOpening = Object.hasOwn(OPENING_CATEGORY_TYPE, d.categorySlug)
      ? OPENING_CATEGORY_TYPE[d.categorySlug]
      : undefined;
    if (!o && expectedOpening)
      fail(`${where}: a ${d.categorySlug} product needs an opening spec (${expectedOpening})`);
    if (o) {
      if (!expectedOpening)
        fail(`${where}: category ${d.categorySlug} cannot carry an opening spec (only kapi and pencere)`);
      else if (o.openingType !== expectedOpening)
        fail(`${where}: opening type ${o.openingType} does not match category ${d.categorySlug} (${expectedOpening})`);
      if (d.anchorType !== 'WALL') fail(`${where}: an opening product must have a WALL anchor`);
      // clear_* <= outer cannot be a CHECK (it reads products); the vendor API allows 1 mm of float noise.
      if (
        (o.clearWidth !== null && o.clearWidth > d.width + 1e-3) ||
        (o.clearHeight !== null && o.clearHeight > d.height + 1e-3)
      )
        fail(`${where}: opening clear size exceeds the outer size`);
      if (d.kind !== 'OBJECT') fail(`${where}: an opening spec belongs to an OBJECT product`);
      if (o.productId !== d.id) fail(`${where}: opening.productId is not the product id`);
      // The CHECK constraints of product_opening_specs (migration 20261107140000), so a bad row stops here and not mid-apply.
      if (
        (o.clearWidth !== null && o.clearWidth <= 0) ||
        (o.clearHeight !== null && o.clearHeight <= 0) ||
        (o.sillHeight !== null && o.sillHeight < 0) ||
        (o.slideDepth !== null && (o.slideDepth <= 0 || o.slideDepth > 0.3))
      )
        fail(`${where}: opening dimension out of range`);
      if (o.openingType === 'DOOR' && o.sillHeight !== null && o.sillHeight !== 0)
        fail(`${where}: a door opening needs a sill height of 0 or null`);
      if (o.operation !== 'SLIDING' && (o.slideDepth !== null || o.stackHint !== null))
        fail(`${where}: slide depth and stack hint belong to a SLIDING opening`);
    }
    const openingSpec: Row | null = o
      ? {
          product_id: d.id,
          opening_type: o.openingType,
          operation: o.operation,
          clear_width: o.clearWidth,
          clear_height: o.clearHeight,
          sill_height: o.sillHeight,
          slide_depth: o.slideDepth,
          stack_hint: o.stackHint,
        }
      : null;

    const provenance =
      d.kind === 'OBJECT' ? objectProvenance(record, fail) : surfaceProvenance(record, fail);
    if (!provenance) withoutProvenance.push(d.slug);
    if (d.family) familyDtos.set(d.family.id, d.family);
    products.push({
      id: d.id,
      slug: d.slug,
      kind: d.kind,
      vendorSlug: d.vendor.slug,
      categorySlug: d.categorySlug,
      product,
      images,
      asset,
      variants,
      spec,
      openingSpec,
      provenance,
    });
  }
  products.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  unique(
    'product id',
    products.map((p) => p.id),
  );
  unique(
    'product slug',
    products.map((p) => p.slug),
  );
  unique(
    'image id',
    products.flatMap((p) => p.images.map((i) => String(i.id))),
  );
  unique(
    'asset id',
    products.flatMap((p) => (p.asset ? [String(p.asset.id)] : [])),
  );
  unique(
    'variant id',
    products.flatMap((p) => p.variants.map((v) => String(v.id))),
  );
  const prov = products.flatMap((p) => (p.provenance ? [p.provenance] : []));
  unique(
    'source product key',
    prov.map((x) => `${x.sourceProduct.source}|${x.sourceProduct.product_key}`),
  );
  unique(
    'model key',
    prov.flatMap((x) => (x.model ? [String(x.model.model_key)] : [])),
  );
  unique(
    'source image',
    prov.flatMap((x) => x.images.map((i) => `${i.source_model_id}|${i.sha256}`)),
  );
  unique(
    'texture slot',
    prov.flatMap((x) =>
      x.textures.map((t) => `${t.source_product_id}|${t.slot}|${t.variant_key ?? ''}`),
    ),
  );

  // Families: only when every listed member is in the snapshot (an incomplete family would violate the member guards).
  const families: FamilyPlan[] = [];
  const skippedFamilies: SkippedFamily[] = [];
  for (const dto of [...familyDtos.values()].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const present = dto.members.filter((m) => productIds.has(m.productId));
    const vendorSlugs = new Set(present.map((m) => vendorOfProduct.get(m.productId)));
    if (present.length !== dto.members.length || dto.members.length < 2) {
      skippedFamilies.push({
        id: dto.id,
        listedMembers: dto.members.length,
        presentMembers: present.length,
      });
      continue;
    }
    if (
      vendorSlugs.size !== 1 ||
      present.some((m) => productKindOf.get(m.productId) !== 'OBJECT')
    ) {
      fail(`family ${dto.id}: members must be OBJECT products of one vendor`);
      continue;
    }
    const badMember = dto.members.find(
      (m) =>
        m.label.trim() !== m.label ||
        m.label.length > 40 ||
        (m.colourHex !== null && !['COLOUR', 'COLOUR_SIZE'].includes(m.axis)),
    );
    if (badMember) {
      fail(`family ${dto.id}: member label or colour is not valid for its axis`);
      continue;
    }
    if (new Set(dto.members.map((m) => m.label)).size !== dto.members.length) {
      fail(`family ${dto.id}: duplicate member labels`);
      continue;
    }
    const vendor = vendors.get([...vendorSlugs][0]!)!;
    families.push({
      family: { id: dto.id, vendor_id: vendor.id },
      members: dto.members.map((m, index) => ({
        product_id: m.productId,
        family_id: dto.id,
        label: m.label,
        axis: m.axis,
        colour_hex: m.colourHex,
        is_default: index === 0,
        sort_order: index,
      })),
    });
  }

  const usedCategorySlugs = [...new Set(products.map((p) => p.categorySlug))].sort();
  const counts = countsOf(
    products,
    categories,
    usedCategorySlugs,
    vendors.size,
    families,
    skippedFamilies,
    withoutProvenance,
  );
  const base = {
    database: options.database,
    assetBase,
    snapshotDigest: data.digest,
    fileSha256: data.fileSha256,
    vendors: [...vendors.values()].sort((x, y) => (x.slug < y.slug ? -1 : 1)),
    categories,
    products,
    families,
    skippedFamilies,
    withoutProvenance: withoutProvenance.sort(),
    usedCategorySlugs,
    errors,
    counts,
  };
  return { ...base, digest: planDigest(base) };
}

function countsOf(
  products: ProductPlan[],
  categories: CategoryPlan[],
  used: string[],
  vendors: number,
  families: FamilyPlan[],
  skipped: SkippedFamily[],
  without: string[],
): PlanCounts {
  const prov = products.flatMap((p) => (p.provenance ? [p.provenance] : []));
  return {
    products: {
      total: products.length,
      OBJECT: products.filter((p) => p.kind === 'OBJECT').length,
      SURFACE: products.filter((p) => p.kind === 'SURFACE').length,
    },
    product_images: products.reduce((n, p) => n + p.images.length, 0),
    assets_3d: products.filter((p) => p.asset).length,
    product_variants: products.reduce((n, p) => n + p.variants.length, 0),
    product_surface_specs: products.filter((p) => p.spec).length,
    product_opening_specs: products.filter((p) => p.openingSpec).length,
    vendors,
    categories: { inTree: categories.length, usedByProducts: used.length },
    families: {
      planned: families.length,
      members: families.reduce((n, f) => n + f.members.length, 0),
      skipped: skipped.length,
    },
    provenance: {
      catalog_source_products: prov.length,
      catalog_source_models: prov.filter((x) => x.model).length,
      catalog_source_images: prov.reduce((n, x) => n + x.images.length, 0),
      catalog_source_textures: prov.reduce((n, x) => n + x.textures.length, 0),
      productsWithoutProvenance: without.length,
    },
  };
}

type Fail = (message: string) => void;

/** OBJECT: one source product, one model and one source image per product image (spec section 3). */
function objectProvenance(record: DetailRecord, fail: Fail): ProductPlan['provenance'] {
  const d = record.detail;
  const { models, textures } = record.credits;
  if (!models.length) {
    if (textures.length) fail(`product ${d.slug}: an object with texture credits is not supported`);
    return null;
  }
  if (models.length !== 1) {
    fail(`product ${d.slug}: expected one model credit, found ${models.length}`);
    return null;
  }
  if (textures.length) fail(`product ${d.slug}: an object with texture credits is not supported`);
  const credit: ModelCreditDto = models[0]!;
  if (credit.images.length !== d.images.length)
    fail(`product ${d.slug}: ${credit.images.length} image credits for ${d.images.length} images`);
  const spId = mirrorId('catalog_source_products', d.id);
  const modelId = mirrorId('catalog_source_models', d.id);
  const creditSha = sha256Hex(canonical(credit));
  const asset = d.asset!;
  return {
    sourceProduct: {
      id: spId,
      source: credit.source,
      product_key: `${credit.source}:family:${md5Hex(d.id)}`,
      product_id: d.id,
      record_sha256: sha256Hex(canonical({ credit })),
    },
    model: {
      id: modelId,
      source_product_id: spId,
      product_id: d.id,
      model_key: `live-mirror:${d.id}`,
      upstream_item_id: null,
      asset_id: asset.id,
      category_slug: d.categorySlug,
      mount: d.anchorType.toLowerCase(),
      record_sha256: creditSha,
      private_name: null,
      licence: { model: { sourceUrl: credit.sourceUrl }, generator: credit.generator },
      attribution: credit.attribution,
      licence_id: credit.licenceId,
      licence_url: credit.licenceUrl,
      author: credit.author,
      changes: credit.changes,
      photo_provenance: credit.photo
        ? {
            author: credit.photo.author,
            licenceId: credit.photo.licenceId,
            sourceUrl: credit.photo.sourceUrl,
            changes: credit.photo.changes,
          }
        : null,
      scale_evidence: 'live-mirror: not recorded in the public DTO',
      derivation: {},
    },
    images: credit.images.slice(0, d.images.length).map((c, index) => {
      const dto = d.images[index]!;
      return {
        id: mirrorId('catalog_source_images', dto.id),
        source_model_id: modelId,
        sha256: sha256Hex(dto.url),
        role: c.role,
        product_image_id: dto.id,
        licence: { id: c.licenceId, termsUrl: c.licenceUrl, attribution: c.attribution },
        author: c.author,
        source_url: c.sourceUrl,
        changes: c.changes,
      };
    }),
    textures: [],
  };
}

/** SURFACE: one source product (paints under `renoda-paint`) and one row per texture credit with a positional `variant_key`. */
function surfaceProvenance(record: DetailRecord, fail: Fail): ProductPlan['provenance'] {
  const d = record.detail;
  const surface = d.surface!;
  const { models, textures } = record.credits;
  if (models.length) fail(`product ${d.slug}: a surface with a model credit is not supported`);
  const source = surface.paintHex
    ? 'renoda-paint'
    : (textures.find((t) => t.slot === 'color') ?? textures[0])?.source;
  if (!source) {
    fail(`product ${d.slug}: a surface without any credit`);
    return null;
  }
  const spId = mirrorId('catalog_source_products', d.id);
  const mapUrl = {
    color: surface.colorMapUrl,
    normal: surface.normalMapUrl,
    roughness: surface.roughnessMapUrl,
  };
  const seen = new Map<string, number>();
  return {
    sourceProduct: {
      id: spId,
      source,
      product_key: `${source}:${md5Hex(d.id)}`,
      product_id: d.id,
      record_sha256: sha256Hex(canonical({ textures, surface })),
    },
    model: null,
    images: [],
    textures: textures.map((t) => {
      const index = seen.get(t.slot) ?? 0;
      seen.set(t.slot, index + 1);
      const variantKey = index === 0 ? null : `v${index}`;
      let assetId: string;
      try {
        const url = new URL(t.sourceUrl);
        assetId = url.searchParams.get('id') ?? url.pathname.split('/').filter(Boolean).pop() ?? '';
      } catch {
        assetId = '';
      }
      if (!assetId) fail(`product ${d.slug}: texture credit without an asset id`);
      return {
        id: mirrorId('catalog_source_textures', `${spId}:${t.slot}:${variantKey ?? ''}`),
        source_product_id: spId,
        slot: t.slot,
        variant_key: variantKey,
        shared: true,
        sha256: sha256Hex(mapUrl[t.slot] ?? t.sourceUrl),
        object_key: null,
        product_image_id: null,
        source: t.source,
        asset_id: assetId,
        licence_id: t.licenceId,
        licence_url: t.licenceUrl,
        author: t.author,
        source_url: t.sourceUrl,
        changes: t.changes,
      };
    }),
  };
}

/** Deterministic: every section in a fixed order, keys sorted by `canonical`. */
function planDigest(plan: Omit<MirrorPlan, 'digest'>): string {
  const hash = createHash('sha256');
  const add = (label: string, value: unknown) => hash.update(`${label}\n${canonical(value)}\n`);
  add('header', {
    database: plan.database,
    assetBase: plan.assetBase,
    snapshot: plan.snapshotDigest,
    errors: plan.errors,
  });
  add('vendors', plan.vendors);
  add('categories', plan.categories);
  for (const p of plan.products) add('product', p);
  for (const f of plan.families) add('family', f);
  add('skipped', plan.skippedFamilies);
  return hash.digest('hex');
}

/** The `catalog_import_batches` row (spec section 3). Hash columns all satisfy `^[a-f0-9]{64}$`. */
export function batchRow(plan: MirrorPlan, toolCommit: string): Row {
  return {
    id: `${BATCH_PREFIX}${plan.snapshotDigest.slice(0, 12)}`,
    kind: 'BULK_ABO',
    status: 'APPLIED',
    profile: 'm9-live-mirror',
    tool_commit: toolCommit,
    plan_sha256: plan.digest,
    upload_plan_sha256: sha256Hex('m9-live-mirror:no-upload'),
    manifests_sha256: plan.snapshotDigest,
    registry_sha256: plan.fileSha256.categories,
    report_sha256: sha256Hex(canonical(plan.counts)),
    selection_sha256: sha256Hex(plan.products.map((p) => p.id).join('\n')),
    metadata_sha256: null,
    counts: plan.counts,
  };
}
export const batchIdOf = (plan: Pick<MirrorPlan, 'snapshotDigest'>) =>
  `${BATCH_PREFIX}${plan.snapshotDigest.slice(0, 12)}`;
export const ackOf = (digest: string) => digest.slice(0, 12);
