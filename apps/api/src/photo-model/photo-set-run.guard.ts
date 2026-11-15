import { ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import type { PhotoSetRunSeam } from '../capture-evidence/photo-set-run.seam';
import { isWorkingStatus } from './run-state';
import { PhotoModelRunStore } from './run-store';

const inReview = () => new ConflictException({ code: 'PHOTO_MODEL_IN_REVIEW', message: 'A model built from these photos is being reviewed; the photos cannot be replaced now.' });

/**
 * OC-10a part 7: what a run has to say when its photo set is replaced or grows (`PHOTO_SET_RUN_SEAM`, spec D2, review M7).
 * Every method runs in the photo-set service's transaction, under the product lock, and uses the unscoped store methods
 * the seam is allowed (the service has already shown that the set is the caller's vendor's).
 *
 *  - `mayReplace` / `beforeReplace`: a set whose run has an asset under ADMIN_REVIEW is not replaced (409
 *    PHOTO_MODEL_IN_REVIEW; gated on `hasAssetInReview`, never on the run's status, see the database review). Otherwise
 *    replacing cancels the run that uses the old set, in the transaction that ends the set (SET_REPLACED); the purge then
 *    takes its files.
 *  - `mayAppend`: no photo is added to a set a live run uses (orchestrator's decision, 2026-11-15, until part 9 ships):
 *    409 PHOTO_MODEL_WORKING while the run works on a round, 409 PHOTO_SET_IN_USE while it is idle (READY, ACCEPTED). Adding
 *    photos is a round of the run (D2), and nothing queues that round yet; photos added silently would be in no version.
 *    To add photos today the vendor cancels the run, or replaces the set.
 *  - `onAppended`: SEAM (part 9): the PHOTOS_ADDED round is queued here (`PhotoModelRoundStore.queueRound` with the
 *    caller's transaction); `mayAppend` then lets an idle run's set grow and refuses at the product's caps instead.
 */
@Injectable()
export class PhotoSetRunGuard implements PhotoSetRunSeam {
  constructor(private readonly runs: PhotoModelRunStore) {}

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

  async mayAppend(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number }): Promise<void> {
    const run = await this.runs.liveRunOfEvidenceUnscoped(set.evidenceId, tx);
    if (!run) return;
    if (isWorkingStatus(run.status)) {
      throw new ConflictException({ code: 'PHOTO_MODEL_WORKING', message: 'A model is being built from these photos; they cannot be changed now.' });
    }
    // SEAM (part 9): an idle run takes added photos as a PHOTOS_ADDED round; until that exists the set stays as the run's versions were built from.
    throw new ConflictException({ code: 'PHOTO_SET_IN_USE', message: 'A model was built from these photos; cancel it or replace the photos to change them.' });
  }

  async onAppended(): Promise<void> {
    // SEAM (part 9): queue the PHOTOS_ADDED round in this transaction.
  }
}
