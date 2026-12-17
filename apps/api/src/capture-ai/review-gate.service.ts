import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/app-config.service';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CaptureJudgeService } from './capture-judge.service';
import { JUDGE_PROMPT_VERSION } from './judge-prompt';
import { CaptureJudgeStore, type JudgeTrigger } from './judge-store';
import {
  adminReviewHold, holdModeOf, reviewGate, type AdminReviewHold, type GateJudgement, type ReviewGateSettings, type ReviewQueue,
} from './review-gate';
import { ReviewGateStore } from './review-gate-store';

/** What the runner hook did; for tests and the log. Every value but HELD and CONFIRM leaves the scan as it was. */
export type GateOutcome = 'OFF' | 'ADMIN' | 'DECIDED' | 'OPEN' | 'CONFIRM' | 'HELD' | 'ERROR';

/** The admin list's filter of one queue, as a Prisma `where` fragment (`{}` = no filter). */
export type QueueWhere = Prisma.Asset3DWhereInput;

/** An enforced hold no admin ended, on the asset's own row or on its root's. */
const ACTIVE_ENFORCED = { mode: 'ENFORCED', releasedAt: null } as const;
const HELD_WHERE: Prisma.Asset3DWhereInput = {
  OR: [{ captureReviewHold: { is: ACTIVE_ENFORCED } }, { repairSource: { is: { captureReviewHold: { is: ACTIVE_ENFORCED } } } }],
};

/**
 * OC-11 part A: the score gate in the API. The runner hook (`afterJudgement`: hold, ask for the one confirming judgement, or
 * nothing), the admin list's queues, the admin's pull-in, and the end of a hold when an admin decides a version of its lineage.
 * Nothing here blocks a scan: the hook never throws, and every state that is not a stored hold is open.
 */
