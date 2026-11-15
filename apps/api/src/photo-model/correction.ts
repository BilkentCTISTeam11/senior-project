/**
 * OC-10a part 2b (spec D6, D7): the shape of a correction, a question and an answer, as pure parsers. What they return is
 * what the stores write; anything else is refused with a code. No database, no model call.
 *
 * The code lists here (question codes, count keys) are the API's for now. D7 puts their texts in `@keyif/scene-schema`
 * beside the advice codes; part 9 moves the lists there when the clients get their texts (that package is not this part's).
 */
import { hasScoreKey, PHOTO_MODEL_CODE_PATTERN, PHOTO_MODEL_LAYERS, type PhotoModelLayer } from './run-state';
import { PHOTO_MODEL_VIEWS, type PhotoModelView } from './storage-keys';

// ------------------------------------------------------------------------------------------------------------------- text

export const CORRECTION_TEXT_MAX = 300;
export const QUESTION_TEXT_MAX = 160;
export const CORRECTION_POINTS_MAX = 5;
export const QUESTIONS_PER_VERSION_MAX = 5;
/** A photo set holds at most 12 photos (D2). */
export const PHOTO_INDEX_MAX = 11;

/**
 * Control characters (C0, DEL, C1), the line and paragraph separators and the bidirectional overrides: none of them is
 * part of a sentence, and each can break out of the delimited data block the text is sent in or hide what it says.
 */
const CONTROL = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;
/**
 * Review of part 9 (M4): every other format character (`\p{Cf}`: zero-width spaces and joiners U+200B\u2013200F, the word
 * joiner U+2060, U+FEFF, the soft hyphen, the Unicode tag characters U+E0000\u2013E007F, \u2026) is taken out without a trace: it
 * is invisible, so it can carry words a person reading the sentence never sees. KEPT: U+200D (zero-width joiner) alone,
 * because emoji sequences that vendors type are made with it; it carries no letter. U+200C is removed (Turkish does not
 * use it).
 */
const INVISIBLE = /(?!\u200D)\p{Cf}/gu;

/**
 * A vendor's sentence as it is stored and sent: control characters become spaces, invisible format characters are taken
 * out, runs of white space become one space, the ends are trimmed. Null when nothing is left or when it is longer than
 * `max` characters (code points, as the database counts them). Too long is refused, never cut: half a sentence would be a
 * different instruction. `<` and `>` are kept as typed; the task escapes them where it quotes the sentence (`prompts.ts`).
 */
export function cleanSentence(value: unknown, max: number = CORRECTION_TEXT_MAX): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  const length = [...text].length;
  return length >= 1 && length <= max ? text : null;
}

// ------------------------------------------------------------------------------------------------------------ corrections

/** A rectangle on a photo or a render, as shares of its width and height: `x + w` and `y + h` stay within 1. */
export interface MarkRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** D6: stated counts, closed keys. `BARS_AT_MARK` counts the bars that meet inside the marked region, so it needs a mark. */
export const CORRECTION_COUNT_KEYS = ['LEGS', 'DOORS', 'DRAWERS', 'SHELVES', 'CUSHIONS', 'BARS_AT_MARK'] as const;
export type CorrectionCountKey = (typeof CORRECTION_COUNT_KEYS)[number];
export const CORRECTION_COUNT_MAX = 99;

/** One point of a correction round, as stored in `photo_model_corrections`. */
export interface CorrectionPoint {
  text: string;
  photo: { index: number; rect: MarkRect } | null;
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
  counts: Partial<Record<CorrectionCountKey, number>> | null;
}

/**
 * Why a round or a point is refused. Part 9 added:
 *  - `LAYERS_MIXED`: a point names a layer of its own that is not the round's (one round is one layer, D6).
 *  - `ROUND_INVALID` also for a key the round or a point does not have.
 * A vendor's sentence is NOT refused for reading like a rating (review of part 9, owner's decision 1: "1/2" and "%20 daha
 * geniş" are ordinary amounts); `readsAsRating` applies to model-written text only.
 */
export type CorrectionRefusal =
  | 'ROUND_INVALID' | 'LAYER_INVALID' | 'LAYERS_MIXED' | 'POINTS_COUNT' | 'TEXT_INVALID' | 'PHOTO_MARK_INVALID' | 'RENDER_MARK_INVALID'
  | 'COUNTS_INVALID';

