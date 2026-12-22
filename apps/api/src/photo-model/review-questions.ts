/**
 * OC-30 step 5 (`sc-5b`): the closed questions the review answers from the photos alone. The reviewer never sees the build, the
 * agent's table or the declared size; code compares its answers with the same attributes measured on the build
 * (`agent-readings.ts`). Product-neutral: the questions name parts of furniture (a back, sides, a seat, legs), never a product.
 *
 * The catalogue is FROZEN by `REVIEW_CATALOGUE_VERSION` and a hash pin (`review-questions.spec.ts`): it was written before any
 * answer was scored, and a change to a question, an option or a band is a new version with its reason in the OC-30 doc.
 *
 * Pure: texts, a parser, no I/O.
 */
export const REVIEW_CATALOGUE_VERSION = 'q2';

/** The answer every question allows: the photos do not show it. */
export const CANNOT_TELL = 'cannot_tell';
/** The product has no such part (a question that allows it says so). */
export const NONE = 'none';

export type ReviewQuestionId =
  | 'back_lean' | 'side_lean' | 'leg_lean' | 'front_plan' | 'back_plan' | 'back_profile' | 'body_profile'
  | 'front_pieces' | 'side_pieces' | 'back_columns' | 'back_tiers' | 'seat_columns'
  | 'sides_same' | 'side_thickness' | 'side_reach' | 'seat_to_sides' | 'seat_front'
  | 'front_surface' | 'side_surface' | 'back_surface' | 'seat_crown'
  | 'leg_count' | 'front_leaves' | 'handle_count' | 'face_features'
  | 'seat_height' | 'side_height' | 'under_gap' | 'top_overhang' | 'plan_shape';

export interface ReviewQuestion {
  id: ReviewQuestionId;
  text: string;
  /** Closed options (`choice`: one; `features`: any of them), or a whole number (`count`), or a percentage (`percent`). */
  kind: 'choice' | 'features' | 'count' | 'percent';
  /** `choice` and `features`: the option and what it means. */
  options?: Readonly<Record<string, string>>;
  /** Whether "none" (no such part) is an answer. */
  none: boolean;
}

