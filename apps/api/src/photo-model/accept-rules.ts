import { hasScoreKey } from './run-state';
import type { QuestionRow } from './round-store';
import { CHECK_ROW_QUESTIONS } from './runner-rules';
import { vendorChecksOf } from './vendor-projection';

/**
 * OC-10a part 10, spec D5 and owner answer 4: what a vendor must say before a version may be accepted, and the body that
 * says it. Pure; the service reads the version and its questions and asks these.
 *
 *  - Every FAIL row of the version (the rows the vendor sees: `vendorChecksOf`, so a build-time "not validated yet" row of a
 *    rendered version, shown as OK, asks nothing) needs either an answer to its question or the vendor's explicit
 *    confirmation "the product is like this", keyed by the row's check code (one confirmation covers every row of a code).
 *    An answer counts when it is a question of THIS version opened by the row (`CHECK_ROW_QUESTIONS`) and was answered;
 *    a yes/no answered "no" (the product is NOT like this) does not count: accepting that version needs the confirmation.
 *  - Every unchecked layer (a NOT_CHECKED row's layer; D5: "the stated check") needs the vendor's tick that they compared it
 *    with their photos.
 * Nothing here reads a score (rule 21): only levels, codes and layers.
 */

/** The statement recorded for a FAIL the vendor confirmed: the product is like this (a finding about the product). */
export const ACCEPT_CONFIRMATION = 'PRODUCT_IS_LIKE_THIS';
/**
 * Coordinator's item after the review of 82ad7418 (rule 19): the statement recorded for a FAIL whose fault is ours (vendor
 * action TEAM: a tile seam, a builder issue, a file validation row). The vendor's page asks "accept as it is" for such a
 * row, not "the product is like this", so the record must not say the vendor confirmed the product looks like that.
 */
export const ACCEPT_AS_IS = 'ACCEPTED_AS_IS';
/** The statements a client may send for a confirmation; either one confirms the code (the server records its own, below). */
export const ACCEPT_STATEMENTS = [ACCEPT_CONFIRMATION, ACCEPT_AS_IS] as const;
export type AcceptStatement = (typeof ACCEPT_STATEMENTS)[number];
export const ACCEPT_BODY_KEYS = ['confirmations', 'comparedLayers'] as const;

export interface AcceptRequirements {
  /** Check codes with a FAIL row, each once, in the table's order. */
  fails: string[];
  /**
   * The FAIL codes whose every FAIL row the vendor's projection marks TEAM (`vendorCheckAction`): confirming one records
   * ACCEPTED_AS_IS. A code with any FAIL row the vendor can act on (CORRECT, ANSWER) records PRODUCT_IS_LIKE_THIS: that row
   * is a finding about the product, and the page shows the code once.
   */
  team: string[];
  /** The FAIL codes whose question of this version was answered (and not with "no"): what needs no confirmation. */
  answered: { code: string; questionId: string }[];
  /** Layers with a NOT_CHECKED row, each once, in the table's order. */
  uncheckedLayers: string[];
}

export function acceptRequirements(checks: unknown, versionId: string, questions: readonly Pick<QuestionRow, 'id' | 'versionId' | 'source' | 'code' | 'kind' | 'status' | 'answer'>[]): AcceptRequirements {
  const rows = vendorChecksOf(checks);
  const failRows = rows.filter((row) => row.level === 'FAIL');
  const fails = [...new Set(failRows.map((row) => row.code))];
  const team = fails.filter((code) => failRows.every((row) => row.code !== code || row.action === 'TEAM'));
  const uncheckedLayers = [...new Set(rows.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))];
  const answered: AcceptRequirements['answered'] = [];
  for (const code of fails) {
    const questionCode = CHECK_ROW_QUESTIONS[code] ?? null;
    if (questionCode === null) continue;
    // Review minor 10: only the check's own question (source CHECK); a model's question that happens to share a code is not it.
    const question = questions.find((candidate) => candidate.source === 'CHECK' && candidate.versionId === versionId && candidate.code === questionCode
      && candidate.status === 'ANSWERED' && answerCounts(candidate));
    if (question) answered.push({ code, questionId: question.id });
  }
  return { fails, team, answered, uncheckedLayers };
}

/** The statement the server records for a confirmed FAIL code, from the version's own rows (never from the client). */
export function statementOf(requirements: Pick<AcceptRequirements, 'team'>, code: string): AcceptStatement {
  return requirements.team.includes(code) ? ACCEPT_AS_IS : ACCEPT_CONFIRMATION;
}

/**
 * Which answers clear a FAIL: a yes/no answered "yes" (the product is like this), a count, a choice. A "no" says the product
 * is not like this, and a free sentence (TEXT, review minor 10) states nothing a code can hold against the row: neither is
 * a confirmation.
 */
function answerCounts(question: Pick<QuestionRow, 'kind' | 'answer'>): boolean {
  const answer = typeof question.answer === 'object' && question.answer !== null ? (question.answer as Record<string, unknown>) : null;
  if (!answer) return false;
  switch (question.kind) {
    case 'YES_NO': return answer.yes === true;
    case 'COUNT': return typeof answer.count === 'number';
    case 'CHOICE': return typeof answer.choice === 'string';
    case 'TEXT': return false;
  }
}

