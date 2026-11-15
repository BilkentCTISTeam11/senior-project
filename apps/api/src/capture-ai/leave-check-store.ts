import { Injectable } from '@nestjs/common';
import { ConsentType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { leaveCheckOperationPrefix, type LeaveCheckConsentRow } from './leave-check-rules';

/**
 * OC-08d: the database reads of the leave check. It writes nothing: a leave check leaves only the client's own ledger row
 * (`ai_calls`). The day's cap is the pre-check's count (`CapturePrecheckStore.callsSince`), shared on purpose.
 */
@Injectable()
export class LeaveCheckStore {
  constructor(private readonly prisma: PrismaService) {}

  /** One asset of one product, with what decides whether it is a root vendor scan; null when it is not this product's. */
  asset(productId: string, assetId: string): Promise<{ id: string; tier: string; repairSourceAssetId: string | null } | null> {
    return this.prisma.asset3D.findFirst({ where: { id: assetId, productId }, select: { id: true, tier: true, repairSourceAssetId: true } });
  }

  /**
   * The user's active OBJECT_CAPTURE consent rows that name a text (version, locale, sha256), for the leave check's own text
   * match (`leaveCheckConsentCovers`). Rows without a hash never count (written before 08a, never through a grant).
   */
  objectCaptureConsents(userId: string): Promise<LeaveCheckConsentRow[]> {
    return this.prisma.userConsent.findMany({
      where: { userId, type: ConsentType.OBJECT_CAPTURE, withdrawnAt: null, textSha256: { not: null } },
      select: { textVersion: true, locale: true, textSha256: true },
    });
  }

  /** Who uploaded a scan-frame set; null when it is not a scan-frame set (a product photo set never passes). */
  async scanSetUploader(evidenceId: string): Promise<{ uploadedById: string | null } | null> {
    return this.prisma.captureEvidence.findFirst({ where: { id: evidenceId, purpose: 'SCAN_FRAMES' }, select: { uploadedById: true } });
  }

  /**
   * The vendor's billed leave checks of one asset since `since`, counted from the ledger (`operationId` = `leave-<assetId>-…`, a
   * cost set). `since` (the evidence window, `LEAVE_CHECK_ASSET_WINDOW_MS`) bounds the prefix match to the vendor's recent rows.
   */
  assetCalls(vendorId: string, assetId: string, since: Date): Promise<number> {
    return this.prisma.aiCall.count({
      where: {
        vendorId, feature: 'capture-precheck', createdAt: { gte: since }, operationId: { startsWith: leaveCheckOperationPrefix(assetId) }, costMicroUsd: { not: null },
      },
    });
  }
}