export const REVIEW_QUESTIONS: readonly ReviewQuestion[] = [
  // Leans.
  { id: 'back_lean', kind: 'choice', none: true, text: 'Seen from the side, does the front face of the BACK lean backward going up?',
    options: { upright: 'under about 4 degrees', slight: 'about 4 to 8', clear: 'about 9 to 15', strong: 'over 15', forward: 'it leans forward' } },
  { id: 'side_lean', kind: 'choice', none: true, text: 'Seen from the front, do the SIDES lean?',
    options: { upright: 'vertical', outward: 'their tops are further apart than their bottoms', inward: 'their tops are closer together' } },
  { id: 'leg_lean', kind: 'choice', none: true, text: 'Are the legs vertical?',
    options: { vertical: 'vertical', outward: 'at the floor they stand further out than at the top', inward: 'at the floor they stand further in' } },
  // Curves.
  { id: 'front_plan', kind: 'choice', none: true, text: 'Seen from above, is the front edge of the BODY straight across (ignore rounded corners)?',
    options: { straight: 'straight', bowed_out: 'its middle bulges forward', curved_in: 'its middle curves inward' } },
  { id: 'back_plan', kind: 'choice', none: true, text: 'Seen from above, is the BACK straight across?',
    options: { straight: 'flat across', gentle: 'a shallow curve', wraps: 'it wraps round into the sides' } },
  { id: 'back_profile', kind: 'choice', none: true, text: 'Seen from the side, is the front face of the BACK a straight line from bottom to top (ignore a rounded top edge)?',
    options: { straight: 'straight', curved: 'curved (a C, an S or a bulge at the lower back)' } },
  { id: 'body_profile', kind: 'choice', none: true, text: 'Seen from the front, how does the width of the BODY change from its bottom to its top (ignore rounded edges)?',
    options: { constant: 'the same all the way', wider_up: 'narrower at the bottom', narrower_up: 'narrower at the top', waist: 'narrowest in the middle', belly: 'widest in the middle' } },
  // One piece or several.
  { id: 'front_pieces', kind: 'choice', none: true, text: 'The front of the BODY, leaving out doors and drawers: is it one piece from left to right?',
    options: { one: 'one unbroken piece', seams: 'one body with shallow seams or creases', separate: 'separate blocks with gaps or deep grooves between them' } },
  { id: 'side_pieces', kind: 'choice', none: true, text: 'The side face of the BODY (of a bed: a side rail), from front to back: is it one piece?',
    options: { one: 'one unbroken piece', seams: 'one body with shallow seams or creases', separate: 'separate blocks with gaps or deep grooves between them' } },
  { id: 'back_columns', kind: 'count', none: true, text: 'How many sections side by side make the front face of the BACK (cushions, channels or slats divided by a gap or groove; 1 when undivided)?' },
  { id: 'back_tiers', kind: 'count', none: true, text: 'How many sections one above another make the front face of the BACK (1 when undivided)?' },
  { id: 'seat_columns', kind: 'count', none: true, text: 'How many sections side by side make the SEAT (1 when undivided)?' },
  // Sides, and how the seat meets them.
  { id: 'sides_same', kind: 'choice', none: true, text: 'Are the left and the right SIDE the same shape and size, mirrored?',
    options: { same: 'the same', different: 'clearly different' } },
  { id: 'side_thickness', kind: 'percent', none: true, text: 'Seen from the front, how thick is ONE SIDE at half its height, as a percentage of the overall width?' },
  { id: 'side_reach', kind: 'choice', none: true, text: 'The outer face of a SIDE, going down to the bottom of the BODY (legs below the BODY do not count):',
    options: { unbroken: 'one surface down to the bottom of the body', stepped: 'it ends above the bottom, with a step or ledge where another part begins', open: 'open space between it and the bottom of the BODY (a frame)' } },
  { id: 'seat_to_sides', kind: 'choice', none: true, text: 'Between the SEAT and the SIDES:',
    options: { touching: 'the seat fills the whole width and touches both', gap: 'there is an open gap or slot' } },
  { id: 'seat_front', kind: 'choice', none: true, text: 'At the front corners, the front edge of the SEAT compared with the front of the SIDES:',
    options: { flush: 'level with it, within about 2 cm', forward: 'the seat stands further forward', set_back: 'the seat is set back' } },
  // Surfaces.
  { id: 'front_surface', kind: 'choice', none: true, text: 'The front face of the BODY as a surface (doors and drawer fronts included, handles left out); choose the most prominent:',
    options: { plain: 'plain, in one plane or one smooth curve', framed: 'raised or recessed frames, panels or reliefs', ribbed: 'many parallel ribs, flutes or channels', stepped: 'parts stand clearly in front of others, with a ledge' } },
  { id: 'side_surface', kind: 'choice', none: true, text: 'The side face of the BODY as a surface; choose the most prominent:',
    options: { plain: 'plain, in one plane or one smooth curve', framed: 'raised or recessed frames, panels or reliefs', ribbed: 'many parallel ribs, flutes or channels', stepped: 'parts stand clearly in front of others, with a ledge' } },
  { id: 'back_surface', kind: 'choice', none: true, text: 'The front face of the BACK, from bottom to top:',
    options: { continuous: 'one continuous surface (shallow grooves allowed)', stepped: 'an upper or lower part stands clearly forward of the rest, with a ledge' } },
  { id: 'seat_crown', kind: 'choice', none: true, text: 'The top of the SEAT:', options: { flat: 'flat', gentle: 'slightly domed', domed: 'clearly domed or puffy' } },
  // Counts.
  { id: 'leg_count', kind: 'count', none: true, text: 'How many separate legs or feet stand on the floor (count the ones hidden behind when the others make them certain)? A runner, frame, plinth, ring or pedestal is not a leg: none when there are only those.' },
  { id: 'front_leaves', kind: 'count', none: true, text: 'How many doors and drawer fronts together?' },
  { id: 'handle_count', kind: 'count', none: true, text: 'How many separate handles, pulls and knobs (an appliance\'s dials count)?' },
  { id: 'face_features', kind: 'features', none: true, text: 'Which of these does an outside face show? Name every one you see.',
    options: { display: 'a display or screen (not a glass door)', vent: 'a vent or grille', grip: 'a recessed grip or a handle slot', niche: 'an open recess or niche' } },
  // Proportions.
  { id: 'seat_height', kind: 'percent', none: true, text: 'The height of the top of the SEAT above the floor, as a percentage of the overall height?' },
  { id: 'side_height', kind: 'percent', none: true, text: 'The height of the top of the SIDES above the floor, as a percentage of the overall height?' },
  { id: 'under_gap', kind: 'percent', none: true, text: 'The open height between the floor and the underside of the BODY, as a percentage of the overall height (0 when it stands on the floor)?' },
  { id: 'top_overhang', kind: 'choice', none: true, text: 'A separate top board: how does its edge sit against the BODY below it, seen from the front?',
    options: { flush: 'level with the body\'s sides', overhangs: 'it stands out past them', set_back: 'it is set in from them' } },
  { id: 'plan_shape', kind: 'choice', none: true, text: 'The outline of the product\'s largest horizontal part (top, seat or shelf), seen from above:',
    options: { rectangle: 'a rectangle with sharp or slightly rounded corners', rounded: 'a rectangle with clearly rounded corners', round: 'a circle', oval: 'an oval', other: 'another shape' } },
];

