/**
 * OC-10a part 9 (spec D6, D7; owner's decision with part 4): what a round after the first tells the model, from the rows of
 * its run. Pure: rows in, the parts of `roundTask`'s input out. No database, no model call.
 *
 *  - The round's own points, in the vendor's order, with what they marked.
 *  - The LINEAGE (review of part 9, M2): the rounds whose versions the base version descends from, found by walking
 *    `parentVersionId` from the base. "Every earlier sentence of the run" means the model's own lineage: a vendor who goes
 *    back to version 1 has set aside what version 2's round asked, so its sentences, counts and answers are not sent as
 *    "still true". A round that failed made nothing; it is in no lineage.
 *  - Every count stated in the lineage and in this round, the newest per key; a count of BARS_AT_MARK belongs to its point
 *    and names it by its number (M1). A COUNT answer is a stated count too (M3: D7 "a count answer becomes a stated
 *    count"): the check question LEG_COUNT as LEGS, a model's COUNT question under its own code.
 *  - Every answer of the lineage and of this round, as a stated fact.
 *  - Consent (review of part 9, B1): every row has an author (`createdById`, `answeredById`). A row whose author has
 *    withdrawn the OBJECT_CAPTURE consent, or whose account is gone, is left out (`withheld`); `authors` lists every author
 *    whose words are sent, and `ownAuthors` the authors of this round's own rows, for the runner's check right before the
 *    call (a withdrawn own author ends the round as CONSENT_WITHDRAWN).
 * No count of this slice is checked by code in a PARTS or SURFACE round: `COUNTS_UNCHECKED` says so on the version
 * (`countsUncheckedRow`). Part 8: where the frame's bars were built from the scan (or kept and checked again), LEGS is counted
 * against the bars that reach the floor (`COUNT_DIFFERS`, `frame-layer.ts`); every other key stays unchecked.
 */
import type { CheckLayer, CheckRow } from '@keyif/photo-model';
import { CORRECTION_COUNT_KEYS, type CorrectionCountKey } from './correction';
import type { RoundStatedCount, RoundTaskPoint } from './prompts';
import type { CorrectionRow, QuestionRow } from './round-store';

