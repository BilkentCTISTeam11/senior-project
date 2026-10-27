import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { type Request } from 'express';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { Prisma, type SurfaceTarget } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantService } from '../tenancy/tenant.service';
import { isSkuConflict } from '../vendor/sku';
import {
  type AdminSurfaceProductQueryDto,
  type CreateSurfaceProductDto,
  type ReviewSurfaceProductDto,
  type SurfaceProductQueryDto,
  type UpdateSurfaceProductDto,
} from './dto/surface-product.dto';
import {
  type AdminSurfaceProductPageResponseDto,
  type AdminSurfaceProductResponseDto,
  type SurfaceProductPageResponseDto,
  type SurfaceProductResponseDto,
} from './dto/surface-product.response';
import { assertSkuFree, SKU_TAKEN, withFreshSlug } from './product-identity';
import { canonicalSurfaceTargets, surfaceDraftReadiness } from './surface-readiness';

/** Canonical root of the surface taxonomy. A missing root fails closed; nothing here creates or renames it. */
export const SURFACE_ROOT_SLUG = 'yuzey-malzemeleri';
/** Database lock wait; strictly below WRITE_TX.timeout so the lock timeout (55P03), not Prisma's expiry (P2028), decides. */
export const SURFACE_LOCK_TIMEOUT = '3s';
const LOCK_TIMEOUT = Prisma.sql`SET LOCAL lock_timeout = '3s'`;
/** Authoring transactions: bounded wait for a connection and a total budget well above the lock timeout. */
export const SURFACE_WRITE_TX = { timeout: 15_000, maxWait: 5_000 } as const;
const REPEATABLE_READ = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } as const;

/** A Prisma client or an interactive-transaction client. */
type Db = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw' | 'product' | 'productSurfaceProfile'>;

/** One coherent snapshot row: product + profile + category eligibility + vendor status. */
interface SurfaceRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  vendor_id: string;
  category_id: string;
  category_slug: string;
  category_name: string;
  price: number;
  brand: string | null;
  sku: string | null;
  targets: string[];
  created_at: Date;
  updated_at: Date;
  content_version: number;
  moderated_version: number | null;
  moderated_at: Date | null;
  moderated_by_id: string | null;
  vendor_status: string;
  category_eligible: boolean;
}

interface LockedRow {
  id: string;
  vendor_id: string;
  kind: string;
  status: string;
  deleted_at: Date | null;
  content_version: number;
  moderated_version: number | null;
  name: string;
  description: string;
  price: number;
  brand: string | null;
  sku: string | null;
  category_id: string;
}

/**
 * Category eligibility, judged in one SQL statement (never with category row locks: the category rename trigger locks
 * categories before products, the reverse of the authoring order). Eligible means: the node is a strict descendant of
 * the canonical root, the node and every ancestor are ACTIVE, there is no cycle, and the node has no children.
 */