export const REVIEW_SYSTEM_SC5B = 'You read product photos of furniture and appliances exactly. You answer closed questions from what the photos show, and you say so when they do not show it.';

const optionText = (question: ReviewQuestion): string => {
  const none = question.none ? ' | none (no such part)' : '';
  if (question.kind === 'count') return `a whole number${none}`;
  if (question.kind === 'percent') return `a whole number of percent${none}`;
  const options = Object.entries(question.options!).map(([key, meaning]) => (key === meaning ? key : `${key} (${meaning})`)).join(' | ');
  return question.kind === 'features' ? `a list of: ${options}; or none` : `${options}${none}`;
};

/** The whole question text, after the photos: the terms, the questions, the answer's shape. The same for every product. */
export function reviewQuestionsText(): string {
  return [
    'The photos show one product; it is the object every photo shows. Ignore other furniture, loose pillows, price cards and anything lying on it. '
      + 'Its front is the side a person faces when using it (of a bed the foot end, of a table a long side); left and right are the viewer\'s, from the front. '
      + 'When the product is a set of separate pieces, count over all of them and answer the shape questions for the largest. '
      + 'The rulers along two edges of each photo are its pixels; use them to compare lengths.',
    'Words used below. BACK: an upright part behind a seat or a bed (a backrest, a headboard). SEAT: what is sat or lain on (a seat, a seat cushion, a mattress). '
      + 'SIDES: arms, side panels or side rails that stand beside the SEAT. BODY: the main volume without the BACK, SIDES, SEAT cushions, legs, plinth and top board: a '
      + 'cabinet\'s box, the block under a seat, a bed\'s foot rail (its side rails for the side face), a table\'s pedestals or box; a table with only legs has its '
      + 'top as BODY and no separate top board. A product without a seat has no SIDES and no BACK. An open frame, a lamp or open shelves have no BODY: answer none.',
    `Answer every question from the photos alone, each with the numbers of the photos that show it. Look at all photos first; use the one that sees the feature straight on. `
      + `When no photo shows it well enough, answer ${CANNOT_TELL}: a guess is worse. Allow for perspective in percentages.`,
    REVIEW_QUESTIONS.map((question, index) => `${index + 1}. ${question.id}: ${question.text}\n   ${optionText(question)} | ${CANNOT_TELL}`).join('\n'),
    `Answer with JSON only, one entry per question in this order: {"answers":[{"q":"${REVIEW_QUESTIONS[0]!.id}","a":"...","p":[0]}]}. "a" is one option's word, a number, or (face_features) a list; "p" the photo numbers.`,
  ].join('\n\n');
}

