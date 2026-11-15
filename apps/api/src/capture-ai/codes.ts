import {
  CAPTURE_ADVICE_PARTS, CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_JUDGE_ADVICE_CODES, CAPTURE_REVIEW_VIEWS,
  type CaptureAdvicePart, type CaptureFlawCode, type CaptureFlawSeverity, type CaptureJudgeAdviceCode, type CaptureReviewView,
} from '@keyif/scene-schema';

/**
 * OC-08: the one list of what the capture judge may say. Since 08b-2 the lists live in `@keyif/scene-schema`
 * (`captureAdvice.ts`), which the web and mobile clients import as well for their `captureAdvice.*` translations; this file
 * gives them the names the judge's code uses. The answer schema's enums, the lenient parser, the prompt and both projections
 * read these arrays, and tests assert that they agree.
 *
 * Changing a list changes what stored judgements can hold: bump JUDGE_SCHEMA_VERSION and JUDGE_PROMPT_VERSION with it.
 */

/** What can be wrong with a scanned model, as seen in its renders. */
export const JUDGE_FLAW_CODES = CAPTURE_FLAW_CODES;
export type JudgeFlawCode = CaptureFlawCode;

/**
 * What the vendor can do about it, as far as the model may say it. `CHECK_SIZE` is not here: it is in the shared list
 * (`CAPTURE_COMPUTED_ADVICE_CODES`) and comes only from a size comparison made in code.
 */
export const JUDGE_ADVICE_CODES = CAPTURE_JUDGE_ADVICE_CODES;
export type JudgeAdviceCode = CaptureJudgeAdviceCode;

/** The part of the product a piece of advice is about, when it is about one. */
export const JUDGE_ADVICE_PARTS = CAPTURE_ADVICE_PARTS;
export type JudgeAdvicePart = CaptureAdvicePart;

/**
 * The six review renders, in the worker's order and spelling (`VIEWS` in apps/worker/src/repair/contracts.ts, which
 * the API cannot import). A flaw names the render in which it shows most clearly.
 */
export const JUDGE_VIEWS = CAPTURE_REVIEW_VIEWS;
export type JudgeView = CaptureReviewView;

/** `major`: a customer sees it at first sight. `minor`: seen on a closer look. */
export const JUDGE_SEVERITIES = CAPTURE_FLAW_SEVERITIES;
export type JudgeSeverity = CaptureFlawSeverity;

/**
 * OC-08d: advice codes of the leave check whose sentences the owner has NOT read yet (OC-08 §3a, owner question 1). They are
 * deliberately not in `@keyif/scene-schema`'s `CAPTURE_ADVICE_CODES`: no client holds a sentence for them, and a client leaves
 * a code it does not know out (`captureAdviceListOf`), so nothing is shown for them until the owner has read the proposed
 * sentences. Then they move into the shared list with their read texts, and this list becomes empty.
 *
 * - `SHOOT_BLURRED`: most frames of the shoot are blurred (the approved `RESHOOT_SLOWER` speaks of a model, which a leave check
 *   has not seen).
 * - `TAKE_CLOSEUP` (with a part): a part cannot be made out in any frame; take it from close up now, into a reserved slot (the
 *   approved `ADD_CLOSEUP` says the part "came out blurred" and asks for a new shoot).
 */
export const LEAVE_CHECK_UNREAD_CODES = ['SHOOT_BLURRED', 'TAKE_CLOSEUP'] as const;
export type LeaveCheckUnreadCode = (typeof LEAVE_CHECK_UNREAD_CODES)[number];

/** Caps the parser enforces; the provider's structured output cannot express them. */
export const JUDGE_MAX_FLAWS = 12;
export const JUDGE_MAX_ADVICE = 6;
export const JUDGE_NOTE_MAX_CHARS = 400;
