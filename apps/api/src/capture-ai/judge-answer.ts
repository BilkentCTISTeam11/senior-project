import {
  JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_FLAW_CODES, JUDGE_MAX_ADVICE, JUDGE_MAX_FLAWS, JUDGE_NOTE_MAX_CHARS, JUDGE_SEVERITIES, JUDGE_VIEWS,
  type JudgeAdviceCode, type JudgeAdvicePart, type JudgeFlawCode, type JudgeSeverity, type JudgeView,
} from './codes';

/**
 * OC-08: what is kept of a judge's answer. `advice` is already in the `{code, params}` form the clients localise, as
 * the worker's rejection issues are.
 */
export interface StoredJudgement {
  /** 0 to 100. */
  score: number;
  /** 0 to 100; null when the answer had no usable value for it. */
  layout: number | null;
  detail: number | null;
  materials: number | null;
  flaws: { code: JudgeFlawCode; view: JudgeView; severity: JudgeSeverity }[];
  advice: { code: JudgeAdviceCode; params: { part?: JudgeAdvicePart } }[];
  /** At most 400 characters; empty when the answer had none. */
  noteTr: string;
}

/** A hostile answer may hold an array of any length; no more than this many entries of one are looked at. */
const MAX_SCANNED = 200;

/** A whole number from 0 to 100, or null when the value is not a finite number (or a string that is one). */
function points(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(100, Math.round(number)));
}

/** The member of `list` that `value` names, whatever its case and outer spaces; null when it names none. */
function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const wanted = value.trim().toLowerCase();
  return list.find((item) => item.toLowerCase() === wanted) ?? null;
}

const entries = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.slice(0, MAX_SCANNED).filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
    : [];

/**
 * Cut by code points, so that a character outside the basic plane is never split in two. Control characters (`\p{Cc}`: NUL,
 * which a Postgres text column refuses, line breaks, tabs, escapes) become one space per run before the cut.
 */
function cut(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // The first slice only bounds the work on a huge string: `max` code points are at most `2 * max` code units, and replacing a
  // run of control characters never makes the text longer.
  return Array.from(value.slice(0, max * 4).replace(/\p{Cc}+/gu, ' ').trim()).slice(0, max).join('').trim();
}

/**
 * Reads a judge's answer leniently: a strict reader would throw away an answer that was already paid for because of
 * one odd value. It never throws. It returns null only when `json` is not an object or has no usable `score`;
 * everything else is repaired or dropped:
 *
 *  - the four scores become whole numbers from 0 to 100 (a missing or unusable sub-score becomes null);
 *  - `noteTr` is cut at 400 characters;
 *  - a flaw with an unknown code or an unknown view is dropped; one with an unknown severity is kept as `minor`;
 *    the same code in the same view is kept once, with the more severe of its severities; at most 12 are kept;
 *  - advice with an unknown code is dropped; an unknown part becomes "no part"; the same code and part is kept once;
 *    at most 6 are kept.
 */
export function judgeAnswerOf(json: unknown): StoredJudgement | null {
  try {
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
    const answer = json as Record<string, unknown>;
    const score = points(answer.score);
    if (score === null) return null;

    const flaws: StoredJudgement['flaws'] = [];
    for (const item of entries(answer.flaws)) {
      const code = oneOf(JUDGE_FLAW_CODES, item.code);
      const view = oneOf(JUDGE_VIEWS, item.view);
      if (!code || !view) continue;
      const severity = oneOf(JUDGE_SEVERITIES, item.severity) ?? 'minor';
      const seen = flaws.find((flaw) => flaw.code === code && flaw.view === view);
      if (seen) {
        if (severity === 'major') seen.severity = 'major';
      } else if (flaws.length < JUDGE_MAX_FLAWS) {
        flaws.push({ code, view, severity });
      }
    }

    const advice: StoredJudgement['advice'] = [];
    for (const item of entries(answer.advice)) {
      const code = oneOf(JUDGE_ADVICE_CODES, item.code);
      if (!code) continue;
      const part = oneOf(JUDGE_ADVICE_PARTS, item.part);
      if (advice.some((given) => given.code === code && (given.params.part ?? null) === part)) continue;
      if (advice.length < JUDGE_MAX_ADVICE) advice.push({ code, params: part ? { part } : {} });
    }

    return {
      score,
      layout: points(answer.layout),
      detail: points(answer.detail),
      materials: points(answer.materials),
      flaws,
      advice,
      noteTr: cut(answer.noteTr, JUDGE_NOTE_MAX_CHARS),
    };
  } catch {
    // A getter that throws, a proxy: whatever it was, it is not an answer.
    return null;
  }
}
