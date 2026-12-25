import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Client } from 'pg';
import { closeAllSessions, replaceSessions } from '../auth/events/close-sessions';
import { verifyPassword } from '../auth/password';
import { redact } from '../capture/generated-models-purge';
import { ObjectCropsService } from '../capture/object-crops.service';
import { AppConfigService } from '../config/app-config.service';
import { Prisma, ReviewStatus, Role } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { ProfessionalService } from '../professional/professional.service';
import { ProjectsService } from '../projects/projects.service';
import { PrismaService } from '../prisma/prisma.service';
import { purgeSurfaceData } from '../capture/room-match/surface-purge';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';
import { ReviewsService } from '../reviews/reviews.service';
import { purgeAccountBakes } from '../rooms/design-bakes-purge';
import { StorageService } from '../storage/storage.service';
import { ConsentEvidenceService } from './consent-evidence.service';
import { TrainingPurgeService } from './training-purge';

/** The hard delete follows the request after this many days (the privacy notice and `settings.deleteAccountNote` promise 30). */
export const ACCOUNT_DELETION_GRACE_DAYS = 30;
/** A request that stopped before the anonymisation is resumed by the daily job once it is this old. */
export const STALE_REQUEST_MS = 3_600_000;
/** Wrong passwords per account before further attempts are refused (on top of the per-address limit). */
export const MAX_PASSWORD_FAILURES = 5;
export const PASSWORD_FAILURE_WINDOW_MS = 15 * 60_000;
/** Arbitrary constant: the lock id of the hard-delete job (one process at a time; the crop sweep uses 90_001_001). */
const HARD_DELETE_LOCK_KEY = 90_001_002;
const DAY_MS = 86_400_000;
const BATCH = 50;
/** A shell whose purge is still pending this long after `hardDeleteAt` is logged as `account_deletion.stuck` (error level) on every run. */
const STUCK_AFTER_MS = 7 * DAY_MS;

export interface AccountDeletionResult {
  status: 'scheduled';
  /** When the account (and everything still tied to it) is erased for good. */
  hardDeleteAt: string;
  /** `pending`: a crop or model could not be deleted yet; the daily job retries until it is gone. */
  purge: 'done' | 'pending';
}

export interface SweepResult {
  /** Accounts erased for good. */
  deleted: number;
  /** Accounts kept for the next run because object data is still left. */
  deferred: number;
  /** Accounts whose processing threw; each is retried on the next run and never blocks the others. */
  failed: number;
  /** Stale deletion requests that were finished. */
  resumed: number;
}

/**
 * M9-3D (§8): account deletion. `request` re-authenticates and runs the steps, each marked in `account_deletions`, so a request
 * that failed half-way is simply sent again (the person can still sign in until the account is anonymised) and every step that
 * is already done is skipped:
 *   1 sessions revoked, 2 object data purged (3W), 3 content removed or anonymised, 4 farewell mail, 5 anonymisation together
 *   with the `account_deleted` / `purge_request` evidence (one transaction).
 * After step 5 the account is a soft-deleted shell: it cannot sign in, refresh or authenticate, the e-mail is free for a new
 * registration and no personal field is left. `sweepHardDeletes` (daily) finishes requests that stopped before step 5 for an hour
 * and erases shells whose `hardDeleteAt` has passed, with everything that cascades from them, once the object data is gone.
 *
 * Logs carry counts and event names only: never an e-mail, a name or a user id.
 */
