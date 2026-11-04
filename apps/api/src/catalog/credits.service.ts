import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  creditLine,
  CREDIT_SOURCES,
  isCreditSource,
  licenceName,
  safeHttpUrl,
  toImageCredit,
  toModelCredit,
  toPhotoCredit,
  toTextureCredit,
  toTextureCreditGroup,
  TEXTURE_CREDIT_SOURCE_IDS,
  type CreditSource,
  type ImageCredit,
  type ImageCreditRow,
  type ModelCredit,
  type ModelCreditRow,
  type TextureCredit,
  type TextureCreditGroup,
  type TextureCreditRow,
} from './credits';
import { PUBLIC_WHERE } from './products.service';
import { redirectedProductId } from './slug-redirect';

export interface CreditGroup {
  source: CreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  productCount: number;
}

export type CreditItem = Omit<ModelCredit, 'images'> & { productSlug: string; productName: string };

export interface CatalogCredits {
  groups: CreditGroup[];
  /** CV2-16b1a: texture licences (credited sources only); `groups` stays models only. */
  textureGroups: TextureCreditGroup[];
  items: CreditItem[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * The model columns read for a credit line. An explicit list on purpose: the licence JSON also carries the appearance
 * attestation and receipts, and `private_name`, `record_sha256`, `derivation` and `scale_evidence` are never public.
 * The provenance tables are read with raw SQL so the credit surface does not depend on the generated client revision.
 * TODO: switch to typed Prisma queries once the client has been regenerated past migration 20261028090000.
 * The stored free-text `attribution` is deliberately not read (see `creditLine`).
 */
const MODEL_CREDIT_COLUMNS = Prisma.sql`
  sp.source, sm.licence_id, sm.licence_url, sm.author, sm.changes,
  sm.licence #>> '{model,sourceUrl}' AS source_url,
  sm.licence #>> '{generator,name}' AS generator_name,
  sm.licence #>> '{generator,termsUrl}' AS generator_terms_url,
  sm.photo_provenance ->> 'author' AS photo_author,
  sm.photo_provenance ->> 'licenceId' AS photo_licence_id,
  sm.photo_provenance ->> 'sourceUrl' AS photo_source_url,
  sm.photo_provenance ->> 'changes' AS photo_changes`;

/**
 * A model row names its own product (`sm.product_id`, CV2-05v-6a): the anchor model its anchor, an attached family sibling
 * its sibling. Joining through the source product instead would show the anchor page every sibling's credit and the
 * sibling page none (CC BY attribution). `sp` is still the source product (source name, family key).
 */
const PUBLIC_PROVENANCE_FROM = Prisma.sql`
  FROM catalog_source_models sm
  JOIN catalog_source_products sp ON sp.id = sm.source_product_id
  JOIN products p ON p.id = sm.product_id
  JOIN vendor_profiles v ON v.id = p.vendor_id`;

/** CV2-16b1a: texture provenance of a surface product; only the credited sources are ever read. */
const CREDITED_TEXTURE_SOURCES = Prisma.sql`st.source IN (${Prisma.join(TEXTURE_CREDIT_SOURCE_IDS)})`;
const TEXTURE_CREDIT_COLUMNS = Prisma.sql`
  st.source, st.slot, st.licence_id, st.licence_url, st.author, st.source_url, st.changes`;

@Injectable()
export class CreditsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Credit lines of one publicly visible product. A product without import provenance has none (`models: []`). */
  async forProduct(slug: string): Promise<{
    productSlug: string;
    productName: string;
    models: ModelCredit[];
    textures: TextureCredit[];
  }> {
    // CV2-17 §5.1: the live slug first; else a former slug resolves to its product under the same PUBLIC_WHERE (200 with the
    // canonical `productSlug`). A hidden target is 404 like an unknown slug.
    const visibleBy = (match: Prisma.Sql) =>
      this.prisma.$queryRaw<{ id: string; slug: string; name: string }[]>(Prisma.sql`
        SELECT p.id, p.slug, p.name FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
        WHERE ${match} AND ${PUBLIC_WHERE}`);
    let product = (await visibleBy(Prisma.sql`p.slug = ${slug}`))[0];
    if (!product) {
      const id = await redirectedProductId(this.prisma, slug);
      if (id) product = (await visibleBy(Prisma.sql`p.id = ${id}`))[0];
    }
    if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });

