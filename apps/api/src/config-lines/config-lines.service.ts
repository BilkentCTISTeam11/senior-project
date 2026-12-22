import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CONFIG_FINISH_KINDS,
  CONFIG_MODULE_ANCHOR,
  CONFIG_MODULE_CATEGORY_SLUGS,
  isConfigModuleCategorySlug,
  lineKindOfModuleType,
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  PlacedItemConfigSchema,
  configPayloadVersionFor,
  configRevisionPayloadSchemaFor,
  isStorageModuleType,
  configLineOptionsChangeIssues,
  lineOptionsPriceIssues,
  RENODA_REFERENCE_CARD_V1,
  configRevisionPayloadIssues,
  type ConfigContentIssue,
  type ConfigModuleType,
  type ConfigRevisionPayloadAny,
  type PlacedItemConfig,
} from '@keyif/scene-schema';
import {
  carcassFeasibility,
  lineCarcassIssues,
  lineCarcassOf,
  missingCarcassKeys,
  resolveConfig,
  wellKnownOptionIssues,
  type CarcassInfeasible,
  type LineCarcass,
  type ProductConfigTemplateRef,
} from '@keyif/scene-engine';
import { type z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { isSlugConflict, uniqueSlug } from '../catalog/product-identity';
import { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  type CreateConfigLineDto,
  type CreateConfigRevisionDto,
  type CreateConfigTemplateDto,
  type UpdateConfigLineDto,
} from './config-lines.dto';
import { ensurePlatformLineOwner } from './platform-owner';
import { PLATFORM_BINDING_SELECT, placeable } from './template-visibility';

/** At most this many `(productId, rev)` pairs per revisions read (CV3-01b §5). */
export const REVISION_PAIRS_MAX = 100;

/** A pinned revision as the §5 reads return it (the key columns, the payload version and the stored payload). */
export interface RevisionRead {
  productId: string;
  rev: number;
  payloadVersion: number;
  payload: Prisma.JsonValue;
}

/**
 * A line's option catalogue as the §5 options read returns it (hidden entries included and flagged), with its carcass
 * defaults, all six keys (CV3-02a §8; a gap reads as the engine default).
 */
export interface LineOptionsRead {
  id: string;
  status: string;
  contentVersion: number;
  options: Prisma.JsonValue;
  carcassDefaults: LineCarcass;
}

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Line not found.' });

type Tx = Prisma.TransactionClient;

/** At most this many zod issues are echoed in a 422 body. */
const MAX_ISSUES = 20;

const zodIssues = (error: z.ZodError): ConfigContentIssue[] =>
  error.issues.slice(0, MAX_ISSUES).map((i) => ({ path: i.path.map(String).join('.'), code: i.code }));

const invalid = (
  code: 'CONFIG_PAYLOAD_INVALID' | 'CONFIG_OPTIONS_INVALID' | 'CONFIG_CARCASS_INVALID',
  issues: ConfigContentIssue[],
  extra: Record<string, unknown> = {},
) =>
  new UnprocessableEntityException({
    code,
    message:
      code === 'CONFIG_PAYLOAD_INVALID'
        ? 'The template revision is not valid.'
        : code === 'CONFIG_OPTIONS_INVALID'
          ? 'The option catalogue is not valid.'
          : 'The carcass defaults are not valid.',
    details: { issues: issues.slice(0, MAX_ISSUES), ...extra },
  });

/** CV3-02a §5: the first infeasible combination as a 422 issue (`feasibility:<reason>`) plus the combination itself. */
const infeasibleIssue = (found: CarcassInfeasible): ConfigContentIssue => ({ path: 'feasibility', code: found.reason });

/** JSON with sorted object keys, so two equal documents compare equal whatever their key order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * CV3-01b §4 — admin authoring of configurable lines, template products and their immutable revisions. Staff-authored
 * content is published as moderated at write time: every write ends with `moderated_version = content_version` in its
 * own transaction (the DB trigger bumps the content version when a template's revision pointer moves), so it never
 * enters the A10 queue. Every write is audited in its transaction.
 */
@Injectable()
export class ConfigLinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ───────────────────────── editor and share reads (§5, 01b-2) ─────────────────────────
  // The SUSPENDED platform owner's products are let back in here (§3.3, fourth place): these reads serve templates by
  // their line, whatever the owner's status. A DRAFT line is unpublished and is never served.

  /**
   * Immutable revisions by `(productId, rev)`, flag-independent, for stored designs and the share view. Pairs that do
   * not exist or belong to a DRAFT line are left out.
   */
  async revisionsByPairs(pairs: readonly { productId: string; rev: number }[]): Promise<RevisionRead[]> {
    if (!pairs.length) return [];
    const rows = await this.prisma.productConfigTemplateRev.findMany({
      where: {
        OR: pairs.map(({ productId, rev }) => ({ productId, rev })),
        product: { configTemplate: { is: { line: { status: { not: 'DRAFT' } } } } },
      },
      select: { productId: true, rev: true, payloadVersion: true, payload: true },
      orderBy: [{ productId: 'asc' }, { rev: 'asc' }],
    });
    return rows;
  }

  /** A line's option catalogue (hidden entries included, flagged), flag-independent; 404 for an unknown or DRAFT line. */
  async lineOptions(id: string): Promise<LineOptionsRead> {
    const line = await this.prisma.configLine.findFirst({
      where: { id, status: { not: 'DRAFT' } },
      select: { id: true, status: true, contentVersion: true, options: true, carcassDefaults: true },
    });
    if (!line) throw notFound();
    return { ...line, carcassDefaults: lineCarcassOf(line.carcassDefaults) };
  }

  /**
   * The palette of an ACTIVE line (used from 05a): only while CUSTOM_FURNITURE_ENABLED is on (404 otherwise), non-hidden
   * options, and its placeable template products with their current revisions.
   */
  async palette(slug: string) {
    if (!this.config.get('CUSTOM_FURNITURE_ENABLED')) throw notFound();
    const line = await this.prisma.configLine.findFirst({
      where: { slug, status: 'ACTIVE' },
      select: {
        id: true, slug: true, name: true, kind: true, status: true, contentVersion: true, carcassDefaults: true, options: true,
        templates: {
          orderBy: [{ createdAt: 'asc' }, { productId: 'asc' }],
          select: {
            productId: true, moduleType: true, currentRev: true, seedKey: true,
            product: {
              select: {
                name: true, slug: true, anchorType: true, width: true, height: true, depth: true,
                status: true, deletedAt: true, takenDownAt: true,
                vendor: { select: { status: true, ...PLATFORM_BINDING_SELECT } },
              },
            },
            currentRevision: { select: { payloadVersion: true, payload: true } },
          },
        },
      },
    });
    // CV3-09 §6: a storage line is not served while CUSTOM_STORAGE_ENABLED is off.
    if (!line || (line.kind === 'STORAGE' && !this.storageEnabled())) throw notFound();
    const options = ConfigLineOptionsSchema.parse(line.options);
    const { templates, ...rest } = line;
    return {
      ...rest,
      carcassDefaults: lineCarcassOf(line.carcassDefaults),
      options: Object.fromEntries(Object.entries(options).map(([kind, entries]) => [kind, entries.filter((o) => !o.hidden)])),
      templates: templates
        .filter((t) => placeable({ ...t.product, configTemplate: { line: { status: line.status } } }))
        .map((t) => ({
          productId: t.productId,
          name: t.product.name,
          slug: t.product.slug,
          moduleType: t.moduleType,
          /** CV3-09h: the seed's stable key (null for a template an admin authored): the storage tool maps its presets to templates by it. */
          seedKey: t.seedKey,
          anchorType: t.product.anchorType,
          width: t.product.width,
          height: t.product.height,
          depth: t.product.depth,
          currentRev: t.currentRev,
          payloadVersion: t.currentRevision.payloadVersion,
          payload: t.currentRevision.payload,
        })),
    };
  }

  /**
   * The revisions and line catalogues a shared (read-only, unauthenticated) scene needs (§5; review S4): each configured
   * item's pinned revision only (a share is never edited, so no current revision), and per involved line its non-hidden
   * options plus the hidden ones the shown configs use. DRAFT lines are never served.
   */
  async sceneReads(
    items: readonly { productId: string; config?: PlacedItemConfig }[],
    products: readonly { id: string; configTemplate?: ProductConfigTemplateRef | null }[],
  ): Promise<{ revisions: RevisionRead[]; lines: LineOptionsRead[] }> {
    const templates = new Map(products.flatMap((p) => (p.configTemplate && p.configTemplate.lineStatus !== 'DRAFT' ? [[p.id, p.configTemplate] as const] : [])));
    if (!templates.size) return { revisions: [], lines: [] };
    const configured = items.flatMap((item) => (item.config && templates.has(item.productId) ? [{ productId: item.productId, config: item.config }] : []));
    const pinned = new Map(configured.map(({ productId, config }) => [`${productId}:${config.templateRev}`, { productId, rev: config.templateRev }]));
    // Finish ids each line's shown configs use, per kind: hidden ones stay visible to the share only when used.
    const used = new Map<string, Set<string>>();
    for (const { productId, config } of configured)
      for (const kind of CONFIG_FINISH_KINDS) {
        const id = config[kind];
        const key = `${templates.get(productId)!.lineId}:${kind}`;
        if (id !== undefined) used.set(key, (used.get(key) ?? new Set<string>()).add(id));
      }
    const lineIds = [...new Set([...templates.values()].map((t) => t.lineId))];
    const [revisions, rows] = await Promise.all([
      this.revisionsByPairs([...pinned.values()]),
      this.prisma.configLine.findMany({
        where: { id: { in: lineIds }, status: { not: 'DRAFT' } },
        select: { id: true, status: true, contentVersion: true, options: true, carcassDefaults: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const lines = rows.map((line) => {
      const parsed = ConfigLineOptionsSchema.safeParse(line.options);
      const options = parsed.success
        ? Object.fromEntries(
            CONFIG_FINISH_KINDS.map((kind) => [kind, parsed.data[kind].filter((o) => !o.hidden || used.get(`${line.id}:${kind}`)?.has(o.id))]),
          )
        : {};
      return { ...line, options: options as Prisma.JsonValue, carcassDefaults: lineCarcassOf(line.carcassDefaults) };
    });
    return { revisions, lines };
  }

  // ───────────────────────── reads ─────────────────────────

  async list() {
    const lines = await this.prisma.configLine.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true, slug: true, name: true, kind: true, status: true, ownerKind: true, ownerVendorId: true,
        contentVersion: true, createdAt: true, updatedAt: true, _count: { select: { templates: true } },
      },
    });
    return lines.map(({ _count, ...line }) => ({ ...line, templateCount: _count.templates }));
  }

  async detail(id: string) {
    const line = await this.prisma.configLine.findUnique({
      where: { id },
      include: {
        templates: {
          orderBy: [{ createdAt: 'asc' }, { productId: 'asc' }],
          include: {
            product: { select: { id: true, name: true, slug: true, status: true, width: true, height: true, depth: true, anchorType: true, takenDownAt: true, deletedAt: true } },
            currentRevision: { select: { rev: true, payloadVersion: true, payload: true, createdAt: true, createdById: true } },
          },
        },
      },
    });
    if (!line) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Line not found.' });
    const { templates, ...rest } = line;
    return {
      ...rest,
      templates: templates.map((t) => ({
        productId: t.productId,
        moduleType: t.moduleType,
        currentRev: t.currentRev,
        product: t.product,
        currentRevision: t.currentRevision,
      })),
    };
  }

  async revisions(productId: string) {
    const template = await this.prisma.productConfigTemplate.findUnique({ where: { productId }, select: { currentRev: true, lineId: true } });
    if (!template) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Template not found.' });
    const items = await this.prisma.productConfigTemplateRev.findMany({
      where: { productId },
      orderBy: { rev: 'desc' },
      select: { rev: true, payloadVersion: true, payload: true, createdById: true, createdAt: true },
    });
    return { productId, lineId: template.lineId, currentRev: template.currentRev, items };
  }

  // ───────────────────────── lines ─────────────────────────

  async createLine(dto: CreateConfigLineDto, admin: AuthUser) {
    const options = this.parseOptions(dto.options ?? {});
    const carcassDefaults = this.parseCarcass(dto.carcassDefaults ?? {});
    try {
      return await this.prisma.$transaction(async (tx) => {
        const owner = await ensurePlatformLineOwner(tx);
        if (owner.created)
          await this.audit.record(
            { actorId: admin.id, action: 'config.platform_owner.create', targetType: 'vendor', targetId: owner.vendorId, targetLabel: 'Renoda Standart Seri', metadata: { purpose: 'CONFIG_LINE', status: 'SUSPENDED' } },
            tx,
          );
        const line = await tx.configLine.create({
          data: {
            slug: dto.slug,
            name: dto.name.trim(),
            kind: dto.kind,
            ownerVendorId: owner.vendorId,
            ownerKind: 'PLATFORM',
            status: 'DRAFT',
            options: options as Prisma.InputJsonValue,
            carcassDefaults: carcassDefaults as Prisma.InputJsonValue,
          },
        });
        await this.audit.record(
          { actorId: admin.id, action: 'config.line.create', targetType: 'config_line', targetId: line.id, targetLabel: line.name, metadata: { slug: line.slug, kind: line.kind, status: line.status, after: { options, carcassDefaults } } as Prisma.InputJsonValue },
          tx,
        );
        return line;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException({ code: 'CONFIG_LINE_SLUG_TAKEN', message: 'Another line already uses this slug.' });
      throw error;
    }
  }

  async updateLine(id: string, dto: UpdateConfigLineDto, admin: AuthUser) {
    if (dto.name === undefined && dto.status === undefined && dto.carcassDefaults === undefined && dto.options === undefined)
      throw new BadRequestException({ code: 'NOTHING_TO_UPDATE', message: 'Send at least one field to change.' });
    return this.prisma.$transaction(async (tx) => {
      // CV3-02a review 11: hold the line row, so a template or revision written meanwhile (which takes it FOR SHARE) is
      // either seen by the carcass re-check below or judged against the new carcass after this commits.
      await tx.$queryRaw`SELECT 1 FROM config_lines WHERE id = ${id} FOR UPDATE`;
      const line = await tx.configLine.findUnique({ where: { id } });
      if (!line) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Line not found.' });
      const conflict = () =>
        new ConflictException({ code: 'CONFIG_LINE_VERSION_CONFLICT', message: 'This line was changed elsewhere. Reload to continue.', details: { contentVersion: line.contentVersion } });
      if (line.contentVersion !== dto.contentVersion) throw conflict();
      const data: Prisma.ConfigLineUpdateManyMutationInput = {};
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      if (dto.name !== undefined && dto.name.trim() !== line.name) {
        before.name = line.name;
        data.name = after.name = dto.name.trim();
      }
      if (dto.status !== undefined && dto.status !== line.status) {
        // CV3-02a §8: a published line never goes back to DRAFT (that would reopen its frozen carcass defaults).
        if (dto.status === 'DRAFT')
          throw new ConflictException({ code: 'CONFIG_LINE_PUBLISHED', message: 'A line that has left DRAFT cannot return to it. Create a new line instead.' });
        before.status = line.status;
        data.status = after.status = dto.status;
      }
      if (dto.options !== undefined) {
        const stored = ConfigLineOptionsSchema.parse(line.options);
        const next = this.parseOptions(dto.options);
        const issues = configLineOptionsChangeIssues(stored, next);
        if (issues.length) throw invalid('CONFIG_OPTIONS_INVALID', issues);
        if (stable(next) !== stable(stored)) {
          before.options = stored;
          after.options = next;
          data.options = next as Prisma.InputJsonValue;
        }
      }
      if (dto.carcassDefaults !== undefined) {
        const next = this.parseCarcass(dto.carcassDefaults);
        if (stable(next) !== stable(line.carcassDefaults)) {
          // CV3-02a §8 (also a DB trigger): frozen once the line leaves DRAFT; later changes need a new line.
          if (line.status !== 'DRAFT')
            throw new ConflictException({ code: 'CONFIG_CARCASS_FROZEN', message: 'The carcass defaults of a published line cannot change. Create a new line instead.' });
          await this.checkTemplatesFeasible(tx, id, lineCarcassOf(next));
          before.carcassDefaults = line.carcassDefaults;
          after.carcassDefaults = next;
          data.carcassDefaults = next as Prisma.InputJsonValue;
        }
      }
      // CV3-02a §4: a line leaves DRAFT only with all six carcass keys (also a DB trigger).
      if (line.status === 'DRAFT' && data.status !== undefined) {
        const carcass = ConfigLineCarcassDefaultsSchema.safeParse(data.carcassDefaults ?? line.carcassDefaults);
        const missing = carcass.success ? missingCarcassKeys(carcass.data) : [];
        if (!carcass.success || missing.length)
          throw invalid('CONFIG_CARCASS_INVALID', carcass.success ? missing.map((key) => ({ path: key, code: 'required' })) : zodIssues(carcass.error));
      }
      // Review C10: values equal to the stored ones change nothing: no version bump, no audit row.
      if (!Object.keys(data).length) return line;
      // Compare-and-set: of two PATCHes from one contentVersion exactly one lands.
      const written = await tx.configLine.updateMany({ where: { id, contentVersion: dto.contentVersion }, data: { ...data, contentVersion: { increment: 1 } } });
      if (written.count !== 1) throw conflict();
      await this.audit.record(
        { actorId: admin.id, action: 'config.line.update', targetType: 'config_line', targetId: id, targetLabel: line.name, metadata: { contentVersion: line.contentVersion + 1, before, after } as Prisma.InputJsonValue },
        tx,
      );
      return tx.configLine.findUniqueOrThrow({ where: { id } });
    });
  }

  // ───────────────────────── templates and revisions ─────────────────────────

  /**
   * `seedKey` (CV3-02c) is set only by the line seed CLI, never through the HTTP DTO; `(lineId, seedKey)` is unique, so a
   * concurrent second create of the same seed template fails instead of duplicating it.
   */
  async createTemplate(lineId: string, dto: CreateConfigTemplateDto, admin: AuthUser, { seedKey }: { seedKey?: string } = {}) {
    const line = await this.prisma.configLine.findUnique({ where: { id: lineId }, select: { id: true, ownerVendorId: true, ownerKind: true, kind: true } });
    if (!line) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Line not found.' });
    if (line.ownerKind !== 'PLATFORM')
      throw new ConflictException({ code: 'CONFIG_LINE_NOT_PLATFORM', message: 'Only platform lines are authored here.' });
    this.assertModuleTypeFitsLine(dto.moduleType, line.kind);
    // The seed CLI (operator-run, `seedKey`) may author storage templates before the flag is on: they stay invisible while it is off.
    if (isStorageModuleType(dto.moduleType) && !seedKey && !this.storageEnabled())
      throw new ConflictException({ code: 'FEATURE_DISABLED', message: 'Storage systems are not enabled in this environment.', details: { feature: 'custom-furniture-v3' } });
    // CV3-09 R4: the template's category is the reserved leaf of its line's kind.
    const leafSlug = CONFIG_MODULE_CATEGORY_SLUGS[line.kind];
    const category = await this.prisma.category.findUnique({ where: { slug: leafSlug }, select: { id: true } });
    if (!category)
      throw new ConflictException({ code: 'CONFIG_CATEGORY_MISSING', message: `The ${leafSlug} category is missing.` });
    const dims = { width: dto.width, height: dto.height, depth: dto.depth };
    const payload = await this.parsePayload(dto.payload, dims, dto.moduleType);
    const name = dto.name.trim();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          await this.assertFeasible(tx, lineId, dto.moduleType, payload, dims);
          const product = await tx.product.create({
            data: {
              vendorId: line.ownerVendorId,
              categoryId: category.id,
              name,
              slug: await uniqueSlug(tx, name),
              description: dto.description ?? '',
              price: 0,
              ...dims,
              anchorType: CONFIG_MODULE_ANCHOR[dto.moduleType],
              status: 'ACTIVE',
              kind: 'OBJECT',
            },
            select: { id: true, name: true, slug: true },
          });
          // Revision first, then the template whose pointer names it (native FK, no deferral needed).
          await this.insertRevision(tx, product.id, 1, dto.moduleType, payload, admin);
          await tx.productConfigTemplate.create({ data: { productId: product.id, lineId, moduleType: dto.moduleType, currentRev: 1, ...(seedKey ? { seedKey } : {}) } });
          await this.markModerated(tx, product.id, admin);
          await this.audit.record(
            { actorId: admin.id, action: 'config.template.create', targetType: 'product', targetId: product.id, targetLabel: product.name, metadata: { lineId, moduleType: dto.moduleType, rev: 1, payloadVersion: configPayloadVersionFor(dto.moduleType), ...(seedKey ? { seedKey } : {}) } },
            tx,
          );
          return { productId: product.id, slug: product.slug, lineId, moduleType: dto.moduleType, currentRev: 1 };
        });
      } catch (error) {
        if (attempt < 3 && isSlugConflict(error)) continue;
        throw error;
      }
    }
  }

  async createRevision(productId: string, dto: CreateConfigRevisionDto, admin: AuthUser) {
    const template = await this.prisma.productConfigTemplate.findUnique({
      where: { productId },
      select: {
        currentRev: true, lineId: true, moduleType: true,
        product: { select: { name: true, width: true, height: true, depth: true, deletedAt: true } },
      },
    });
    if (!template || template.product.deletedAt) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Template not found.' });
    // Review C6: a revision may move the default size (the product's w/d/h) in the same transaction.
    const stored = { width: template.product.width, height: template.product.height, depth: template.product.depth };
    const dims = { width: dto.width ?? stored.width, height: dto.height ?? stored.height, depth: dto.depth ?? stored.depth };
    const resized = dims.width !== stored.width || dims.height !== stored.height || dims.depth !== stored.depth;
    const payload = await this.parsePayload(dto.payload, dims, template.moduleType);
    const lost = async () => {
      const current = await this.prisma.productConfigTemplate.findUnique({ where: { productId }, select: { currentRev: true } });
      return new ConflictException({
        code: 'REVISION_CONFLICT',
        message: 'A newer revision was saved meanwhile. Reload to continue.',
        details: { currentRev: current?.currentRev ?? null },
      });
    };
    if (dto.baseRev !== template.currentRev) throw await lost();
    const rev = dto.baseRev + 1;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertFeasible(tx, template.lineId, template.moduleType, payload, dims);
        // Two appends from one base revision: the second waits on the (product_id, rev) key and fails with P2002.
        await this.insertRevision(tx, productId, rev, template.moduleType, payload, admin);
        const moved = await tx.productConfigTemplate.updateMany({ where: { productId, currentRev: dto.baseRev }, data: { currentRev: rev } });
        if (moved.count !== 1) throw new ConflictException({ code: 'REVISION_CONFLICT', message: 'A newer revision was saved meanwhile.' });
        if (resized) await tx.product.update({ where: { id: productId }, data: dims });
        await this.markModerated(tx, productId, admin);
        await this.audit.record(
          { actorId: admin.id, action: 'config.revision.create', targetType: 'product', targetId: productId, targetLabel: template.product.name, metadata: { lineId: template.lineId, moduleType: template.moduleType, baseRev: dto.baseRev, rev, payloadVersion: configPayloadVersionFor(template.moduleType), ...(resized ? { before: stored, after: dims } : {}) } },
          tx,
        );
        return { productId, currentRev: rev, ...dims };
      });
    } catch (error) {
      if (isUniqueViolation(error) || (error instanceof ConflictException && (error.getResponse() as { code?: string }).code === 'REVISION_CONFLICT'))
        throw await lost();
      throw error;
    }
  }

  // ───────────────────────── internals ─────────────────────────

  /**
   * CV3-09f: a storage module type is authored on a STORAGE line only, every other type on a KITCHEN line (the line kind picks the
   * reserved category leaf, and a template in the wrong leaf is refused by the DB trigger anyway). 09a's refusal of storage types
   * (`CONFIG_MODULE_TYPE_UNAVAILABLE`) is lifted; the kind check replaces it.
   */
  private assertModuleTypeFitsLine(moduleType: ConfigModuleType, lineKind: 'KITCHEN' | 'STORAGE'): void {
    if (lineKindOfModuleType(moduleType) !== lineKind)
      throw new BadRequestException({ code: 'CONFIG_MODULE_TYPE_LINE_MISMATCH', message: `A ${moduleType} template belongs to a ${lineKindOfModuleType(moduleType)} line.`, details: { moduleType, lineKind } });
  }

  private storageEnabled(): boolean {
    return Boolean(this.config.get('CUSTOM_STORAGE_ENABLED')) && Boolean(this.config.get('CUSTOM_FURNITURE_ENABLED'));
  }

  private insertRevision(tx: Tx, productId: string, rev: number, moduleType: ConfigModuleType, payload: ConfigRevisionPayloadAny, admin: AuthUser) {
    return tx.productConfigTemplateRev.create({
      data: { productId, rev, payloadVersion: configPayloadVersionFor(moduleType), payload: payload as Prisma.InputJsonValue, createdById: admin.id },
    });
  }

  /** Staff-authored content is reviewed by definition: the A10 queue compares versions, so it never lists it. */
  private markModerated(tx: Tx, productId: string, admin: AuthUser) {
    return tx.$executeRaw`
      UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
       WHERE id = ${productId}`;
  }

  private parseOptions(value: unknown) {
    const parsed = ConfigLineOptionsSchema.safeParse(value);
    if (!parsed.success) throw invalid('CONFIG_OPTIONS_INVALID', zodIssues(parsed.error));
    // CV3-05a5a: price-shape rules against the Renoda reference card, on create and on every option change (CV3-07: a
    // vendor card is checked against its lines the same way).
    const priceIssues = lineOptionsPriceIssues(parsed.data, RENODA_REFERENCE_CARD_V1);
    if (priceIssues.length) throw invalid('CONFIG_OPTIONS_INVALID', priceIssues);
    return parsed.data;
  }

  private parseCarcass(value: unknown) {
    const parsed = ConfigLineCarcassDefaultsSchema.safeParse(value);
    if (!parsed.success) throw invalid('CONFIG_CARCASS_INVALID', zodIssues(parsed.error));
    // CV3-02a review 9: exact even 0.1 mm values, positive thicknesses, a plinth inside a base module.
    const issues = lineCarcassIssues(parsed.data);
    if (issues.length) throw invalid('CONFIG_CARCASS_INVALID', issues);
    return parsed.data;
  }

  /**
   * CV3-02a §5 / review 11: inside the write transaction, take the line row FOR SHARE (a concurrent carcass PATCH holds
   * it FOR UPDATE) and check every size × declared value against the carcass read under that lock; 422 with the first
   * infeasible combination.
   */
  private async assertFeasible(tx: Tx, lineId: string, moduleType: ConfigModuleType, payload: ConfigRevisionPayloadAny, dims: { width: number; height: number; depth: number }) {
    const [row] = await tx.$queryRaw<{ carcass_defaults: unknown }[]>`SELECT carcass_defaults FROM config_lines WHERE id = ${lineId} FOR SHARE`;
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Line not found.' });
    const found = carcassFeasibility(moduleType, payload, lineCarcassOf(row.carcass_defaults), dims);
    if (found) throw invalid('CONFIG_PAYLOAD_INVALID', [infeasibleIssue(found)], { infeasible: found });
  }

  /**
   * CV3-02a §5: with new carcass defaults on a DRAFT line, every template's current revision must still be buildable
   * (422 CONFIG_CARCASS_INVALID naming the first template and combination that is not).
   */
  private async checkTemplatesFeasible(tx: Tx, lineId: string, line: LineCarcass): Promise<void> {
    const templates = await tx.productConfigTemplate.findMany({
      where: { lineId, product: { deletedAt: null } },
      orderBy: { productId: 'asc' },
      select: { productId: true, moduleType: true, product: { select: { width: true, height: true, depth: true } }, currentRevision: { select: { payloadVersion: true, payload: true } } },
    });
    for (const t of templates) {
      const parsed = configRevisionPayloadSchemaFor(t.currentRevision.payloadVersion)?.safeParse(t.currentRevision.payload);
      const found = parsed?.success ? carcassFeasibility(t.moduleType, parsed.data, line, t.product) : { reason: 'unsupported' as const };
      if (found)
        throw invalid('CONFIG_CARCASS_INVALID', [{ path: `templates.${t.productId}`, code: found.reason }], { infeasible: { productId: t.productId, ...found } });
    }
  }

  /**
   * §3.1 write-time validation: the schema of the module type's payload version (1; 2 for storage), the pure rules (`configRevisionPayloadIssues`), slot categories that
   * exist and are leaves, and the product's size resolving as the default configuration (every option has a default).
   * CV3-02a §5: the well-known option registry for the module type. Feasibility needs the line carcass under a lock and
   * runs in the write transaction (`assertFeasible`).
   */
  private async parsePayload(value: unknown, dims: { width: number; height: number; depth: number }, moduleType: ConfigModuleType): Promise<ConfigRevisionPayloadAny> {
    // CV3-09a (R9): the schema of the version this module type writes (2 for the storage carcass types, else 1).
    const parsed = configRevisionPayloadSchemaFor(configPayloadVersionFor(moduleType))!.safeParse(value);
    if (!parsed.success) throw invalid('CONFIG_PAYLOAD_INVALID', zodIssues(parsed.error));
    const payload = parsed.data;
    const issues = configRevisionPayloadIssues(payload, moduleType);
    const categoryIds = [...new Set((payload.slots ?? []).flatMap((s) => s.acceptsCategoryIds))];
    if (categoryIds.length) {
      // Review C8: an existing leaf, not the reserved module leaf, and visible (neither it nor an ancestor HIDDEN).
      const rows = await this.prisma.category.findMany({
        where: { id: { in: categoryIds }, children: { none: {} } },
        select: { id: true, slug: true, status: true, parent: { select: { status: true, parent: { select: { status: true } } } } },
      });
      const found = new Map(rows.map((c) => [c.id, c]));
      for (const slot of payload.slots ?? [])
        for (const id of slot.acceptsCategoryIds) {
          const c = found.get(id);
          const code = !c
            ? 'category-unknown'
            : isConfigModuleCategorySlug(c.slug)
              ? 'category-reserved'
              : [c.status, c.parent?.status, c.parent?.parent?.status].includes('HIDDEN')
                ? 'category-hidden'
                : null;
          if (code) issues.push({ path: `slots.${slot.key}.acceptsCategoryIds.${id}`, code });
        }
    }
    const config = PlacedItemConfigSchema.safeParse({ templateRev: 1, ...dims, options: {} });
    if (!config.success) issues.push({ path: 'default', code: 'default-size' });
    else {
      // Feasibility of the default size is part of the full check below.
      const resolved = resolveConfig({ productId: 'default', rev: 1, payload, finishes: {}, carcass: null }, config.data, 'default');
      if (!resolved.ok) for (const r of resolved.rejections) issues.push({ path: `default.${r.field}`, code: r.reason });
    }
    issues.push(...wellKnownOptionIssues(moduleType, payload));
    if (issues.length) throw invalid('CONFIG_PAYLOAD_INVALID', issues);
    return payload;
  }
}
