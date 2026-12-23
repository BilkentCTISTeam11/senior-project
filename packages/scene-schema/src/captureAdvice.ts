/**
 * OC-08 08b-2: the one list of what the capture AI may say about a vendor's scan, shared by the API (the judge's answer
 * schema, its parser and both projections) and by the web and mobile clients (their `captureAdvice.*` translations).
 *
 * No zod and no other import: these are plain `as const` lists and pure functions.
 *
 * Changing a list changes what stored judgements can hold and what the model may answer: bump the API's
 * JUDGE_SCHEMA_VERSION and JUDGE_PROMPT_VERSION with it, and add the new keys to both clients (their tests fail until
 * `missingCaptureAdviceKeys` is empty).
 */

/** What can be wrong with a scanned model, as seen in its renders. Shown to admins only, never to a vendor. */
export const CAPTURE_FLAW_CODES = [
  'HOLE',
  'MELTED_SURFACE',
  'LEFTOVER_PIECE',
  'SURROUNDINGS_FUSED',
  'BLURRY_TEXTURE',
  'BAKED_HIGHLIGHT',
  'BAKED_SHADOW',
  'COLOUR_CAST',
  'DARK_SIDE',
  'MISSING_PART',
  'WRONG_PROPORTION',
  'OPEN_BACK_VISIBLE',
] as const;
export type CaptureFlawCode = (typeof CAPTURE_FLAW_CODES)[number];

/** The advice the judge (a model) may give. These, and only these, are the enum of its answer schema. */
export const CAPTURE_JUDGE_ADVICE_CODES = [
  'RESHOOT_MORE_LIGHT',
  'RESHOOT_SOFTER_LIGHT',
  'RESHOOT_SIDE_PASS',
  'RESHOOT_SLOWER',
  'RESHOOT_CLEAR_SURROUNDINGS',
  'REMOVE_ITEMS_ON_PRODUCT',
  'ADD_CLOSEUP',
  'USE_PHOTO_ROUTE',
] as const;
export type CaptureJudgeAdviceCode = (typeof CAPTURE_JUDGE_ADVICE_CODES)[number];

/**
 * OC-08c: what the pre-check (a model, before or at the start of a shoot) may say about the conditions it sees in the photos.
 * These, and only these, are the advice enum of its answer schema.
 */
export const CAPTURE_PRECHECK_CONDITION_CODES = [
  'REMOVE_ITEMS_ON_PRODUCT',
  'MORE_LIGHT',
  'LEFT_SIDE_DARK',
  'RIGHT_SIDE_DARK',
  'AGAINST_WALL_USE_FIXED_MODE',
  'CLEAR_SURROUNDINGS',
] as const;
export type CapturePrecheckConditionCode = (typeof CAPTURE_PRECHECK_CONDITION_CODES)[number];

/**
 * Advice that only code may give, from a comparison or a rule of its own: `CHECK_SIZE` (the declared size against the
 * proportions read from a frontal photo) and `PHOTO_NOT_FRONTAL` (the first photo is not a straight view of the front, so
 * the size could not be compared). No model's answer schema holds them.
 */
export const CAPTURE_COMPUTED_ADVICE_CODES = ['CHECK_SIZE', 'PHOTO_NOT_FRONTAL'] as const;
export type CaptureComputedAdviceCode = (typeof CAPTURE_COMPUTED_ADVICE_CODES)[number];

/**
 * OC-08d: advice that only the leave check gives (code derives it from what the model saw in a shoot's kept photos, before
 * any model exists). The judge's `RESHOOT_SLOWER` and `ADD_CLOSEUP` speak of a model and of a new shoot, which is untrue
 * there. `SHOOT_BLURRED`: most photos of the shoot are blurred. `TAKE_CLOSEUP` (with a part): that part cannot be made out
 * in the photos; take a photo of it from close up. Sentences read and approved by the owner (OC-00 rule 25 (b)).
 */
export const CAPTURE_LEAVE_CHECK_ADVICE_CODES = ['SHOOT_BLURRED', 'TAKE_CLOSEUP'] as const;
export type CaptureLeaveCheckAdviceCode = (typeof CAPTURE_LEAVE_CHECK_ADVICE_CODES)[number];

/**
 * OC-07 07e: advice that only the closed-side flag gives (code, from the worker's record in `repair_metadata.closedSide`;
 * the API's `closed-side-review.ts`). No model's answer schema holds it. `SIDE_NOT_SHOT`: one side of the product seems
 * not to have been shot (the phone reports no completed scan pass, or the file shows a closed side much coarser and plainer
 * than its opposite); the model may not be right there. Sentences read and approved by the owner on 2026-11-15.
 */
