/**
 * OC-00 rule 29 (docs/tasks/capture/OC-00-plan.md), as on the web (`apps/web/src/lib/unreadSentences.ts`): a sentence the
 * owner has not read is not shown to a vendor. OC-11 part A (the score gate): `objectCapture.hold.title`, `.body` and
 * `.reshoot`. While this was false, a held scan on the status screen showed no status line, no "shoot again" button and
 * only its tips. Read and released by the owner on 2026-11-16 (plan rule 31): a held scan's status line is the hold title,
 * the body stands above the tips and "shoot again" opens a new scan of the product. Either way it shows no "our team
 * decides" line under the tips ("Sent for review" is false for it).
 */
export const CAPTURE_HOLD_SENTENCES_RELEASED = true;