    const [rows, textureRows] = await Promise.all([
      this.prisma.$queryRaw<(ModelCreditRow & { model_id: string })[]>(Prisma.sql`
        SELECT sm.id AS model_id, ${MODEL_CREDIT_COLUMNS}
        ${PUBLIC_PROVENANCE_FROM}
        WHERE p.id = ${product.id}
        ORDER BY sm.model_key`),
      this.prisma.$queryRaw<TextureCreditRow[]>(Prisma.sql`
        SELECT ${TEXTURE_CREDIT_COLUMNS}
        FROM catalog_source_textures st
        JOIN catalog_source_products sp ON sp.id = st.source_product_id
        WHERE sp.product_id = ${product.id} AND ${CREDITED_TEXTURE_SOURCES}
        ORDER BY st.source, st.slot, st.id`),
    ]);
    const imageRows = rows.length
      ? await this.prisma.$queryRaw<(ImageCreditRow & { model_id: string })[]>(Prisma.sql`
          SELECT si.source_model_id AS model_id, si.role, si.licence ->> 'id' AS licence_id,
                 si.licence ->> 'termsUrl' AS licence_url, si.licence ->> 'attribution' AS attribution,
                 si.author, si.source_url, si.changes
          FROM catalog_source_images si JOIN product_images pi ON pi.id = si.product_image_id
          WHERE si.source_model_id IN (${Prisma.join(rows.map((r) => r.model_id))})
          ORDER BY pi.sort_order, pi.id`)
      : [];
    const imagesByModel = new Map<string, ImageCredit[]>();
    for (const row of imageRows) {
      const list = imagesByModel.get(row.model_id) ?? [];
      list.push(toImageCredit(row));
      imagesByModel.set(row.model_id, list);
    }
    const models = rows
      .map((row) => toModelCredit(row, imagesByModel.get(row.model_id) ?? []))
      .filter((m): m is ModelCredit => m !== null);
    const textures = textureRows.map(toTextureCredit).filter((c): c is TextureCredit => c !== null);
    return { productSlug: product.slug, productName: product.name, models, textures };
  }

  /** Licence summary plus one page of per-product credits over the publicly visible catalogue. */
  async catalog(query: {
    source?: CreditSource;
    page?: number;
    pageSize?: number;
  }): Promise<CatalogCredits> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    // CV2-16c1: only credited model sources count and page (Renoda's own CC0 output, e.g. `renoda-blender`, is never credited, so it must not
    // inflate `total` or leave holes in a page that `toModelCredit` would drop).
    const filter = query.source
      ? Prisma.sql`AND sp.source = ${query.source}`
      : Prisma.sql`AND sp.source IN (${Prisma.join([...CREDIT_SOURCES])})`;

    const [groupRows, countRows, itemRows, textureGroupRows] = await Promise.all([
      this.prisma.$queryRaw<
        {
          source: string;
          licence_id: string;
          licence_url: string;
          author: string;
          generator_name: string | null;
          product_count: bigint;
        }[]
      >(Prisma.sql`
        SELECT sp.source, sm.licence_id, sm.licence_url, min(sm.author) AS author,
               min(sm.licence #>> '{generator,name}') AS generator_name, count(DISTINCT p.id)::bigint AS product_count
        ${PUBLIC_PROVENANCE_FROM}
        WHERE ${PUBLIC_WHERE}
        GROUP BY sp.source, sm.licence_id, sm.licence_url
        ORDER BY sp.source, sm.licence_id, sm.licence_url`),
      this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
        SELECT count(*)::bigint AS count ${PUBLIC_PROVENANCE_FROM} WHERE ${PUBLIC_WHERE} ${filter}`),
      this.prisma.$queryRaw<
        (ModelCreditRow & { product_slug: string; product_name: string })[]
      >(Prisma.sql`
        SELECT p.slug AS product_slug, p.name AS product_name, ${MODEL_CREDIT_COLUMNS}
        ${PUBLIC_PROVENANCE_FROM}
        WHERE ${PUBLIC_WHERE} ${filter}
        ORDER BY sp.source, p.name, p.slug, sm.model_key
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
      this.prisma.$queryRaw<
        { source: string; licence_id: string; product_count: bigint }[]
      >(Prisma.sql`
        SELECT st.source, st.licence_id, count(DISTINCT p.id)::bigint AS product_count
        FROM catalog_source_textures st
        JOIN catalog_source_products sp ON sp.id = st.source_product_id
        JOIN products p ON p.id = sp.product_id
        JOIN vendor_profiles v ON v.id = p.vendor_id
        WHERE ${PUBLIC_WHERE} AND ${CREDITED_TEXTURE_SOURCES}
        GROUP BY st.source, st.licence_id
        ORDER BY st.source, st.licence_id`),
    ]);

    const groups: CreditGroup[] = [];
    for (const g of groupRows) {
      if (!isCreditSource(g.source)) continue;
      groups.push({
        source: g.source,
        licenceId: g.licence_id,
        licenceName: licenceName(g.licence_id),
        licenceUrl: safeHttpUrl(g.licence_url),
        author: g.author,
        attribution: creditLine({ author: g.author, generatorName: g.generator_name }),
        productCount: Number(g.product_count),
      });
    }
    const items: CreditItem[] = [];
    for (const row of itemRows) {
      const model = toModelCredit(row, []);
      if (!model) continue;
      const { images: _images, ...credit } = model;
      items.push({
        ...credit,
        photo: toPhotoCredit(row),
        productSlug: row.product_slug,
        productName: row.product_name,
      });
    }
    const textureGroups = textureGroupRows
      .map(toTextureCreditGroup)
      .filter((g): g is TextureCreditGroup => g !== null);
    return {
      groups,
      textureGroups,
      items,
      page,
      pageSize,
      total: Number(countRows[0]?.count ?? 0),
    };
  }
}