@Injectable()
export class CaptureReviewGate {
  private readonly log = new Logger(CaptureReviewGate.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly holds: ReviewGateStore,
    private readonly judges: CaptureJudgeStore,
    private readonly judgements: CaptureJudgeService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {}

  get settings(): ReviewGateSettings {
    return this.config.captureReviewGate;
  }

  /**
   * After a judgement was stored DONE (the runner, step 7). AUTO: the rule on that answer alone (HOLD, CONFIRM or OPEN).
   * CONFIRM: the rule on the asset's newest DONE AUTO judgement and this answer (HOLD or OPEN). ADMIN: nothing, an admin is
   * already looking. A lineage the gate held once (in any mode, ended or not) is not decided again. Never throws: an error is
   * logged and the scan stays as it was (open).
   */
  async afterJudgement(input: {
    judgementId: string; trigger: JudgeTrigger; assetId: string; rootAssetId: string; evidenceId: string | null;
    vendorId: string; productId: string; answer: GateJudgement;
  }): Promise<GateOutcome> {
    try {
      return await this.decide(input);
    } catch (error) {
      this.log.error(`Score gate: judgement ${input.judgementId} left open after an error: ${(error as Error)?.name ?? 'error'}`);
      return 'ERROR';
    }
  }

  private async decide(input: Parameters<CaptureReviewGate['afterJudgement']>[0]): Promise<GateOutcome> {
    const { mode, scoreLine } = this.settings;
    const holdMode = holdModeOf(mode);
    if (!holdMode) return 'OFF';
    if (input.trigger === 'ADMIN') return 'ADMIN';
    if (await this.holds.hasHold(input.rootAssetId)) return 'DECIDED';
    let first: GateJudgement & { id: string };
    let confirm: (GateJudgement & { id: string }) | null = null;
    if (input.trigger === 'AUTO') {
      first = { id: input.judgementId, ...input.answer };
    } else {
      const stored = await this.holds.firstJudgement(input.assetId);
      if (!stored) return 'OPEN';
      first = stored;
      confirm = { id: input.judgementId, ...input.answer };
    }
    const decision = reviewGate(first, confirm, scoreLine);
    if (decision.kind === 'OPEN') return 'OPEN';
    if (decision.kind === 'CONFIRM') {
      // Same asset, same evidence set, same prompt: the same inputs, judged once more. One per lineage, ever (the store).
      if (input.trigger !== 'AUTO' || !input.evidenceId) return 'OPEN';
      const outcome = await this.judges.enrol({
        assetId: input.assetId, rootAssetId: input.rootAssetId, evidenceId: input.evidenceId, trigger: 'CONFIRM', promptVersion: JUDGE_PROMPT_VERSION,
        vendorId: input.vendorId, productId: input.productId,
      });
      return outcome.kind === 'INSERTED' ? 'CONFIRM' : 'OPEN';
    }
    const id = await this.holds.insertHold({
      rootAssetId: input.rootAssetId, assetId: input.assetId, judgementId: first.id, confirmJudgementId: confirm?.id ?? null, mode: holdMode,
      score: first.score, confirmScore: confirm?.score ?? null, flaws: decision.flaws,
    });
    if (id) this.log.log(`Score gate: lineage ${input.rootAssetId} held (${holdMode}).`);
    return id ? 'HELD' : 'DECIDED';
  }

  /**
   * The `where` of one admin queue, for asset versions in ADMIN_REVIEW. While the gate is not `on` nothing is hidden: `open`
   * is everything, `waiting` is empty, `held` still lists enforced holds no admin ended (switching the gate off shows them in
   * `open` again). With the gate on and the judge not working, nothing waits.
   */
  async queueWhere(queue: ReviewQueue): Promise<QueueWhere> {
    const { mode, waitMinutes } = this.settings;
    if (queue === 'held') return HELD_WHERE;
    if (mode !== 'on') return queue === 'waiting' ? { id: { in: [] } } : {};
    const waiting = this.judgements.gate() === 'ON'
      ? await this.holds.waitingAssetIds(waitMinutes, this.judgements.requiredConsentVersion)
      : [];
    if (queue === 'waiting') return { id: { in: waiting } };
    return { AND: [{ NOT: HELD_WHERE }, ...(waiting.length > 0 ? [{ id: { notIn: waiting } }] : [])] };
  }

  /** The admin detail's hold box for one version (its lineage's hold), or null when the lineage has none. */
  async adminHold(asset: { id: string; repairSourceAssetId: string | null }): Promise<AdminReviewHold | null> {
    const root = asset.repairSourceAssetId ?? asset.id;
    return adminReviewHold((await this.holds.holdsFor([root])).get(root) ?? null, this.settings.mode);
  }

  /**
   * `POST admin/assets/:id/release-hold`: an admin pulls a held scan into review. Only an enforced hold no admin ended, and
   * only while the version is in review; the audit row is written in the same transaction. The lineage is then an ordinary
   * review item; the gate never holds it again.
   */
  async releaseByAdmin(assetId: string, adminId: string): Promise<AdminReviewHold> {
    return this.prisma.$transaction(async (tx) => {
      const asset = await tx.asset3D.findUnique({
        where: { id: assetId }, select: { id: true, status: true, version: true, productId: true, repairSourceAssetId: true, product: { select: { name: true, kind: true } } },
      });
      if (!asset || asset.product.kind !== 'OBJECT') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
      if (asset.status !== 'ADMIN_REVIEW') throw new ConflictException({ code: 'ASSET_NOT_IN_REVIEW', message: 'This version is not waiting for review.' });
      const root = asset.repairSourceAssetId ?? asset.id;
      const [held] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM capture_review_holds WHERE root_asset_id = ${root} AND mode = 'ENFORCED' AND released_at IS NULL FOR UPDATE`;
      if (!held) throw new ConflictException({ code: 'REVIEW_HOLD_NOT_FOUND', message: 'This scan is not held back.' });
      const holdId = await this.holds.release(tx, root, adminId, 'ADMIN_PULLED_IN');
      if (!holdId) throw new ConflictException({ code: 'REVIEW_HOLD_NOT_FOUND', message: 'This scan is not held back.' });
      await this.audit.record({
        actorId: adminId, action: 'asset.release_hold', targetType: 'asset', targetId: asset.id, targetLabel: `${asset.product.name} · v${asset.version}`,
        metadata: { holdId, rootAssetId: root, productId: asset.productId },
      }, tx);
      return adminReviewHold(await this.holds.holdIn(tx, root), this.settings.mode)!;
    });
  }

  /**
   * An admin approved or rejected a version: its lineage's open hold (any mode) ends in the same transaction, as decided.
   * Returns the ended hold's id (for the decision's audit row), or null when there was none.
   */
  endOnDecision(tx: Prisma.TransactionClient, asset: { id: string; repairSourceAssetId: string | null }, adminId: string): Promise<string | null> {
    return this.holds.release(tx, asset.repairSourceAssetId ?? asset.id, adminId, 'ADMIN_DECIDED');
  }
}
