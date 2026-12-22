/**
 * OC-00 rule 29 (docs/tasks/capture/OC-00-plan.md), as on the web (`apps/web/src/lib/unreadSentences.ts`): a sentence the
 * owner has not read is not shown to a vendor. OC-11 part A (the score gate): `objectCapture.hold.title`, `.body` and
 * `.reshoot`. While this was false, a held scan on the status screen showed no status line, no "shoot again" button and
 * only its tips. Read and released by the owner on 2026-11-16 (plan rule 31): a held scan's status line is the hold title,
 * the body stands above the tips and "shoot again" opens a new scan of the product. Either way it shows no "our team
 * decides" line under the tips ("Sent for review" is false for it).
 */
export const CAPTURE_HOLD_SENTENCES_RELEASED = true;

/**
 * OC-11 slice 2b (the refinement layer, R8), the same rule for its new phone sentences: `objectCapture.flow.refining`,
 * `objectCapture.refine.done`, `.nothing`, `.raw`, `objectCapture.flow.pollTimeoutMinutes` and
 * `objectCapture.flow.evidenceNotSentRefine`. Not yet read by the owner. While this is false: a model being refined reads with
 * the existing status line (`status.CONVERTING`); a refined or uploaded scan shows no line of its own under its status; after
 * the longer (25-minute) wait the timeout line is the approved `objectCapture.flow.noNeedToWait`, because `pollTimeout` names
 * 10 minutes; and once a refine run was seen, frames that could not be sent show no line (`evidenceNotSent` says the model is
 * not affected, which is then false). The gating itself (no AR of the raw
 * scan while it is refined, the longer wait) does not wait for this.
 */
export const CAPTURE_REFINE_SENTENCES_RELEASED = true;

/**
 * OC-12 S4R (plan rule 39 d), the test-stack guided capture's sentences: every key under `objectCapture.guided` (the
 * form, the guidance prompts, the plan steps, the material close-up line, the results and the native host's buttons).
 * Not yet read by the owner. They render only in a build with `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1` (test stack only),
 * so that flag is the hold and no vendor sees them; this constant records the state and must turn true (after the owner
 * reads them) before the screen leaves the test stack.
 */
export const PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED = false;

/**
 * OC-12 S6, the measured-skeleton result's sentences: every key under `objectCapture.skeleton` (the progress steps, the
 * result card, the "not shot" labels and the one request). Not yet read by the owner. `SkeletonResultCard` renders only
 * when this is true or the test-stack flag `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1` is on.
 */
export const SKELETON_RESULT_SENTENCES_RELEASED = false;

/**
 * OC-15 P2 §8.4, the vendor build's guided capture (`EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1`): the guided keys it can show
 * (the list `objectCaptureVendorBuild.test.tsx` generates) and the new P2 sentences (spec §9). Read and approved by the owner on 2026-12-13 (proofreading page, "all accepted").
 * While this is false the VendorOverview entry is hidden in a vendor build (the test build keeps its own entry).
 */
export const PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED = true;

/**
 * OC-17 B3 (docs/tasks/capture/OC-17-sculta-agent-engine-spec.md §9), the DETAILED engine's phone sentences:
 * `objectCapture.photoModel.engine.*` (the engine chips on the review grid) and `objectCapture.photoModel.working.detailed`
 * (the line while a DETAILED run works), the same sentences as the web's `DETAILED_ENGINE_SENTENCES_RELEASED`. Read and
 * approved by the owner on 2026-12-13. While this is false the chips are hidden (a start sends no body: the server's
 * default) and a DETAILED run reads with the existing step lines.
 */
export const DETAILED_ENGINE_SENTENCES_RELEASED = true;

/**
 * OC-28 (docs/tasks/capture/OC-28-mobile-photo-library-spec.md §1), the review grid's "add from library" sentences: every
 * key under `objectCapture.library`. Read and approved by the owner on 2026-12-20 (the seven keys as proposed). While this
 * was false the button rendered only in the test build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`).
 */
export const PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED = true;

/**
 * OC-28 §8.6, the library-only path's own sentences: every key under `objectCapture.libraryOnly` (the set line, append /
 * replace, the append limits and the library pending row). Read and approved by the owner on 2026-12-20 (as proposed). While this
 * was false a library-only upload was a create or replace (approved sentences only), append was not offered, and a library row
 * showed its product name and "Aç" without a sentence.
 */
export const PRODUCT_PHOTO_LIBRARY_ONLY_SENTENCES_RELEASED = true;

