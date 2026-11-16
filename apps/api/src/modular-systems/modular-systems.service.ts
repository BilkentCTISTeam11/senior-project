import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ModularSystemRevPayloadSchema, type Composition, type ModularSystemKind, type ModularSystemRevPayload } from '@keyif/scene-schema';
import { MODULAR_FOOTPRINT_TOLERANCE, compositionBounds, layoutComposition, modularMappingKey, presetToComposition, selfOverlaps, validateModularRevPayload } from '@keyif/scene-engine';
import { AuditService } from '../audit/audit.service';
import { ACTIVE_SYSTEM_WHERE, CURRENT_REVISION_SELECT, parseRevisionPayload } from './active-revision';
import { type AuthUser } from '../auth/auth.types';
import { PUBLIC_PRODUCT_INPUT } from '../catalog/public-where';
import { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlock, modularMappingViolation, modularPartialUniqueViolation } from './mapping-errors';
import {
  type CreateModularRevisionDto,
  type CreateModularSystemDto,
  type ModularCandidatesQueryDto,
  type ModularCreateKind,
  type ModularSystemListQueryDto,
  type PutModularMappingDto,
  type UpdateModularSystemDto,
} from './modular-systems.dto';

type Tx = Prisma.TransactionClient;
type Status = 'DRAFT' | 'ACTIVE' | 'HIDDEN';

/** The category every modular sofa system is filed under (itself or a descendant). */
export const MODULAR_ROOT_CATEGORY_SLUG = 'moduler-kanepe';
/** MOD-9a: the category root of each creatable kind (the system category is the root or one of its descendants). */
export const MODULAR_ROOT_CATEGORY_BY_KIND: Readonly<Record<ModularCreateKind, string>> = {
  SOFA: MODULAR_ROOT_CATEGORY_SLUG,
  STORAGE: 'depolama',
};

/**
 * MOD-9a §2: a STORAGE revision whose `rules` object omits `openEnd` is stored with `openEnd: 'ALLOW'` (a shelf run has open
 * ends by design). Anything else is returned unchanged, so the validator still reports a missing `rules` or a bad value.
 */
export function withKindDefaults(payload: Record<string, unknown>, kind: ModularSystemKind): Record<string, unknown> {
  const rules = payload.rules;
  if (kind !== 'STORAGE' || typeof rules !== 'object' || rules === null || Array.isArray(rules) || 'openEnd' in rules) return payload;
  return { ...payload, rules: { ...rules, openEnd: 'ALLOW' } };
}
/** MOD-1b §5: at most this many `(systemId, rev)` pairs per revisions read (a scene pins at most 4). */
export const MODULAR_REVISION_PAIRS_MAX = 16;
/** Systems per admin list page. */
export const MODULAR_LIST_PAGE = 100;
/** Products per candidates page (MOD-2 §6). */
export const MODULAR_CANDIDATES_PAGE = 50;
/** MOD-1b §4: a mapped product's width/depth match the module's nominal footprint within 1 cm (plus float noise). The engine's
 * constant, shared with the editor's wall clearance (MOD-7 7a-5). */
export const FOOTPRINT_TOLERANCE = MODULAR_FOOTPRINT_TOLERANCE + 1e-9;

/** The reasons of `MODULAR_MAPPING_INVALID` (§4). `duplicate`: the same key twice in `set`, or in both `set` and `remove`. */
export type MappingReason =
  | 'key_unknown'
  | 'footprint'
  | 'product_shape'
  | 'vendor'
  | 'category'
  | 'variant_owner'
  | 'taken'
  | 'deleted'
  | 'duplicate';

export interface MappingIssue {
  index?: number;
  reason: MappingReason;
  /** `footprint` only: width and depth differences in centimetres (product minus module). */
  dw?: number;
  dd?: number;
}

/** The commit-time trigger constraints (and partial uniques) as mapping reasons: the backstop of the pre-validation. */
const TRIGGER_REASONS: Record<string, MappingReason> = {
  modular_mapping_product_shape: 'product_shape',
  modular_mapping_vendor_match: 'vendor',
  modular_mapping_category_subtree: 'category',
  modular_mapping_variant_owner: 'variant_owner',
  modular_mapping_one_system: 'taken',
  modular_mapping_variant_mix: 'taken',
  modular_mapping_product_live: 'deleted',
  modular_system_products_product_uniq: 'taken',
  modular_system_products_variant_uniq: 'taken',
};

const SYSTEM_SELECT = {
  id: true, vendorId: true, slug: true, name: true, kind: true, categoryId: true, status: true, currentRev: true,
  publishedRev: true, contentVersion: true, moderatedVersion: true, createdAt: true, updatedAt: true,
} as const satisfies Prisma.ModularSystemSelect;

/** The media of a product as the configurator and the admin read it: first image, current VALIDATED asset. One shared definition, so the two selects cannot drift. */
const PRODUCT_MEDIA_SELECT = {
  images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
  assets: { where: { isCurrent: true, status: 'VALIDATED' }, orderBy: { version: 'desc' }, take: 1, select: { glbUrl: true, mobileGlbUrl: true } },
} as const satisfies Prisma.ProductSelect;

/** §5: the explicit public field set of a mapping entry (never sku, stock, minStock or leadTimeDays). */
export const PUBLIC_MAPPING_SELECT = {
  moduleKey: true,
  finishKey: true,
  product: {
    select: {
      id: true, name: true, price: true, width: true, depth: true, height: true,
      ...PRODUCT_MEDIA_SELECT,
    },
  },
  variant: { select: { id: true, name: true, priceDelta: true, available: true } },
} as const satisfies Prisma.ModularSystemProductSelect;

