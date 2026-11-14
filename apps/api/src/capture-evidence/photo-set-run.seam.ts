import { type Prisma } from '../generated/prisma/client';

/**
 * SEAM (OC-10a parts 7 and 9): the side of "a run uses this photo set" that does not exist yet.
 *
 * Spec D2 / review M7: a product photo set is append-only while a run uses it. Photo numbers never move (a draft points at
 * photos by number), adding photos is a round of the run, and replacing the set cancels the run. `ProductPhotoSetService`
 * already guarantees the first (append writes only behind the last frame; nothing reorders or removes a frame) and calls
 * this seam where the run has a say. The default below has none, so today both calls pass.
 *
 * What the parts must connect by providing `PHOTO_SET_RUN_SEAM` (one provider, in the photo-model module, overriding the
 * default of `CaptureEvidenceModule`):
 *  - `beforeReplace` (part 7): cancel the live run whose `evidenceId` is the set being replaced, in this transaction (D8 then
 *    purges its files). It may throw a 409 instead if a replacement must wait (an asset of the run under ADMIN_REVIEW).
 *  - `beforeAppend` (part 9): refuse with 409 while the run is working or a round is queued, refuse at the product's round or
 *    spend cap, and enrol the `PHOTOS_ADDED` round. It runs before any object is written; the append can still fail after it
 *    (storage), so the round must read the set's frame list when it starts, not assume the frames are there.
 * Both run inside the route's transaction, after the product lock and the uploader's consent lock, with the set's row locked.
 */
export interface PhotoSetRunSeam {
  beforeReplace(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string }): Promise<void>;
  beforeAppend(tx: Prisma.TransactionClient, set: { productId: string; evidenceId: string; frameCount: number; added: number }): Promise<void>;
}

export const PHOTO_SET_RUN_SEAM = Symbol('PHOTO_SET_RUN_SEAM');

/** No run exists yet: nothing to cancel, nothing to enrol. */
export const NO_PHOTO_SET_RUNS: PhotoSetRunSeam = {
  beforeReplace: async () => undefined,
  beforeAppend: async () => undefined,
};