/**
 * OC-28 §9, the question before "Yükle" replaces a photo set that no run uses (the owner asked for it on 2026-12-20, as on
 * the web): `objectCapture.replaceAsk.warn` (its buttons are the approved "Devam et" and "Vazgeç"). Read and approved by the
 * owner on 2026-12-20 as proposed. While this was false the upload replaced without the question (the test build asked).
 */
export const PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED = true;

/**
 * OC-27 (owner decision 2026-12-20: the DRAFT_UNUSABLE text stops blaming the photos), the phone's proposed sentence
 * `objectCapture.photoModel.run.buildFailure.couldNotBuild`, shown for the reason COULD_NOT_BUILD in place of
 * `run.reason.COULD_NOT_BUILD`; the same sentence as the web's `BUILD_FAILURE_SENTENCE_RELEASED`. Read and approved by the
 * owner on 2026-12-20 as proposed (OC-27 spec §3.1). While this was false the old sentence was shown.
 */
export const BUILD_FAILURE_SENTENCE_RELEASED = true;

/**
 * OC-27 (owner decision 2026-12-20: test stacks may show a configuration reason), the phone's proposed sentence
 * `objectCapture.photoModel.run.buildFailure.configuration`. Shown only when the API marks the run
 * `failureClass: "CONFIGURATION"` (only with `PHOTO_MODEL_TEST_STACK_REASONS` on, a test stack); never inferred here. Read
 * and approved by the owner on 2026-12-20 as proposed (OC-27 spec §3.1). While this was false the run's own reason
 * sentence was shown.
 */
export const CONFIGURATION_REASON_SENTENCE_RELEASED = true;

/**
 * OC-28 §13 (owner, 2026-12-20: plain camera photos on every iPhone), "Fotoğraf çek" next to "Galeriden ekle": every key
 * under `objectCapture.cameraStills` (the button, its note, the tile caption, the shared limit and the failure lines). Not
 * yet read by the owner. While this is false the button renders only in the test build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`).
 */
export const PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED = false;

/**
 * OC-28 §11.7, the entry's title and hint on a phone with only the library path: `objectCapture.libraryEntry.title` and
 * `.hint`. Not yet read by the owner. While this is false such a phone shows the approved vendor title and hint (which
 * speak of shooting). They show only where "Fotoğraf çek" is not shown (`libraryEntryWording`); the test build always
 * shows that button, so no build shows these sentences today (spec §11.7, a decision for the owner).
 */
export const PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED = false;

/**
 * OC-36 (credits are charged for photo models), the phone's sentences of the price and the balance: every key under
 * `objectCapture.photoModel.credits`. Released on 2026-12-22 (the owner's approval, OC-36 §6), as on the web:
 * a vendor must see the price before being charged. Were this false, no price or balance is shown, no start is stopped for want of credits and the server's refusal reads `startFailed`.
 * It also holds `objectCapture.photoModel.wait.running` (how long a detailed model usually takes).
 */
export const VENDOR_CREDIT_SENTENCES_RELEASED: boolean = true;

/**
 * OC-36, sentences shown to the owner and released on 2026-12-22, held apart from the ones above: the detailed engine's hint with its time
 * (`objectCapture.photoModel.wait.detailedHint`) and the three under `objectCapture.photoModel.startError` (paused, a run
 * exists, photos being uploaded: the web's own sentences in the phone's tone). While this is false the hint is the released
 * one ("Biraz daha uzun sürer; ...") and a refused start reads `startFailed` with its code.
 */
export const PHOTO_MODEL_LATER_SENTENCES_RELEASED: boolean = true;

/**
 * OC-37 (docs/tasks/capture/OC-37-vendor-model-journey.md §10), a vendor's models outside the capture screen: every key under
 * `objectCapture.models`. Not yet read by the owner. While this is false the vendor's home has no "Modellerim" card, the
 * screens under `/vendor-models` lead back to the home, and the capture screen's result opens the panel page as before.
 */
export const VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED: boolean = false;

/**
 * OC-37 §9: the guided capture's choice for a product that stays put (`objectCapture.guided.turn.modes.fixed`, in place of
 * "Etrafında dolaşacağım") and the form's note without walking round (`objectCapture.guided.vendorFormNoteTurn`). Not yet read by the
 * owner. Once released, that choice also stops asking for the back: nobody is asked to walk behind a product.
 */
export const FIXED_PRODUCT_SENTENCES_RELEASED: boolean = false;
