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

/** Advice that only code may give, from a comparison it made itself (the declared size against what was measured). */
export const CAPTURE_COMPUTED_ADVICE_CODES = ['CHECK_SIZE'] as const;
export type CaptureComputedAdviceCode = (typeof CAPTURE_COMPUTED_ADVICE_CODES)[number];

/** Every advice code a client may meet, and must have a text for. */
export const CAPTURE_ADVICE_CODES = [...CAPTURE_JUDGE_ADVICE_CODES, ...CAPTURE_COMPUTED_ADVICE_CODES] as const;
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

/**
 * Every key a client's locale must hold: one sentence per advice code, one label per part, one label per band. Flaws are
 * not here (they are an admin's, under OC-09's own keys).
 */
export function captureAdviceKeys(): string[] {
  return [
    ...CAPTURE_ADVICE_CODES.map(captureAdviceKey),
    ...CAPTURE_ADVICE_PARTS.map(captureAdvicePartKey),
    ...CAPTURE_REVIEW_BANDS.map(captureReviewBandKey),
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

/** The band as it came over the wire, or null when it is absent or not one this build knows. */
export function captureReviewBandOf(value: unknown): CaptureReviewBand | null {
  return member(CAPTURE_REVIEW_BANDS, value);
}

/**
 * The sentence a client shows for one advice entry, or null when the entry is left out.
 *
 * `translate` is the client's own lookup (i18next, i18n-js, ...): it gets a key of `captureAdviceKeys` and returns the text,
 * or null / undefined / '' / the key itself when the locale has none. The entry is left out when its code is unknown or its
 * sentence is missing; it never falls back to another text (the rejection reason's fallback would print "failed
 * validation", which is the wrong sentence for advice). A part is added in brackets after the sentence when its label
 * exists, and silently dropped when it does not.
 */
export function captureAdviceText(value: unknown, translate: (key: string) => string | null | undefined): string | null {
  const advice = captureAdviceOf(value);
  if (!advice) return null;
  const text = (key: string): string | null => {
    const found = translate(key);
    return typeof found === 'string' && found.trim() !== '' && found !== key ? found : null;
  };
  const sentence = text(captureAdviceKey(advice.code));
  if (!sentence) return null;
  const part = advice.params.part ? text(captureAdvicePartKey(advice.params.part)) : null;
  return part ? `${sentence} (${part})` : sentence;
}
