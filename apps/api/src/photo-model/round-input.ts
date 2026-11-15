/**
 * OC-10a part 9 (spec D6, D7; owner's decision with part 4): what a round after the first tells the model, from the rows of
 * its run. Pure: rows in, the parts of `roundTask`'s input out. No database, no model call.
 *
 *  - The round's own points, in the vendor's order, with what they marked.
 *  - Every sentence of the run's EARLIER rounds that made a version, oldest first. A round that failed made nothing the
 *    model followed; its sentences are left out (the vendor may send them again). Rounds queued after this one cannot exist
 *    (one round at a time).
 *  - Every count stated in the run (earlier rounds that made a version, and this round), the newest per key; a count of
 *    BARS_AT_MARK belongs to its own point and is kept with that point's sentence.
 *  - Every answer of the run, as a stated fact; a count answer is such a fact too (D7: "a count answer becomes a stated
 *    count"). No count of this slice is checked by code in a PARTS or SURFACE round (the one counting check, the frame's,
 *    is part 8's): `COUNTS_UNCHECKED` says so on the version (`countsUncheckedRow`).
 */
import type { CheckRow } from '@keyif/photo-model';
import { CORRECTION_COUNT_KEYS, type CorrectionCountKey } from './correction';
import type { RoundStatedCount, RoundTaskPoint } from './prompts';
import type { CorrectionRow, QuestionRow } from './round-store';

export interface RoundInputParts {
  points: RoundTaskPoint[];
  earlier: string[];
  counts: RoundStatedCount[];
  answers: string[];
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

/**
 * The parts of the task from the run's rows. `corrections` are every correction row of the run (oldest first),
 * `versionRounds` the round ids that made a version, `answered` every ANSWERED question of the run.
 */
export function roundInputParts(input: {
  roundId: string;
  corrections: readonly CorrectionRow[];
  versionRounds: ReadonlySet<string>;
  answered: readonly QuestionRow[];
  /** The number of each point's own image after the sheet, by the point's position in the round (null: no image). */
  imageOfPoint: (position: number) => number | null;
}): RoundInputParts {
  const own = input.corrections.filter((row) => row.roundId === input.roundId).sort((a, b) => a.position - b.position);
  const earlierRows = input.corrections.filter((row) => row.roundId !== input.roundId && input.versionRounds.has(row.roundId));
  const points: RoundTaskPoint[] = own.map((row, position) => ({
    text: row.text, photo: row.photo?.index ?? null, view: row.render?.view ?? null, image: input.imageOfPoint(position),
  }));

  // Newest per key: earlier rounds first, this round last, so a later statement replaces an earlier one.
  const latest = new Map<CorrectionCountKey, RoundStatedCount>();
  const marked: RoundStatedCount[] = [];
  for (const row of [...earlierRows, ...own]) {
    for (const key of CORRECTION_COUNT_KEYS) {
      const count = row.counts?.[key];
      if (typeof count !== 'number') continue;
      if (key === 'BARS_AT_MARK') marked.push({ key, count, sentence: row.text });
      else latest.set(key, { key, count });
    }
  }
  const answers = input.answered.map(answerLine).filter((line): line is string => line !== null);
  return { points, earlier: earlierRows.map((row) => row.text), counts: [...latest.values(), ...marked], answers };
}

/**
 * Rule 19 ("nothing ships silently"): a version made with stated counts that no code counted in this round gets one
 * NOT_CHECKED row saying which, so the vendor's compare view opens on that layer and acceptance asks for their own look.
 * Null when the run has stated no count.
 */
export function countsUncheckedRow(counts: readonly RoundStatedCount[]): CheckRow | null {
  if (counts.length === 0) return null;
  return {
    code: 'COUNTS_UNCHECKED', layer: 'structure', level: 'NOT_CHECKED', independent: 'yes', calibrated: true, question: false, reshoot: false,
    detail: { count: counts.length, keys: [...new Set(counts.map((count) => count.key))], stated: counts.map((count) => ({ key: count.key, count: count.count })) },
  };
}
