import { Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConflictResponse, ApiConsumes, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AssetStatus, type Prisma, Role } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { assertCurtainWritable, curtainSpecOf, writeCurtainType } from '../catalog/curtain-spec';
import { ProductLightSpecResponse } from '../catalog/dto/light-profile.dto';
import { MAX_IES_BYTES } from '../catalog/ies-validate';
import { currentRecessShapeOf, deleteProductCustomIes, lightSpecOfProduct, uploadProductCustomIes } from '../catalog/light-spec';
import { CurtainSpecDto } from '../catalog/dto/surface-spec.dto';
import { AdminFamilyResponse, UpdateFamilyMemberDto } from './admin-product-family.dto';
import { AdminProductFamilyService } from './admin-product-family.service';
import { AdminProductModerationService, type QueueView } from './admin-product-moderation.service';
import { PLATFORM_PRODUCT_LOCKED } from '../config-lines/platform-owner';
import { NOT_A_SYSTEM_REJECTION } from '../photo-model/accept.sweep';

class ProductQueueQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: ['queue', 'taken_down'], default: 'queue' })
  @IsOptional()
  @IsIn(['queue', 'taken_down'])
  view?: QueueView;

  @ApiPropertyOptional({ enum: ['new', 'update'] })
  @IsOptional()
  @IsIn(['new', 'update'])
  kind?: 'new' | 'update';

  @ApiPropertyOptional({ enum: ['high'] })
  @IsOptional()
  @IsIn(['high'])
  risk?: 'high';

  @ApiPropertyOptional({ maxLength: 100, description: 'Product name, store or SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

class ReviewedDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

class BulkReviewedDto {
  @ApiProperty({ type: [String], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  ids!: string[];
}

class ProductDecisionDto {
  @ApiProperty({ enum: REASON_CODES })
  @IsIn(REASON_CODES)
  reasonCode!: ReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  note!: string;
}

class RestoreDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  note!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

/** CV2-21 21a0: the admin edit of a curtain's type. `curtain` must be sent: an object sets it, `null` removes it (Belirtilmemiş). */
class UpdateCurtainTypeDto {
  @ApiProperty({ type: CurtainSpecDto, nullable: true })
  @ValidateIf((_o, value) => value !== null)
  @IsDefined()
  @ValidateNested()
  @Type(() => CurtainSpecDto)
  curtain!: CurtainSpecDto | null;
}

class NextQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  after?: string;
}

const ALREADY_REVIEWED = { code: 'PRODUCT_NOT_IN_QUEUE', message: 'This product is not waiting for review.' };

/**
 * A10 Ürün Moderasyon Kuyruğu / A11 Ürün Moderasyonu Detay [FR-AST-08] — post-publication review (K2): products
 * stay live while waiting; the team marks them reviewed, asks for changes (e-mail) or takes them down (hidden
 * from every public surface until restored). The vendor's publishing, CSV import and quota flows are untouched.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog', 'moderation')
@Controller('admin/products')
export class AdminProductsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly moderation: AdminProductModerationService,
    private readonly families: AdminProductFamilyService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly storage: StorageService,
  ) {}

  @Get('moderation')
  @ApiOperation({ summary: 'Products waiting for review (or taken down), oldest change first, with checks and risk' })
  async queue(@Query() query: ProductQueueQuery) {
    const { take, skip } = pageArgs(query);
    const { items, total } = await this.moderation.list(
      { view: query.view ?? 'queue', kind: query.kind, risk: query.risk, q: query.q, vendorId: query.vendorId },
      take,
      skip,
    );
    return paged(items, total, query);
  }

  @Get('moderation/counts')
  @ApiOperation({ summary: 'Counters for the queue filters' })
  counts() {
    return this.moderation.counts();
  }

  @Get('moderation/next')
  @ApiOperation({ summary: 'The next product to review after the given one (A11 "Sıradaki ürüne geç")' })
  async next(@Query() query: NextQuery): Promise<{ id: string | null }> {
    const queue = (await this.moderation.list({ view: 'queue' }, 200, 0)).items;
    const index = query.after ? queue.findIndex((p) => p.id === query.after) : -1;
    const next = queue[index + 1] ?? (index === -1 ? queue[0] : undefined);
    return { id: next?.id ?? null };
  }

  @Post('reviewed')
  @ApiOperation({ summary: 'Mark several queued products reviewed at once (A10 "Toplu incele")' })
  async bulkReviewed(@Body() dto: BulkReviewedDto, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; name: string }[]>`
        UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
         WHERE id = ANY (${dto.ids}::text[]) AND deleted_at IS NULL AND taken_down_at IS NULL
           AND (moderated_version IS NULL OR moderated_version < content_version)
     RETURNING id, name`;
      for (const row of rows) {
        await this.audit.record({ actorId: admin.id, action: 'product.review', targetType: 'product', targetId: row.id, targetLabel: row.name, metadata: { bulk: true } }, tx);
      }
      return { reviewed: rows.map((r) => r.id), skipped: dto.ids.filter((id) => !rows.some((r) => r.id === id)) };
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'A11: the product as customers see it, its checks, its 3D model and the vendor' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        surface: true,
        opening: true,
        curtain: true,
        lightSpec: true,
        category: { select: { id: true, name: true, slug: true, depth: true, placementRule: true } },
        images: { orderBy: { sortOrder: 'asc' }, select: { id: true, url: true, width: true, height: true } },
        assets: { where: { isCurrent: true }, take: 1, select: { id: true, status: true, tier: true, glbObjectKey: true, version: true } },
        vendor: { select: { id: true, companyName: true, slug: true, status: true } },
        _count: { select: { variants: true } },
      },
    });
    if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    const [checks, activeProducts, takedowns, rejectedAssets, family] = await Promise.all([
      this.moderation.checks(id),
      this.prisma.product.count({ where: { vendorId: product.vendorId, status: 'ACTIVE', deletedAt: null, takenDownAt: null } }),
      this.prisma.adminAuditLog.count({ where: { action: 'product.take_down', metadata: { path: ['vendorId'], equals: product.vendorId } } }),
      // System-rejected AI-08 repair children are not a vendor's rejected uploads.
      // Review of 82ad7418 (m1): nor the accept sweep's automatic rejections of photo models (photos or a consent withdrawn).
      this.prisma.asset3D.count({ where: { product: { vendorId: product.vendorId }, status: AssetStatus.REJECTED, repairSourceAssetId: null, ...NOT_A_SYSTEM_REJECTION } }),
      // CV2-05v-3c: the family this product belongs to, hidden members included, so one colour is moderated with its context.
      this.families.forProduct(id),
    ]);
    const { searchVector: _sv, moderatedById: _mb, takenDownById: _tb, assets: _assets, curtain: curtainRow, lightSpec: lightSpecRow, ...rest } = product as typeof product & { searchVector?: unknown };
    // Same rule as the asset detail: no raw model URL before approval; the admin gets a short-lived signed link.
    const current = product.assets[0];
    const model = current
      ? {
          id: current.id,
          status: current.status,
          tier: current.tier,
          version: current.version,
          previewUrl: current.glbObjectKey ? await this.storage.presignGet(current.glbObjectKey) : null,
        }
      : null;
    return {
      ...rest,
      // CV2-21 (R8): the type only while the leaf is `perde`.
      curtain: curtainSpecOf(curtainRow, product.category?.slug),
      lightSpec: lightSpecOfProduct(lightSpecRow, product.fixtureType, product.category?.slug, currentRecessShapeOf(product.assets)),
      price: Number(product.price),
      averageScore: Number(product.averageScore),
      model,
      checks: checks ? { failed: checks.failedChecks, risk: checks.risk, kind: checks.kind, productKind: checks.productKind, hasModel: checks.hasModel } : null,
      inQueue: Boolean(
        !product.takenDownAt && product.status === 'ACTIVE' && (product.moderatedVersion === null || product.moderatedVersion < product.contentVersion),
      ),
      vendorSummary: { activeProducts, previousTakedowns: takedowns, rejectedAssets },
      family,
    };
  }

  @Patch(':id/family-member')
  @AdminAreas('catalog')
  @ApiOperation({
    summary:
      'CV2-05v-3c: edit the label, swatch colour, axis, order or default of a product family member (audited, admin only). The product name is not changed.',
  })
  @ApiOkResponse({ type: AdminFamilyResponse })
  @ApiConflictResponse({ description: 'FAMILY_LABEL_TAKEN or FAMILY_DEFAULT_CONFLICT' })
  updateFamilyMember(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFamilyMemberDto, @CurrentUser() admin: AuthUser): Promise<AdminFamilyResponse> {
    return this.families.updateMember(id, dto, admin.id);
  }

  @Patch(':id/curtain-type')
  @AdminAreas('catalog')
  @ApiOperation({
    summary:
      'CV2-21: set or remove the curtain type (Tül / Fon / Karartma) of a perde product (audited, admin only). Keeps the moderation state: a product that was reviewed stays reviewed, one that was pending stays pending.',
  })
  @ApiOkResponse({ schema: { type: 'object', required: ['id', 'curtain'], properties: { id: { type: 'string' }, curtain: { allOf: [{ $ref: '#/components/schemas/CurtainSpecDto' }], nullable: true } } } })
  async updateCurtainType(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCurtainTypeDto, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      // Locked first, so "was it moderated-current before this edit" cannot change under us (R9).
      const rows = await tx.$queryRaw<{ name: string; kind: string; slug: string; vendor_id: string; moderated_version: number | null; content_version: number }[]>`
        SELECT p.name, p.kind::text AS kind, c.slug, p.vendor_id, p.moderated_version, p.content_version
          FROM products p JOIN categories c ON c.id = p.category_id
         WHERE p.id = ${id} AND p.deleted_at IS NULL FOR UPDATE OF p`;
      const row = rows[0];
      if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
      assertCurtainWritable(row.kind, row.slug, dto.curtain);
      const wasCurrent = row.moderated_version !== null && row.moderated_version === row.content_version;
      const { before, after } = await writeCurtainType(tx, id, dto.curtain ? { curtainType: dto.curtain.curtainType } : null);
      if (before !== after) {
        // R9: the admin's own edit does not queue the product for review; an already pending one stays pending.
        if (wasCurrent) await tx.$executeRaw`UPDATE products SET moderated_version = content_version WHERE id = ${id}`;
        await this.audit.record(
          { actorId: admin.id, action: 'product.curtain_type_update', targetType: 'product', targetId: id, targetLabel: row.name, metadata: { vendorId: row.vendor_id, before, after, moderationKept: wasCurrent } },
          tx,
        );
      }
      return { id, curtain: after ? { curtainType: after } : null };
    });
  }

  @Post(':id/light-ies')
  @AdminAreas('catalog')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IES_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'S7-02 (Işık-2): Upload a manufacturer IES file on a lighting product (audited, admin only).' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'sourceUrl', 'licenceTerms'],
      properties: {
        file: { type: 'string', format: 'binary' },
        sourceUrl: { type: 'string' },
        licenceTerms: { type: 'string' },
      },
    },
  })
  @ApiOkResponse({ type: ProductLightSpecResponse })
  async uploadLightIes(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { sourceUrl?: unknown; licenceTerms?: unknown },
    @CurrentUser() admin: AuthUser,
  ): Promise<ProductLightSpecResponse> {
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({
        where: { id, deletedAt: null },
        include: {
          lightSpec: true,
          category: { select: { slug: true } },
          assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 },
        },
      });
      if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
      const result = await uploadProductCustomIes({
        prisma: tx,
        storage: this.storage,
        product,
        file,
        sourceUrl: body?.sourceUrl,
        licenceTerms: body?.licenceTerms,
      });
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'product.light_ies_upload',
          targetType: 'product',
          targetId: id,
          targetLabel: product.name,
          metadata: { vendorId: product.vendorId, sha256: result.customIes?.sha256, sourceUrl: result.customIes?.sourceUrl },
        },
        tx,
      );
      return result;
    });
  }

  @Delete(':id/light-ies')
  @AdminAreas('catalog')
  @ApiOperation({ summary: 'S7-02 (Işık-2): Remove the custom manufacturer IES file from a lighting product (audited, admin only).' })
  @ApiOkResponse({ type: ProductLightSpecResponse, nullable: true })
  async deleteLightIes(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: AuthUser,
  ): Promise<ProductLightSpecResponse | null> {
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({
        where: { id, deletedAt: null },
        include: {
          lightSpec: true,
          category: { select: { slug: true } },
          assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 },
        },
      });
      if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
      const result = await deleteProductCustomIes({
        prisma: tx,
        storage: this.storage,
        product,
      });
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'product.light_ies_delete',
          targetType: 'product',
          targetId: id,
          targetLabel: product.name,
          metadata: { vendorId: product.vendorId },
        },
        tx,
      );
      return result;
    });
  }

  @Post(':id/reviewed')
  @ApiOperation({ summary: 'Mark a queued product reviewed; it returns to the queue after its next content change' })
  reviewed(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewedDto, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const product = await this.claimReview(tx, id, admin);
      await this.audit.record({ actorId: admin.id, action: 'product.review', targetType: 'product', targetId: id, targetLabel: product.name, note: dto.note, metadata: { vendorId: product.vendor_id } }, tx);
      return { id, moderated: true };
    });
  }

  @Post(':id/request-changes')
  @ApiOperation({ summary: 'Ask the vendor to fix the listing (e-mail); the product stays live and leaves the queue' })
  async requestChanges(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductDecisionDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    await this.assertNotPlatformProduct(id);
    const product = await this.prisma.$transaction(async (tx) => {
      const row = await this.claimReview(tx, id, admin);
      await this.audit.record(
        { actorId: admin.id, action: 'product.request_changes', targetType: 'product', targetId: id, targetLabel: row.name, reasonCode: dto.reasonCode, note, metadata: { vendorId: row.vendor_id } },
        tx,
      );
      return row;
    });
    const to = await this.vendorEmail(product.vendor_id);
    if (to) void this.mail.sendProductChangesRequested(to, product.name, note);
    return { id, moderated: true };
  }

  @Post(':id/take-down')
  @ApiOperation({ summary: 'Take a product down: hidden from customers until restored; reason required, vendor notified' })
  async takeDown(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductDecisionDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    await this.assertNotPlatformProduct(id);
    const product = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
        UPDATE products SET taken_down_at = now(), takedown_reason = ${note}, taken_down_by_id = ${admin.id},
               moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
         WHERE id = ${id} AND deleted_at IS NULL AND taken_down_at IS NULL`;
      if (claimed === 0) {
        const exists = (await tx.product.count({ where: { id, deletedAt: null } })) > 0;
        throw claimLost(exists, { code: 'PRODUCT_ALREADY_TAKEN_DOWN', message: 'This product is already taken down.' }, 'Product not found.');
      }
      const row = await tx.product.findUniqueOrThrow({ where: { id }, select: { name: true, vendorId: true } });
      const familyId = await this.familyIdOf(tx, id);
      await this.audit.record(
        { actorId: admin.id, action: 'product.take_down', targetType: 'product', targetId: id, targetLabel: row.name, reasonCode: dto.reasonCode, note, metadata: { vendorId: row.vendorId, ...(familyId ? { familyId } : {}) } },
        tx,
      );
      return row;
    });
    const to = await this.vendorEmail(product.vendorId);
    if (to) void this.mail.sendProductTakenDown(to, product.name, note);
    return { id, takenDown: true };
  }

  @Post(':id/restore')
  @ApiOperation({ summary: 'Put a taken-down product back (its own status decides whether it is public)' })
  async restore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RestoreDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    const product = await this.prisma.$transaction(async (tx) => {
      // Restoring counts as a review of the current content.
      const claimed = await tx.$executeRaw`
        UPDATE products SET taken_down_at = NULL, takedown_reason = NULL, taken_down_by_id = NULL,
               moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
         WHERE id = ${id} AND deleted_at IS NULL AND taken_down_at IS NOT NULL`;
      if (claimed === 0) {
        const exists = (await tx.product.count({ where: { id, deletedAt: null } })) > 0;
        throw claimLost(exists, { code: 'PRODUCT_NOT_TAKEN_DOWN', message: 'This product is not taken down.' }, 'Product not found.');
      }
      const row = await tx.product.findUniqueOrThrow({ where: { id }, select: { name: true, vendorId: true } });
      const familyId = await this.familyIdOf(tx, id);
      await this.audit.record(
        { actorId: admin.id, action: 'product.restore', targetType: 'product', targetId: id, targetLabel: row.name, reasonCode: dto.reasonCode, note, metadata: { vendorId: row.vendorId, ...(familyId ? { familyId } : {}) } },
        tx,
      );
      return row;
    });
    const to = await this.vendorEmail(product.vendorId);
    if (to) void this.mail.sendProductRestored(to, product.name);
    return { id, takenDown: false };
  }

  /**
   * CV3-01b §3.3: a platform line product is authored through the config-line API (its vendor is the SUSPENDED platform
   * owner, its e-mail a `.invalid` address); vendor-facing decisions on it are refused with 409.
   */
  private async assertNotPlatformProduct(id: string): Promise<void> {
    const platform = await this.prisma.product.count({ where: { id, vendor: { platform: { isNot: null } } } });
    if (platform > 0) throw new ConflictException(PLATFORM_PRODUCT_LOCKED);
  }

  /** The product family a product belongs to (CV2-05v-3c: take-down and restore audit rows carry it), or null. */
  private async familyIdOf(tx: Prisma.TransactionClient, productId: string): Promise<string | null> {
    return (await tx.productFamilyMember.findUnique({ where: { productId }, select: { familyId: true } }))?.familyId ?? null;
  }

  /** Claims a queued product: of two concurrent decisions one wins, the other answers 409. */
  private async claimReview(tx: Prisma.TransactionClient, id: string, admin: AuthUser) {
    const rows = await tx.$queryRaw<{ name: string; vendor_id: string }[]>`
      UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = ${admin.id}
       WHERE id = ${id} AND deleted_at IS NULL AND taken_down_at IS NULL
         AND (moderated_version IS NULL OR moderated_version < content_version)
   RETURNING name, vendor_id`;
    if (!rows[0]) {
      const exists = (await tx.product.count({ where: { id, deletedAt: null } })) > 0;
      throw claimLost(exists, ALREADY_REVIEWED, 'Product not found.');
    }
    return rows[0];
  }

  /** The store's contact for listing decisions: the owner's account e-mail. */
  private async vendorEmail(vendorId: string): Promise<string | null> {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { id: vendorId }, select: { user: { select: { email: true } } } });
    return vendor?.user.email ?? null;
  }
}