export interface RoundInputParts {
  points: RoundTaskPoint[];
  earlier: string[];
  counts: RoundStatedCount[];
  answers: string[];
  /** Every author whose words the parts carry (this round's and the lineage's). */
  authors: string[];
  /** The authors of this round's own points and answers. */
  ownAuthors: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One answer in words the task can quote. */
export function answerWords(answer: unknown): string | null {
  if (!isObject(answer)) return null;
  if (typeof answer.count === 'number') return String(answer.count);
  if (typeof answer.choice === 'string') return `"${answer.choice}"`;
  if (typeof answer.yes === 'boolean') return answer.yes ? 'yes' : 'no';
  if (typeof answer.text === 'string') return `"${answer.text}"`;
  return null;
}

/** What a check's own question asked, in the task's words (its text is the client's, by its code). */
const CHECK_QUESTION_WORDS: Readonly<Record<string, string>> = {
  PARTS_INTERSECT: 'whether parts that pass through each other in the model are like that on the product ("yes" keeps them so, "no" means they must be put right)',
  PART_FLOATS: 'whether a part that rests on nothing in the model is like that on the product ("yes" keeps it, "no" means it must rest on what holds it)',
  PATTERN_DIRECTION: 'whether the pattern on a surface runs as the model shows it',
  LEG_COUNT: 'how many pieces stand on the floor',
  BAR_END: 'what one end of a bar meets',
};

/** One answered question as a line of the task, or null for one that tells the model nothing (the size question). */
export function answerLine(question: Pick<QuestionRow, 'source' | 'code' | 'text' | 'answer' | 'options'>): string | null {
  const words = answerWords(question.answer);
  if (words === null || question.code === 'SIZE_MISMATCH') return null;
  if (question.source === 'MODEL' && question.text) return `asked "${question.text}"; answered ${words}`;
  const asked = CHECK_QUESTION_WORDS[question.code];
  return asked ? `asked ${asked}; answered ${words}` : null;
}

/** A version as the lineage walk needs it. */
export interface LineageVersion {
  id: string;
  roundId: string;
  parentVersionId: string | null;
  status: string;
}

/** The round ids of the versions the base descends from, the base's own included (a cycle or a missing parent ends the walk). */
export function lineageRounds(versions: readonly LineageVersion[], baseVersionId: string | null): Set<string> {
  const byId = new Map(versions.map((version) => [version.id, version]));
  const rounds = new Set<string>();
  const seen = new Set<string>();
  for (let id = baseVersionId; id !== null && !seen.has(id);) {
    seen.add(id);
    const version = byId.get(id);
    if (!version) break;
    if (version.status === 'READY') rounds.add(version.roundId);
    id = version.parentVersionId;
  }
  return rounds;
}

/**
 * The parts of the task from the run's rows. `corrections` are every correction row of the run, `answered` every
 * ANSWERED question of the run, `versions` the run's versions (for the lineage), `withheld` the authors whose consent no
 * longer holds.
 */
export function roundInputParts(input: {
  roundId: string;
  baseVersionId: string | null;
  corrections: readonly CorrectionRow[];
  versions: readonly LineageVersion[];
  answered: readonly QuestionRow[];
  withheld?: ReadonlySet<string>;
  /** Whether a point has its own image in the request, and whether that image carries the render half. */
  imageOfPoint: (position: number) => { image: boolean; render: boolean };
}): RoundInputParts {
  const lineage = lineageRounds(input.versions, input.baseVersionId);
  const allowed = (author: string | null): author is string => author !== null && !(input.withheld?.has(author) ?? false);
  const own = input.corrections.filter((row) => row.roundId === input.roundId).sort((a, b) => a.position - b.position);
  const earlierRows = input.corrections.filter((row) => row.roundId !== input.roundId && lineage.has(row.roundId) && allowed(row.createdById));
  const answers = input.answered.filter((question) => question.answerRoundId !== null && (question.answerRoundId === input.roundId || lineage.has(question.answerRoundId)));
  const ownAnswers = answers.filter((question) => question.answerRoundId === input.roundId);
  const sentAnswers = answers.filter((question) => allowed(question.answeredById));
  // A round's own rows are sent whole or not at all: a withdrawn own author ends the round (the runner's check), never a
  // round with some of its points missing.
  const points: RoundTaskPoint[] = own.map((row, position) => {
    const image = input.imageOfPoint(position);
    return { text: row.text, photo: row.photo?.index ?? null, view: image.image && image.render ? row.render?.view ?? null : null, image: image.image };
  });

  // Counts, newest per key: corrections and count answers in time order. BARS_AT_MARK is per point, by its number.
  const latest = new Map<string, RoundStatedCount>();
  const marked: RoundStatedCount[] = [];
  type Event = { at: number; apply: () => void };
  const events: Event[] = [];
  earlierRows.forEach((row, index) => events.push({ at: row.createdAt.getTime(), apply: () => countsOf(row, { round: 'earlier', number: index + 1 }) }));
  own.forEach((row, index) => events.push({ at: Number.MAX_SAFE_INTEGER - own.length + index, apply: () => countsOf(row, { round: 'this', number: index + 1 }) }));
  function countsOf(row: CorrectionRow, point: NonNullable<RoundStatedCount['point']>): void {
    for (const key of CORRECTION_COUNT_KEYS) {
      const count = row.counts?.[key as CorrectionCountKey];
      if (typeof count !== 'number') continue;
      if (key === 'BARS_AT_MARK') marked.push({ key, count, point });
      else latest.set(key, { key, count });
    }
  }
  for (const question of sentAnswers) {
    const answer = question.answer;
    if (question.kind !== 'COUNT' || !isObject(answer) || typeof answer.count !== 'number') continue;
    const count = answer.count;
    const own = question.answerRoundId === input.roundId;
    events.push({
      at: own ? Number.MAX_SAFE_INTEGER : question.answeredAt?.getTime() ?? 0,
      apply: () => (question.code === 'LEG_COUNT' ? latest.set('LEGS', { key: 'LEGS', count }) : latest.set(`ANSWER:${question.id}`, { key: 'ANSWER', count, code: question.code })),
    });
  }
  for (const event of events.sort((a, b) => a.at - b.at)) event.apply();

  const authors = [...new Set([...own.map((row) => row.createdById), ...earlierRows.map((row) => row.createdById), ...sentAnswers.map((question) => question.answeredById)].filter((id): id is string => id !== null))];
  const ownAuthors = [...new Set([...own.map((row) => row.createdById), ...ownAnswers.map((question) => question.answeredById)].map((id) => id ?? ''))];
  return {
    points,
    earlier: earlierRows.map((row) => row.text),
    counts: [...latest.values(), ...marked],
    answers: sentAnswers.map(answerLine).filter((line): line is string => line !== null),
    authors,
    ownAuthors,
  };
}

/**
 * Rule 19 ("nothing ships silently"): a version made with stated counts that no code counted in this round gets one
 * NOT_CHECKED row saying which, so the vendor's compare view opens on it and acceptance asks for their own look. Review of
 * part 9 (minor 3): its own layer `counts` (it does not make `structure` an unchecked layer), and `independent: 'no'`:
 * nothing compared the counts with what was built. Null when no count was stated.
 *
 * `counts` is not one of `@keyif/photo-model`'s `CheckLayer`s (that package is not this part's to change); the row is
 * stored as JSON and every reader takes the layer as a word, so the value is cast here.
 */
export const COUNTS_LAYER = 'counts' as CheckLayer;
export function countsUncheckedRow(counts: readonly RoundStatedCount[]): CheckRow | null {
  if (counts.length === 0) return null;
  const keyOf = (count: RoundStatedCount): string => (count.key === 'ANSWER' ? count.code ?? 'ANSWER' : count.key);
  return {
    code: 'COUNTS_UNCHECKED', layer: COUNTS_LAYER, level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false,
    detail: { count: counts.length, keys: [...new Set(counts.map(keyOf))], stated: counts.map((count) => ({ key: keyOf(count), count: count.count })) },
  };
}
