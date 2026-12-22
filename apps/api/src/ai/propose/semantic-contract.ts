import { foldBrief } from './intent-vocabulary';

/**
 * S1.2.1 semantic contract of a targeted movement request. A model answer can be schema-valid and still not say what the user asked
 * (live baseline 2026-12-04: a numeric brief answered without a destination clause, "between" answered with one reference). This module
 * decides, deterministically and only from the brief and the answer, whether the answer is SEMANTICALLY COMPLETE. When it is not, the
 * pipeline asks the user (`recovery_needed`) and leaves the scene untouched; it never invents the missing clause or reference.
 */

/** Why the request needs a follow-up question (a frozen response contract, mirrored by the web i18n keys). */
export const RECOVERY_REASONS = ['MISSING_DESTINATION', 'MISSING_REFERENCE', 'MISSING_QUANTITY', 'CONTRADICTORY', 'AMBIGUOUS_INSTRUCTION', 'PROHIBITED_BY_USER', 'UNVERIFIED_REQUIREMENTS', 'MOVE_UNAVAILABLE'] as const;
export type RecoveryReason = (typeof RECOVERY_REASONS)[number];
export interface IntentRecovery { reason: RecoveryReason; detail?: string }

/** Response warning code of a recovery-needed outcome. */
export const RECOVERY_WARNING = 'LAYOUT_INTENT_RECOVERY_NEEDED';
/** The outcome status added to `intentOutcome.status`. */
export const RECOVERY_STATUS = 'recovery_needed' as const;

/** Schema-valid and semantically complete are recorded separately (diagnostics / trace only, never a response field). */
export interface SemanticReport { schemaValid: true; complete: boolean; missing: string[]; recovery?: IntentRecovery }

/** A movement clause as the semantic check needs it (structural subset of `SpatialDestination`). */
export interface ClauseView { kind: string; referenceId?: string | undefined; otherReferenceId?: string | undefined; distanceM?: number | undefined; gapM?: number | undefined }

// -- between ----------------------------------------------------------------------------------------------------------------------------

const BETWEEN = /\bbetween\b|\barasi(?:na|nda|ndan|ni)\b|\baralari(?:na|nda|ndan|ni)\b/;
/** True when the brief asks for a position between two things ("between the sofa and the armchair", "kanepe ile berjerin arasına"). */
export const betweenBrief = (brief: string): boolean => BETWEEN.test(foldBrief(brief));

/**
 * The server-made line of a between request: both fixed references are named by their request-local aliases (the same fixed aliases
 * `eN` the A5 message lists), so the model only has to copy them into one "between" clause.
 */
export function betweenBriefNote(movedAliases: readonly string[], first: string, second: string): string {
  const moved = movedAliases.join(', ');
  return `[Between: the request puts ${moved} between the two fixed items ${first} and ${second}. Answer it with one "between" clause naming exactly these two aliases (referenceId ${first}, otherReferenceId ${second}).]`;
}

/** A comparative or numeric movement the single resolved reference can serve ("between the sofa and the TV, a bit closer to the TV"). */
const OWN_MOVEMENT = /\b(?:closer|nearer|farther|further|yaklastir\w*|uzaklastir\w*|daha\s+yakin|daha\s+uzak)\b/;

/**
 * What a between request needs: two distinct references. Never invents the second one. A brief that ALSO carries a comparative
 * ("... and move it a bit closer to the TV") still has a movement the one resolved reference can serve, so it is not a pure between.
 */
export function betweenReferenceCheck(brief: string, references: readonly string[]): IntentRecovery | undefined {
  const distinct = new Set(references);
  if (distinct.size >= 2) return undefined;
  if (!betweenBrief(brief)) return undefined;
  if (distinct.size === 1 && OWN_MOVEMENT.test(foldBrief(brief))) return undefined;
  return { reason: 'MISSING_REFERENCE', detail: `between needs two references, ${distinct.size} resolved` };
}

/** The moved item's clauses name exactly the two resolved references (any order) in one `between` clause. */
export function betweenAnswerCheck(clauses: readonly ClauseView[] | undefined, references: readonly [string, string]): IntentRecovery | undefined {
  const between = (clauses ?? []).filter((c) => c.kind === 'between');
  if (!between.length) return { reason: 'MISSING_DESTINATION', detail: 'no between clause' };
  const wanted = [...references].sort().join('|');
  if (between.some((c) => [c.referenceId, c.otherReferenceId].sort().join('|') === wanted)) return undefined;
  return { reason: 'MISSING_REFERENCE', detail: 'between clause names other items than the resolved references' };
}

