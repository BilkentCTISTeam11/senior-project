import { InjectQueue } from '@nestjs/bullmq';
import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ASSET_JOB_OPTIONS, ASSET_QUEUE, type AssetJob, type AssetSourceFormat } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { IsOptional, Matches } from 'class-validator';
import { AiUsageService } from '../ai/ai-usage.service';
import { AI_CAPTURE_FEATURES } from '../ai/ai.types';
import { AuditService } from '../audit/audit.service';
import { type AuthUser } from '../auth/auth.types';
import { hasRequiredDimensions, hasRequiredGeometry, isObjectProduct } from '../catalog/object-product';
import { claimLost } from '../common/claim';
import { AppConfigService } from '../config/app-config.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AssetSourceFormat as SourceFormat, AssetStatus, InteractionType, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AdminAreas, NotOnPhone } from './admin-access';
import { AiCostsQuery, AiCostsResponseDto } from './admin-ai-costs.dto';
import { adminAiCosts } from './admin-ai-costs.query';
import { isPhotoModelAssetTier } from '../capture-evidence/evidence-purpose';
import { PhotoModelAdminReview } from '../photo-model/photo-model-admin-review';

class CostsQuery {
  @ApiPropertyOptional({ example: '2026-10', description: 'Month (UTC); default the current one' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

interface MonthUsage {
  month: string;
  visualSearches: number;
  vendorAi: number;
  userAi: number;
  modelJobs: number;
}

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const monthRange = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
};
const TREND_MONTHS = 6;
const QUEUED: AssetStatus[] = [AssetStatus.PENDING, AssetStatus.CONVERTING, AssetStatus.VALIDATING];

/**
 * A26 Maliyet ve Altyapı [FR-ADM-05, CON-10]: real usage counts (visual searches, AI uses, 3D processing jobs), the
 * 3D queue and its failed jobs with "Yeniden dene", and a cost estimate only where the team entered unit prices
 * on A18 (cost.*). AI usage is the real count, 0 while no AI flow exists. P95 latency, API SLO and uptime are
 * not measured by the platform, so they are not shown (K7); the live service checks are on A18.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('settings', 'catalog')
// M1 / MD1: costs stay on the computer; `catalog` alone would otherwise reach them from the phone.
@NotOnPhone()
@Controller('admin/costs')
export class AdminCostsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Queue<AssetJob>,
    private readonly aiUsage: AiUsageService,
    private readonly config: AppConfigService,
    // OC-10a review M1: a photo-model asset is retried only under its run's rules. Required by Nest DI; optional only for TypeScript.
    private readonly photoModels?: PhotoModelAdminReview,
  ) {}

  private async usage(month: string): Promise<MonthUsage> {
    const { start, end } = monthRange(month);
    const window = { gte: start, lt: end };
    const [visualSearches, vendorAi, userAi, modelJobs] = await Promise.all([
      this.prisma.interactionEvent.count({ where: { type: InteractionType.VISUAL_SEARCH, createdAt: window } }),
      this.prisma.vendorAiUsage.count({ where: { createdAt: window } }),
      this.prisma.interactionEvent.count({ where: { type: InteractionType.AI_ACCEPT, createdAt: window } }),
      // A processing job is every 3D version the worker had to handle (uploads, placeholders, Tier 1 deliveries).
      // AI-08 repair children are counted on purpose: each one is a real Blender job and costs compute like an upload.
      this.prisma.asset3D.count({ where: { createdAt: window } }),
    ]);
    return { month, visualSearches, vendorAi, userAi, modelJobs };
  }

  @Get()
  @ApiOperation({ summary: 'Usage of one month with the previous months, estimates from the A18 unit prices, the 3D queue' })
  async overview(@Query() query: CostsQuery) {
    const now = new Date();
    const month = query.month ?? monthOf(now);
    const values = await this.settings.all();
    const units = {
      visualSearchPer1000: values['cost.visualSearchPer1000'],
      aiPer1000: values['cost.aiPer1000'],
      modelJob: values['cost.modelJob'],
      aiBudget: values['budget.aiMonthly'],
    };
    const estimate = (u: MonthUsage) => ({
      visualSearch: units.visualSearchPer1000 > 0 ? Math.round((u.visualSearches / 1000) * units.visualSearchPer1000 * 100) / 100 : null,
      ai: units.aiPer1000 > 0 ? Math.round(((u.vendorAi + u.userAi) / 1000) * units.aiPer1000 * 100) / 100 : null,
      models: units.modelJob > 0 ? u.modelJobs * units.modelJob : null,
    });
    const { start } = monthRange(month);
    const months = Array.from({ length: TREND_MONTHS }, (_, i) => monthOf(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - (TREND_MONTHS - 1 - i), 1))));
    const [trend, statusCounts, failedThisMonth, avgProcessing, failed] = await Promise.all([
      Promise.all(months.map((m) => this.usage(m))),
      this.prisma.asset3D.groupBy({ by: ['status'], where: { status: { in: [...QUEUED, AssetStatus.ADMIN_REVIEW] } }, _count: { _all: true } }),
      this.prisma.asset3D.count({ where: { status: AssetStatus.FAILED, updatedAt: { gte: start, lt: monthRange(month).end } } }),
      this.prisma.asset3D.aggregate({ where: { createdAt: { gte: start, lt: monthRange(month).end }, processingMs: { not: null } }, _avg: { processingMs: true } }),
      this.prisma.asset3D.findMany({
        where: { status: AssetStatus.FAILED, product: { kind: 'OBJECT' } },
        orderBy: { updatedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          version: true,
          tier: true,
          sourceFormat: true,
          rejectionReason: true,
          rawObjectKey: true,
          repairSourceAssetId: true,
          updatedAt: true,
          product: { select: { id: true, name: true, vendor: { select: { companyName: true } } } },
        },
      }),
    ]);
    const current = trend[trend.length - 1]!;
    // AI-04: the measured USD spend of the month (summed from ai_calls) against the AI_MONTHLY_BUDGET_USD ceiling. The
    // legacy `aiBudgetUsedPercent` below stays the TRY estimate from the A18 settings, hence the different name.
    const aiSpend = await this.aiUsage.monthlySpendMicroUsd(start);
    // OC-08: the month's capture spend, per capture feature (the same ledger sums the capture ceilings use).
    const captureSpend = await Promise.all(AI_CAPTURE_FEATURES.map(async (feature) => [feature, await this.aiUsage.monthlySpendMicroUsd({ features: [feature] }, start)] as const));
    const aiBudget = this.config.ai.monthlyBudgetMicroUsd;
    const count = (s: AssetStatus) => statusCounts.find((c) => c.status === s)?._count._all ?? 0;
    return {
      month,
      units,
      usage: current,
      estimate: estimate(current),
      aiLedger: {
        spendMicroUsd: aiSpend.toString(),
        budgetMicroUsd: aiBudget.toString(),
        usedPercent: aiBudget > 0n ? Math.round(Number((aiSpend * 1000n) / aiBudget)) / 10 : null,
      },
      // OC-08: the capture features' share of the ledger above, per feature, for the same month.
      captureLedger: {
        spendMicroUsd: captureSpend.reduce((sum, [, spend]) => sum + spend, 0n).toString(),
        byFeatureMicroUsd: Object.fromEntries(captureSpend.map(([feature, spend]) => [feature, spend.toString()])),
      },
      aiBudgetUsedPercent: units.aiBudget > 0 && estimate(current).ai !== null ? Math.round((estimate(current).ai! / units.aiBudget) * 1000) / 10 : null,
      trend: trend.map((u) => ({ ...u, estimate: estimate(u) })),
      queue: {
        waiting: QUEUED.reduce((n, s) => n + count(s), 0),
        byStatus: Object.fromEntries([...QUEUED, AssetStatus.ADMIN_REVIEW].map((s) => [s, count(s)])),
        failedThisMonth,
        avgProcessingMs: avgProcessing._avg.processingMs === null ? null : Math.round(avgProcessing._avg.processingMs),
      },
      // A repair child copies its source's raw key but is never a process-asset job: only the root scan upload is retryable here.
      // OC-10a review M1: a photo model only while a version still names it and its run may take it (`assertRetryable`).
      failed: await Promise.all(failed.map(async ({ rawObjectKey, ...a }) => ({
        ...a,
        retryable: a.repairSourceAssetId === null && (a.sourceFormat === SourceFormat.GENERATED || rawObjectKey !== null)
          && (!isPhotoModelAssetTier(a.tier) || (await this.photoModels?.retryable(a.id)) === true),
      }))),
    };
  }

  @Get('ai')
  @ApiOperation({ summary: 'Monthly AI ledger usage, feature and daily costs, top accounts and recent failures (last 12 UTC months)' })
  @ApiOkResponse({ type: AiCostsResponseDto })
  ai(@Query() query: AiCostsQuery): Promise<AiCostsResponseDto> {
    return adminAiCosts(this.prisma, query.month, this.config.ai.monthlyBudgetMicroUsd);
  }

  @Post('assets/:id/retry')
  @HttpCode(200)
  @ApiOperation({ summary: '"Yeniden dene": a failed 3D job goes back to the queue (same version, same source file)' })
  async retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const asset = await this.prisma.asset3D.findUnique({
      where: { id },
      include: { product: { select: { id: true, kind: true, name: true, width: true, depth: true, height: true, anchorType: true, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } } } },
    });
    const generated = asset?.sourceFormat === SourceFormat.GENERATED;
    const product = asset && isObjectProduct(asset.product) && hasRequiredDimensions(asset.product) ? asset.product : null;
    const geometry = product && hasRequiredGeometry(product) ? product : null;
    if (!asset || !product || (generated && !geometry)) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: '3D job not found.' });
    }
    // AI-08: a repair child (it copies the source's raw key and says GLB) must never be re-queued as process-asset: that would
    // clone or mis-parse the source's upload into the child and relabel it as repaired. The worker's own reconciliation owns its retries.
    if (asset.repairSourceAssetId) throw claimLost(true, { code: 'ASSET_NOT_RETRYABLE', message: 'A repaired version cannot be retried here; the uploaded scan stays reviewable on its own.' });
    if (!generated && !asset.rawObjectKey) throw claimLost(true, { code: 'ASSET_NOT_RETRYABLE', message: 'The source file of this job is gone; ask for a new upload.' });
    // A new job id: the failed job may still be kept by the queue for a week.
    const jobId = `asset-${id}-retry-${Date.now()}`;
    await this.prisma.$transaction(async (tx) => {
      // OC-10a review M1 (a): a photo model goes back to the queue only while a version names it, its run and set are live and
      // nothing else of the run is on its way or in review, asked under the run's lock (409 ASSET_NOT_RETRYABLE otherwise).
      // A photo model without the hooks is never retried.
      if (isPhotoModelAssetTier(asset.tier)) {
        if (!this.photoModels) throw claimLost(true, { code: 'ASSET_NOT_RETRYABLE', message: 'This photo model can no longer be retried here; the vendor must accept the version again.' });
        await this.photoModels.assertRetryable(tx, asset);
      }
      const claimed = await tx.asset3D.updateMany({ where: { id, productId: asset.productId, repairSourceAssetId: null, product: { kind: 'OBJECT' }, status: AssetStatus.FAILED }, data: { status: AssetStatus.PENDING, rejectionReason: null } });
      if (claimed.count === 0) {
        const exists = await tx.asset3D.count({ where: { id, productId: asset.productId, product: { kind: 'OBJECT' } } });
        throw claimLost(exists > 0, { code: 'ASSET_NOT_FAILED', message: 'This job is no longer failed.' }, '3D job not found.');
      }
      // After f4e04259: a photo model's accept row waits for THIS job in the same transaction, so the accept sweep re-sends it
      // (and fails the asset after its bounds) when the enqueue below and its put-back both fail.
      await this.photoModels?.requeueForRetry(tx, asset, jobId);
      await this.audit.record({ actorId: admin.id, action: 'asset.retry', targetType: 'asset', targetId: id, targetLabel: product.name, metadata: { version: asset.version, tier: asset.tier } }, tx);
    });
    const declared = { width: product.width, depth: product.depth, height: product.height };
    // `generated && !geometry` was answered 404 above, so the process-asset branch is only reached for non-generated assets.
    const job: AssetJob = generated && geometry
      ? { type: 'generate-parametric', assetId: id, productId: product.id, declared, anchorType: geometry.anchorType, photoUrl: product.images[0]?.url }
      : { type: 'process-asset', assetId: id, productId: product.id, rawObjectKey: asset.rawObjectKey!, sourceFormat: asset.sourceFormat as Exclude<AssetSourceFormat, 'GENERATED'>, declared };
    try {
      await this.queue.add(job.type, job, { ...ASSET_JOB_OPTIONS, jobId });
    } catch {
      // The claim committed but no job exists: put the asset back to FAILED (with its old reason) so it stays visible
      // in the failed list and can be retried again, and record that this retry did not reach the queue. (A photo model's
      // accept row ends its wait in the same transaction; if this transaction fails, the accept sweep re-sends the job.)
      await this.prisma.$transaction(async (tx) => {
        await tx.asset3D.updateMany({ where: { id, productId: asset.productId, product: { kind: 'OBJECT' }, status: AssetStatus.PENDING }, data: { status: AssetStatus.FAILED, rejectionReason: asset.rejectionReason } });
        await this.photoModels?.retryNotQueued(tx, asset);
        await this.audit.record({ actorId: admin.id, action: 'asset.retry_failed', targetType: 'asset', targetId: id, targetLabel: product.name, metadata: { version: asset.version } }, tx);
      });
      throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: 'The 3D queue is unavailable; the job is still failed. Try again later.' });
    }
    // A failed confirmation is left to the accept sweep (it confirms a row whose asset the worker took, or re-sends the same job id).
    await this.photoModels?.retryQueued(asset).catch(() => undefined);
    return { id, status: AssetStatus.PENDING };
  }
}
