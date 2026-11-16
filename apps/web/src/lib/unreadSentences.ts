import { isApiError } from '../api/client';

/**
 * OC-00 rule 29 (docs/tasks/capture/OC-00-plan.md): a sentence the owner has not read is not shown to a vendor. While this was
 * false, a vendor saw the neutral `common.error` ("Something went wrong." / "Bir şeyler ters gitti.") in place of:
 *  - the size re-check's refusals: `vendorModel.recheck.errors.ASSET_RECHECK_BUSY`, `.ASSET_RECHECK_FILE_GONE`,
 *    `.ASSET_RECHECK_NOT_ALLOWED`, `.QUEUE_UNAVAILABLE`;
 *  - `vendorPhotoModel.consent.notRenewed`.
 * Read and released by the owner on 2026-11-16 (plan rule 31): each case shows its own sentence.
 */
export const UNREAD_VENDOR_SENTENCES_RELEASED = true;

/**
 * OC-11 part A (the score gate), the same rule for the hold's own sentences, kept apart so each set is released on its own:
 * `vendorModel.hold.title`, `.body`, `.reshoot` and `.earlier`. While this was false, a held scan showed only its tips. Read and
 * released by the owner on 2026-11-16 (plan rule 31): a held scan shows the hold box (title, body, "shoot again" inside the
 * app) in place of the publish lock, and the hold title / "earlier shoot" in the version history. Either way it shows no
 * publish-lock box (a held scan holds no listing back) and no "our team decides" line under the tips.
 */
export const CAPTURE_HOLD_SENTENCES_RELEASED = true;

/** The re-check's own refusal codes, whose sentences waited for the owner's reading (released 2026-11-16, plan rule 31). */
export const RECHECK_REFUSAL_CODES: readonly string[] = ['ASSET_RECHECK_BUSY', 'ASSET_RECHECK_FILE_GONE', 'ASSET_RECHECK_NOT_ALLOWED', 'QUEUE_UNAVAILABLE'];

/** Whether an error is one whose own sentence is held back (then `common.error` is shown); none since 2026-11-16. */
export function heldBackRecheckError(error: unknown): boolean {
  return !UNREAD_VENDOR_SENTENCES_RELEASED && isApiError(error) && RECHECK_REFUSAL_CODES.includes(error.code);
}