/** MOD-2 §6: admin-only product fields of a mapping row or a candidate (also for non-public products). */
const ADMIN_PRODUCT_MEDIA = {
  price: true,
  ...PRODUCT_MEDIA_SELECT,
} as const satisfies Prisma.ProductSelect;

type PublicMappingRow = Prisma.ModularSystemProductGetPayload<{ select: typeof PUBLIC_MAPPING_SELECT }>;

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Modular system not found.' });
const versionConflict = (contentVersion: number) =>
  new ConflictException({ code: 'MODULAR_SYSTEM_VERSION_CONFLICT', message: 'This system was changed elsewhere. Reload to continue.', details: { contentVersion } });
const revisionConflict = (currentRev: number | null) =>
  new ConflictException({ code: 'MODULAR_REVISION_CONFLICT', message: 'A newer revision was saved meanwhile. Reload to continue.', details: { currentRev } });
const payloadInvalid = (reasons: string[]) =>
  new UnprocessableEntityException({ code: 'MODULAR_PAYLOAD_INVALID', message: 'The system revision is not valid.', details: { reasons: reasons.slice(0, 50) } });
const mappingInvalid = (entries: MappingIssue[]) =>
  new UnprocessableEntityException({ code: 'MODULAR_MAPPING_INVALID', message: 'The mapping is not valid.', details: { entries: entries.slice(0, 100) } });
const statusInvalid = (reasons: string[]) =>
  new UnprocessableEntityException({ code: 'MODULAR_STATUS_INVALID', message: 'The system cannot take this status.', details: { reasons: reasons.slice(0, 100) } });
const coverageGap = (presets: string[]) =>
  new UnprocessableEntityException({
    code: 'MODULAR_ACTIVE_COVERAGE',
    message: 'An active system must keep every preset mapped in its default finish.',
    details: { presets },
  });

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** The trigger constraint (or partial unique) a failed mapping write names, or null for any other error. */
export function mappingConstraintOf(error: unknown): string | null {
  return modularMappingViolation(error) ?? modularPartialUniqueViolation(error) ?? (isUniqueViolation(error) ? 'modular_system_products_product_uniq' : null);
}

/** Product minus module, in centimetres rounded to 0.1 mm. */
const cm = (metres: number) => Math.round(metres * 10_000) / 100;

/** Footprint deltas (cm) when the product's width/depth miss the module's nominal footprint; null when they match. */
export function footprintMiss(
  product: { width: number | null; depth: number | null },
  footprint: { w: number; d: number },
): { dw: number; dd: number } | null | 'missing' {
  if (product.width === null || product.depth === null || !Number.isFinite(product.width) || !Number.isFinite(product.depth)) return 'missing';
  const dw = product.width - footprint.w;
  const dd = product.depth - footprint.d;
  return Math.abs(dw) <= FOOTPRINT_TOLERANCE && Math.abs(dd) <= FOOTPRINT_TOLERANCE ? null : { dw: cm(dw), dd: cm(dd) };
}

/** A parsed stored revision payload, or null when it no longer parses (never expected: rows are validated on insert). */
const parsePayload = parseRevisionPayload;

interface MappingRow {
  id: string;
  moduleKey: string;
  finishKey: string;
  productId: string;
  variantId: string | null;
}

/**
 * §4: presets that cannot be built: a chain module with no mapping in any finish. MOD-7 7a-4: a module mapped only in
 * other finishes is fine — the engine builds it in its first mapped finish (`finishFor`), as for a series whose every
 * module exists in one colour only (Elvas, owner decision 2026-11-11: mixed colours are acceptable).
 */
function uncoveredPresets(payload: ModularSystemRevPayload, rows: readonly Pick<MappingRow, 'moduleKey' | 'finishKey'>[]): string[] {
  const finishes = new Set(payload.finishes.map((f) => f.key));
  const mappedModules = new Set(rows.filter((r) => finishes.has(r.finishKey)).map((r) => r.moduleKey));
  return payload.presets.filter((p) => p.chain.some((m) => !mappedModules.has(m))).map((p) => p.key);
}

/** An item id minter for the preset layouts of `validate` (deterministic). */
const counter = (prefix: string) => {
  let n = 0;
  return () => `${prefix}${n++}`;
};

/**
 * MOD-1b §4–§5 — modular systems: admin authoring (systems, immutable revisions, the module × finish mapping) and the
 * editor's reads. Every admin write takes the system row FOR UPDATE, checks its compare-and-set token (`contentVersion`,
 * or `baseRev` for revisions), writes nothing on a no-op, bumps `contentVersion`, sets `moderatedVersion` to it (staff
 * authoring counts as moderated; the vendor queue is MOD-6) and records its audit row in the same transaction.
 */
