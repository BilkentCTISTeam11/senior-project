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
export const CAPTURE_REFINE_SENTENCES_RELEASED = false;
