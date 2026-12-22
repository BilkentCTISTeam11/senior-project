import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import type { PhotoSetRunSeam } from '../capture-evidence/photo-set-run.seam';
import { PHOTO_MODEL_UNAVAILABLE } from '../capture-evidence/product-photo-set.service';
import { AppConfigService } from '../config/app-config.service';
import { StorageService } from '../storage/storage.service';
import { PhotoModelPause } from './photo-model.pause';
import { PhotoModelRoundStore, type QueueRoundOutcome } from './round-store';
import { isWorkingStatus, mayStartRound, type PhotoModelCaps } from './run-state';
import { PhotoModelRunStore } from './run-store';
import { photoModelGate } from './runner-rules';

const inReview = () => new ConflictException({ code: 'PHOTO_MODEL_IN_REVIEW', message: 'A model built from these photos is being reviewed; the photos cannot be replaced now.' });
const working = () => new ConflictException({ code: 'PHOTO_MODEL_WORKING', message: 'A model is being built from these photos; they cannot be changed now.' });
const capped = (reason: 'ROUNDS' | 'SPEND') => new ConflictException({
  code: 'PHOTO_MODEL_CAP_REACHED', message: 'This product has used its rounds. Accept a version that exists, or ask the team.', details: { reason, options: ['ACCEPT_EXISTING', 'ASK_TEAM'] },
});
const ending = () => new ConflictException({ code: 'PHOTO_MODEL_RUN_ENDING', message: 'The photos of this run have ended; its model files are about to be deleted.' });
/** OC-17 (spec §2.9, §4): photos are never added to a live DETAILED run: a new set means a new run. */
const noAppend = () => new ConflictException({
  code: 'PHOTO_MODEL_ENGINE_NO_APPEND', message: 'Photos cannot be added to a detailed model\'s set; replace the photos and build the model again.',
});
const changing = () => new ConflictException({ code: 'PHOTO_MODEL_IN_REVIEW', message: 'A model built from these photos is being reviewed; photos cannot be added now.' });

/**
 * OC-10a parts 7 and 9: what a run has to say when its photo set is replaced or grows (`PHOTO_SET_RUN_SEAM`, spec D2, review
 * M7). Every method runs in the photo-set service's transaction, under the product lock, and uses the unscoped store methods
 * the seam is allowed (the service has already shown that the set is the caller's vendor's).
 *
 *  - `mayReplace` / `beforeReplace`: a set whose run has an asset under ADMIN_REVIEW is not replaced (409
 *    PHOTO_MODEL_IN_REVIEW; gated on `hasAssetInReview`, never on the run's status, see the database review). Otherwise
 *    replacing cancels the run that uses the old set, in the transaction that ends the set (SET_REPLACED); the purge then
 *    takes its files.
 *  - `mayAppend` (part 9): photos are added to a set a live run uses only as a round of that run (D2: `PHOTOS_ADDED`). 409
 *    PHOTO_MODEL_WORKING while the run works on a round (or a round is queued); 409 PHOTO_MODEL_CAP_REACHED at the product's
 *    round or spend cap (`mayStartRound`, with the reason and what the vendor can do). An idle run (READY, ACCEPTED) within
 *    its caps takes them. A set no live run uses grows freely.
 *  - `onAppended` (part 9): in the transaction that adds the frames, the round is queued (`queueRound` in that transaction,
 *    based on the run's newest rendered version, `createdById` the uploader). Any refusal throws, so the frames are rolled
 *    back with it: a correction queued between `mayAppend` and this moment cannot leave photos in the set that no round
 *    took (NOT_IDLE answers PHOTO_MODEL_WORKING, CAPPED PHOTO_MODEL_CAP_REACHED, RUN_ENDING PHOTO_MODEL_RUN_ENDING).
 *
 * The caps are read from the settings here, not from `PhotoModelService` (the photo-set service depends on this seam, and
 * the photo-model service on the photo-set service: injecting it would make a cycle).
 */
@Injectable()
export class PhotoSetRunGuard implements PhotoSetRunSeam {
  constructor(
    private readonly runs: PhotoModelRunStore,
    private readonly rounds: PhotoModelRoundStore,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly pause: PhotoModelPause,
  ) {}

