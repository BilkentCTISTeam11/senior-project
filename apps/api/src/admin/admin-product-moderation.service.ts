import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { surfaceCategoryEligibleSql } from '../catalog/surface-readiness';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';

/** A11 "Kalite kontrol listesi": six automatic checks; the failed ones make the risk level. */
export const PRODUCT_CHECKS = ['images', 'description', 'dimensions', 'materials', 'category', 'placement'] as const;
export type ProductCheck = (typeof PRODUCT_CHECKS)[number];
export type Risk = 'LOW' | 'MEDIUM' | 'HIGH';

export const MIN_IMAGES = 3;
export const MIN_DESCRIPTION = 120;
/** Products are measured in metres (CON-07); anything over 10 m is almost always a unit error. */
export const MAX_DIMENSION_M = 10;

export type QueueView = 'queue' | 'taken_down';

export interface QueueFilter {
  /** `any`: no queue condition (one product's checks for A11). */
  view: QueueView | 'any';
  productId?: string;
  kind?: 'new' | 'update';
  risk?: 'high';
  q?: string;
  vendorId?: string;
}

export interface QueueRow {
  id: string;
  name: string;
  slug: string;
  vendor: { id: string; companyName: string };
  category: { id: string; name: string };
  kind: 'NEW' | 'UPDATE';
  /** CV2-03r: a SURFACE is checked with its own meaning of the size/material/placement checks (n/a ones always pass). */
  productKind: 'OBJECT' | 'SURFACE';
  risk: Risk;
  failedChecks: ProductCheck[];
  hasModel: boolean;
  contentUpdatedAt: Date;
  moderatedAt: Date | null;
  takenDownAt: Date | null;
  takedownReason: string | null;
}

interface RawRow {
  id: string;
  name: string;
  slug: string;
  vendor_id: string;
  company_name: string;
  category_id: string;
  category_name: string;
  content_updated_at: Date;
  moderated_at: Date | null;
  moderated_version: number | null;
  taken_down_at: Date | null;
  takedown_reason: string | null;
  product_kind: 'OBJECT' | 'SURFACE';
  images_ok: boolean;
  description_ok: boolean;
  dimensions_ok: boolean;
  materials_ok: boolean;
  category_ok: boolean;
  placement_ok: boolean;
  has_model: boolean;
  failed: number;
}

/** `high`: the failed-check count that makes a listing high risk (A18 setting risk.highFailedChecks). */
export const riskOf = (failed: number, high: number): Risk => (failed >= high ? 'HIGH' : failed >= 1 ? 'MEDIUM' : 'LOW');

/**
 * A10/A11 post-publication product review (decision K2). The queue holds live products that were never
 * reviewed or whose content changed after the last review: a trigger bumps `content_version` on content edits
 * only (views and ratings do not count) and a review stores the version it saw. Versions, not timestamps, so
 * the API and database clocks never have to agree. Checks, risk, filters, counts and paging run in SQL.
 */
