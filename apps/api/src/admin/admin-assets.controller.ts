import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { assertDrapePreserved, assertRecessPromotable, editAssetRecess, lockAsset, lockObjectProduct, PromotionTargetError, RecessMetadataError, setCurrent } from '../assets/object-promotion';
import { ApproveAssetDto, AssetRecessDto, AssetRecessResponse } from '../assets/recess-metadata.dto';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { hasRequiredGeometry, isObjectProduct } from '../catalog/object-product';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AssetStatus, ModelRequestStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { assetReviewResponse } from '../assets/vendor-assets.controller';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { CaptureJudgeService } from '../capture-ai/capture-judge.service';
import { REVIEW_QUEUES, type ReviewQueue } from '../capture-ai/review-gate';
import { CaptureReviewGate } from '../capture-ai/review-gate.service';
import { adminRefine } from '../capture-ai/refine-projection';
import { CaptureRefineStore } from '../capture-ai/refine-store';
import { PhotoModelAdminReview } from '../photo-model/photo-model-admin-review';
import { isPhotoModelAssetTier } from '../capture-evidence/evidence-purpose';
import { consentLockKey } from '../users/consent';
import { adminMayWrite } from './admin-access';

class RejectAssetDto {
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the vendor.' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListAssetsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: AssetStatus, default: AssetStatus.ADMIN_REVIEW })
  @IsOptional()
  @IsEnum(AssetStatus)
  status?: AssetStatus;

  @ApiPropertyOptional({ description: "Only this vendor's products" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional({
    enum: REVIEW_QUEUES, default: 'open',
    description: 'OC-11 A, with status ADMIN_REVIEW only: `open` (the default) leaves out the scans the score gate holds and those whose judgement is expected within minutes; `held` lists the held ones; `waiting` the ones being checked. While the gate is not `on`, `open` is everything and `waiting` is empty.',
  })
  @IsOptional()
  @IsIn(REVIEW_QUEUES)
  queue?: ReviewQueue;
}

/** A20 "Ölçü karşılaştırması": the worker's scale rule — 35 % tolerance, width and depth may be swapped. */
export const SCALE_TOLERANCE = 1.35;

type Size = { width: number; depth: number; height: number };

export function compareSize(
  asset: { boundsWidth: number | null; boundsDepth: number | null; boundsHeight: number | null },
  declared: Size,
) {
  if (asset.boundsWidth === null || asset.boundsDepth === null || asset.boundsHeight === null) return null;
  const model: Size = { width: asset.boundsWidth, depth: asset.boundsDepth, height: asset.boundsHeight };
  const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));
  const direct = Math.max(ratio(model.width, declared.width), ratio(model.depth, declared.depth), ratio(model.height, declared.height));
  const rotated = Math.max(ratio(model.width, declared.depth), ratio(model.depth, declared.width), ratio(model.height, declared.height));
  const worst = Math.min(direct, rotated);
  return {
    declared: { width: declared.width, depth: declared.depth, height: declared.height },
    model,
    rotated: rotated < direct,
    deviationPercent: Math.round((worst - 1) * 1000) / 10,
    withinTolerance: worst <= SCALE_TOLERANCE,
  };
}

const NOT_IN_REVIEW = { code: 'ASSET_NOT_IN_REVIEW', message: 'This version is not waiting for review.' };