@Injectable()
export class AccountDeletionService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(AccountDeletionService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly objectCrops: ObjectCropsService,
    private readonly evidence: ConsentEvidenceService,
    private readonly reviews: ReviewsService,
    private readonly mail: MailService,
    private readonly failures: PerUserRateCounter,
    private readonly training: TrainingPurgeService,
    private readonly professional: ProfessionalService,
    private readonly projects: ProjectsService,
    private readonly storage: StorageService,
  ) {}

  /** One run shortly after boot and then daily (the API runs one replica; the advisory lock covers a second process). */
  onApplicationBootstrap(): void {
    const run = () =>
      void this.sweepHardDeletes().then(
        (r) => r && (r.deleted || r.deferred || r.failed || r.resumed) && this.log.log({ event: 'account_deletion.swept', ...r }),
        (error: Error) => this.log.warn({ event: 'account_deletion.sweep_failed', err: redact(error.message) }),
      );
    setTimeout(run, 90_000).unref();
    this.timer = setInterval(run, DAY_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async request(userId: string, password: string, now = new Date()): Promise<AccountDeletionResult> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Account not found.' });
    // Vendor and admin accounts own a store or a back-office role; offboarding them is its own flow (not built yet).
    if (user.role !== Role.END_USER) {
      throw new ConflictException({ code: 'ACCOUNT_DELETE_UNSUPPORTED', message: 'This account type cannot be deleted here. Contact support.' });
    }
    // Wrong passwords are counted per account, so a stolen access token cannot be used to guess the password from many addresses.
    const failureKey = `account-delete-password:${userId}`;
    if (this.failures.isBlocked(failureKey, MAX_PASSWORD_FAILURES)) throw new ThrottlerException();
    if (!(await verifyPassword(user.passwordHash, password))) {
      this.failures.hit(failureKey, MAX_PASSWORD_FAILURES, PASSWORD_FAILURE_WINDOW_MS);
      throw new BadRequestException({ code: 'PASSWORD_INCORRECT', message: 'Password is incorrect.' });
    }
    this.failures.clear(failureKey);

    const hardDeleteAt = new Date(now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS);
    const row = await this.prisma.accountDeletion.upsert({ where: { userId }, create: { userId, hardDeleteAt }, update: {} });
    const purge = await this.run(userId, now);
    this.log.log({ event: 'account_deletion.requested', purge });
    return { status: 'scheduled', hardDeleteAt: row.hardDeleteAt.toISOString(), purge };
  }

  /** The steps after the re-authentication. Idempotent; used by the request and by the resume pass of the sweep. */
  private async run(userId: string, now: Date): Promise<'done' | 'pending'> {
    const row = await this.prisma.accountDeletion.findUniqueOrThrow({ where: { userId } });
    if (row.anonymisedAt) return row.dataPurgedAt ? 'done' : 'pending';
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    // 1. Sessions: every refresh token is revoked and the single-use mail tokens are dropped. The access token in hand stops
    //    at once in step 5 (the guard reads `deleted_at` on every request) and expires within minutes anyway; so do the ones of other
    //    devices (GENEL-20: not closed as `remote` yet), and their next request learns that the account was deleted.
    if (!row.sessionsRevokedAt) {
      await this.prisma.$transaction(async (tx) => {
        await replaceSessions(tx, userId);
        await this.dropSignInTraces(tx, userId);
        await tx.accountDeletion.update({ where: { userId }, data: { sessionsRevokedAt: now } });
      });
    }

    // 2. Object data: every crop and generated 3D model, through the 3W purge (outside any transaction: it talks to storage).
    //    Skipped once it succeeded. Never throws for a storage failure.
    let purge: 'done' | 'pending' = 'done';
    if (!row.dataPurgedAt) {
      purge = (await this.objectCrops.purgeObjectData(userId)).purge;
      // M9-3b (§7, D14): the training-set hook too (raw items only; trained models are kept). `pending` keeps the step open.
      if ((await this.training.purge(userId, 'account_deleted')) === 'pending') purge = 'pending';
      // S9 audit (KVKK): the public S7-03 bake objects of every design of the account, live or soft-deleted.
      if ((await this.purgeBakes(userId)) === 'pending') purge = 'pending';
      // PRO-V1-5 D10, GENEL-10: the client presentations' files and the professional proof documents, before their rows go: a
      // failure is then on record (marker open) even if the process stops before the passes below.
      if ((await this.purgeFiles(userId)) === 'pending') purge = 'pending';
      await this.prisma.$transaction(async (tx) => {
        await this.evidence.record({ userId, event: purge === 'done' ? 'purge_done' : 'purge_pending', locale: user.locale }, tx);
        if (purge === 'done') await tx.accountDeletion.update({ where: { userId }, data: { dataPurgedAt: now } });
      });
    }

    // 3. Content, in one short transaction: reviews and questions are removed (and the rating counters follow), what the person
    //    wrote to stores is blanked, public share links and copy invites are gone, favourites and AI chat conversations too, analytics and security logs
    //    lose their link to the account, rooms and designs are soft-deleted (the 30-day shell, then cascade), buildings are hard-deleted at once (P3-8a).
    if (!row.contentRemovedAt) {
      await this.prisma.$transaction(
        async (tx) => {
          const products = await tx.productReview.findMany({ where: { userId, status: { not: ReviewStatus.REMOVED } }, select: { productId: true } });
          const vendors = await tx.storeReview.findMany({ where: { userId, status: { not: ReviewStatus.REMOVED } }, select: { vendorId: true } });
          const removed = { status: ReviewStatus.REMOVED, body: '' };
          await tx.productReview.updateMany({ where: { userId }, data: removed });
          await tx.storeReview.updateMany({ where: { userId }, data: removed });
          await tx.productQuestion.updateMany({ where: { userId }, data: removed });
          for (const productId of new Set(products.map((p) => p.productId))) await this.reviews.recomputeProduct(productId, tx);
          for (const vendorId of new Set(vendors.map((v) => v.vendorId))) await this.reviews.recomputeVendor(vendorId, tx);
          await tx.message.updateMany({ where: { senderId: userId }, data: { body: '', attachedSummary: Prisma.DbNull, attachedDesignId: null } });
          await tx.messageReport.updateMany({ where: { reporterId: userId }, data: { note: '' } });
          await tx.inquiryThread.updateMany({ where: { userId, restrictedAt: null }, data: { restrictedAt: now } });
          await tx.tenantAccessLog.updateMany({ where: { actorUserId: userId }, data: { actorUserId: null } });
          await tx.designShare.deleteMany({ where: { createdById: userId } });
          await tx.designCopyInvite.deleteMany({ where: { createdById: userId } });
          await tx.favorite.deleteMany({ where: { userId } });
          // AI-30 O8: the chat history goes now (messages follow by the FK cascade), not at the later hard delete / 30-day retention.
          await tx.aiConversation.deleteMany({ where: { userId } });
          await tx.interactionEvent.updateMany({ where: { userId }, data: { userId: null } });
          // P3-7 Rev 4: a home design set's name is the person's text; sets are soft-deleted with the designs and cascade with the user at the hard delete.
          // A set the person deleted earlier is blanked too (its row stays until then).
          await tx.homeDesign.updateMany({ where: { userId, deletedAt: null }, data: { deletedAt: now, name: '' } });
          await tx.homeDesign.updateMany({ where: { userId, deletedAt: { not: null }, name: { not: '' } }, data: { name: '' } });
          // After the set step on purpose: an ensure-member holds its set row until it commits, so the set update above waits for it and this
          // statement (a new READ COMMITTED snapshot) then sees the member it inserted; the other order would leave that member live.
          await tx.design.updateMany({ where: { userId, deletedAt: null }, data: { deletedAt: now } });
          await tx.room.updateMany({ where: { userId, deletedAt: null }, data: { deletedAt: now, detectionSummary: Prisma.DbNull } }); // M9-4 P3: the lane summary goes with the content
          await purgeSurfaceData(tx, userId); // M9-4 P3 review S2: the lane copies in the match proposals and the `s-` review answers go with the summary
          // P3-8a §4: building names, unit numbers and deed areas must not survive the anonymisation (the User cascade only fires at the hard delete).
          // Units (with their level mappings) go first: a plain cascade deletes the levels before the mappings and the mapping's
          // NO ACTION foreign key to the level then fails (23503), the same order as BuildingsService.remove.
          await tx.buildingUnit.deleteMany({ where: { building: { userId } } });
          await tx.building.deleteMany({ where: { userId } });
          // PRO-V1-2: client records (names, contact data), projects and their share links go now (KVKK minimum; homes are handled above).
          await this.projects.purgeForAccount(tx, userId);
          // PRO-V1-1: the professional profile (office, registration number) and its document rows go now (KVKK minimum).
          await this.professional.purgeForAccount(tx, userId);
          await tx.accountDeletion.update({ where: { userId }, data: { contentRemovedAt: now } });
        },
        { timeout: 60_000, maxWait: 10_000 },
      );
      // S9 audit: a bake upload can still commit between step 2 and the soft delete above (the access token works until step 5).
      // The content transaction waited for that upload's design lock, so nothing can follow it. If its objects cannot be deleted
      // now, the object-data step is reopened (`purge_pending`, marker cleared) so the daily retry picks the account up.
      // PRO-V1-5 D10, GENEL-10: a presentation or a proof document of that window too; all run so one failure does not skip another.
      const bakesLeft = (await this.purgeBakes(userId)) === 'pending';
      const filesLeft = (await this.purgeFiles(userId)) === 'pending';
      if (bakesLeft || filesLeft) {
        await this.reopenObjectData(userId, user.locale);
        purge = 'pending';
      }
    }

    // 4. Farewell mail to the old address, claimed once and sent best effort (a mail outage never blocks the deletion).
    const claimed = await this.prisma.accountDeletion.updateMany({ where: { userId, notifiedAt: null }, data: { notifiedAt: now } });
    if (claimed.count === 1) await this.mail.sendAccountDeleted(user.email, user.name, row.hardDeleteAt, user.locale);

    // 5. Anonymise, with the evidence, in one transaction: the e-mail becomes unroutable and unique, the name and password go,
    //    `deleted_at` ends every session. The claim on `anonymised_at` makes a concurrent request a no-op.
    await this.prisma.$transaction(async (tx) => {
      // GENEL-20: the person could still sign in until now, and a refresh may be under way.
      await closeAllSessions(tx, userId);
      const claim = await tx.accountDeletion.updateMany({ where: { userId, anonymisedAt: null }, data: { anonymisedAt: now } });
      if (claim.count !== 1) return;
      await this.dropSignInTraces(tx, userId);
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${randomUUID()}@invalid`,
          name: '',
          passwordHash: '!deleted',
          emailVerified: false,
          features: [],
          suspendedUntil: null,
          statusReason: null,
          deletedAt: now,
        },
      });
      await tx.commerceClaimInspection.updateMany({ where: { recordedById: userId }, data: { recordedById: null } });
      // PRO-V1-2 (review): a client, project or share link written by a request still in flight after the content step goes now
      // too, not at the 30-day hard delete. Sessions were revoked in step 1, so nothing new can follow `deleted_at`.
      await this.projects.purgeForAccount(tx, userId);
      // GENEL-10: a professional application sent in that window as well.
      await this.professional.purgeForAccount(tx, userId);
      // `purge_request` asks the operator to clear the off-server copies (tools/m9-match data, fal.ai) within the runbook's window.
      await this.evidence.record({ userId, event: 'account_deleted', locale: user.locale }, tx);
      await this.evidence.record({ userId, event: 'purge_request', locale: user.locale }, tx);
    });
    // PRO-V1-8, GENEL-10: the rows a late request wrote went with the step above; so do the files it had already stored. An upload
    // that commits after this point finds no row and removes its own object; if that fails, the pass of the hard delete finds it.
    if ((await this.purgeFiles(userId)) === 'pending') {
      await this.reopenObjectData(userId, user.locale);
      purge = 'pending';
    }
    return purge;
  }

  /** The single-use mail tokens, and (M3) the sign-in records and the coarse address on the session rows. */
  private async dropSignInTraces(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.userToken.deleteMany({ where: { userId } });
    await tx.authEvent.deleteMany({ where: { userId } });
    await tx.refreshToken.updateMany({ where: { userId }, data: { ipPrefix: null, country: null } });
  }

  /** Files written after the object-data step could not be deleted: the step is open again, with its evidence. */
  private async reopenObjectData(userId: string, locale: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.evidence.record({ userId, event: 'purge_pending', locale }, tx);
      await tx.accountDeletion.update({ where: { userId }, data: { dataPurgedAt: null } });
    });
  }

  /**
   * The daily job. One process at a time, through a session-level advisory lock on a connection of its own (no transaction
   * stays open while storage is called). Each account is handled on its own and a failure is logged (no ids) and counted, so one
   * bad account never blocks the others or rolls anything back. Null means another process holds the lock.
   */
  async sweepHardDeletes(now = new Date()): Promise<SweepResult | null> {
    const lockUrl = new URL(this.config.get('DATABASE_URL'));
    lockUrl.searchParams.delete('schema');
    const lockClient = new Client({ connectionString: lockUrl.toString() });
    await lockClient.connect();
    try {
      const locked = (await lockClient.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', [HARD_DELETE_LOCK_KEY])).rows[0]?.locked;
      if (!locked) return null;
      try {
        const resumed = await this.resumeStale(now);
        // Never lets a failure here skip the hard deletes below.
        await this.retryPendingBakes(now).catch((error: Error) =>
          this.log.warn({ event: 'account_deletion.sweep_failed', step: 'bakes_retry', err: redact(error.message) }),
        );
        const hard = await this.hardDeleteDue(now);
        await this.projects.finishFileDeletions(now); // never throws; counts on its own
        return { deleted: hard.deleted, deferred: hard.deferred, failed: resumed.failed + hard.failed, resumed: resumed.resumed };
      } finally {
        await lockClient.query('SELECT pg_advisory_unlock($1::bigint)', [HARD_DELETE_LOCK_KEY]).catch(() => undefined);
      }
    } finally {
      await lockClient.end().catch(() => undefined);
    }
  }

  /**
   * S9 audit (KVKK): an anonymised account whose object data purge is still open (e.g. storage was down at the request) gets its
   * bake objects, project files (presentation files, product photos) and professional documents (GENEL-10) retried daily, not only
   * at the hard delete 30 days later: unlike crops (their own retention sweep) nothing else removes them. The marker stays open,
   * because it also stands for the crops and the training hook. Accounts already due are left to `hardDeleteDue`, which repeats the
   * purge before erasing. None of the purges throws, so one account never holds back the next. Best effort, counts only.
   */
  private async retryPendingBakes(now: Date): Promise<void> {
    let cursor: string | undefined;
    for (;;) {
      const open = await this.prisma.accountDeletion.findMany({
        where: { anonymisedAt: { not: null }, dataPurgedAt: null, hardDeleteAt: { gt: now }, ...(cursor ? { userId: { gt: cursor } } : {}) },
        select: { userId: true },
        orderBy: { userId: 'asc' },
        take: BATCH,
      });
      if (!open.length) return;
      cursor = open[open.length - 1]!.userId;
      for (const { userId } of open) {
        await this.purgeBakes(userId);
        await this.purgeFiles(userId);
      }
    }
  }

  /** Requests that stopped before the anonymisation more than an hour ago are finished (no password needed: it was checked). */
  private async resumeStale(now: Date): Promise<{ resumed: number; failed: number }> {
    let resumed = 0;
    let failed = 0;
    let cursor: string | undefined;
    for (;;) {
      const stale = await this.prisma.accountDeletion.findMany({
        where: { anonymisedAt: null, requestedAt: { lte: new Date(now.getTime() - STALE_REQUEST_MS) }, ...(cursor ? { userId: { gt: cursor } } : {}) },
        select: { userId: true },
        orderBy: { userId: 'asc' },
        take: BATCH,
      });
      if (!stale.length) return { resumed, failed };
      cursor = stale[stale.length - 1]!.userId;
      for (const { userId } of stale) {
        try {
          await this.run(userId, now);
          resumed++;
        } catch (error) {
          failed++;
          this.log.warn({ event: 'account_deletion.sweep_user_failed', step: 'resume', err: redact((error as Error).message) });
        }
      }
    }
  }

  /**
   * Shells whose `hardDeleteAt` has passed are erased with everything that cascades from the user (consents, rooms, designs,
   * crops, subscriptions, messages, reviews, ...). The object data is purged once more first (no transaction) and the account is
   * kept for the next run if anything is still left, so no bucket object is ever orphaned. The evidence row and the delete are one
   * small transaction. `consent_evidence` has no foreign key and stays.
   */
  private async hardDeleteDue(now: Date): Promise<{ deleted: number; deferred: number; failed: number }> {
    let deleted = 0;
    let deferred = 0;
    let failed = 0;
    let cursor: string | undefined;
    for (;;) {
      const due = await this.prisma.accountDeletion.findMany({
        where: { hardDeleteAt: { lte: now }, anonymisedAt: { not: null }, ...(cursor ? { userId: { gt: cursor } } : {}) },
        select: { userId: true, hardDeleteAt: true, user: { select: { locale: true } } },
        orderBy: { userId: 'asc' },
        take: BATCH,
      });
      if (!due.length) return { deleted, deferred, failed };
      cursor = due[due.length - 1]!.userId;
      for (const { userId, hardDeleteAt, user } of due) {
        try {
          // The project files and the professional documents first: they need no other step, and a failure in one of those must not
          // leave them. Apart from each other here, so the stuck line can name them.
          const projectFiles = await this.projects.purgePresentationFiles(userId);
          const professionalDocuments = await this.professional.purgeDocuments(userId);
          const purged = await this.objectCrops.purgeObjectData(userId);
          // The training hook is asked again too: its answer was `pending` if it blocked the first pass (the hash derives from the id).
          const trained = purged.purge === 'done' ? await this.training.purge(userId, 'account_deleted') : 'pending';
          // S9 audit: the bake objects too; the `design_bakes` rows would cascade with the user and the public objects stay forever.
          const baked = trained === 'done' ? await this.purgeBakes(userId) : 'pending';
          if (purged.purge !== 'done' || trained !== 'done' || baked !== 'done' || projectFiles !== 'done' || professionalDocuments !== 'done') {
            deferred++;
            // A purge that is still not done a week after the hard-delete date is an incident, not a retry: alert on this line.
            if (hardDeleteAt && now.getTime() - hardDeleteAt.getTime() > STUCK_AFTER_MS) {
              this.log.error({ event: 'account_deletion.stuck', daysOverdue: Math.floor((now.getTime() - hardDeleteAt.getTime()) / DAY_MS), objectData: purged.purge, trainingSets: trained, bakes: baked, projectFiles, professionalDocuments });
            }
            continue;
          }
          await this.prisma.$transaction([
            this.evidence.record({ userId, event: 'purge_done', locale: user.locale }),
            this.prisma.user.delete({ where: { id: userId } }),
          ]);
          deleted++;
        } catch (error) {
          failed++;
          this.log.warn({ event: 'account_deletion.sweep_user_failed', step: 'delete', err: redact((error as Error).message) });
        }
      }
    }
  }

  /**
   * The files found by the account's folder alone, with or without rows: project files (PRO-V1-5 D10, PRO-V1-8) and professional
   * documents (GENEL-10). Neither purge throws; both run, so one failure does not skip the other.
   */
  private async purgeFiles(userId: string): Promise<'done' | 'pending'> {
    const projectFiles = await this.projects.purgePresentationFiles(userId);
    const professionalDocuments = await this.professional.purgeDocuments(userId);
    return projectFiles === 'done' && professionalDocuments === 'done' ? 'done' : 'pending';
  }

  /** S9 audit (KVKK): the account's bake objects and rows (design-bakes-purge.ts). Never throws; logs counts only. */
  private async purgeBakes(userId: string): Promise<'done' | 'pending'> {
    try {
      const result = await purgeAccountBakes(this.prisma, this.storage, userId);
      if (result.objects || result.bakes || result.failed) this.log.log({ event: 'account_deletion.bakes_purged', ...result });
      return result.purge;
    } catch (error) {
      this.log.warn({ event: 'account_deletion.bakes_purge_failed', err: redact((error as Error).message) });
      return 'pending';
    }
  }
}