@Injectable()
export class AdminProductModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  private base(filter: QueueFilter, high: number): Prisma.Sql {
    const q = filter.q?.trim();
    return Prisma.sql`
      WITH checked AS (
        SELECT p.id, p.name, p.slug, p.vendor_id, v.company_name, p.category_id, c.name AS category_name,
               p.content_updated_at, p.moderated_at, p.moderated_version, p.taken_down_at, p.takedown_reason, p.kind AS product_kind,
               (SELECT count(*) FROM product_images i WHERE i.product_id = p.id) >= (CASE WHEN p.kind = 'SURFACE' THEN 1 ELSE ${MIN_IMAGES} END) AS images_ok,
               char_length(p.description) >= ${MIN_DESCRIPTION} AS description_ok,
               -- A SURFACE has placeholder dimensions: its "size" is the repeat tile and its price (surface readiness, CV2-03r).
               (CASE WHEN p.kind = 'SURFACE'
                     THEN p.price > 0 AND COALESCE(s.repeat_width BETWEEN 0.05 AND 5 AND s.repeat_height BETWEEN 0.05 AND 5 AND s.coats BETWEEN 1 AND 3, false)
                     ELSE p.width > 0 AND p.depth > 0 AND p.height > 0 AND
                          p.width <= ${MAX_DIMENSION_M} AND p.depth <= ${MAX_DIMENSION_M} AND p.height <= ${MAX_DIMENSION_M} END) AS dimensions_ok,
               (p.kind = 'SURFACE' OR cardinality(p.materials) > 0) AS materials_ok,
               (CASE WHEN p.kind = 'SURFACE'
                     THEN ${surfaceCategoryEligibleSql(Prisma.sql`p.category_id`)}
                     ELSE c.status = 'ACTIVE' AND NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) END) AS category_ok,
               (p.kind = 'SURFACE' OR r.category_id IS NULL OR cardinality(r.allowed_anchors) = 0 OR p.anchor_type = ANY (r.allowed_anchors)) AS placement_ok,
               EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED') AS has_model
          FROM products p
          JOIN vendor_profiles v ON v.id = p.vendor_id
          JOIN categories c ON c.id = p.category_id
          LEFT JOIN category_placement_rules r ON r.category_id = p.category_id
          LEFT JOIN product_surface_specs s ON s.product_id = p.id
         WHERE p.deleted_at IS NULL
           ${
             filter.view === 'any'
               ? Prisma.empty
               : filter.view === 'taken_down'
               ? Prisma.sql`AND p.taken_down_at IS NOT NULL`
               : Prisma.sql`AND p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND v.status = 'APPROVED'
                            AND (p.moderated_version IS NULL OR p.moderated_version < p.content_version)`
           }
           ${filter.kind === 'new' ? Prisma.sql`AND p.moderated_version IS NULL` : Prisma.empty}
           ${filter.kind === 'update' ? Prisma.sql`AND p.moderated_version IS NOT NULL` : Prisma.empty}
           ${filter.vendorId ? Prisma.sql`AND p.vendor_id = ${filter.vendorId}` : Prisma.empty}
           ${filter.productId ? Prisma.sql`AND p.id = ${filter.productId}` : Prisma.empty}
           ${q ? Prisma.sql`AND (p.name ILIKE ${`%${q}%`} OR v.company_name ILIKE ${`%${q}%`} OR p.sku ILIKE ${`%${q}%`})` : Prisma.empty}
      ), scored AS (
        SELECT *, ((NOT images_ok)::int + (NOT description_ok)::int + (NOT dimensions_ok)::int +
                   (NOT materials_ok)::int + (NOT category_ok)::int + (NOT placement_ok)::int) AS failed
          FROM checked
      )
      SELECT * FROM scored ${filter.risk === 'high' ? Prisma.sql`WHERE failed >= ${high}` : Prisma.empty}`;
  }

  async list(filter: QueueFilter, take: number, skip: number): Promise<{ items: QueueRow[]; total: number }> {
    const high = await this.settings.get('risk.highFailedChecks');
    const order = filter.view === 'taken_down' ? Prisma.sql`taken_down_at DESC, id` : Prisma.sql`content_updated_at ASC, id`;
    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<RawRow[]>`SELECT * FROM (${this.base(filter, high)}) AS q ORDER BY ${order} LIMIT ${take} OFFSET ${skip}`,
      this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM (${this.base(filter, high)}) AS q`,
    ]);
    return { items: rows.map((r) => toRow(r, high)), total: count[0]?.n ?? 0 };
  }

  /** One product's checks (A11), using the same SQL as the queue. */
  async checks(productId: string): Promise<QueueRow | null> {
    const high = await this.settings.get('risk.highFailedChecks');
    const rows = await this.prisma.$queryRaw<RawRow[]>`SELECT * FROM (${this.base({ view: 'any', productId }, high)}) AS q`;
    return rows[0] ? toRow(rows[0], high) : null;
  }

  /** Counters for the A10 filter chips. */
  async counts(): Promise<{ queue: number; new: number; update: number; highRisk: number; takenDown: number }> {
    const [queue, fresh, update, high, down] = await Promise.all([
      this.count({ view: 'queue' }),
      this.count({ view: 'queue', kind: 'new' }),
      this.count({ view: 'queue', kind: 'update' }),
      this.count({ view: 'queue', risk: 'high' }),
      this.count({ view: 'taken_down' }),
    ]);
    return { queue, new: fresh, update, highRisk: high, takenDown: down };
  }

  private async count(filter: QueueFilter): Promise<number> {
    const high = await this.settings.get('risk.highFailedChecks');
    const rows = await this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM (${this.base(filter, high)}) AS q`;
    return rows[0]?.n ?? 0;
  }
}

function toRow(r: RawRow, high: number): QueueRow {
  const ok: Record<ProductCheck, boolean> = {
    images: r.images_ok,
    description: r.description_ok,
    dimensions: r.dimensions_ok,
    materials: r.materials_ok,
    category: r.category_ok,
    placement: r.placement_ok,
  };
  const failedChecks = PRODUCT_CHECKS.filter((c) => !ok[c]);
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    vendor: { id: r.vendor_id, companyName: r.company_name },
    category: { id: r.category_id, name: r.category_name },
    kind: r.moderated_version === null ? 'NEW' : 'UPDATE',
    productKind: r.product_kind,
    risk: riskOf(failedChecks.length, high),
    failedChecks,
    hasModel: r.has_model,
    contentUpdatedAt: r.content_updated_at,
    moderatedAt: r.moderated_at,
    takenDownAt: r.taken_down_at,
    takedownReason: r.takedown_reason,
  };
}
