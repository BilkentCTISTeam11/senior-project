import { Inject, Injectable, Logger } from '@nestjs/common';
import { redact } from '../capture/generated-models-purge';
import { ConsentType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ConsentEvidenceService } from './consent-evidence.service';

export type TrainingPurgeReason = 'training_withdrawn' | 'account_deleted';

/**
 * M9-3 §7 (D14): the interface the training pipeline must implement BEFORE it uses any user data. It removes the person's raw items
 * (photos, scans, crops, poses) from the training sets and their storage on the ai-server and answers `done` or `pending`.
 * Trained models are kept (the texts say so). `userHash` is the HMAC of the user id (consent_evidence); nothing else identifies a
 * person in a training set.
 */
export interface TrainingPurgeHook {
  purgeTrainingItems(userHash: string, opts: { reason: TrainingPurgeReason }): Promise<'done' | 'pending'>;
}
export const TRAINING_PURGE_HOOK = Symbol('TRAINING_PURGE_HOOK');

/** There is no training store yet, so there is nothing to remove. A real store replaces this provider; nothing reads user data for training until then. */
export const noTrainingStore: TrainingPurgeHook = { purgeTrainingItems: async () => 'done' };

/**
 * Calls the hook for every hash a person may carry (current and previous evidence key) and records `training_purge_request` and
 * `training_purge_done|pending` (the request once per removal) in the evidence table, when the person ever held a TRAINING consent. A hook that throws is `pending`.
 */
@Injectable()
export class TrainingPurgeService {
  private readonly log = new Logger(TrainingPurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: ConsentEvidenceService,
    @Inject(TRAINING_PURGE_HOOK) private readonly hook: TrainingPurgeHook,
  ) {}

  async purge(userId: string, reason: TrainingPurgeReason): Promise<'done' | 'pending'> {
    const everConsented = (await this.prisma.userConsent.count({ where: { userId, type: ConsentType.TRAINING } })) > 0;
    // The request is written once per removal: a retry (the daily hard-delete job, a repeated withdrawal) after `pending` or an open
    // request does not add another one. A later withdrawal, after a newer `done`, is a new request.
    if (everConsented) {
      const last = await this.prisma.consentEvidence.findFirst({
        where: { userHash: { in: this.evidence.userHashes(userId) }, event: { in: ['training_purge_request', 'training_purge_done', 'training_purge_pending'] } },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        select: { event: true },
      });
      if (!last || last.event === 'training_purge_done') await this.evidence.record({ userId, event: 'training_purge_request', type: ConsentType.TRAINING });
    }
    let result: 'done' | 'pending' = 'done';
    for (const hash of this.evidence.userHashes(userId)) {
      try {
        if ((await this.hook.purgeTrainingItems(hash, { reason })) !== 'done') result = 'pending';
      } catch (error) {
        result = 'pending';
        this.log.warn({ event: 'training_purge.failed', reason, err: redact((error as Error).message) });
      }
    }
    if (everConsented) await this.evidence.record({ userId, event: result === 'done' ? 'training_purge_done' : 'training_purge_pending', type: ConsentType.TRAINING });
    return result;
  }
}
