import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { DetectorAccountGate } from '../capture/detector-account-gate';
import { AppConfigService } from '../config/app-config.service';
import { redact } from '../capture/generated-models-purge';
import { ObjectCropsService } from '../capture/object-crops.service';
import { ConsentType, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { purgeDetectionSummaries } from '../capture/room-match/surface-purge';
import {
  CONSENT_CASCADE,
  CONSENT_POLICY,
  CONSENT_PREREQUISITE,
  CONSENT_TEXTS,
  type ConsentPolicy,
  type ConsentTexts,
  type DetectorConsentType,
} from './consent';
import { ConsentEvidenceService } from './consent-evidence.service';
import { ConsentStateService } from './consent-state.service';
import { type GrantConsentDto } from './dto/consents.dto';
import { TrainingPurgeService } from './training-purge';

export interface GrantResult {
  type: DetectorConsentType;
  textVersion: number;
  grantedAt: string;
  created: boolean;
}

const lockKey = (userId: string) => `consent:${userId}`;

/**
 * M9-3b: grant and withdraw of the four optional detector consents (spec M9-3 §3.2, §4, §7). Every change and its evidence row are
 * one transaction; the purge runs after it (outside any transaction: it talks to storage) and never fails the withdrawal.
 */
@Injectable()
export class ConsentsService {
  private readonly log = new Logger(ConsentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: DetectorAccountGate,
    private readonly state: ConsentStateService,
    private readonly evidence: ConsentEvidenceService,
    private readonly objectCrops: ObjectCropsService,
    private readonly training: TrainingPurgeService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(CONSENT_TEXTS) private readonly texts: ConsentTexts,
  ) {}

  async grant(userId: string, type: DetectorConsentType, dto: GrantConsentDto): Promise<GrantResult> {
    // Test-only phase (Q1): the account needs the ROOM_DETECTOR flag, for every one of the four.
    if (!(await this.gate.isFlagged(userId))) {
      throw new ForbiddenException({ code: 'DETECTOR_DISABLED', message: 'The room detector is not enabled for this account.' });
    }
    const latest = this.policy.latest[type];
    const expected = dto.textVersion <= latest ? this.texts.sha256(type, dto.textVersion, dto.locale) : undefined;
    if (expected === undefined) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Unknown consent text version or locale.', details: { latestVersion: latest } });
    }
    if (expected !== dto.textSha256) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The text hash does not match the stored text.' });
    }
    // Only the newest text can be granted: an older one (even if still accepted for rows already stored) is not shown any more.
    if (dto.textVersion !== latest) {
      throw new BadRequestException({ code: 'CONSENT_OUTDATED', message: 'The consent text is outdated.', details: { requiredVersion: this.state.required(type), latestVersion: latest } });
    }
    // A draft text (not approved by the lawyer, or without an effective date) is never accepted in production.
    if (this.config.isProduction && this.texts.approved?.(type, dto.textVersion, dto.locale) === false) {
      throw new BadRequestException({ code: 'CONSENT_TEXT_NOT_APPROVED', message: 'This consent text is not approved yet.' });
    }
    // A purge that was left pending (a failed bucket delete, a hook that was down) is retried before a new consent opens the door
    // again; if it still cannot finish, the grant waits (409) rather than mixing old and new data.
    await this.finishPendingPurge(userId, type);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(userId)}, 0))`;
      const prerequisite = CONSENT_PREREQUISITE[type];
      if (prerequisite && !(await this.state.isCurrent(userId, prerequisite, tx))) {
        throw new ConflictException({ code: 'CONSENT_PREREQUISITE', message: `${prerequisite} consent is required first.`, details: { requires: prerequisite } });
      }
      const existing = await tx.userConsent.findFirst({
        where: { userId, type, withdrawnAt: null, textVersion: { gte: dto.textVersion } },
        orderBy: { grantedAt: 'desc' },
      });
      if (existing) return { type, textVersion: existing.textVersion ?? dto.textVersion, grantedAt: existing.grantedAt.toISOString(), created: false };
      const row = await tx.userConsent.create({
        data: { userId, type, textVersion: dto.textVersion, textSha256: dto.textSha256, locale: dto.locale, client: dto.client ?? null },
      });
      await this.evidence.record({ userId, event: 'grant', type, version: dto.textVersion, textSha256: dto.textSha256, locale: dto.locale }, tx);
      return { type, textVersion: dto.textVersion, grantedAt: row.grantedAt.toISOString(), created: true };
    });
  }

  /**
   * Withdraws `type` and everything that depends on it (DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN; TRAINING stands alone),
   * records the evidence, and runs the server purge. `pending` means something could not be deleted yet; a repeat of the call and
   * the retention sweep finish it. A person who never held any of the consents changes and records nothing.
   */
  async withdraw(userId: string, type: DetectorConsentType): Promise<{ purge: 'done' | 'pending' }> {
    const affected = [...CONSENT_CASCADE[type]];
    // The purge ALWAYS runs (data can exist without a consent row: it was stored before the consent API, or while it was not
    // enforced). `held` only decides whether evidence is written: nobody who never held the consent gets evidence rows.
    const held = (await this.prisma.userConsent.count({ where: { userId, type: { in: affected } } })) > 0;
    // M9-4 P3 (review S4): withdrawing DETECTOR also takes the stored detection summaries and their copies in the match proposals (the detector boxes stay: owner
    // decision L7), in the same transaction as the withdrawal. Like the object purge it runs even when no active row was left to withdraw (a repeat finishes it).
    const summaries = type === ConsentType.DETECTOR ? purgeDetectionSummaries : undefined;
    const changed = held || summaries ? await this.withdrawRows(userId, affected, summaries) : false;

    if (type === ConsentType.TRAINING) return { purge: await this.training.purge(userId, 'training_withdrawn') };
    // GEN alone: the generation photos and the 3D models go, the matching photos stay. Anything wider: everything.
    const record = held && (changed || (await this.lastPurge(userId, affected)) === 'purge_pending');
    return { purge: await this.purgeObjects(userId, type, type === 'OBJECT_PHOTOS_GEN' ? { kinds: ['GEN'] } : {}, record) };
  }

  /** The old `POST /users/me/consents/capture/withdraw`: the CAPTURE row, then the same purge as OBJECT_PHOTOS (§4). */
  async withdrawCapture(userId: string): Promise<void> {
    const held = (await this.prisma.userConsent.count({ where: { userId, type: ConsentType.CAPTURE } })) > 0;
    const changed = held ? await this.withdrawRows(userId, [ConsentType.CAPTURE]) : false;
    const record = held && (changed || (await this.lastPurge(userId, [ConsentType.CAPTURE])) === 'purge_pending');
    await this.purgeObjects(userId, ConsentType.CAPTURE, {}, record);
  }

  /** Returns true when at least one active row was withdrawn by this call. `alsoInTx` runs in the same transaction, after the rows were updated (so a capture that held a share lock on the consent row has committed), also when nothing was left to withdraw. */
  private async withdrawRows(userId: string, types: ConsentType[], alsoInTx?: (tx: Prisma.TransactionClient, userId: string) => Promise<void>): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(userId)}, 0))`;
      const active = await tx.userConsent.findMany({ where: { userId, type: { in: types }, withdrawnAt: null }, orderBy: { grantedAt: 'asc' } });
      if (active.length) {
        const at = new Date();
        await tx.userConsent.updateMany({ where: { id: { in: active.map((r) => r.id) } }, data: { withdrawnAt: at } });
        for (const row of active) {
          await this.evidence.record({ userId, event: 'withdraw', type: row.type, version: row.textVersion, textSha256: row.textSha256, locale: row.locale }, tx);
        }
      }
      await alsoInTx?.(tx, userId);
      return active.length > 0;
    });
  }

  /** The latest purge result recorded for these types: `purge_done`, `purge_pending` or undefined (none yet). */
  private async lastPurge(userId: string, types: readonly ConsentType[]): Promise<'purge_done' | 'purge_pending' | undefined> {
    const last = await this.prisma.consentEvidence.findFirst({
      where: { userHash: { in: this.evidence.userHashes(userId) }, event: { in: ['purge_done', 'purge_pending'] }, type: { in: [...types] } },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      select: { event: true, type: true },
    });
    return last?.event as 'purge_done' | 'purge_pending' | undefined;
  }

  /** Grant: finish a purge that is still pending (same scope as the withdrawal that left it), or answer 409 when it cannot finish. */
  private async finishPendingPurge(userId: string, type: DetectorConsentType): Promise<void> {
    if (type === ConsentType.TRAINING) {
      const last = await this.prisma.consentEvidence.findFirst({
        where: { userHash: { in: this.evidence.userHashes(userId) }, event: { in: ['training_purge_done', 'training_purge_pending'] } },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        select: { event: true },
      });
      if (last?.event === 'training_purge_pending' && (await this.training.purge(userId, 'training_withdrawn')) !== 'done') {
        throw new ConflictException({ code: 'PURGE_PENDING', message: 'The removal of your earlier data is still running. Try again shortly.' });
      }
      return;
    }
    const chain: ConsentType[] = [ConsentType.CAPTURE, ...CONSENT_CASCADE.DETECTOR];
    const last = await this.prisma.consentEvidence.findFirst({
      where: { userHash: { in: this.evidence.userHashes(userId) }, event: { in: ['purge_done', 'purge_pending'] }, type: { in: chain } },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      select: { event: true, type: true },
    });
    if (last?.event !== 'purge_pending') return;
    const purge = await this.purgeObjects(userId, last.type as ConsentType, last.type === ConsentType.OBJECT_PHOTOS_GEN ? { kinds: ['GEN'] } : {}, true);
    if (purge !== 'done') throw new ConflictException({ code: 'PURGE_PENDING', message: 'The removal of your earlier data is still running. Try again shortly.' });
  }

  /**
   * The crops and generated models through the 3W purge (in-flight deduplicated, never throws), with the operator-side request and
   * result recorded as evidence when `record`. An evidence write that fails is logged and never skips or undoes the purge.
   */
  private async purgeObjects(userId: string, type: ConsentType, opts: { kinds?: readonly ('MATCH' | 'GEN')[] }, record = true): Promise<'done' | 'pending'> {
    const note = async (event: 'purge_request' | 'purge_done' | 'purge_pending') => {
      if (!record) return;
      try {
        await this.evidence.record({ userId, event, type });
      } catch (error) {
        this.log.warn({ event: 'consent.evidence_failed', err: redact((error as Error).message) });
      }
    };
    // `purge_request`: the operator clears the off-server copies (tools/m9-match data, fal.ai) within the runbook's window.
    await note('purge_request');
    const purge = (await this.objectCrops.purgeUserBestEffort(userId, opts))?.purge ?? 'pending';
    await note(purge === 'done' ? 'purge_done' : 'purge_pending');
    return purge;
  }
}
