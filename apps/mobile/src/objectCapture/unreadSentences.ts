/**
 * OC-00 rule 29 (docs/tasks/capture/OC-00-plan.md), as on the web (`apps/web/src/lib/unreadSentences.ts`): a sentence the
 * owner has not read is not shown to a vendor. OC-11 part A (the score gate): `objectCapture.hold.title`, `.body` and
 * `.reshoot` are written and translated, but until he has read them a held scan on the status screen shows no status line
 * ("Sent for review" is false for it), no "our team decides" line under the tips, and no "shoot again" button; the tips
 * themselves (owner-approved) are shown as today. Set to true once he has read them (and record it in the plan's rule list).
 */
export const CAPTURE_HOLD_SENTENCES_RELEASED = false;
