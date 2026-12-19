import { type Prisma } from '../generated/prisma/client';

/**
 * SEAM (OC-10a parts 7, 9 and 10): the side of "a run uses this photo set" that does not exist yet.
 *
 * Spec D2 / review M7: a product photo set is append-only while a run uses it. Photo numbers never move (a draft points at
 * photos by number), adding photos is a round of the run, and replacing the set cancels the run. `ProductPhotoSetService`
 * already guarantees the first (append writes only behind the last frame; nothing reorders or removes a frame) and calls
 * this seam where the run has a say. The default below has none, so today every call passes.
 *
 * Each step has a question asked BEFORE any photo is stored and an effect that happens only in the transaction that makes
 * the photos part of a set, so that a storage failure never cancels a run and never costs a round:
 *
 *  - `mayReplace` (part 7): in the create's first transaction. Throw a 409 when the set must not be replaced now (an asset of
 *    its run is under ADMIN_REVIEW). Changes nothing.
 *  - `beforeReplace` (part 7): in the create's completing transaction, after the new photos are in storage, in the same
 *    transaction that ends the old set and fills the new one. Cancel the live run whose `evidenceId` is the old set (D8 then
 *    purges its files). It may still throw a 409 (the answer to `mayReplace` can have changed while the photos were written):
 *    then the old set and its run stay and the new photos are dropped.
 *  - `mayAppend` (part 9): in the append's first transaction, with the set's row locked. Throw a 409 while the run is working
 *    or a round is queued, or at the product's round or spend cap. Changes nothing.
 *  - `onAppended` (part 9): in the same transaction as the statement that adds the frames to the set, after it. Enrol the
 *    `PHOTOS_ADDED` round here; throwing rolls the frames back.
 * All four run under the product lock. `PHOTO_SET_RUN_SEAM` is provided once, by the photo-model module
 * (`photo-model/photo-set-run.guard.ts`, part 7), which `CaptureEvidenceModule` imports.
 *
 * WHAT DOES NOT REACH THIS SEAM. A set also ends without any call here: the vendor's withdrawal (`DELETE
 * vendor/capture-evidence/:id`), the uploader's withdrawn consent, an admin's expiry, the approval of a model, the product's
 * deletion or soft deletion, the vendor's deletion, and the 30 days. All of them only move `expires_at` (or null an owner) and
 * know nothing of runs. The runner (part 7) must therefore ask at EVERY claim whether the run's set is still live
 * (`ProductPhotoSetService.liveSetOfProduct` returns it with the run's `evidenceId`, and `startsWithFrames` holds against the
 * version's hashes) and treat "no longer live" as cancel plus purge of the run's files (spec D8), not as an error to retry.
 *
 * Part 10, recorded here so it is not lost (review of part 2a): the approval of a photo model should expire the set the model
 * was built from, by the version's `evidenceId` (`CaptureEvidenceService.expireForApprovedAsset` takes the product today), and
 * a repair child of a photo model must carry the photo-model tier, or its approval skips that rule (`evidence-purpose.ts`).
 */
export interface PhotoSetRunSeam {
  mayReplace(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string }): Promise<void>;
  beforeReplace(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; replacedById: string }): Promise<void>;
  /**
   * OC-25 (F1 of the OC-17 end-to-end test): whether the run that uses the set refuses added photos whatever they are (a
   * DETAILED run: 409 PHOTO_MODEL_ENGINE_NO_APPEND). Asked before the photos are read, so its answer comes before any answer
   * about the photos themselves (409 PHOTO_DUPLICATE), and again under the locks before the duplicate check. Changes nothing.
   */
  refusesPhotos(db: Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>, set: { productId: string; evidenceId: string }): Promise<void>;
  /** `frameCount` is the set's size before the append. */
  mayAppend(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number }): Promise<void>;
  /** `frameCount` is the set's size after the append; `addedById` the user who added the photos (part 9: the round's author). */
  onAppended(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number; addedById?: string }): Promise<void>;
}

export const PHOTO_SET_RUN_SEAM = Symbol('PHOTO_SET_RUN_SEAM');

/** A seam with no say: for tests of the photo-set service alone. The application provides `PhotoSetRunGuard` (photo-model module). */
export const NO_PHOTO_SET_RUNS: PhotoSetRunSeam = {
  mayReplace: async () => undefined,
  beforeReplace: async () => undefined,
  refusesPhotos: async () => undefined,
  mayAppend: async () => undefined,
  onAppended: async () => undefined,
};