export type AcceptBody = { confirmations: string[]; comparedLayers: string[] };
export type AcceptBodyRefusal =
  /** Not `{ confirmations?: { <code>: 'PRODUCT_IS_LIKE_THIS' | 'ACCEPTED_AS_IS' }, comparedLayers?: { <layer>: true } }`. */
  | { code: 'ACCEPT_BODY_INVALID' }
  /** A confirmation names a code that is not a FAIL row of this version. */
  | { code: 'ACCEPT_CONFIRMATION_UNKNOWN'; key: string }
  /** A tick names a layer that is not unchecked in this version. */
  | { code: 'ACCEPT_LAYER_UNKNOWN'; key: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The accept body, strictly: an object with at most the two keys; `confirmations` maps a check code to one of the literals
 * `PRODUCT_IS_LIKE_THIS` or `ACCEPTED_AS_IS`, `comparedLayers` maps a layer to `true` (an explicit value each, so a client
 * cannot confirm by sending a list it did not show). A key that is not a FAIL code (or an unchecked layer) of the version is
 * refused, so a stale page cannot confirm something the vendor never saw. Both maps may be left out or empty.
 *
 * Which of the two literals the client sent is NOT recorded: the statement is derived from the version's own rows
 * (`statementOf`), so a page that shows the wrong text, or a client that sends the other word, cannot make the record say
 * what the vendor was not asked.
 */
export function parseAcceptBody(body: unknown, requirements: AcceptRequirements): { ok: true; body: AcceptBody } | ({ ok: false } & AcceptBodyRefusal) {
  const value = body === undefined || body === null ? {} : body;
  if (!isRecord(value) || hasScoreKey(value) || Object.keys(value).some((key) => !(ACCEPT_BODY_KEYS as readonly string[]).includes(key))) return { ok: false, code: 'ACCEPT_BODY_INVALID' };
  const confirmations = value.confirmations ?? {};
  const compared = value.comparedLayers ?? {};
  if (!isRecord(confirmations) || !isRecord(compared)) return { ok: false, code: 'ACCEPT_BODY_INVALID' };
  for (const [key, statement] of Object.entries(confirmations)) {
    if (!WORD.test(key) || !(ACCEPT_STATEMENTS as readonly unknown[]).includes(statement)) return { ok: false, code: 'ACCEPT_BODY_INVALID' };
    if (!requirements.fails.includes(key)) return { ok: false, code: 'ACCEPT_CONFIRMATION_UNKNOWN', key };
  }
  for (const [key, ticked] of Object.entries(compared)) {
    if (!WORD.test(key) || ticked !== true) return { ok: false, code: 'ACCEPT_BODY_INVALID' };
    if (!requirements.uncheckedLayers.includes(key)) return { ok: false, code: 'ACCEPT_LAYER_UNKNOWN', key };
  }
  return { ok: true, body: { confirmations: Object.keys(confirmations), comparedLayers: Object.keys(compared) } };
}

/**
 * What is still missing: FAIL codes neither answered nor confirmed, and unchecked layers not ticked. Both empty: the version
 * may be accepted. `unconfirmedChecks` repeats `unconfirmed` with, per code, whether it is a TEAM code (the page then shows
 * "accept as it is" rather than "the product is like this"; coordinator's item after the review of 82ad7418).
 */
export function missingForAccept(requirements: AcceptRequirements, body: AcceptBody): {
  unconfirmed: string[]; unconfirmedChecks: { code: string; team: boolean }[]; unticked: string[];
} {
  const answered = new Set(requirements.answered.map((entry) => entry.code));
  const unconfirmed = requirements.fails.filter((code) => !answered.has(code) && !body.confirmations.includes(code));
  return {
    unconfirmed,
    unconfirmedChecks: unconfirmed.map((code) => ({ code, team: requirements.team.includes(code) })),
    unticked: requirements.uncheckedLayers.filter((layer) => !body.comparedLayers.includes(layer)),
  };
}

/**
 * The `acceptance` JSON stored on the version (D5: who confirmed which codes and ticked which layers, when): the person,
 * the moment, each FAIL code with how it was cleared (ANSWERED with its question, or CONFIRMED with the statement), and the
 * layers ticked. No number that reads as a score; the store refuses a `score` key anyway.
 */
export function acceptanceRecord(input: { userId: string; at: Date; requirements: AcceptRequirements; body: AcceptBody }): Record<string, unknown> {
  const answered = new Map(input.requirements.answered.map((entry) => [entry.code, entry.questionId]));
  return {
    schemaVersion: 1,
    acceptedById: input.userId,
    at: input.at.toISOString(),
    fails: input.requirements.fails.map((code) => (input.body.confirmations.includes(code)
      ? { code, by: 'CONFIRMED', statement: statementOf(input.requirements, code), ...(answered.has(code) ? { questionId: answered.get(code) } : {}) }
      : { code, by: 'ANSWERED', questionId: answered.get(code) ?? null })),
    comparedLayers: input.requirements.uncheckedLayers.filter((layer) => input.body.comparedLayers.includes(layer)),
  };
}