// -- numeric quantities -----------------------------------------------------------------------------------------------------------------

export interface BriefQuantity { text: string; metres: number }
/** Metres of a unit word (folded): mm, cm, santim(etre), metre / meter / m. */
const UNIT_M: readonly [RegExp, number][] = [[/^(?:mm|milim\w*)$/, 0.001], [/^(?:cm|santim\w*|centim\w*)$/, 0.01], [/^(?:m|metre\w*|meter\w*|mt)$/, 1]];
const QUANTITY = /(\d+(?:[.,]\d+)?)\s*(mm|milim\w*|cm|santim\w*|centim\w*|metre\w*|meter\w*|mt|m)(?![a-z0-9])/g;
/** A length that describes a thing ("a 3 m long wall") is not a movement. */
const DESCRIBES = /^\s*(?:long|wide|high|tall|deep|uzun\w*|genis\w*|yuksek\w*|derin\w*|boyunda|eninde)\b/;
export const QUANTITY_TOLERANCE_M = 1e-6;

/**
 * S3.3 (AI_TOOL_RECOVERY): a small CLOSED lexicon of number words for fractions, resolved by the SAME number + unit mechanism below (the words
 * become the decimal the unit regex already reads). Turkish: yarim = 0.5, ceyrek = 0.25, "<n> bucuk" = n + 0.5. English: half = 0.5, quarter = 0.25,
 * "<n> and a half / quarter". A fraction without a unit after it ("yarim", "half the room") yields NO quantity: nothing is guessed.
 */