  private get caps(): PhotoModelCaps {
    return { maxRounds: this.config.photoModel.maxRounds, productBudgetMicroUsd: this.config.photoModel.productBudgetMicroUsd,
      vendorDailyBudgetMicroUsd: this.config.photoModel.vendorDailyBudgetMicroUsd };
  }

  async mayReplace(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, tx);
    if (run && (await this.runs.hasAssetInReview(run.id, tx))) throw inReview();
  }

  async beforeReplace(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; replacedById: string }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, tx, true);
    if (!run) return;
    if (await this.runs.hasAssetInReview(run.id, tx)) throw inReview();
    await this.runs.cancelUnscoped({ evidenceId: set.evidenceId }, 'SET_REPLACED', tx);
  }

  /**
   * Review of part 9 (minor 11): a round of added photos leads to a paid call like any round, so the append that queues one
   * asks what the round routes ask: the gate (503 PHOTO_MODEL_UNAVAILABLE; the photo-set route itself already asks for the
   * consent text and the evidence storage) and the start pause (503 PHOTO_MODEL_PAUSED). Only when a live run would take
   * the photos: a set no run uses grows whatever the gate says.
   */
  private assertRoundsOpen(): void {
    const gate = photoModelGate({
      enabled: this.config.photoModel.enabled, aiKey: this.config.ai.key.trim() !== '',
      captureBudgetMicroUsd: this.config.aiCapture.monthlyBudgetMicroUsd, vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      buildBudgetMicroUsd: this.config.aiCapture.buildMonthlyBudgetMicroUsd, reviewStorage: this.storage.reviewStorageConfigured,
      evidenceStorage: true, consentTextReleased: true,
    });
    if (gate !== 'ON') throw new ServiceUnavailableException(PHOTO_MODEL_UNAVAILABLE);
    if (Date.now() < this.pause.startsPausedUntil) {
      throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
    }
  }

  /** OC-25 (F1): a live DETAILED run refuses added photos before the photo-set service reads them (no lock taken here). */
  async refusesPhotos(db: Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>, set: { productId: string; evidenceId: string }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, db);
    if (run?.engine === 'DETAILED') throw noAppend();
  }

  async mayAppend(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, tx);
    if (!run) return;
    // OC-17: refused whatever the run is doing, before any other answer (a DETAILED run never has a PHOTOS_ADDED round).
    if (run.engine === 'DETAILED') throw noAppend();
    if (isWorkingStatus(run.status)) throw working();
    // Review of part 9 (M5): as cancel and replace, nothing changes a run whose accepted model waits for an admin.
    if (await this.runs.hasAssetInReview(run.id, tx)) throw changing();
    this.assertRoundsOpen();
    const start = mayStartRound('PHOTOS_ADDED', await this.runs.productUsage(set.productId, tx), this.caps);
    if (!start.ok) throw capped(start.reason);
  }

  async onAppended(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number; addedById?: string }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, tx, true);
    if (!run || run.vendorId === null) return;
    // OC-17: asked again under the run's lock, so the frames are rolled back with the refusal.
    if (run.engine === 'DETAILED') throw noAppend();
    if (isWorkingStatus(run.status) || !set.addedById) throw working();
    this.assertRoundsOpen();
    const base = (await this.runs.versionsOfRunUnscoped(run.id, tx)).filter((version) => version.status === 'READY').sort((a, b) => b.n - a.n)[0];
    if (!base) throw working();
    const outcome: QueueRoundOutcome = await this.rounds.queueRound({
      vendorId: run.vendorId, runId: run.id, createdById: set.addedById, caps: this.caps, round: { origin: 'PHOTOS_ADDED', baseVersionId: base.id },
    }, tx);
    switch (outcome.kind) {
      case 'QUEUED': return;
      case 'CAPPED': throw capped(outcome.reason);
      case 'DAY_PAUSED': throw new ServiceUnavailableException({ code: 'PHOTO_MODEL_PAUSED', message: 'Building a model from photos is paused for a while; try again later.' });
      case 'RUN_ENDING': throw ending();
      case 'IN_REVIEW': throw changing();
      default: throw working();
    }
  }
}