function categoryEligibleSql(categoryId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    WITH RECURSIVE chain(id, parent_id, slug, status, hops, path) AS (
      SELECT c.id, c.parent_id, c.slug, c.status::text, 0, ARRAY[c.id]
        FROM categories c WHERE c.id = ${categoryId}
      UNION ALL
      SELECT c.id, c.parent_id, c.slug, c.status::text, chain.hops + 1, chain.path || c.id
        FROM chain JOIN categories c ON c.id = chain.parent_id
       WHERE NOT (c.id = ANY (chain.path))
    )
    SELECT EXISTS (SELECT 1 FROM chain WHERE slug = ${SURFACE_ROOT_SLUG} AND hops > 0)
       AND NOT EXISTS (SELECT 1 FROM chain WHERE status <> 'ACTIVE')
       AND NOT EXISTS (SELECT 1 FROM chain ch JOIN categories up ON up.id = ch.parent_id WHERE up.id = ANY (ch.path))
       AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = ${categoryId})
  )`;
}

const PROJECTION = Prisma.sql`
  p.id, p.slug, p.name, p.description, p.vendor_id, p.category_id, c.slug AS category_slug, c.name AS category_name,
  p.price::float8 AS price, p.brand, p.sku, sp.targets::text[] AS targets, p.created_at, p.updated_at,
  p.content_version, p.moderated_version, p.moderated_at, p.moderated_by_id, v.status::text AS vendor_status,
  ${categoryEligibleSql(Prisma.raw('p.category_id'))} AS category_eligible`;
const FROM = Prisma.sql`FROM products p
  JOIN product_surface_profiles sp ON sp.product_id = p.id
  JOIN categories c ON c.id = p.category_id
  JOIN vendor_profiles v ON v.id = p.vendor_id`;
/** Admitted rows only: SURFACE and not deleted. DRAFT is the only live status the database admits. */
const LIVE = Prisma.sql`p.kind = 'SURFACE' AND p.deleted_at IS NULL`;

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
const cents = (value: number): number => Math.round(value * 100);
const blank = (value: string | undefined): string | null | undefined => (value === undefined ? undefined : value === '' ? null : value);

/** A lock wait that exceeded the bounded lock_timeout of an authoring transaction. */
function isLockTimeout(error: unknown): boolean {
  // lock_not_available (55P03) and deadlock_detected (40P01): both mean "someone else holds the draft", retryable.
  // Only a fixed set of fields is read (no serialisation of arbitrary metadata, so a cyclic graph or a BigInt cannot throw),
  // the walk is bounded and cycle-safe, and SQLSTATEs are taken from exact code fields, not from free text.
  const RETRYABLE = new Set(['55P03', '40P01']);
  const PHRASE = /canceling statement due to lock timeout|deadlock detected|could not obtain lock on row|Code: `(?:55P03|40P01)`/i;
  const seen = new Set<object>();
  const text = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 1000) : '');
  const visit = (value: unknown, depth: number): boolean => {
    if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return false;
    seen.add(value);
    const e = value as Record<string, unknown>;
    for (const field of ['code', 'originalCode', 'sqlState']) {
      if (typeof e[field] === 'string' && RETRYABLE.has(e[field])) return true;
    }
    if (PHRASE.test(text(e.message))) return true;
    const meta = e.meta;
    if (meta && typeof meta === 'object' && !seen.has(meta)) {
      const m = meta as Record<string, unknown>;
      if ((typeof m.code === 'string' && RETRYABLE.has(m.code)) || PHRASE.test(text(m.message))) return true;
      if (visit(m.cause, depth + 1)) return true;
    }
    return visit(e.cause, depth + 1);
  };
  return visit(error, 0);
}

/**
 * CV2-03c: nonpublic SURFACE metadata drafts. Every write locks the Product row first and the profile second, runs
 * no storage/network call under those locks and reads its final projection from the same transaction. Reads use one
 * SQL projection (or one REPEATABLE READ transaction for pages), so content and revision always belong together.
 */
@Injectable()
export class SurfaceProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── vendor ─────────────────────────

  async vendorList(vendorId: string, q: SurfaceProductQueryDto): Promise<SurfaceProductPageResponseDto> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 30;
    const where = Prisma.sql`${LIVE} AND p.vendor_id = ${vendorId}`;
    const { rows, total } = await this.prisma.$transaction(
      async (tx) => this.pageRows(tx, where, Prisma.sql`p.updated_at DESC, p.id DESC`, page, pageSize),
      REPEATABLE_READ,
    );
    return { items: rows.map((row) => this.vendorView(row)), total, page, pageSize };
  }

  async vendorDetail(id: string, vendorId: string, user: AuthUser, req: Request): Promise<SurfaceProductResponseDto> {
    await this.ownedSurface(id, vendorId, user, req);
    const row = await this.readOne(this.prisma, Prisma.sql`${LIVE} AND p.id = ${id} AND p.vendor_id = ${vendorId}`);
    if (!row) throw notFound();
    return this.vendorView(row);
  }

  async vendorCreate(vendorId: string, dto: CreateSurfaceProductDto): Promise<SurfaceProductResponseDto> {
    const targets = this.canonicalTargets(dto.targets);
    const description = dto.description?.trim() ?? '';
    const brand = blank(dto.brand?.trim()) ?? null;
    const sku = blank(dto.sku?.trim()) ?? null;
    const row = await withFreshSlug(this.prisma, dto.name, (slug) =>
      this.prisma.$transaction(async (tx) => {
        await this.assertSurfaceLeafCategory(tx, dto.categoryId);
        await assertSkuFree(tx, vendorId, sku);
        const created = await tx.product.create({
          data: {
            kind: 'SURFACE',
            vendorId,
            categoryId: dto.categoryId,
            name: dto.name,
            slug,
            description,
            price: dto.price,
            currency: 'TRY',
            brand,
            sku,
            status: 'DRAFT',
            // Not applicable to an area finish: explicit nulls, never fake sizes or the object defaults.
            width: null,
            depth: null,
            height: null,
            anchorType: null,
            fixtureType: null,
            isBundle: false,
            stock: null,
            minStock: null,
            leadTimeDays: null,
            surfaceProfile: { create: { targets } },
          },
          select: { id: true },
        });
        return this.mustRead(tx, Prisma.sql`${LIVE} AND p.id = ${created.id}`);
      }),
    ).catch(this.skuRace);
    return this.vendorView(row);
  }

  async vendorUpdate(
    id: string,
    vendorId: string,
    revision: number,
    dto: UpdateSurfaceProductDto,
    user: AuthUser,
    req: Request,
  ): Promise<SurfaceProductResponseDto> {
    // Tenant check first, so a foreign attempt is audited even when the body is empty or malformed.
    await this.ownedSurface(id, vendorId, user, req);
    if (!this.hasEditableProperty(dto)) {
      throw new BadRequestException({ code: 'SURFACE_UPDATE_EMPTY', message: 'Send at least one editable property.' });
    }
    const targets = dto.targets === undefined ? undefined : this.canonicalTargets(dto.targets);
    const row = await this.prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw(LOCK_TIMEOUT);
        const current = await this.lockVendorRow(tx, id, vendorId, revision);
        const data: Prisma.ProductUncheckedUpdateInput = {};
        if (dto.name !== undefined && dto.name !== current.name) data.name = dto.name;
        if (dto.description !== undefined && dto.description !== current.description) data.description = dto.description;
        if (dto.price !== undefined && cents(dto.price) !== cents(current.price)) data.price = dto.price;
        const brand = blank(dto.brand);
        if (brand !== undefined && brand !== current.brand) data.brand = brand;
        const sku = blank(dto.sku);
        if (sku !== undefined && sku !== current.sku) {
          await assertSkuFree(tx, vendorId, sku, id);
          data.sku = sku;
        }
        if (dto.categoryId !== undefined && dto.categoryId !== current.category_id) {
          // Only a new selection must pass; a draft whose category later became ineligible stays editable.
          await this.assertSurfaceLeafCategory(tx, dto.categoryId);
          data.categoryId = dto.categoryId;
        }
        if (Object.keys(data).length > 0) await tx.product.update({ where: { id }, data, select: { id: true } });
        if (targets !== undefined && (await this.updateTargets(tx, id, targets)) && Object.keys(data).length === 0) {
          // A targets-only edit bumps the content version in SQL; keep updated_at (response, list order) in step.
          await tx.product.update({ where: { id }, data: { updatedAt: new Date() }, select: { id: true } });
        }
        return this.mustRead(tx, Prisma.sql`${LIVE} AND p.id = ${id}`);
      }, SURFACE_WRITE_TX)
      .catch(this.skuRace)
      .catch(this.busy);
    return this.vendorView(row);
  }

  async vendorRemove(id: string, vendorId: string, revision: number, user: AuthUser, req: Request): Promise<void> {
    await this.ownedSurface(id, vendorId, user, req);
    await this.prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw(LOCK_TIMEOUT);
        await this.lockVendorRow(tx, id, vendorId, revision);
        // Soft deletion only: no image/storage removal and no restoration route (the DB admits DELETED + deleted_at).
        await tx.product.update({ where: { id }, data: { status: 'DELETED', deletedAt: new Date() }, select: { id: true } });
      }, SURFACE_WRITE_TX)
      .catch(this.busy);
  }

  // ───────────────────────── admin ─────────────────────────

  async adminList(q: AdminSurfaceProductQueryDto): Promise<AdminSurfaceProductPageResponseDto> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 30;
    const state = q.reviewState ?? 'all';
    const where = Prisma.sql`${LIVE}
      ${q.vendorId ? Prisma.sql`AND p.vendor_id = ${q.vendorId}` : Prisma.empty}
      ${state === 'pending' ? Prisma.sql`AND (p.moderated_version IS NULL OR p.moderated_version <> p.content_version)` : Prisma.empty}
      ${state === 'reviewed' ? Prisma.sql`AND p.moderated_version = p.content_version` : Prisma.empty}`;
    const { rows, total } = await this.prisma.$transaction(
      async (tx) => this.pageRows(tx, where, Prisma.sql`p.content_updated_at ASC, p.id ASC`, page, pageSize),
      REPEATABLE_READ,
    );
    return { items: rows.map((row) => this.adminView(row)), total, page, pageSize };
  }

  async adminDetail(id: string): Promise<AdminSurfaceProductResponseDto> {
    const row = await this.readOne(this.prisma, Prisma.sql`${LIVE} AND p.id = ${id}`);
    if (!row) throw notFound();
    return this.adminView(row);
  }

  /** Acknowledges exactly the supplied revision of the metadata. Not an approval, not publication. */
  async adminReview(id: string, dto: ReviewSurfaceProductDto, admin: AuthUser): Promise<AdminSurfaceProductResponseDto> {
    const row = await this.prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw(LOCK_TIMEOUT);
        const [current] = await tx.$queryRaw<LockedRow[]>(Prisma.sql`
          SELECT id, vendor_id, kind::text AS kind, status::text AS status, deleted_at, content_version, moderated_version,
                 name, description, price::float8 AS price, brand, sku, category_id
            FROM products WHERE id = ${id} FOR UPDATE`);
        if (!current || current.kind !== 'SURFACE' || current.deleted_at !== null) throw notFound();
        if (current.content_version !== dto.expectedRevision) throw this.revisionConflict();
        if (current.moderated_version === current.content_version) {
          throw new ConflictException({ code: 'SURFACE_ALREADY_REVIEWED', message: 'This revision was already acknowledged.' });
        }
        await tx.$executeRaw(Prisma.sql`
          UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
           WHERE id = ${id}`);
        await this.audit.record(
          {
            actorId: admin.id,
            action: 'surface_product.metadata_review',
            targetType: 'surface_product',
            targetId: id,
            targetLabel: current.name,
            note: dto.note || undefined,
            metadata: { vendorId: current.vendor_id, revision: current.content_version, scope: 'metadata_only' },
          },
          tx,
        );
        return this.mustRead(tx, Prisma.sql`${LIVE} AND p.id = ${id}`);
      }, SURFACE_WRITE_TX)
      .catch(this.busy);
    return this.adminView(row);
  }

  // ───────────────────────── internals ─────────────────────────

  /**
   * Unscoped lookup first, then tenant ownership (a foreign hit is audited and answers the generic 404), then the
   * SURFACE identity. The preflight carries no authority: the transaction rechecks everything under the row lock.
   */
  async ownedSurface(id: string, vendorId: string, user: AuthUser, req: Request): Promise<void> {
    const row = await this.prisma.product.findFirst({ where: { id, deletedAt: null }, select: { id: true, vendorId: true, kind: true } });
    const owned = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (owned.kind !== 'SURFACE') throw notFound();
  }

  /** The selected category must be an ACTIVE leaf below an ACTIVE canonical root (see `categoryEligibleSql`). */
  async assertSurfaceLeafCategory(db: Pick<Db, '$queryRaw'>, categoryId: string): Promise<void> {
    const [row] = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`SELECT ${categoryEligibleSql(Prisma.sql`${categoryId}`)} AS ok`);
    if (!row?.ok) {
      throw new BadRequestException({
        code: 'SURFACE_CATEGORY_INVALID',
        message: 'Pick an active, most specific category under Yüzey malzemeleri.',
      });
    }
  }

  /** Product lock first; recheck identity, tenant, deletion and the content-edit token under it. */
  private async lockVendorRow(tx: Db, id: string, vendorId: string, revision: number): Promise<LockedRow> {
    const [current] = await tx.$queryRaw<LockedRow[]>(Prisma.sql`
      SELECT id, vendor_id, kind::text AS kind, status::text AS status, deleted_at, content_version, moderated_version,
             name, description, price::float8 AS price, brand, sku, category_id
        FROM products WHERE id = ${id} FOR UPDATE`);
    if (!current || current.kind !== 'SURFACE' || current.deleted_at !== null || current.vendor_id !== vendorId) throw notFound();
    if (current.content_version !== revision) throw this.revisionConflict();
    return current;
  }

  /** Profile lock second (after the product); a no-op canonical set writes nothing and keeps the revision. */
  private async updateTargets(tx: Db, productId: string, targets: SurfaceTarget[]): Promise<boolean> {
    const [profile] = await tx.$queryRaw<{ targets: string[] }[]>(Prisma.sql`
      SELECT targets::text[] AS targets FROM product_surface_profiles WHERE product_id = ${productId} FOR UPDATE`);
    if (!profile) throw notFound();
    const same = profile.targets.length === targets.length && profile.targets.every((t, i) => t === targets[i]);
    if (!same) await tx.productSurfaceProfile.update({ where: { productId }, data: { targets }, select: { productId: true } });
    return !same;
  }

  private async readOne(db: Pick<Db, '$queryRaw'>, where: Prisma.Sql): Promise<SurfaceRow | null> {
    const rows = await db.$queryRaw<SurfaceRow[]>(Prisma.sql`SELECT ${PROJECTION} ${FROM} WHERE ${where} LIMIT 1`);
    return rows[0] ?? null;
  }

  private async mustRead(db: Pick<Db, '$queryRaw'>, where: Prisma.Sql): Promise<SurfaceRow> {
    const row = await this.readOne(db, where);
    if (!row) throw notFound();
    return row;
  }

  private async pageRows(db: Pick<Db, '$queryRaw'>, where: Prisma.Sql, order: Prisma.Sql, page: number, pageSize: number) {
    const rows = await db.$queryRaw<SurfaceRow[]>(Prisma.sql`
      SELECT ${PROJECTION} ${FROM} WHERE ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    const [count] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n ${FROM} WHERE ${where}`);
    return { rows, total: count?.n ?? 0 };
  }

  private canonicalTargets(targets: readonly unknown[]): SurfaceTarget[] {
    const canonical = canonicalSurfaceTargets(targets);
    // The DTO already rejects this; the service refuses it too because it is also a database invariant.
    if (!canonical) throw new BadRequestException({ code: 'SURFACE_TARGETS_INVALID', message: 'Targets must be a unique nonempty subset of FLOOR, WALL, CEILING.' });
    return canonical;
  }

  /** currency/priceUnit are acknowledgements, not edits. */
  private hasEditableProperty(dto: UpdateSurfaceProductDto): boolean {
    return (['name', 'description', 'categoryId', 'price', 'brand', 'sku', 'targets'] as const).some((key) => dto[key] !== undefined);
  }

  private revisionConflict(): ConflictException {
    return new ConflictException({ code: 'SURFACE_REVISION_CONFLICT', message: 'The draft changed; reload it and try again.' });
  }

  private skuRace = (error: unknown): never => {
    if (isSkuConflict(error)) throw new ConflictException(SKU_TAKEN);
    throw error;
  };

  private busy = (error: unknown): never => {
    if (isLockTimeout(error)) throw new ConflictException({ code: 'SURFACE_BUSY', message: 'The draft is being changed; try again.' });
    throw error;
  };

  private vendorView(row: SurfaceRow): SurfaceProductResponseDto {
    // The database check makes a non-canonical array impossible; fail loudly instead of casting it away.
    const targets = canonicalSurfaceTargets(row.targets) as SurfaceTarget[] | null;
    if (!targets) throw new Error(`Surface ${row.id} has an invalid targets array`);
    return {
      id: row.id,
      slug: row.slug,
      kind: 'SURFACE',
      name: row.name,
      description: row.description,
      vendorId: row.vendor_id,
      category: { id: row.category_id, slug: row.category_slug, name: row.category_name },
      price: row.price,
      currency: 'TRY',
      priceUnit: 'SQUARE_METRE',
      brand: row.brand,
      sku: row.sku,
      status: 'DRAFT',
      width: null,
      depth: null,
      height: null,
      anchorType: null,
      fixtureType: null,
      isBundle: false,
      targets,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revision: row.content_version,
      metadataReviewed: row.moderated_version !== null && row.moderated_version === row.content_version,
      readiness: surfaceDraftReadiness({
        categoryEligible: row.category_eligible,
        targets: row.targets,
        price: row.price,
        vendorStatus: row.vendor_status,
      }),
    };
  }

  private adminView(row: SurfaceRow): AdminSurfaceProductResponseDto {
    const view = this.vendorView(row);
    return {
      ...view,
      moderatedVersion: row.moderated_version,
      moderatedAt: row.moderated_at,
      moderatedById: row.moderated_by_id,
      reviewPending: !view.metadataReviewed,
    };
  }
}