const WHOLE_WORDS: Readonly<Record<string, number>> = { bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const FRACTION_WORDS: Readonly<Record<string, number>> = { yarim: 0.5, ceyrek: 0.25, half: 0.5, quarter: 0.25 };
const WHOLE = Object.keys(WHOLE_WORDS).join('|');
const MIXED = new RegExp(`(?<![a-z0-9.,])(\\d+|${WHOLE})\\s+(?:bucuk|and\\s+(?:a\\s+)?(half|quarter))(?![a-z])`, 'g');
const PURE_FRACTION = /(?<![a-z0-9.,])(?:a\s+)?(yarim|ceyrek|half|quarter)(?:\s+a)?(?=\s+(?:mm|milim|cm|santim|centim|metre|meter|mt|m)(?![a-z0-9])|\s+(?:metre|meter|santim|centim|milim)\w*)/g;
const numberString = (value: number) => String(Math.round(value * 1e6) / 1e6);
/** Replaces fraction number words by their decimal so the unit regex reads them; only called with fractions on. */
export function withFractionWords(folded: string): string {
  return folded
    .replace(MIXED, (_all, whole: string, fraction?: string) => numberString((WHOLE_WORDS[whole] ?? Number.parseInt(whole, 10)) + (fraction ? FRACTION_WORDS[fraction]! : 0.5)))
    .replace(PURE_FRACTION, (_all, fraction: string) => numberString(FRACTION_WORDS[fraction]!));
}

/**
 * AI_TOOL_RECOVERY: ON unless set to `off` (owner decision 2026-12-09: production runs the measured configuration; `off` is the kill switch). The ONE switch of the
 * fraction lexicon: the tool veto and the server re-check read it alike.
 */
export const toolRecoveryEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => {
  const value = (env.AI_TOOL_RECOVERY ?? '').trim().toLowerCase();
  return value === '' || value === 'on';
};

/**
 * Every number+unit of the brief in metres (decimal comma or point). Used only to VALIDATE an answer, never to build a clause.
 * `options.fractions` (default: `toolRecoveryEnabled()`) adds the fraction lexicon above; off, the parser is exactly the S1 one.
 */
export function quantitiesOfBrief(brief: string, options: { fractions?: boolean } = {}): BriefQuantity[] {
  const folded = foldBrief(brief);
  const text = (options.fractions ?? toolRecoveryEnabled()) ? withFractionWords(folded) : folded;
  const out: BriefQuantity[] = [];
  for (const m of text.matchAll(QUANTITY)) {
    const unit = UNIT_M.find(([re]) => re.test(m[2]!));
    const value = Number.parseFloat(m[1]!.replace(',', '.'));
    if (!unit || !Number.isFinite(value) || value <= 0) continue;
    if (DESCRIBES.test(text.slice((m.index ?? 0) + m[0].length))) continue;
    out.push({ text: m[0].trim(), metres: value * unit[1] });
  }
  return out;
}

/**
 * The metric view of a clause: a displacement / distance clause states `distanceM`; a canonical `beside` clause with an explicit `gapM` states its
 * gap ("10 cm yanina") as the same quantity. Every other clause (and a beside clause on the default gap) states no number.
 */
const numericView = (c: ClauseView): (ClauseView & { distanceM: number })[] =>
  (c.kind === 'displacement' || c.kind === 'distance' || c.kind === 'away_from_wall') && typeof c.distanceM === 'number' ? [c as ClauseView & { distanceM: number }]
    : c.kind === 'beside' && typeof c.gapM === 'number' ? [{ ...c, distanceM: c.gapM }] : [];

/**
 * The brief carries a number+unit movement but the answer does not say it. `clausesOf` = the destination clauses of each moved item.
 *  - no clause at all for any moved item            -> MISSING_DESTINATION
 *  - clauses, but none carries `distanceM`          -> MISSING_QUANTITY
 *  - a `distanceM` that is not a brief quantity      -> MISSING_QUANTITY (the number or the unit disagrees)
 */
export function numericMovementCheck(brief: string, clausesOf: readonly (readonly ClauseView[] | undefined)[]): IntentRecovery | undefined {
  const wanted = quantitiesOfBrief(brief);
  if (!wanted.length) return undefined;
  const all = clausesOf.flatMap((c) => c ?? []);
  if (!all.length) return { reason: 'MISSING_DESTINATION', detail: `brief has ${wanted.map((q) => q.text).join(', ')} but the answer has no destination` };
  const numeric = all.flatMap(numericView);
  if (!numeric.length) return { reason: 'MISSING_QUANTITY', detail: `brief has ${wanted.map((q) => q.text).join(', ')} but no clause carries a distance` };
  const off = numeric.find((c) => !wanted.some((q) => Math.abs(q.metres - c.distanceM) <= QUANTITY_TOLERANCE_M));
  if (off) return { reason: 'MISSING_QUANTITY', detail: `answer distance ${off.distanceM} m is not one of ${wanted.map((q) => `${q.metres} m`).join(', ')}` };
  return omittedQuantity(wanted, numeric);
}

function omittedQuantity(wanted: readonly BriefQuantity[], numeric: readonly (ClauseView & { distanceM: number })[]): IntentRecovery | undefined {
  const missing = wanted.find(q => !numeric.some(c => Math.abs(q.metres - c.distanceM) <= QUANTITY_TOLERANCE_M));
  return missing ? { reason: 'MISSING_QUANTITY', detail: `no clause carries the requested ${missing.text}` } : undefined;
}

/**
 * S1.4: the VETO of a canonical (structured) destination against the number+unit quantities of the user's own words. Never creates a
 * clause. A quantity in the request needs a metric clause (`displacement` / `distance` with `distanceM`): without one MISSING_QUANTITY;
 * a metric clause whose distance is none of the request's quantities (unit-converted, 1e-6 m) is CONTRADICTORY. No quantity in the request:
 * nothing to check (a model-chosen metric distance for a vague request is the model's, validated by the engine ranges only).
 */
export function canonicalQuantityCheck(userRequest: string, destination: readonly ClauseView[]): IntentRecovery | undefined {
  const wanted = quantitiesOfBrief(userRequest);
  if (!wanted.length) return undefined;
  const numeric = destination.flatMap(numericView);
  if (!numeric.length) return { reason: 'MISSING_QUANTITY', detail: `the request has ${wanted.map((q) => q.text).join(', ')} but no clause carries a distance` };
  const off = numeric.find((c) => !wanted.some((q) => Math.abs(q.metres - c.distanceM) <= QUANTITY_TOLERANCE_M));
  if (off) return { reason: 'CONTRADICTORY', detail: `distance ${off.distanceM} m is none of ${wanted.map((q) => `${q.metres} m`).join(', ')}` };
  return omittedQuantity(wanted, numeric);
}

/** The distinct quantities of a request with how many times each was stated (1e-6 m equality). */
export function quantityCounts(userRequest: string): { metres: number; stated: number; text: string }[] {
  const out: { metres: number; stated: number; text: string }[] = [];
  for (const q of quantitiesOfBrief(userRequest)) {
    const same = out.find((entry) => Math.abs(entry.metres - q.metres) <= QUANTITY_TOLERANCE_M);
    if (same) same.stated++; else out.push({ metres: q.metres, stated: 1, text: q.text });
  }
  return out;
}

/**
 * S3.1: the quantity check of a PLAN (every action's clauses at once), a MULTISET check instead of `canonicalQuantityCheck`'s set check.
 *  - a metric clause whose distance is none of the stated quantities: CONTRADICTORY (a number the user never said);
 *  - a stated quantity no clause carries: MISSING_QUANTITY (nothing in the plan states it);
 *  - when the request states TWO OR MORE distinct quantities, each one may be used at most as often as it was stated (a quantity used more
 *    often than said is CONTRADICTORY). One distinct quantity may serve several actions ("both 30 cm east"): reusing the only number there is
 *    cannot swap anything.
 * The set check stays for the single-move path. `perAction` carries only clauses that can state a number: an exchange clause carries none and is
 * never asked for one (the caller leaves it out; a plan of exchange clauses only skips this check).
 */
export function planQuantityCheck(userRequest: string, perAction: readonly (readonly ClauseView[])[]): IntentRecovery | undefined {
  const wanted = quantityCounts(userRequest);
  if (!wanted.length) return undefined;
  const numeric = perAction.flatMap((clauses) => clauses.flatMap(numericView));
  if (!numeric.length) return { reason: 'MISSING_QUANTITY', detail: `the request has ${wanted.map((q) => q.text).join(', ')} but no clause carries a distance` };
  const used = new Map<number, number>();
  for (const clause of numeric) {
    const match = wanted.find((q) => Math.abs(q.metres - clause.distanceM) <= QUANTITY_TOLERANCE_M);
    if (!match) return { reason: 'CONTRADICTORY', detail: `distance ${clause.distanceM} m is none of ${wanted.map((q) => `${q.metres} m`).join(', ')}` };
    used.set(match.metres, (used.get(match.metres) ?? 0) + 1);
  }
  const missing = wanted.find((q) => !used.has(q.metres));
  if (missing) return { reason: 'MISSING_QUANTITY', detail: `no clause carries the requested ${missing.text}` };
  if (wanted.length >= 2) {
    const over = wanted.find((q) => (used.get(q.metres) ?? 0) > q.stated);
    if (over) return { reason: 'CONTRADICTORY', detail: `${over.text} is used ${used.get(over.metres)} times but stated ${over.stated}` };
  }
  return undefined;
}

// -- the report and the outcome ---------------------------------------------------------------------------------------------------------

/** Schema-valid vs semantically complete, as one diagnostics record. */
export function semanticReportOf(recovery: IntentRecovery | undefined, missing: readonly string[] = []): SemanticReport {
  return { schemaValid: true, complete: !recovery, missing: [...missing], ...(recovery ? { recovery } : {}) };
}

/** Everything the response needs for a recovery: the typed outcome and the warning. */
export interface RecoveryOutcome {
  outcome: { status: typeof RECOVERY_STATUS; items: []; recovery: IntentRecovery };
  warning: { code: typeof RECOVERY_WARNING; itemIds: string[] };
}

/**
 * The single place that decides which recovery (if any) the response reports. Precedence: a prohibition or ambiguity found by the
 * layout safety check (W1: `safety`, the integration point of intent-safety.ts) beats this module's own findings, because acting
 * against "do not move it" is the worst outcome; then this module's own (`own`: missing destination / reference / quantity).
 */
export function recoveryOutcomeOf(movedItemIds: readonly string[], own: IntentRecovery | undefined, safety?: IntentRecovery | undefined): RecoveryOutcome | undefined {
  const recovery = safety ?? own;
  if (!recovery) return undefined;
  return {
    outcome: { status: RECOVERY_STATUS, items: [], recovery: { reason: recovery.reason, ...(recovery.detail ? { detail: recovery.detail.slice(0, 160) } : {}) } },
    warning: { code: RECOVERY_WARNING, itemIds: movedItemIds.slice(0, 20) },
  };
}