export const CAPTURE_CLOSED_SIDE_ADVICE_CODES = ['SIDE_NOT_SHOT'] as const;
export type CaptureClosedSideAdviceCode = (typeof CAPTURE_CLOSED_SIDE_ADVICE_CODES)[number];

/**
 * Every advice code a client may meet, and must have a text for: the judge's, the pre-check's conditions that the judge does
 * not share, the computed ones, the leave check's own and the closed-side flag's. `USE_PHOTO_ROUTE` is the judge's to say
 * and, in a pre-check, code's (from the route rule).
 */
export const CAPTURE_ADVICE_CODES = [
  ...CAPTURE_JUDGE_ADVICE_CODES,
  'MORE_LIGHT',
  'LEFT_SIDE_DARK',
  'RIGHT_SIDE_DARK',
  'AGAINST_WALL_USE_FIXED_MODE',
  'CLEAR_SURROUNDINGS',
  ...CAPTURE_COMPUTED_ADVICE_CODES,
  ...CAPTURE_LEAVE_CHECK_ADVICE_CODES,
  ...CAPTURE_CLOSED_SIDE_ADVICE_CODES,
] as const;
export type CaptureAdviceCode = (typeof CAPTURE_ADVICE_CODES)[number];

/** The part of the product a piece of advice is about, when it is about one. */
export const CAPTURE_ADVICE_PARTS = ['HANDLE', 'LEG', 'EDGE', 'SURFACE', 'BACK', 'TOP', 'FRONT'] as const;
export type CaptureAdvicePart = (typeof CAPTURE_ADVICE_PARTS)[number];

/** The six review renders, in the worker's order and spelling. A flaw names the render in which it shows most clearly. */
export const CAPTURE_REVIEW_VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type CaptureReviewView = (typeof CAPTURE_REVIEW_VIEWS)[number];

/** `major`: a customer sees it at first sight. `minor`: seen on a closer look. */
export const CAPTURE_FLAW_SEVERITIES = ['minor', 'major'] as const;
export type CaptureFlawSeverity = (typeof CAPTURE_FLAW_SEVERITIES)[number];

/**
 * Owner decision 2 (OC-00 rule 12): what a vendor sees of a judgement besides the advice. Three steps derived in code from
 * the score, worst first; never the number.
 */
export const CAPTURE_REVIEW_BANDS = ['RESHOOT', 'NEEDS_WORK', 'GOOD'] as const;
export type CaptureReviewBand = (typeof CAPTURE_REVIEW_BANDS)[number];

// ------------------------------------------------------------------------------------------------ OC-08c: the pre-check

/** The route a pre-check proposes: scan with the phone, build from photos, or either. A proposal, never a lock. */
export const CAPTURE_ROUTES = ['SCAN', 'PHOTO', 'EITHER'] as const;
export type CaptureRoute = (typeof CAPTURE_ROUTES)[number];

/** How much there is to model; a build job may give simple products to a cheaper model (OC-10). */
export const CAPTURE_COMPLEXITIES = ['SIMPLE', 'MEDIUM', 'COMPLEX'] as const;
export type CaptureComplexity = (typeof CAPTURE_COMPLEXITIES)[number];

/** How much of the product reflects: nothing, small parts (chrome legs), or its main surface. */
export const CAPTURE_REFLECTIVE = ['NONE', 'PARTS', 'MAIN_SURFACE'] as const;
export type CaptureReflective = (typeof CAPTURE_REFLECTIVE)[number];

/**
 * OC-00 rule 17: why a phone scan of this product cannot work, as seen in the first photos or scan frames. Any of them makes
 * the proposal the photo route, with a warning; the scan button stays and asks for a "scan anyway" confirm (owner,
 * 2026-11-14). Nothing on the server ever refuses a scan because of them.
 */
export const CAPTURE_SCAN_BLOCKERS = ['THIN_PARTS', 'SEE_THROUGH', 'MIRROR', 'CHROME', 'HIGH_GLOSS'] as const;
export type CaptureScanBlocker = (typeof CAPTURE_SCAN_BLOCKERS)[number];

/**
 * The view a photo of the photo-model route shows (`POST vendor/products/:productId/photo-set`): every value the API stores
 * and accepts. Left and right are the product's as someone standing in front of it sees them, for the back diagonals too.
 *
 * OC-40 added both sides, the back diagonals, the top and the bottom. `SIDE` (a side, not said which) is the older value:
 * stored sets hold it and older phone builds send it, so it stays valid, but no client offers it any more. A `CLOSEUP` is a
 * detail shot from near and nothing else: a colour is not read from one.
 */