/**
 * V26 [FR-AST-01/02]: vendor-uploaded scans that passed the automatic checks wait here for a decision.
 * Approving publishes the version as the product's current model; rejecting sends the reason back to the vendor.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/assets')
export class AdminAssetsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    // OC-05: required by Nest DI (no @Optional(): the app does not boot without it; pinned by capture-evidence.approve.spec.ts). Optional
    // only for TypeScript, so hand-built controllers in existing unit and db tests keep their three arguments.
    private readonly evidence?: CaptureEvidenceService,
    // OC-08 08b-1: the judge's admin projection and re-judge. Required by Nest DI like `evidence`; optional only for TypeScript.
    private readonly judgements?: CaptureJudgeService,
    // OC-10a part 10: approve, reject and detail of an accepted photo model. Required by Nest DI like `evidence`.
    private readonly photoModels?: PhotoModelAdminReview,
    // OC-11 A: the score gate's queues, pull-in and hold box. Required by Nest DI like `evidence`; optional only for TypeScript.
    private readonly gate?: CaptureReviewGate,
    // OC-11 slice 2a: the refinement run of a version (before/after per step, located faults, what was fixed). Required by Nest
    // DI like `evidence`; optional only for TypeScript.
    private readonly refines?: CaptureRefineStore,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Asset versions by status (default: waiting for admin review), oldest first. OC-11 A: `queue` splits the review list (open, held by the AI check, being checked)' })
  async list(@Query() query: ListAssetsQuery) {
    const status = query.status ?? AssetStatus.ADMIN_REVIEW;
    const queue = status === AssetStatus.ADMIN_REVIEW && this.gate ? await this.gate.queueWhere(query.queue ?? 'open') : {};
    const where: Prisma.Asset3DWhereInput = {
      status,
      product: { kind: 'OBJECT', ...(query.vendorId ? { vendorId: query.vendorId } : {}) },
      ...(Object.keys(queue).length > 0 ? { AND: [queue] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.asset3D.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              width: true,
              depth: true,
              height: true,
              vendor: { select: { id: true, companyName: true } },
            },
          },
        },
      }),
      this.prisma.asset3D.count({ where }),
    ]);
    // OC-08: the judgements of the whole page in one query.
    const reviews = await this.judgements?.adminReviews(rows.map((row) => row.id));
    return paged(await Promise.all(rows.map(async (row) => ({
      ...await assetReviewResponse(row, this.storage),
      ...(reviews ? { aiReview: reviews.get(row.id) ?? null } : {}),
    }))), total, query);
  }

  @Get('review-queues')
  @ApiOperation({ summary: 'OC-11 A: how many versions in review are in each queue of the score gate (open, held, waiting), and the gate\'s mode' })
  async reviewQueues() {
    const base: Prisma.Asset3DWhereInput = { status: AssetStatus.ADMIN_REVIEW, product: { kind: 'OBJECT' } };
    const count = async (queue: ReviewQueue) => {
      const where = this.gate ? await this.gate.queueWhere(queue) : queue === 'open' ? {} : { id: { in: [] } };
      return this.prisma.asset3D.count({ where: { ...base, ...(Object.keys(where).length > 0 ? { AND: [where] } : {}) } });
    };
    const [open, held, waiting] = await Promise.all(REVIEW_QUEUES.map(count));
    return { mode: this.gate?.settings.mode ?? 'off', open, held, waiting };
  }

  @Post(':id/release-hold')
  @ApiOperation({ summary: 'OC-11 A: pull a scan the score gate holds into review (audited). 409 REVIEW_HOLD_NOT_FOUND when it is not held, 409 ASSET_NOT_IN_REVIEW when decided' })
  async releaseHold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    if (!this.gate) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    return { reviewHold: await this.gate.releaseByAdmin(id, admin.id) };
  }

  @Post(':id/judge')
  @ApiOperation({ summary: 'OC-08: ask the AI judge for a new judgement of a version under review (at most 3 a day per version; audited)' })
  async judge(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    if (!this.judgements) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    return { aiReview: await this.judgements.requestByAdmin(id, admin.id) };
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Approve a version under review: it becomes VALIDATED and the product’s current model' })
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser, @Body() dto?: ApproveAssetDto) {
    return this.prisma.$transaction(async (tx) => {
      const identity = await tx.asset3D.findUnique({ where: { id }, select: { productId: true } });
      if (!identity || !await lockObjectProduct(tx, identity.productId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
      // F-01: with a revision the approval only covers what the admin reviewed (a vendor edit in between makes it stale).
      if (dto?.expectedUpdatedAt !== undefined) {
        const locked = await lockAsset(tx, identity.productId, id);
        if (locked && locked.status === AssetStatus.ADMIN_REVIEW && Date.parse(dto.expectedUpdatedAt) !== locked.updatedAt.getTime()) {
          throw new ConflictException({ code: 'ASSET_REVISION_STALE', message: 'This version changed since it was loaded. Reload and review it again.', details: { currentUpdatedAt: locked.updatedAt.toISOString() } });
        }
      }
      await this.claim(tx, id, { status: AssetStatus.VALIDATED, isCurrent: true, rejectionReason: null, reviewedAt: new Date(), reviewedById: admin.id }, identity.productId);
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      // CV2-09a1: re-read the claimed (locked) metadata and revalidate it against the measured bounds before promotion.
      try { assertRecessPromotable(asset); }
      catch (error) { if (error instanceof RecessMetadataError) throw new BadRequestException({ code: 'RECESS_INVALID', message: 'The recess depth does not fit this model; fix or clear it before approving.', details: { reason: error.reason } }); throw error; }
      await assertDrapePreserved(tx, identity.productId, id);
      try { await setCurrent(tx, identity.productId, id); }
      catch (error) { if (error instanceof PromotionTargetError) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' }); throw error; }
      // OC-05 §5: the approved model needs no photos; its root scan's evidence expires in this transaction (the sweep deletes it).
      // OC-10a part 10: for a photo model the photo set it was built from expires here as well (found through its version's
      // run). Review of 82ad7418 (P2): its run ends here too (EXPIRED, MODEL_APPROVED); the purge deletes its renders after
      // the grace. (m3) A photo model is never approved without the hooks that check it: the route refuses rather than
      // publishing it unchecked.
      let photoModel: { evidenceId: string | null; runId: string | null; acceptId: string } | null = null;
      if (isPhotoModelAssetTier(asset.tier)) {
        if (!this.photoModels || !this.evidence) {
          throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_REVIEW_UNAVAILABLE', message: 'A photo model cannot be approved right now: its checks are not available. Nothing was changed.' });
        }
        photoModel = await this.approvablePhotoModel(tx, asset.id);
      }
      await this.evidence?.expireForApprovedAsset(tx, { id: asset.id, repairSourceAssetId: asset.repairSourceAssetId, productId: asset.productId, tier: asset.tier }, photoModel?.evidenceId ?? null);
      const runEnded = photoModel?.runId ? await this.photoModels!.endRunAfterApproval(tx, photoModel.runId) : false;
      const linked = await tx.modelRequest.findUnique({ where: { deliveredAssetId: id } });
      if (linked && linked.productId !== asset.productId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
      // A team-made model for a Tier 1 request delivers the request with the approval (V31).
      const delivered = await tx.modelRequest.updateMany({
        where: { deliveredAssetId: id, productId: asset.productId, status: ModelRequestStatus.IN_PROGRESS },
        data: { status: ModelRequestStatus.DELIVERED, resolvedAt: new Date() },
      });
      // OC-11 A: deciding a version of a held lineage ends its hold, in this transaction.
      const holdEnded = await this.gate?.endOnDecision(tx, asset, admin.id) ?? null;
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'asset.approve',
          targetType: 'asset',
          targetId: id,
          targetLabel: `${asset.product.name} · v${asset.version}`,
          metadata: {
            productId: asset.productId, deliveredRequest: delivered.count > 0, recessDepth: asset.recessDepth, recessShape: asset.recessShape,
            // Review of 82ad7418 (m1): a photo model's approval names the set it expired, the accept that made it and its run.
            ...(photoModel ? { photoSetId: photoModel.evidenceId, acceptId: photoModel.acceptId, runId: photoModel.runId, runEnded } : {}),
            ...(holdEnded ? { reviewHoldEnded: holdEnded } : {}),
          },
        },
        tx,
      );
      const { product: _product, ...row } = asset;
      return assetReviewResponse(row, this.storage);
    });
  }

  @Patch(':id/placement')
  @ApiOperation({ summary: 'Set the recess depth/shape of a version under review or validated, with a transactional before/after audit (CV2-09a1)' })
  @ApiOkResponse({ type: AssetRecessResponse })
  async setPlacement(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssetRecessDto, @CurrentUser() admin: AuthUser): Promise<AssetRecessResponse> {
    return this.prisma.$transaction(async (tx) => {
      const identity = await tx.asset3D.findUnique({ where: { id }, select: { productId: true } });
      if (!identity) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
      const { asset, before } = await editAssetRecess(tx, identity.productId, id, dto, [AssetStatus.ADMIN_REVIEW, AssetStatus.VALIDATED]);
      const product = await tx.product.findUniqueOrThrow({ where: { id: identity.productId }, select: { name: true } });
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'asset.recess_update',
          targetType: 'asset',
          targetId: id,
          targetLabel: `${product.name} · v${asset.version}`,
          metadata: { productId: identity.productId, status: asset.status, by: 'admin', before, after: { recessDepth: asset.recessDepth, recessShape: asset.recessShape } },
        },
        tx,
      );
      return { id: asset.id, version: asset.version, updatedAt: asset.updatedAt.toISOString(), recessDepth: asset.recessDepth, recessShape: asset.recessShape };
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'A20: one version with its validation figures, the listing size and the version history. `aiReview` is the AI judge\'s note (it decides nothing); `aiReviewInfo` says why there is none: state EXPECTED (reason ENROLMENT, DAILY_CAP, VENDOR_BUDGET, REPAIR_CHILD, QUEUED, RETRY, HELD, BUDGET, OFF) or NONE (OFF, BUDGET, NOT_A_SCAN, PROCESSING, DECIDED, NO_RENDERS, NO_EVIDENCE, SUPERSEDED, NOT_REVIEWABLE, FAILED, SKIPPED); null when the newest judgement is done. REPAIR_CHILD means: this version, or its repaired child, will be judged. A waiting row that the judge would skip (approved meanwhile, its photos gone, superseded) reads NONE' })
  async detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin?: AuthUser) {
    const asset = await this.prisma.asset3D.findUnique({
      where: { id },
      include: {
        product: {
          select: {
            id: true,
            kind: true,
            name: true,
            slug: true,
            width: true,
            depth: true,
            height: true,
            anchorType: true,
            fixtureType: true,
            vendor: { select: { id: true, companyName: true } },
          },
        },
      },
    });
    if (!asset || !isObjectProduct(asset.product) || !hasRequiredGeometry(asset.product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
    const [versions, request] = await Promise.all([
      this.prisma.asset3D.findMany({
        where: { productId: asset.productId },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, tier: true, status: true, isCurrent: true, rejectionReason: true, createdAt: true },
      }),
      this.prisma.modelRequest.findUnique({ where: { deliveredAssetId: id }, select: { id: true, status: true, productId: true } }),
    ]);
    // The worker publishes glbUrl as soon as validation ends, before a human has approved the model, so the admin
    // preview gets a short-lived signed link from the object key instead of the raw public URL.
    const { kind: _kind, ...product } = asset.product;
    const modelRequest = request?.productId === asset.productId ? { id: request.id, status: request.status } : null;
    const { rawObjectKey: _raw, glbObjectKey, glbUrl: _url, mobileGlbUrl: _mobile, ...rest } = asset;
    const previewUrl = glbObjectKey ? await this.storage.presignGet(glbObjectKey) : null;
    const reviews = await this.judgements?.adminReviews([asset.id]);
    const aiReview = reviews?.get(asset.id) ?? null;
    // OC-10a part 10: an asset made by accepting a photo-model version carries where it came from (`photoModel`); null for
    // every other asset. The renders and the GLB behind its paths open only for the roles that may decide on models.
    const photoModel = this.photoModels ? await this.photoModels.detail(asset, adminMayWrite(admin?.adminRole, ['catalog'])) : null;
    // OC-11 A: the score gate's hold of this version's lineage (state, mode, the rule's inputs); null when it has none.
    const reviewHold = this.gate ? await this.gate.adminHold(asset) : null;
    // OC-11 slice 2a: the AI refinement run of this version (a refined child) or of this root scan; null when it has none.
    const refineRun = this.refines ? await this.refines.forAsset(asset.id) : null;
    const refine = refineRun ? await adminRefine(refineRun, this.storage) : null;
    return {
      ...await assetReviewResponse(rest, this.storage), product, previewUrl, versions, modelRequest, comparison: compareSize(asset, asset.product), photoModel, reviewHold, refine,
      // OC-09 A1: `aiReviewInfo` says why there is no judgement to show (one is expected, or the reason there will be none).
      // Admin detail only; the vendor asset routes never carry it.
      ...(reviews && this.judgements ? { aiReview, aiReviewInfo: await this.judgements.adminReviewInfo(asset.id, aiReview) } : {}),
    };
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Reject a version under review with a reason shown to the vendor' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectAssetDto, @CurrentUser() admin: AuthUser) {
    const reason = dto.reason.trim();
    return this.prisma.$transaction(async (tx) => {
      await this.claim(tx, id, { status: AssetStatus.REJECTED, isCurrent: false, rejectionReason: reason, reviewedAt: new Date(), reviewedById: admin.id });
      const asset = await tx.asset3D.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      // OC-10a part 10: a rejected photo model's run is READY again (the vendor may correct it or accept another version).
      await this.photoModels?.afterRejection(tx, asset);
      // OC-11 A: deciding a version of a held lineage ends its hold, in this transaction.
      const holdEnded = await this.gate?.endOnDecision(tx, asset, admin.id) ?? null;
      await this.audit.record(
        { actorId: admin.id, action: 'asset.reject', targetType: 'asset', targetId: id, targetLabel: `${asset.product.name} · v${asset.version}`, reasonCode: dto.reasonCode, note: reason, metadata: { productId: asset.productId, ...(holdEnded ? { reviewHoldEnded: holdEnded } : {}) } },
        tx,
      );
      const { product: _product, ...row } = asset;
      return assetReviewResponse(row, this.storage);
    });
  }

  /**
   * Review of part 10 (M1 c, M3): a photo model is approved only while a version still names it (409 PHOTO_MODEL_NOT_LINKED),
   * its photo set is still live and both the set's uploader and the accepting user still hold an OBJECT_CAPTURE grant that
   * covers product photos (409 PHOTO_MODEL_CONSENT_GONE: the consent text promises that after a withdrawal nothing is
   * published that was not already). The consent locks of both are taken (in id order) before the set and the grants are
   * read, the lock a withdrawal takes before it expires the person's sets, so a withdrawal cannot commit between this read and
   * the approval. Returns the set to expire.
   */
  private async approvablePhotoModel(tx: Prisma.TransactionClient, assetId: string): Promise<{ evidenceId: string | null; runId: string | null; acceptId: string }> {
    const photoModels = this.photoModels!;
    const evidence = this.evidence!;
    const first = await photoModels.approvalFacts(tx, assetId);
    for (const userId of [...new Set(first.consentHolders)].sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${consentLockKey(userId)}, 0))`;
    }
    const facts = await photoModels.approvalFacts(tx, assetId);
    const gone = () => new ConflictException({
      code: 'PHOTO_MODEL_CONSENT_GONE',
      message: 'The photos this model was built from, or the consent to use them, were withdrawn; the model cannot be published. It is turned down automatically.',
    });
    if (!facts.setLive || facts.consentHolders.length < 2) throw gone();
    for (const userId of facts.consentHolders) {
      try {
        await evidence.objectCaptureConsentVersion(tx, userId, 'PRODUCT_PHOTOS');
      } catch (error) {
        if (error instanceof BadRequestException) throw gone();
        throw error;
      }
    }
    return { evidenceId: facts.evidenceId, runId: facts.runId, acceptId: facts.acceptId };
  }

  private async claim(tx: Prisma.TransactionClient, id: string, data: Prisma.Asset3DUpdateManyMutationInput, productId?: string) {
    const claimed = await tx.asset3D.updateMany({ where: { id, ...(productId === undefined ? {} : { productId }), product: { kind: 'OBJECT' }, status: AssetStatus.ADMIN_REVIEW }, data });
    if (claimed.count === 0) {
      throw claimLost((await tx.asset3D.count({ where: { id, ...(productId === undefined ? {} : { productId }), product: { kind: 'OBJECT' } } })) > 0, NOT_IN_REVIEW, 'Asset not found.');
    }
  }
}
