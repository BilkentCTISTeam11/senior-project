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

/**
 * OC-00 plan rule 32(f) (2026-11-16, the photo route no longer takes the product's scan as its measurement), the same rule 29
 * for the one new vendor sentence it needs: `vendorPhotoModel.version.checks.NOT_CHECKED.SIZE_UNCHECKED`, rewritten so it no
 * longer says "there was no scan that could be used for this model". While this is false the size row shows no sentence
 * of its own (the size layer is still listed among the layers to compare with the photos, as every unchecked layer is).
 * Not yet read by the owner.
 */
export const PHOTO_ROUTE_SIZE_SENTENCE_RELEASED = false;

/**
 * OC-10a part 8b (plan rule 35, the frame layer measured against the product photos, behind the API's
 * `PHOTO_MODEL_FRAME_FROM_PHOTOS`), the same rule 29 for its two new vendor sentences:
 *  - `vendorPhotoModel.round.countCheckedIfMeasured`: the LEGS count of a FRAME correction is checked when the new version's
 *    frame is measured from the photos (while false the form says "not checked automatically", as with the flag off);
 *  - `vendorPhotoModel.version.checks.FLAG.PARTS_REMOVED_PHOTOS`: a frame fitted from the photos with fewer bar pieces than
 *    the drafted one (while false the existing FRAME_BARS_DRAFTED sentence, which says "built from the scan", is shown).
 * Not yet read by the owner. Release these before the flag is turned on: with the flag on and this false, both old sentences
 * are untrue for a frame measured from the photos.
 */
export const PHOTO_FRAME_SENTENCES_RELEASED = false;

/**
 * OC-11 slice 2b (the refinement layer, OC-11 R8), the same rule 29 for its new vendor sentences on the model page:
 * `vendorModel.refine.running`, `.done`, `.nothing`, `.raw` and `vendorModel.version.raw`. Not yet read by the owner. While
 * this is false: a version being refined (or its root while the run lasts) reads `vendorModel.processing` as any processing
 * version; a refined or uploaded scan shows no line of its own under the preview; and the root keeps its ordinary status
 * label in the history. The gating itself (no 3D view of the raw scan while it is refined or its refined model is in review
 * or live, no "rejected" version for a run that changed nothing) does not wait for this.
 */
export const CAPTURE_REFINE_SENTENCES_RELEASED = true;

/**
 * OC-17 part A6 (spec §9), the same rule 29 for the DETAILED engine's nine vendor sentences: `vendorPhotoModel.engine.title`,
 * `.fast`, `.fastHint`, `.detailed`, `.detailedHint`, `vendorPhotoModel.revise.label`, `.placeholder`, `.send` and
 * `vendorPhotoModel.working.detailed` (owner, 2026-12-13); and `vendorPhotoModel.version.preview.show3d`,
 * `vendorPhotoModel.errors.VENDOR_SCAN_CREDITS_EXHAUSTED` and `.PHOTO_MODEL_ENGINE_UNAVAILABLE` (owner, 2026-12-14). Read and
 * approved word for word by the owner. While this is false: the two refusals read the neutral line with the code; no
 * engine choice is shown (a start sends no engine, so the server starts its default), a DETAILED run that works reads the
 * ordinary working line, and a DETAILED version offers no revision box (accepting it stays possible). The GLB-first order
 * and the hidden FAST-only controls do not wait for this.
 * OC-24 adds two sentences behind this flag that the owner has NOT yet read: `vendorPhotoModel.hint.label` and
 * `.placeholder` (the material-hint field on the start; the label also heads the run's hint, read-only). Since the flag is
 * already true they show as soon as this ships: they need the owner's approval before release. While it is false no hint
 * field and no hint line is shown, and a start sends no `hint`.
 */
export const DETAILED_ENGINE_SENTENCES_RELEASED = true;

/**
 * OC-27 (owner decision 2026-12-20: the DRAFT_UNUSABLE text stops blaming the photos), the same rule 29 for its proposed
 * sentence `vendorPhotoModel.run.buildFailure.couldNotBuild`, shown for the reason COULD_NOT_BUILD in place of
 * `run.reason.COULD_NOT_BUILD` ("...from these photos. Try again with clearer photos."). Read and approved by the owner on
 * 2026-12-20 as proposed (OC-27 spec §3.1). While this was false the old sentence was shown.
 */
export const BUILD_FAILURE_SENTENCE_RELEASED = true;

/**
 * OC-27 (owner decision 2026-12-20: test stacks may show a configuration reason), the same rule 29 for its proposed sentence
 * `vendorPhotoModel.run.buildFailure.configuration`. It is shown only when the API itself marks the run
 * `failureClass: "CONFIGURATION"`, which it does only with `PHOTO_MODEL_TEST_STACK_REASONS` on (a test stack); the page
 * never infers it. Read and approved by the owner on 2026-12-20 as proposed (OC-27 spec §3.1). While this was false the
 * run's own reason sentence was shown.
 */
export const CONFIGURATION_REASON_SENTENCE_RELEASED = true;

/**
 * OC-36 (credits are charged for photo models), the vendor sentences of the price and the balance: every key under
 * `vendorPhotoModel.credits` (the line beside the start, a correction and the answers, and "not enough credits") and
 * `vendorPlan.scan.granted`. Released on 2026-12-22 (the owner's approval, OC-36 §6): a vendor must see the price before
 * being charged. Were this false, no
 * price or balance is shown and no button is disabled for want of credits (the server still refuses the send). It also holds
 * `vendorPhotoModel.wait.intro` and `.running` (how long a detailed model usually takes; "a few minutes" until then).
 */
export const VENDOR_CREDIT_SENTENCES_RELEASED: boolean = true;

/**
 * OC-36: the detailed engine's hint with its time (`vendorPhotoModel.wait.detailedHint`). shown to the owner and released on 2026-12-22; while this
 * is false the released hint ("Biraz daha uzun sürer; ...") is shown.
 */
export const PHOTO_MODEL_LATER_SENTENCES_RELEASED: boolean = true;

/**
 * OC-37 (docs/tasks/capture/OC-37-vendor-model-journey.md §10), where a vendor's model from photos stands, outside its own page:
 * every key under `vendorPhotoModel.journey`. Approved by the owner on 2026-12-22. While this is false the product list has no chip and
 * the product's pages no state line, and nothing is asked of the server.
 */
export const VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED: boolean = true;

/** The re-check's own refusal codes, whose sentences waited for the owner's reading (released 2026-11-16, plan rule 31). */
export const RECHECK_REFUSAL_CODES: readonly string[] = ['ASSET_RECHECK_BUSY', 'ASSET_RECHECK_FILE_GONE', 'ASSET_RECHECK_NOT_ALLOWED', 'QUEUE_UNAVAILABLE'];

/** Whether an error is one whose own sentence is held back (then `common.error` is shown); none since 2026-11-16. */
export function heldBackRecheckError(error: unknown): boolean {
  return !UNREAD_VENDOR_SENTENCES_RELEASED && isApiError(error) && RECHECK_REFUSAL_CODES.includes(error.code);
}