export const CAPTURE_PHOTO_SLOTS = [
  'FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM', 'CLOSEUP', 'SIDE',
] as const;
export type CapturePhotoSlot = (typeof CAPTURE_PHOTO_SLOTS)[number];

/** OC-40: the views a person can choose, in the order the clients show them: every slot but the older `SIDE`. */
export const CAPTURE_PHOTO_SLOT_CHOICES: readonly CapturePhotoSlot[] = CAPTURE_PHOTO_SLOTS.filter((slot) => slot !== 'SIDE');

/**
 * OC-40: a group of slots as a client names it to a person: only the ones it offers ("left side or right side"); a group
 * with nothing to offer (an older server's `SIDE` alone) keeps its own.
 */
export function offeredPhotoSlots(group: readonly CapturePhotoSlot[]): CapturePhotoSlot[] {
  const offered = CAPTURE_PHOTO_SLOT_CHOICES.filter((slot) => group.includes(slot));
  return offered.length > 0 ? offered : [...group];
}

/** The slots the pre-check (a model) may answer with: the list its prompt names. Stored answers hold only these. */
export const CAPTURE_PRECHECK_PHOTO_SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP'] as const satisfies readonly CapturePhotoSlot[];

/** OC-10a: a photo set needs the front, one front diagonal and one side. Each group is satisfied by any one of its slots. */
export const CAPTURE_PHOTO_REQUIRED: readonly (readonly CapturePhotoSlot[])[] = [['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']];

/** The required groups that `seen` does not satisfy yet, in the order of `CAPTURE_PHOTO_REQUIRED`. Unknown values are ignored. */
export function missingPhotoSlots(seen: readonly unknown[]): CapturePhotoSlot[][] {
  return CAPTURE_PHOTO_REQUIRED.filter((group) => !group.some((slot) => seen.includes(slot))).map((group) => [...group]);
}

/** The declared size against what a frontal photo shows: fits, does not fit, or could not be compared. */
export const CAPTURE_SIZE_VERDICTS = ['OK', 'MISMATCH', 'UNKNOWN'] as const;
export type CaptureSizeVerdict = (typeof CAPTURE_SIZE_VERDICTS)[number];

/** One piece of advice as the API stores and sends it, in the `{ code, params }` form of the worker's rejection issues. */
export interface CaptureAdvice {
  code: CaptureAdviceCode;
  params: { part?: CaptureAdvicePart };
}

/** The translation namespace both clients keep these texts under. */
export const CAPTURE_ADVICE_NAMESPACE = 'captureAdvice';

export const captureAdviceKey = (code: CaptureAdviceCode): string => `${CAPTURE_ADVICE_NAMESPACE}.${code}`;
export const captureAdvicePartKey = (part: CaptureAdvicePart): string => `${CAPTURE_ADVICE_NAMESPACE}.part.${part}`;
export const captureReviewBandKey = (band: CaptureReviewBand): string => `${CAPTURE_ADVICE_NAMESPACE}.band.${band}`;
export const captureRouteKey = (route: CaptureRoute): string => `${CAPTURE_ADVICE_NAMESPACE}.route.${route}`;
export const captureScanBlockerKey = (blocker: CaptureScanBlocker): string => `${CAPTURE_ADVICE_NAMESPACE}.blocker.${blocker}`;
export const capturePhotoSlotKey = (slot: CapturePhotoSlot): string => `${CAPTURE_ADVICE_NAMESPACE}.slot.${slot}`;
/** OC-10a part 11: what to shoot for a slot, in one sentence. */
export const capturePhotoSlotHintKey = (slot: CapturePhotoSlot): string => `${CAPTURE_ADVICE_NAMESPACE}.slotHint.${slot}`;

/**
 * Every key a client's locale must hold: one sentence per advice code, one label per part and per band, and for the
 * pre-check one sentence per route proposal and per scan blocker and one label per photo slot, and for the photo route
 * one sentence per slot that says what to shoot. Flaws are not here (they are an admin's, under OC-09's own keys).
 */
export function captureAdviceKeys(): string[] {
  return [
    ...CAPTURE_ADVICE_CODES.map(captureAdviceKey),
    ...CAPTURE_ADVICE_PARTS.map(captureAdvicePartKey),
    ...CAPTURE_REVIEW_BANDS.map(captureReviewBandKey),
    ...CAPTURE_ROUTES.map(captureRouteKey),
    ...CAPTURE_SCAN_BLOCKERS.map(captureScanBlockerKey),
    ...CAPTURE_PHOTO_SLOTS.map(capturePhotoSlotKey),
    ...CAPTURE_PHOTO_SLOTS.map(capturePhotoSlotHintKey),
  ];
}

