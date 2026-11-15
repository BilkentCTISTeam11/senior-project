import { isApiError } from '../api/client';

/**
 * OC-00 rule 29 (docs/tasks/capture/OC-00-plan.md): a sentence the owner has not read is not shown to a vendor. These keys are
 * kept, written and translated, but until he has read them a vendor sees the neutral `common.error` instead ("Something went
 * wrong." / "Bir şeyler ters gitti."), which is true for each of these cases:
 *  - the size re-check's refusals: `vendorModel.recheck.errors.ASSET_RECHECK_BUSY`, `.ASSET_RECHECK_FILE_GONE`,
 *    `.ASSET_RECHECK_NOT_ALLOWED`, `.QUEUE_UNAVAILABLE`;
 *  - `vendorPhotoModel.consent.notRenewed`.
 * Set to true once he has read them (and record it in the plan's rule list).
 */
export const UNREAD_VENDOR_SENTENCES_RELEASED = false;

/** The re-check's own refusal codes, whose sentences wait for the owner's reading. */
export const RECHECK_REFUSAL_CODES: readonly string[] = ['ASSET_RECHECK_BUSY', 'ASSET_RECHECK_FILE_GONE', 'ASSET_RECHECK_NOT_ALLOWED', 'QUEUE_UNAVAILABLE'];

/** Whether an error is one whose own sentence is still held back (then `common.error` is shown). */
export function heldBackRecheckError(error: unknown): boolean {
  return !UNREAD_VENDOR_SENTENCES_RELEASED && isApiError(error) && RECHECK_REFUSAL_CODES.includes(error.code);
}
