/**
 * OC-08: the one list of what the capture judge may say. The answer schema's enums, the lenient parser and the prompt
 * all read these arrays, and tests assert that they agree. OC-08b-2 moves the list into a package that the web and
 * mobile clients import as well, for their translations.
 *
 * Changing a list changes what stored judgements can hold: bump JUDGE_SCHEMA_VERSION and JUDGE_PROMPT_VERSION with it.
 */

/** What can be wrong with a scanned model, as seen in its renders. */
export const JUDGE_FLAW_CODES = [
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
export type JudgeFlawCode = (typeof JUDGE_FLAW_CODES)[number];

/** What the vendor can do about it. `CHECK_SIZE` is not here: it comes from the size comparison in code. */
export const JUDGE_ADVICE_CODES = [
  'RESHOOT_MORE_LIGHT',
  'RESHOOT_SOFTER_LIGHT',
  'RESHOOT_SIDE_PASS',
  'RESHOOT_SLOWER',
  'RESHOOT_CLEAR_SURROUNDINGS',
  'REMOVE_ITEMS_ON_PRODUCT',
  'ADD_CLOSEUP',
  'USE_PHOTO_ROUTE',
] as const;
export type JudgeAdviceCode = (typeof JUDGE_ADVICE_CODES)[number];

/** The part of the product a piece of advice is about, when it is about one. */
export const JUDGE_ADVICE_PARTS = ['HANDLE', 'LEG', 'EDGE', 'SURFACE', 'BACK', 'TOP', 'FRONT'] as const;
export type JudgeAdvicePart = (typeof JUDGE_ADVICE_PARTS)[number];

/**
 * The six review renders, in the worker's order and spelling (`VIEWS` in apps/worker/src/repair/contracts.ts, which
 * the API cannot import). A flaw names the render in which it shows most clearly.
 */
export const JUDGE_VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type JudgeView = (typeof JUDGE_VIEWS)[number];

/** `major`: a customer sees it at first sight. `minor`: seen on a closer look. */
export const JUDGE_SEVERITIES = ['minor', 'major'] as const;
export type JudgeSeverity = (typeof JUDGE_SEVERITIES)[number];

/** Caps the parser enforces; the provider's structured output cannot express them. */
export const JUDGE_MAX_FLAWS = 12;
export const JUDGE_MAX_ADVICE = 6;
export const JUDGE_NOTE_MAX_CHARS = 400;