/** What a question is about, in a line of the agent's (`back_lean`: "back lean"). */
export const questionSubject = (id: ReviewQuestionId): string => id.replace(/_/g, ' ');
/** An answer in words: an option with its meaning, a count, a percentage. */
export function answerText(id: ReviewQuestionId, answer: string): string {
  const question = REVIEW_QUESTIONS.find((each) => each.id === id)!;
  const meaning = question.kind === 'choice' ? question.options![answer] : undefined;
  return question.kind === 'percent' && answer !== NONE ? `${answer} %` : meaning !== undefined && meaning !== answer ? `${answer} (${meaning})` : answer;
}

/** One question's answer: an option's word, a number, a list of features, `none` or `cannot_tell`. */
export interface ReviewAnswer { q: ReviewQuestionId; a: string | number | string[]; p: number[] }

const byId = new Map(REVIEW_QUESTIONS.map((question) => [question.id as string, question]));
const COUNT_MAX = 200;

function valueOf(question: ReviewQuestion, raw: unknown): ReviewAnswer['a'] | null {
  if (Array.isArray(raw)) {
    if (question.kind !== 'features') return raw.length === 1 && !Array.isArray(raw[0]) ? valueOf(question, raw[0]) : null;
    const words = [...new Set(raw.filter((word): word is string => typeof word === 'string').map((word) => word.trim().toLowerCase()))];
    if (words.length === 0) return NONE;
    if (words.length === 1 && (words[0] === NONE || words[0] === CANNOT_TELL)) return words[0]!;
    const known = words.filter((word) => Object.hasOwn(question.options!, word));
    return known.length > 0 ? known : null;
  }
  const word = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\s+/g, '_') : raw;
  if (word === CANNOT_TELL) return CANNOT_TELL;
  if (word === NONE) return question.none ? NONE : null;
  if (question.kind === 'count' || question.kind === 'percent') {
    const value = typeof word === 'number' ? word : typeof word === 'string' && /^\d{1,3}(\.\d+)?_?%?$/.test(word) ? Number.parseFloat(word) : NaN;
    if (!Number.isFinite(value) || value < 0 || value > (question.kind === 'percent' ? 100 : COUNT_MAX)) return null;
    if (question.kind === 'count' && !Number.isInteger(value)) return null;
    return value;
  }
  if (typeof word !== 'string' || !Object.hasOwn(question.options!, word)) return null;
  return question.kind === 'features' ? [word] : word;
}

/**
 * A review's answers, read leniently: the outermost JSON object of the text; an entry whose question or value is not in the
 * catalogue is left out (never guessed at), the first entry of a question counts. Null when nothing reads.
 */
export function parseReviewAnswers(text: string): ReviewAnswer[] | null {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try { value = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  const list = typeof value === 'object' && value !== null ? (value as { answers?: unknown }).answers : undefined;
  return Array.isArray(list) ? reviewAnswersOf(list) : null;
}

/** Stored or parsed entries read back into the closed shape; null when none reads. */
export function reviewAnswersOf(list: unknown): ReviewAnswer[] | null {
  if (!Array.isArray(list)) return null;
  const out = new Map<ReviewQuestionId, ReviewAnswer>();
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { q, a, p } = raw as { q?: unknown; a?: unknown; p?: unknown };
    const question = typeof q === 'string' ? byId.get(q.trim()) : undefined;
    if (!question || out.has(question.id)) continue;
    const answer = valueOf(question, a);
    if (answer === null) continue;
    const photos = (Array.isArray(p) ? p : [p]).filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 64);
    out.set(question.id, { q: question.id, a: answer, p: [...new Set(photos)].slice(0, 8) });
  }
  return out.size > 0 ? [...out.values()] : null;
}