/** For a client's locale test: the keys of `captureAdviceKeys` that `has` does not know. Empty when the locale is complete. */
export function missingCaptureAdviceKeys(has: (key: string) => boolean): string[] {
  return captureAdviceKeys().filter((key) => !has(key));
}

const member = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;

const plainObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * One advice entry as it came over the wire, rebuilt from the lists. Null for anything that is not an entry or whose code
 * this build does not know (a newer server): such an entry is left out, never shown as some other sentence. An unknown
 * part is dropped and the advice kept without it.
 */
export function captureAdviceOf(value: unknown): CaptureAdvice | null {
  const entry = plainObject(value);
  const code = member(CAPTURE_ADVICE_CODES, entry?.code);
  if (!code) return null;
  const part = member(CAPTURE_ADVICE_PARTS, plainObject(entry?.params)?.part);
  return { code, params: part ? { part } : {} };
}

/** A whole `advice` array as it came over the wire: the entries this build knows, in order. Anything else gives []. */
export function captureAdviceListOf(value: unknown): CaptureAdvice[] {
  if (!Array.isArray(value)) return [];
  const list: CaptureAdvice[] = [];
  for (const item of value) {
    const advice = captureAdviceOf(item);
    if (advice) list.push(advice);
  }
  return list;
}

/** A list of codes as it came over the wire: the members of `list` in it, each once, in the order received. */
function membersOf<T extends string>(list: readonly T[], value: unknown): T[] {
  const found: T[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const known = member(list, item);
    if (known && !found.includes(known)) found.push(known);
  }
  return found;
}

/** A pre-check's route proposal as it came over the wire, or null when this build does not know it. */
export const captureRouteOf = (value: unknown): CaptureRoute | null => member(CAPTURE_ROUTES, value);
/** A pre-check's scan blockers as they came over the wire; the ones this build does not know are left out. */
export const captureScanBlockersOf = (value: unknown): CaptureScanBlocker[] => membersOf(CAPTURE_SCAN_BLOCKERS, value);
/** Photo slots as they came over the wire; the ones this build does not know are left out. */
export const capturePhotoSlotsOf = (value: unknown): CapturePhotoSlot[] => membersOf(CAPTURE_PHOTO_SLOTS, value);

/** The band as it came over the wire, or null when it is absent or not one this build knows. */
export function captureReviewBandOf(value: unknown): CaptureReviewBand | null {
  return member(CAPTURE_REVIEW_BANDS, value);
}

/**
 * The sentence and the part label a client shows for one advice entry, or null when the entry is left out.
 *
 * `translate` is the client's own lookup (i18next, i18n-js, ...): it gets a key of `captureAdviceKeys` and returns the text.
 * `exists` is the client's own "does this locale hold the key" (i18next's `i18n.exists`); pass it whenever the library has
 * one, because what a library returns for a missing key differs (the key, the key's last segment, a default sentence, a
 * "[missing ...]" marker). With `exists`, a key it denies is missing whatever `translate` would return. Without it, a result
 * is taken as missing when it is null, undefined, blank, the key itself, or contains the namespace `captureAdvice.` (a
 * marker built around the key).
 *
 * The entry is left out when its code is unknown or its sentence is missing; it never falls back to another text (the
 * rejection reason's fallback would print "failed validation", which is the wrong sentence for advice). `part` is the
 * part's label when the entry names one and the label exists, else null; a client shows it as a label beside the sentence
 * (OC-09 D8), not inside it.
 */
export function captureAdviceParts(
  value: unknown,
  translate: (key: string) => string | null | undefined,
  exists?: (key: string) => boolean,
): { sentence: string; part: string | null } | null {
  const advice = captureAdviceOf(value);
  if (!advice) return null;
  const text = (key: string): string | null => {
    if (exists && !exists(key)) return null;
    const found = translate(key);
    return typeof found === 'string' && found.trim() !== '' && !found.includes(`${CAPTURE_ADVICE_NAMESPACE}.`) ? found : null;
  };
  const sentence = text(captureAdviceKey(advice.code));
  if (!sentence) return null;
  return { sentence, part: advice.params.part ? text(captureAdvicePartKey(advice.params.part)) : null };
}

/**
 * The same as one string, for a client that cannot show a label: the part is added in brackets after the sentence when its
 * label exists, and silently dropped when it does not. Null under the rules of `captureAdviceParts`.
 */
export function captureAdviceText(
  value: unknown,
  translate: (key: string) => string | null | undefined,
  exists?: (key: string) => boolean,
): string | null {
  const parts = captureAdviceParts(value, translate, exists);
  if (!parts) return null;
  return parts.part ? `${parts.sentence} (${parts.part})` : parts.sentence;
}