@Injectable()
export class ModularSystemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ───────────────────────── admin reads ─────────────────────────

  async list(query: ModularSystemListQueryDto) {
    const page = query.page ?? 1;
    const where: Prisma.ModularSystemWhereInput = {
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.modularSystem.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * MODULAR_LIST_PAGE,
        take: MODULAR_LIST_PAGE,
        select: { ...SYSTEM_SELECT, vendor: { select: { companyName: true } }, _count: { select: { products: true } } },
      }),
      this.prisma.modularSystem.count({ where }),
    ]);
    return {
      items: items.map(({ _count, vendor, ...s }) => ({ ...s, vendorName: vendor.companyName, mappingCount: _count.products })),
      total,
      page,
      pageSize: MODULAR_LIST_PAGE,
    };
  }

  async detail(id: string) {
    const system = await this.prisma.modularSystem.findUnique({
      where: { id },
      select: {
        ...SYSTEM_SELECT,
        currentRevision: { select: { rev: true, payloadVersion: true, payload: true, createdAt: true, createdById: true } },
        revisions: { orderBy: { rev: 'desc' }, select: { rev: true, createdAt: true } },
        products: {
          orderBy: [{ moduleKey: 'asc' }, { finishKey: 'asc' }],
          select: {
            moduleKey: true, finishKey: true, productId: true, variantId: true,
            product: { select: { id: true, name: true, width: true, depth: true, height: true, status: true, deletedAt: true, takenDownAt: true, ...ADMIN_PRODUCT_MEDIA } },
            variant: { select: { id: true, name: true, available: true } },
          },
        },
      },
    });
    if (!system) throw notFound();
    const { products, ...rest } = system;
    return {
      ...rest,
      mapping: products.map(({ product: { price, images, assets, ...product }, ...row }) => ({
        ...row,
        product: { ...product, ...adminMediaOf({ price, images, assets }) },
      })),
    };
  }

  /**
   * MOD-2 §6: the mapping picker. The system's vendor's non-deleted products in the system's category subtree (recursive
   * CTE, as `catalog/products.service.ts`), by name; vendor and category come from the system, never from the query.
   */
  async candidates(id: string, query: ModularCandidatesQueryDto) {
    const system = await this.prisma.modularSystem.findUnique({ where: { id }, select: { vendorId: true, categoryId: true } });
    if (!system) throw notFound();
    const page = query.page ?? 1;
    const subtree = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE sub(id, depth) AS (
        SELECT id, 0 FROM categories WHERE id = ${system.categoryId}
        UNION
        SELECT c.id, sub.depth + 1 FROM categories c JOIN sub ON c.parent_id = sub.id WHERE sub.depth < 10
      ) SELECT DISTINCT id FROM sub`;
    const where: Prisma.ProductWhereInput = {
      vendorId: system.vendorId,
      deletedAt: null,
      status: { not: 'DELETED' },
      categoryId: { in: subtree.map((c) => c.id) },
      ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * MODULAR_CANDIDATES_PAGE,
        take: MODULAR_CANDIDATES_PAGE,
        select: {
          id: true, name: true, status: true, width: true, depth: true, ...ADMIN_PRODUCT_MEDIA,
          variants: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: { id: true, name: true, available: true } },
          modularMappings: { where: { systemId: id }, orderBy: [{ moduleKey: 'asc' }, { finishKey: 'asc' }], take: 1, select: { moduleKey: true, finishKey: true } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    return {
      items: rows.map(({ images, assets, price, modularMappings, ...p }) => ({
        ...p,
        ...adminMediaOf({ price, images, assets }),
        ...(modularMappings[0] ? { mappedAt: modularMappings[0] } : {}),
      })),
      total,
      page,
      pageSize: MODULAR_CANDIDATES_PAGE,
    };
  }

  // ───────────────────────── systems ─────────────────────────

  async create(dto: CreateModularSystemDto, admin: AuthUser) {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id: dto.vendorId }, select: { id: true } });
    if (!vendor) throw new UnprocessableEntityException({ code: 'MODULAR_VENDOR_INVALID', message: 'The vendor does not exist.' });
    const kind = dto.kind ?? 'SOFA';
    await this.assertModularCategory(kind, dto.categoryId);
    const name = dto.name.trim();
    if (!name) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The name is empty.' });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const system = await tx.modularSystem.create({
          data: { vendorId: dto.vendorId, slug: dto.slug, name, categoryId: dto.categoryId, kind, status: 'DRAFT', moderatedVersion: 1 },
          select: SYSTEM_SELECT,
        });
        await this.audit.record(
          { actorId: admin.id, action: 'modular.system.create', targetType: 'modular_system', targetId: system.id, targetLabel: system.name, metadata: { slug: system.slug, kind: system.kind, vendorId: system.vendorId, categoryId: system.categoryId, status: system.status } },
          tx,
        );
        return system;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException({ code: 'MODULAR_SLUG_TAKEN', message: 'Another system already uses this slug.' });
      throw error;
    }
  }

  async update(id: string, dto: UpdateModularSystemDto, admin: AuthUser) {
    if (dto.name === undefined && dto.status === undefined)
      throw new BadRequestException({ code: 'NOTHING_TO_UPDATE', message: 'Send at least one field to change.' });
    return this.prisma.$transaction(async (tx) => {
      const system = await this.lock(tx, id);
      if (system.contentVersion !== dto.contentVersion) throw versionConflict(system.contentVersion);
      const data: Prisma.ModularSystemUpdateManyMutationInput = {};
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const name = dto.name?.trim();
      if (name !== undefined && name !== system.name) {
        if (!name) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The name is empty.' });
        before.name = system.name;
        data.name = after.name = name;
      }
      if (dto.status !== undefined && dto.status !== system.status) {
        const from = system.status as Status;
        const to = dto.status;
        const allowed = (from === 'DRAFT' && to === 'ACTIVE') || (from !== 'DRAFT' && to !== 'DRAFT');
        if (!allowed) throw statusInvalid([`path:${from}->${to}`]);
        if (to === 'ACTIVE') {
          const reasons = await this.activePreconditions(tx, id, system.kind, system.currentRev);
          if (reasons.length) throw statusInvalid(reasons);
        }
        before.status = from;
        data.status = after.status = to;
        // The current revision becomes visible to every reader while ACTIVE (`modular_systems_published_rev_state`).
        if (to === 'ACTIVE') data.publishedRev = system.currentRev;
      }
      // Values equal to the stored ones change nothing: no version bump, no audit row.
      if (!Object.keys(data).length) return system;
      await this.bump(tx, id, system.contentVersion, data);
      await this.audit.record(
        {
          actorId: admin.id,
          action: data.status !== undefined ? 'modular.system.status' : 'modular.system.update',
          targetType: 'modular_system', targetId: id, targetLabel: system.name,
          metadata: { contentVersion: system.contentVersion + 1, before, after } as Prisma.InputJsonValue,
        },
        tx,
      );
      return tx.modularSystem.findUniqueOrThrow({ where: { id }, select: SYSTEM_SELECT });
    });
  }

  // ───────────────────────── revisions ─────────────────────────

  async createRevision(id: string, dto: CreateModularRevisionDto, admin: AuthUser) {
    // MOD-9a: the kind decides the allowed module types and the defaults. It is immutable (`modular_systems_identity_immutable`),
    // so reading it before the lock below is safe.
    const owner = await this.prisma.modularSystem.findUnique({ where: { id }, select: { kind: true } });
    if (!owner) throw notFound();
    const raw = withKindDefaults(dto.payload, owner.kind);
    const reasons = validateModularRevPayload(raw, owner.kind);
    if (reasons.length) throw payloadInvalid(reasons);
    const payload = ModularSystemRevPayloadSchema.parse(raw);
    const baseRev = dto.baseRev ?? null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const system = await this.lock(tx, id);
        // `baseRev` is the compare-and-set token of a revision write (under the same lock as the mapping writes).
        if (baseRev !== system.currentRev) throw revisionConflict(system.currentRev);
        if (system.status !== 'DRAFT') {
          // Invariants kept while published: every existing mapping row still fits the new footprints, and (ACTIVE) every
          // preset stays mapped in the default finish.
          const rows = await this.mappingRows(tx, id);
          const misfits = await this.footprintMisfits(tx, rows, payload);
          if (misfits.length) throw payloadInvalid(misfits.map((m) => `footprint:${m.moduleKey}:${m.finishKey}`));
          if (system.status === 'ACTIVE') {
            const gaps = uncoveredPresets(payload, rows);
            if (gaps.length) throw coverageGap(gaps);
          }
        }
        const rev = (baseRev ?? 0) + 1;
        // Revision first, then the pointer that names it (native FK); two appends from one base: the loser waits on the
        // row lock above and then sees the moved pointer.
        await tx.modularSystemRev.create({
          data: { systemId: id, rev, payloadVersion: payload.payloadVersion, payload: payload as Prisma.InputJsonValue, createdById: admin.id },
        });
        const moved = await tx.modularSystem.updateMany({
          where: { id, currentRev: baseRev, contentVersion: system.contentVersion },
          // Appended while ACTIVE: published at once. While DRAFT or HIDDEN it stays unpublished (`publishedRev` is
          // raised when the system is next made ACTIVE), so no reader outside the admin area sees it before then.
          data: {
            currentRev: rev, contentVersion: { increment: 1 }, moderatedVersion: system.contentVersion + 1,
            ...(system.status === 'ACTIVE' ? { publishedRev: rev } : {}),
          },
        });
        if (moved.count !== 1) throw revisionConflict(system.currentRev);
        await this.audit.record(
          { actorId: admin.id, action: 'modular.revision.create', targetType: 'modular_system', targetId: id, targetLabel: system.name, metadata: { baseRev, rev, payloadVersion: payload.payloadVersion, contentVersion: system.contentVersion + 1 } },
          tx,
        );
        return { systemId: id, currentRev: rev, contentVersion: system.contentVersion + 1 };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const current = await this.prisma.modularSystem.findUnique({ where: { id }, select: { currentRev: true } });
        throw revisionConflict(current?.currentRev ?? null);
      }
      throw error;
    }
  }

  // ───────────────────────── mapping ─────────────────────────

  async putMapping(id: string, dto: PutModularMappingDto, admin: AuthUser) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const system = await this.lock(tx, id);
        if (system.contentVersion !== dto.contentVersion) throw versionConflict(system.contentVersion);
        const revision = system.currentRev
          ? await tx.modularSystemRev.findUnique({ where: { systemId_rev: { systemId: id, rev: system.currentRev } }, select: { payload: true } })
          : null;
        const payload = revision ? parsePayload(revision.payload) : null;
        const existing = await this.mappingRows(tx, id);
        const plan = await this.planMapping(tx, system, payload, existing, dto);
        if (plan.issues.length) throw mappingInvalid(plan.issues);
        if (!plan.deleteIds.length && !plan.inserts.length) return { ...system, changed: false };
        if (system.status === 'ACTIVE' && payload) {
          const gaps = uncoveredPresets(payload, plan.final);
          if (gaps.length) throw coverageGap(gaps);
        }
        // Delete before insert: a product moved between two keys never meets the immediate partial uniques.
        if (plan.deleteIds.length) await tx.modularSystemProduct.deleteMany({ where: { id: { in: plan.deleteIds } } });
        if (plan.inserts.length) await tx.modularSystemProduct.createMany({ data: plan.inserts.map((e) => ({ systemId: id, ...e })) });
        // Run the deferred consistency triggers now, so a backstop refusal surfaces inside the transaction.
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        await this.bump(tx, id, system.contentVersion, {});
        await this.audit.record(
          {
            actorId: admin.id, action: 'modular.mapping.update', targetType: 'modular_system', targetId: id, targetLabel: system.name,
            metadata: {
              contentVersion: system.contentVersion + 1,
              set: plan.inserts.map((e) => ({ moduleKey: e.moduleKey, finishKey: e.finishKey, productId: e.productId, variantId: e.variantId })).slice(0, 100),
              removed: plan.removedKeys.slice(0, 100),
              counts: { inserted: plan.inserts.length, deleted: plan.deleteIds.length },
            } as Prisma.InputJsonValue,
          },
          tx,
        );
        return { ...(await tx.modularSystem.findUniqueOrThrow({ where: { id }, select: SYSTEM_SELECT })), changed: true };
      });
    } catch (error) {
      const constraint = mappingConstraintOf(error);
      if (constraint && TRIGGER_REASONS[constraint]) throw mappingInvalid([{ reason: TRIGGER_REASONS[constraint] }]);
      if (isDeadlock(error))
        throw new ConflictException({ code: 'MODULAR_MAPPING_CONFLICT', message: 'Another mapping change touched the same products. Try again.' });
      throw error;
    }
  }

  /**
   * §4 pre-validation, in the transaction under the system lock: every `set` entry is checked (key, footprint, product
   * shape, vendor, category, variant, taken, deleted) and every problem is returned with its index. Then the writes:
   * rows to delete (removed keys and keys whose target changes) and rows to insert; equal targets write nothing.
   */
  private async planMapping(
    tx: Tx,
    system: { id: string; vendorId: string; categoryId: string },
    payload: ModularSystemRevPayload | null,
    existing: MappingRow[],
    dto: PutModularMappingDto,
  ) {
    const issues: MappingIssue[] = [];
    const key = (e: { moduleKey: string; finishKey: string }) => modularMappingKey(e.moduleKey, e.finishKey);
    const removeKeys = new Set(dto.remove.map(key));
    const seen = new Set<string>();
    const failed = new Set<number>();
    const fail = (index: number, issue: Omit<MappingIssue, 'index'>) => {
      if (failed.has(index)) return;
      failed.add(index);
      issues.push({ index, ...issue });
    };
    dto.set.forEach((e, index) => {
      const k = key(e);
      if (seen.has(k) || removeKeys.has(k)) fail(index, { reason: 'duplicate' });
      seen.add(k);
    });

    const modules = new Map((payload?.modules ?? []).map((m) => [m.key, m]));
    const finishes = new Set((payload?.finishes ?? []).map((f) => f.key));
    const productIds = [...new Set(dto.set.map((e) => e.productId))];
    const [products, elsewhere] = await Promise.all([
      productIds.length
        ? tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, kind: true, isBundle: true, vendorId: true, width: true, depth: true, deletedAt: true,
              category: { select: { id: true, parentId: true, parent: { select: { parentId: true } } } },
              variants: { select: { id: true } },
            },
          })
        : [],
      productIds.length
        ? tx.modularSystemProduct.findMany({ where: { productId: { in: productIds }, systemId: { not: system.id } }, select: { productId: true } })
        : [],
    ]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const takenElsewhere = new Set(elsewhere.map((r) => r.productId));

    const existingByKey = new Map(existing.map((r) => [key(r), r]));
    const setKeys = new Set(dto.set.map(key));
    // The rows that stay after this write (removed keys and re-set keys leave), then the set entries.
    const kept = existing.filter((r) => !removeKeys.has(key(r)) && !setKeys.has(key(r)));
    const final: Omit<MappingRow, 'id'>[] = kept.map(({ id: _id, ...r }) => r);
    // An entry whose target equals the stored row is no change: it is not re-checked (a product that drifted since stays
    // mapped until it is changed) and it stays in the final set before the other entries are judged against it.
    const unchanged = new Set<number>();
    dto.set.forEach((e, index) => {
      if (failed.has(index)) return;
      const old = existingByKey.get(key(e));
      if (!old || old.productId !== e.productId || old.variantId !== (e.variantId ?? null)) return;
      unchanged.add(index);
      final.push({ moduleKey: e.moduleKey, finishKey: e.finishKey, productId: e.productId, variantId: old.variantId });
    });

    dto.set.forEach((e, index) => {
      if (failed.has(index) || unchanged.has(index)) return;
      const def = modules.get(e.moduleKey);
      if (!def || !finishes.has(e.finishKey)) return fail(index, { reason: 'key_unknown' });
      const p = byId.get(e.productId);
      if (!p || p.deletedAt) return fail(index, { reason: 'deleted' });
      if (p.kind !== 'OBJECT' || p.isBundle) return fail(index, { reason: 'product_shape' });
      if (p.vendorId !== system.vendorId) return fail(index, { reason: 'vendor' });
      const ancestors = [p.category.id, p.category.parentId, p.category.parent?.parentId];
      if (!ancestors.includes(system.categoryId)) return fail(index, { reason: 'category' });
      const variantId = e.variantId ?? null;
      if (variantId !== null && !p.variants.some((v) => v.id === variantId)) return fail(index, { reason: 'variant_owner' });
      const miss = footprintMiss(p, def.footprint);
      if (miss === 'missing') return fail(index, { reason: 'footprint' });
      if (miss) return fail(index, { reason: 'footprint', ...miss });
      // One system per product; within it one row per (product, variant) target and no NULL/variant mix.
      const clash = final.some(
        (r) => r.productId === e.productId && (r.variantId === null || variantId === null || r.variantId === variantId),
      );
      if (takenElsewhere.has(e.productId) || clash) return fail(index, { reason: 'taken' });
      final.push({ moduleKey: e.moduleKey, finishKey: e.finishKey, productId: e.productId, variantId });
    });
    issues.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    const deleteIds: string[] = [];
    const inserts: Omit<MappingRow, 'id'>[] = [];
    const removedKeys: { moduleKey: string; finishKey: string }[] = [];
    for (const r of existing)
      if (removeKeys.has(key(r))) {
        deleteIds.push(r.id);
        removedKeys.push({ moduleKey: r.moduleKey, finishKey: r.finishKey });
      }
    for (const e of dto.set) {
      const variantId = e.variantId ?? null;
      const old = existingByKey.get(key(e));
      if (old && old.productId === e.productId && old.variantId === variantId) continue;
      if (old) deleteIds.push(old.id);
      inserts.push({ moduleKey: e.moduleKey, finishKey: e.finishKey, productId: e.productId, variantId });
    }
    // One lock order for every writer (the triggers lock products in insert order): by product, then key.
    deleteIds.sort();
    inserts.sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    return { issues, deleteIds, inserts, removedKeys, final };
  }

  // ───────────────────────── validate (no writes) ─────────────────────────

  /**
   * §4 `validate`: the current payload's issues, each preset laid out at the origin in the default finish (member
   * transforms and the group bounds), and the module × finish coverage matrix with footprint deltas (cm) and the problems
   * of each mapped product (footprint drift, a category moved out of the subtree, not publicly visible, deleted).
   */
  async validate(id: string) {
    const system = await this.prisma.modularSystem.findUnique({
      where: { id },
      select: { id: true, status: true, kind: true, vendorId: true, categoryId: true, currentRev: true, currentRevision: { select: { payload: true } } },
    });
    if (!system) throw notFound();
    const rows = await this.prisma.modularSystemProduct.findMany({
      where: { systemId: id },
      orderBy: [{ moduleKey: 'asc' }, { finishKey: 'asc' }],
      select: {
        moduleKey: true, finishKey: true, productId: true, variantId: true,
        product: {
          select: {
            name: true, width: true, depth: true, vendorId: true, status: true, deletedAt: true, takenDownAt: true,
            vendor: { select: { status: true } },
            category: { select: { id: true, parentId: true, parent: { select: { parentId: true } } } },
          },
        },
      },
    });
    if (!system.currentRevision) return { systemId: id, status: system.status, currentRev: null, issues: ['no-revision'], presets: [], coverage: [], retired: rows.map(({ product: _p, ...r }) => r) };
    const raw = system.currentRevision.payload;
    const issues = validateModularRevPayload(raw, system.kind);
    const payload = parsePayload(raw);
    if (!payload) return { systemId: id, status: system.status, currentRev: system.currentRev, issues, presets: [], coverage: [], retired: [] };
    const byKey = new Map(rows.map((r) => [modularMappingKey(r.moduleKey, r.finishKey), r]));
    const defaultFinish = payload.finishes[0]!.key;
    // Layout only reads the revision; the mapping passed to the preset builder covers every pair.
    const everything = new Map(payload.modules.flatMap((m) => payload.finishes.map((f) => [modularMappingKey(m.key, f.key), { productId: 'x', variantId: null }] as const)));
    const presets = payload.presets.map((preset) => {
      const built = presetToComposition(payload, preset.key, defaultFinish, everything, counter(`${preset.key}:`));
      if (!built.ok) return { key: preset.key, ok: false, reasons: [built.reason], modules: [], bounds: null };
      const comp = { ...built.comp, systemId: id, systemRev: system.currentRev! } as Composition;
      const layout = layoutComposition(comp, payload);
      if (!layout.ok) return { key: preset.key, ok: false, reasons: layout.reasons, modules: [], bounds: null };
      const bounds = compositionBounds(comp, payload)!;
      const overlaps = selfOverlaps(bounds);
      return {
        key: preset.key,
        ok: overlaps.length === 0,
        reasons: overlaps.length ? ['overlap'] : [],
        modules: comp.modules.map((m) => ({ itemId: m.itemId, moduleKey: m.moduleKey, ...layout.transforms.get(m.itemId)!, mapped: byKey.has(modularMappingKey(m.moduleKey, defaultFinish)) })),
        bounds: {
          rect: bounds.rect,
          members: [...bounds.members].map(([itemId, b]) => ({ itemId, cx: b.cx, cz: b.cz, width: b.width, depth: b.depth, rotationY: b.rotationY })),
        },
      };
    });
    const coverage = payload.modules.flatMap((m) =>
      payload.finishes.map((f) => {
        const row = byKey.get(modularMappingKey(m.key, f.key));
        if (!row) return { moduleKey: m.key, finishKey: f.key, state: 'missing' as const };
        const p = row.product;
        const miss = footprintMiss(p, m.footprint);
        const problems: string[] = [];
        if (miss) problems.push('footprint');
        if (![p.category.id, p.category.parentId, p.category.parent?.parentId].includes(system.categoryId)) problems.push('category');
        if (p.vendorId !== system.vendorId) problems.push('vendor');
        if (p.deletedAt) problems.push('deleted');
        else if (p.status !== 'ACTIVE' || p.takenDownAt || p.vendor.status !== 'APPROVED') problems.push('hidden');
        return {
          moduleKey: m.key, finishKey: f.key, state: 'mapped' as const, productId: row.productId, variantId: row.variantId, productName: p.name,
          footprintDeltaCm: miss === 'missing' || !p.width || !p.depth ? null : { dw: cm(p.width - m.footprint.w), dd: cm(p.depth - m.footprint.d) },
          problems,
        };
      }),
    );
    const known = new Set(coverage.map((c) => modularMappingKey(c.moduleKey, c.finishKey)));
    const retired = rows.filter((r) => !known.has(modularMappingKey(r.moduleKey, r.finishKey))).map(({ product: _p, ...r }) => r);
    return { systemId: id, status: system.status, currentRev: system.currentRev, issues, presets, coverage, retired };
  }

  // ───────────────────────── public reads (§5) ─────────────────────────

  /** The configurator read of an ACTIVE system (flag on only); the mapping is filtered to publicly visible products. */
  async publicBySlug(slug: string) {
    if (!this.config.get('MODULAR_ENABLED')) throw notFound();
    const system = await this.prisma.modularSystem.findFirst({ where: { slug, status: 'ACTIVE' }, select: { id: true } });
    if (!system) throw notFound();
    return this.publicView(system.id);
  }

  /** An ACTIVE system by id (flag on only): what a `?compose=` draft names. A non-ACTIVE id reads like a random uuid. */
  async publicById(id: string) {
    if (!this.config.get('MODULAR_ENABLED')) throw notFound();
    return this.publicView(id);
  }

  /** The ACTIVE system a publicly visible product is mapped to (flag on only). */
  async publicByProduct(productId: string) {
    if (!this.config.get('MODULAR_ENABLED')) throw notFound();
    const row = await this.prisma.modularSystemProduct.findFirst({
      where: { productId, system: { status: 'ACTIVE' }, product: PUBLIC_PRODUCT_INPUT },
      select: { systemId: true },
    });
    if (!row) throw notFound();
    return this.publicView(row.systemId);
  }

  private async publicView(id: string) {
    // MOD-8: the same ACTIVE/current-revision reading as the catalogue series card (`active-revision.ts`).
    const system = await this.prisma.modularSystem.findFirst({
      where: { id, ...ACTIVE_SYSTEM_WHERE },
      select: {
        id: true, slug: true, name: true, kind: true, currentRev: true,
        ...CURRENT_REVISION_SELECT,
        products: { where: { product: PUBLIC_PRODUCT_INPUT }, orderBy: [{ moduleKey: 'asc' }, { finishKey: 'asc' }], select: PUBLIC_MAPPING_SELECT },
      },
    });
    if (!system || !system.currentRevision) throw notFound();
    const { currentRevision, products, ...rest } = system;
    return { system: rest, payload: currentRevision.payload, mapping: products.map(publicMappingOf) };
  }

  /** One revision of any system whatever its status (the admin history of a DRAFT system included). */
  async revision(id: string, rev: number) {
    if (rev < 1 || rev > 2_147_483_647) throw notFound();
    const row = await this.prisma.modularSystemRev.findUnique({
      where: { systemId_rev: { systemId: id, rev } },
      select: { rev: true, payloadVersion: true, payload: true, createdAt: true },
    });
    if (!row) throw notFound();
    return row;
  }

  /**
   * Immutable revisions by `(systemId, rev)`, flag-independent, for stored designs. Only published revisions are served
   * (`rev <= publishedRev`): a DRAFT system has none, an ACTIVE one has published its current revision, and a revision
   * appended while HIDDEN stays unpublished. Anything else reads as not found, exactly like a random id.
   */
  async revisionsByPairs(pairs: readonly { systemId: string; rev: number }[]) {
    if (!pairs.length) return [];
    const rows = await this.prisma.modularSystemRev.findMany({
      where: { OR: pairs.map(({ systemId, rev }) => ({ systemId, rev })), system: { status: { not: 'DRAFT' }, publishedRev: { not: null } } },
      select: { systemId: true, rev: true, payload: true, system: { select: { publishedRev: true } } },
      orderBy: [{ systemId: 'asc' }, { rev: 'asc' }],
    });
    return rows.filter((r) => r.rev <= r.system.publishedRev!).map(({ system: _s, ...r }) => r);
  }

  // ───────────────────────── internals ─────────────────────────

  /** `SELECT … FOR UPDATE` on the system row, then the row itself; 404 when it does not exist. */
  private async lock(tx: Tx, id: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM modular_systems WHERE id = ${id} FOR UPDATE`;
    if (!locked.length) throw notFound();
    return tx.modularSystem.findUniqueOrThrow({ where: { id }, select: SYSTEM_SELECT });
  }

  /** Compare-and-set write of `data` plus the version bump; staff authoring is moderated at write. */
  private async bump(tx: Tx, id: string, contentVersion: number, data: Prisma.ModularSystemUpdateManyMutationInput) {
    const written = await tx.modularSystem.updateMany({
      where: { id, contentVersion },
      data: { ...data, contentVersion: { increment: 1 }, moderatedVersion: contentVersion + 1 },
    });
    if (written.count !== 1) throw versionConflict(contentVersion);
  }

  private mappingRows(tx: Tx, systemId: string): Promise<MappingRow[]> {
    return tx.modularSystemProduct.findMany({
      where: { systemId },
      orderBy: { id: 'asc' },
      select: { id: true, moduleKey: true, finishKey: true, productId: true, variantId: true },
    });
  }

  /** Mapping rows (with keys still in `payload`) whose product no longer fits the module footprint. */
  private async footprintMisfits(tx: Tx, rows: MappingRow[], payload: ModularSystemRevPayload): Promise<MappingRow[]> {
    const modules = new Map(payload.modules.map((m) => [m.key, m]));
    const relevant = rows.filter((r) => modules.has(r.moduleKey));
    if (!relevant.length) return [];
    const products = await tx.product.findMany({ where: { id: { in: [...new Set(relevant.map((r) => r.productId))] } }, select: { id: true, width: true, depth: true } });
    const dims = new Map(products.map((p) => [p.id, p]));
    return relevant.filter((r) => {
      const p = dims.get(r.productId);
      return !p || footprintMiss(p, modules.get(r.moduleKey)!.footprint) !== null;
    });
  }

  /**
   * §4 ACTIVE preconditions (DRAFT -> ACTIVE and HIDDEN -> ACTIVE): a current revision, a clean payload, every preset
   * mapped in the default finish, every product of those presets publicly visible, and every mapping row (with a key of
   * the current payload) inside the footprint tolerance.
   */
  private async activePreconditions(tx: Tx, id: string, kind: ModularSystemKind, currentRev: number | null): Promise<string[]> {
    if (currentRev === null) return ['no-revision'];
    const revision = await tx.modularSystemRev.findUniqueOrThrow({ where: { systemId_rev: { systemId: id, rev: currentRev } }, select: { payload: true } });
    const issues = validateModularRevPayload(revision.payload, kind);
    if (issues.length) return issues.map((i) => `payload:${i}`);
    const payload = ModularSystemRevPayloadSchema.parse(revision.payload);
    const rows = await this.mappingRows(tx, id);
    const reasons = uncoveredPresets(payload, rows).map((p) => `coverage:${p}`);
    const finish = payload.finishes[0]!.key;
    const byKey = new Map(rows.map((r) => [modularMappingKey(r.moduleKey, r.finishKey), r]));
    const presetRows = [...new Set(payload.presets.flatMap((p) => p.chain))]
      .map((m) => byKey.get(modularMappingKey(m, finish)))
      .filter((r): r is MappingRow => r !== undefined);
    if (presetRows.length) {
      const visible = await tx.product.findMany({ where: { id: { in: presetRows.map((r) => r.productId) }, ...PUBLIC_PRODUCT_INPUT }, select: { id: true } });
      const shown = new Set(visible.map((p) => p.id));
      for (const r of presetRows) if (!shown.has(r.productId)) reasons.push(`hidden:${r.moduleKey}:${r.finishKey}`);
    }
    for (const r of await this.footprintMisfits(tx, rows, payload)) reasons.push(`footprint:${r.moduleKey}:${r.finishKey}`);
    return reasons;
  }

  /**
   * §4 / MOD-9a: the category is the kind's root (`moduler-kanepe` for SOFA, `depolama` for STORAGE) or one of its descendants
   * (categories are three levels deep). The error names the kind's root.
   */
  private async assertModularCategory(kind: ModularCreateKind, categoryId: string): Promise<void> {
    const root = MODULAR_ROOT_CATEGORY_BY_KIND[kind];
    const category = await this.prisma.category.findUnique({
      where: { id: categoryId },
      select: { slug: true, parent: { select: { slug: true, parent: { select: { slug: true } } } } },
    });
    const slugs = [category?.slug, category?.parent?.slug, category?.parent?.parent?.slug];
    if (!category || !slugs.includes(root))
      throw new UnprocessableEntityException({
        code: 'MODULAR_CATEGORY_INVALID',
        message: `The category is not ${root} or one of its descendants.`,
        details: { kind, root },
      });
  }
}