const POINT_KEYS = new Set(['text', 'photo', 'render', 'counts', 'layer']);
const ROUND_KEYS = new Set(['layer', 'points', 'baseVersionId']);
const MARK_KEYS = { photo: new Set(['index', 'rect']), render: new Set(['versionId', 'view', 'rect']) } as const;
const RECT_KEYS = new Set(['x', 'y', 'w', 'h']);
export const onlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean => Object.keys(value).every((key) => keys.has(key));

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const share = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const RECT_MIN = 0.01;

/**
 * A rectangle within the image, at least a hundredth of each side; null for anything else (an unknown key included).
 * Review of part 9 (minor 12): the side is cut back to the image's edge only within the rounding slack, and what is left
 * is still at least the minimum.
 */
export function parseRect(value: unknown): MarkRect | null {
  if (!isObject(value) || !onlyKeys(value, RECT_KEYS)) return null;
  const { x, y, w, h } = value;
  if (!share(x) || !share(y) || !share(w) || !share(h)) return null;
  if (w < RECT_MIN || h < RECT_MIN || x + w > 1.0001 || y + h > 1.0001) return null;
  const rect = { x: round4(x), y: round4(y), w: round4(Math.min(w, 1 - x)), h: round4(Math.min(h, 1 - y)) };
  return rect.w >= RECT_MIN && rect.h >= RECT_MIN && rect.x + rect.w <= 1 && rect.y + rect.h <= 1 ? rect : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseCounts(value: unknown, marked: boolean): CorrectionPoint['counts'] | 'INVALID' {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return 'INVALID';
  const counts: Partial<Record<CorrectionCountKey, number>> = {};
  for (const [key, count] of Object.entries(value)) {
    const known = CORRECTION_COUNT_KEYS.find((name) => name === key);
    if (!known || typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > CORRECTION_COUNT_MAX) return 'INVALID';
    if (known === 'BARS_AT_MARK' && !marked) return 'INVALID';
    counts[known] = count;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

/**
 * One point. `frameCount` is the live set's size (a photo mark must name one of its photos). Whether the render mark's
 * version belongs to the run is the store's to check (it knows the rows); here it must be an id and one of the six views.
 */
export function parseCorrectionPoint(
  value: unknown, context: { frameCount: number; layer?: PhotoModelLayer },
): { ok: true; point: CorrectionPoint } | { ok: false; code: CorrectionRefusal } {
  if (!isObject(value) || !onlyKeys(value, POINT_KEYS)) return { ok: false, code: 'ROUND_INVALID' };
  if (value.layer !== undefined && value.layer !== null && value.layer !== context.layer) return { ok: false, code: 'LAYERS_MIXED' };
  const text = cleanSentence(value.text);
  if (text === null) return { ok: false, code: 'TEXT_INVALID' };

  let photo: CorrectionPoint['photo'] = null;
  if (value.photo !== undefined && value.photo !== null) {
    if (isObject(value.photo) && !onlyKeys(value.photo, MARK_KEYS.photo)) return { ok: false, code: 'PHOTO_MARK_INVALID' };
    const rect = isObject(value.photo) ? parseRect(value.photo.rect) : null;
    const index = isObject(value.photo) ? value.photo.index : undefined;
    if (!rect || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > PHOTO_INDEX_MAX || index >= context.frameCount) {
      return { ok: false, code: 'PHOTO_MARK_INVALID' };
    }
    photo = { index, rect };
  }

  let render: CorrectionPoint['render'] = null;
  if (value.render !== undefined && value.render !== null) {
    if (isObject(value.render) && !onlyKeys(value.render, MARK_KEYS.render)) return { ok: false, code: 'RENDER_MARK_INVALID' };
    const rect = isObject(value.render) ? parseRect(value.render.rect) : null;
    const versionId = isObject(value.render) ? value.render.versionId : undefined;
    const view = isObject(value.render) ? PHOTO_MODEL_VIEWS.find((name) => name === (value.render as Record<string, unknown>).view) : undefined;
    if (!rect || !view || typeof versionId !== 'string' || !UUID.test(versionId)) return { ok: false, code: 'RENDER_MARK_INVALID' };
    render = { versionId, view, rect };
  }

  const counts = parseCounts(value.counts, photo !== null || render !== null);
  if (counts === 'INVALID') return { ok: false, code: 'COUNTS_INVALID' };
  return { ok: true, point: { text, photo, render, counts } };
}

/**
 * D6: one round is 1 to 5 points of one layer. The layer is the vendor's choice and belongs to the round, not to a point.
 */
export function parseCorrectionRound(
  value: unknown,
  context: { frameCount: number },
): { ok: true; layer: PhotoModelLayer; points: CorrectionPoint[] } | { ok: false; code: CorrectionRefusal; point?: number } {
  if (!isObject(value) || !onlyKeys(value, ROUND_KEYS)) return { ok: false, code: 'ROUND_INVALID' };
  const layer = PHOTO_MODEL_LAYERS.find((name) => name === value.layer);
  if (!layer) return { ok: false, code: 'LAYER_INVALID' };
  if (!Array.isArray(value.points) || value.points.length < 1 || value.points.length > CORRECTION_POINTS_MAX) return { ok: false, code: 'POINTS_COUNT' };
  const points: CorrectionPoint[] = [];
  for (const [index, entry] of value.points.entries()) {
    const parsed = parseCorrectionPoint(entry, { ...context, layer });
    // Coordinator's request (after part 10): a refusal of one point names it, 1-based, so the page can point at it.
    if (!parsed.ok) return { ...parsed, point: index + 1 };
    points.push(parsed.point);
  }
  return { ok: true, layer, points };
}

// --------------------------------------------------------------------------------------------------------------- questions

export const QUESTION_SOURCES = ['CHECK', 'MODEL'] as const;
export type QuestionSource = (typeof QUESTION_SOURCES)[number];
export const QUESTION_KINDS = ['COUNT', 'CHOICE', 'YES_NO', 'TEXT'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const QUESTION_STATUSES = ['OPEN', 'ANSWERED', 'CLOSED'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

/** D7: the closed questions a check can ask. Their texts are the clients' (one code list, part 9). */
export const CHECK_QUESTION_CODES = ['SIZE_MISMATCH', 'LEG_COUNT', 'BAR_END', 'PART_FLOATS', 'PARTS_INTERSECT', 'PATTERN_DIRECTION'] as const;
export type CheckQuestionCode = (typeof CHECK_QUESTION_CODES)[number];
/** The code of a model's `uncertain` string that has no closed twin: shown with a free-text answer. */
export const MODEL_UNCERTAIN_CODE = 'UNCERTAIN';

/** D4: what the vendor may answer to the size mismatch. The last two change the product's size through the product's own update. */
export const SIZE_MISMATCH_OPTIONS = ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'] as const;
export type SizeMismatchChoice = (typeof SIZE_MISMATCH_OPTIONS)[number];

export const QUESTION_OPTIONS_MAX = 6;
const OPTION_MAX = 80;

/** A question as the stores insert it. `text` is the model's own sentence (MODEL only); a check's text comes from its code. */
export interface QuestionInput {
  source: QuestionSource;
  code: string;
  params: Record<string, unknown>;
  kind: QuestionKind;
  options: string[];
  photoIndex: number | null;
  text: string | null;
}

/**
 * What reads as a rating in a sentence, in Turkish or English (review of part 7, minor 11). Each needs its number or its
 * sign: a word alone ("puan", "star") in a question about the product is not a rating.
 *  - a fraction, with a number or a placeholder above the line: `8/10`, `3 / 5`, `x/10`, `?/5`;
 *  - a percentage: `70%`, `%85`, `yüzde 70`;
 *  - "out of": `8 out of 10`, `10 üzerinden 8`;
 *  - points: `7 puan`, `puan 7`, `puanı: 7`, `score 8`, `skor 8`, `rating 4`, `8 points`;
 *  - stars: `★`, `⭐`, `5 yıldız`, `4 stars`, `yıldız: 5`.
 */
const RATING_PATTERNS: readonly RegExp[] = [
  /\d\s*\/\s*\d/u,
  /(?:^|[^\p{L}\p{N}])[\p{L}?]\s*\/\s*(?:5|10|100)(?![\p{L}\p{N}])/u,
  /\d\s*%|%\s*\d|yüzde\s*\d/iu,
  /\d\s*(?:out\s+of|üzerinden)\s*\d/iu,
  /\d\s*(?:puan|points?|pts)(?![\p{L}])|(?:puan\p{L}*|score|skor\p{L}*|rating|points?)\s*[:=]?\s*\d/iu,
  /[★☆⭐✩✪🌟]|\d\s*(?:yıldız|stars?)(?![\p{L}])|(?:yıldız\p{L}*|stars?)\s*[:=]?\s*\d/iu,
];

/** D7 / review minor 5: a model's sentence must not carry a number that reads as a rating ("8/10", "%70", "8 out of 10", "7 puan", stars). */
export function readsAsRating(text: string): boolean {
  return RATING_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * One question, or null: the lenient parser of D7 drops what it does not know instead of failing the version.
 *  - CHECK: a code of `CHECK_QUESTION_CODES`, no text; its options are codes.
 *  - MODEL: a code in the codes' form (the model's closed subject, or UNCERTAIN), a text of at most 160 characters that
 *    does not read as a rating; UNCERTAIN is always a TEXT question.
 *  - CHOICE needs 2 to 6 distinct options of at most 80 characters; every other kind has none.
 *  - `params` is a plain object without a `score` key at any depth.
 */
export function parseQuestion(value: unknown): QuestionInput | null {
  if (!isObject(value)) return null;
  const source = QUESTION_SOURCES.find((name) => name === value.source);
  const kind = QUESTION_KINDS.find((name) => name === value.kind);
  const code = value.code;
  if (!source || !kind || typeof code !== 'string' || !PHOTO_MODEL_CODE_PATTERN.test(code) || code.length > 40) return null;
  if (source === 'CHECK' && !(CHECK_QUESTION_CODES as readonly string[]).includes(code)) return null;
  if (source === 'MODEL' && (CHECK_QUESTION_CODES as readonly string[]).includes(code)) return null;
  if (code === MODEL_UNCERTAIN_CODE && kind !== 'TEXT') return null;

  const params = value.params === undefined || value.params === null ? {} : value.params;
  if (!isObject(params) || hasScoreKey(params) || JSON.stringify(params).length > 2000) return null;

  let options: string[] = [];
  if (kind === 'CHOICE') {
    if (!Array.isArray(value.options)) return null;
    const cleaned = value.options.map((option) => cleanSentence(option, OPTION_MAX));
    if (cleaned.some((option) => option === null)) return null;
    options = cleaned as string[];
    if (options.length < 2 || options.length > QUESTION_OPTIONS_MAX || new Set(options).size !== options.length) return null;
    if (source === 'MODEL' && options.some(readsAsRating)) return null;
  } else if (Array.isArray(value.options) && value.options.length > 0) {
    return null;
  }

  let text: string | null = null;
  if (source === 'MODEL') {
    text = cleanSentence(value.text, QUESTION_TEXT_MAX);
    if (text === null || readsAsRating(text)) return null;
  } else if (value.text !== undefined && value.text !== null) {
    return null;
  }

  let photoIndex: number | null = null;
  if (value.photoIndex !== undefined && value.photoIndex !== null) {
    if (typeof value.photoIndex !== 'number' || !Number.isInteger(value.photoIndex) || value.photoIndex < 0 || value.photoIndex > PHOTO_INDEX_MAX) return null;
    photoIndex = value.photoIndex;
  }
  return { source, code, params, kind, options, photoIndex, text };
}

/** The questions of one version: what parses, in order, at most five. */
export function parseQuestions(values: unknown): QuestionInput[] {
  const questions: QuestionInput[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    const question = parseQuestion(value);
    if (question && questions.length < QUESTIONS_PER_VERSION_MAX) questions.push(question);
  }
  return questions;
}

/** The size question of D4, as the run store inserts it when a run starts to wait. `params` holds the two sizes in metres. */
export function sizeMismatchQuestion(params: Record<string, unknown>): QuestionInput {
  return { source: 'CHECK', code: 'SIZE_MISMATCH', params, kind: 'CHOICE', options: [...SIZE_MISMATCH_OPTIONS], photoIndex: null, text: null };
}

// ----------------------------------------------------------------------------------------------------------------- answers

export type QuestionAnswer = { count: number } | { choice: string } | { yes: boolean } | { text: string };

/**
 * A vendor's answer to a question of this kind, as stored; null when it does not fit. A count answer becomes a stated
 * count of the next round (D7); a text answer is cleaned like a correction's sentence.
 */
export function parseAnswer(question: { kind: QuestionKind; options: readonly string[] }, value: unknown): QuestionAnswer | null {
  // Review of part 9 (minor 7): exactly the one field of the question's kind, nothing beside it.
  if (!isObject(value) || Object.keys(value).length !== 1) return null;
  switch (question.kind) {
    case 'COUNT':
      return typeof value.count === 'number' && Number.isInteger(value.count) && value.count >= 0 && value.count <= CORRECTION_COUNT_MAX ? { count: value.count } : null;
    case 'CHOICE':
      return typeof value.choice === 'string' && question.options.includes(value.choice) ? { choice: value.choice } : null;
    case 'YES_NO':
      return typeof value.yes === 'boolean' ? { yes: value.yes } : null;
    case 'TEXT': {
      // Part 9: capped and cleaned like a correction's sentence (a vendor's words are not held to the rating filter).
      const text = cleanSentence(value.text);
      return text === null ? null : { text };
    }
  }
}