/** MOD-2 §6 field names: `price`, `thumbnailUrl`, `glbUrl`, `mobileGlbUrl` of a product row selected with `ADMIN_PRODUCT_MEDIA`. */
function adminMediaOf(
  p: { price: Prisma.Decimal; images: { url: string }[]; assets: { glbUrl: string | null; mobileGlbUrl: string | null }[] },
) {
  return {
    price: Number(p.price),
    thumbnailUrl: p.images[0]?.url ?? null,
    glbUrl: p.assets[0]?.glbUrl ?? null,
    mobileGlbUrl: p.assets[0]?.mobileGlbUrl ?? null,
  };
}

/**
 * §5's public mapping entry: product `{id, name, price, width, depth, height, thumbnail, glb, mobileGlb}` (MOD-9a: the catalogue
 * dimensions in metres, additive) and variant `{id, name, priceDelta, available}`.
 */
export function publicMappingOf(row: PublicMappingRow) {
  const asset = row.product.assets[0];
  return {
    moduleKey: row.moduleKey,
    finishKey: row.finishKey,
    product: {
      id: row.product.id,
      name: row.product.name,
      price: Number(row.product.price),
      width: row.product.width,
      depth: row.product.depth,
      height: row.product.height,
      thumbnail: row.product.images[0]?.url ?? null,
      glb: asset?.glbUrl ?? null,
      mobileGlb: asset?.mobileGlbUrl ?? null,
    },
    variant: row.variant
      ? { id: row.variant.id, name: row.variant.name, priceDelta: Number(row.variant.priceDelta), available: row.variant.available }
      : null,
  };
}
