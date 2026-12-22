/**
 * S4.0 W2: ONE canonical representation of a RESIDUAL requirement (a part of the user's message that a plan card does not do).
 *
 * Before S4.0 the same fact lived in five shapes: the card's `unsupported[]` / `deferred[]` strings, the plan report's `residual[{text,status}]`,
 * the legacy `extraConstraints`, the recovery turn's `kind:text` keys and the verifier's own extraction `residuals[{status, quote}]`. They were
 * compared by exact `[text, status]` equality, so a harmless paraphrase ("Repaint the wall behind the bookcase green" vs the user's own
 * "repaint the wall green") or a different category for the same requirement (S3.4 S09 / S10 / A2: a surface finish listed as `deferred`) was read
 * as a missing AND an unmatched residual, the correction ended in an unnecessary clarification and the card was lost.
 *
 * Statuses (the meaning, not a word list):
 *   - `deferred`    an operation an existing tool performs, but THIS card does not (wall colour: `propose_wall_finish`). It will be done in another step.
 *   - `unsupported` no tool can do it (wallpaper, tile, floor / ceiling finishes, a spatial relation the contract cannot express).
 * Both are residual: never satisfied, never dropped, and they cap the outcome at `partial` (the user approves the exact preview).
 *
 * Identity of a residual = the requirement it names, NOT its category and NOT its wording:
 *   - `residualKey`      exact identity (case, diacritics, punctuation and spacing folded). Used to deduplicate and to count retention.
 *   - `sameResidual`     "names the same requirement": every content token of the shorter text occurs in the longer one (inflection tolerant). Used by the
 *                        verifier comparison, one-to-one, against the model's own quote-anchored extraction of the SAME user message.
 * A requirement is never matched by a topic list; only by what the two texts share. A genuinely different or omitted requirement shares nothing
 * and is still reported missing / unmatched.
 */

export type ResidualStatus = 'unsupported' | 'deferred';
export interface Residual { text: string; status: ResidualStatus }

/** Fold case, diacritics (Turkish dotless i included), punctuation and spacing. Language neutral; no stemmer, no dictionary. */
export function foldResidualText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').replace(/ı/g, 'i').replace(/İ/g, 'i').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Content tokens. A token is significant from two letters up (TV, rug, red, blue); only a minimal closed set of function words (articles,
 * conjunctions, prepositions, pronouns, EN + TR) is ignored, and negators are read as a polarity flag, not as content.
 * Two tokens are the same word when equal, or when the shorter one (>= 4 letters) is followed in the longer one ONLY by a chain of inflectional
 * suffixes from a closed EN / TR list (wall / walls, paint / painting, duvar / duvarlarin, boya / boyama; NOT wall / wallet, bed / bedroom, wall / wallpaper).
 */
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'to', 'of', 'in', 'on', 'at', 'it', 'its', 'is', 'be', 'do', 'this', 'that', 'with', 'for', 'from', 'please',
  've', 'ile', 'bir', 'de', 'da', 'mi', 'bu', 'su', 'ki', 'ya']);
/** Polarity words. A TR verb suffix (-ma / -me) is ambiguous with the nominal form the model writes ("boyama" = painting) and is NOT read as negation. */
const NEGATORS = new Set(['not', 'no', 'without', 'never', 'nor', 'cannot', 'degil', 'yok', 'hayir', 'asla', 'olmasin']);
/** Folded (ASCII, dotless i -> i) inflectional endings: EN s es ed d ing er ers; TR plural / case / possessive / nominal chains. */
const SUFFIXES = ['s', 'es', 'ed', 'd', 'ing', 'er', 'ers', 'lar', 'ler', 'i', 'u', 'yi', 'yu', 'in', 'un', 'nin', 'nun', 'a', 'e', 'ya', 'ye', 'da', 'de', 'ta', 'te', 'dan', 'den', 'tan', 'ten',
  'ma', 'me', 'la', 'le', 'yla', 'yle', 'si', 'su', 'li', 'nda', 'nde', 'ndan', 'nden', 'ki'];
const SUFFIX_CHAIN = new RegExp(`^(?:${[...SUFFIXES].sort((x, y) => y.length - x.length).join('|')})+$`);
const MIN_PREFIX = 4;
const tokensOf = (text: string): string[] => foldResidualText(text.replace(/n['’]t\b/gi, ' not')).split(' ').filter(t => t.length >= 2);
export const contentTokens = (text: string): string[] => tokensOf(text).filter(t => !FUNCTION_WORDS.has(t) && !NEGATORS.has(t));
const negated = (text: string): boolean => tokensOf(text).some(t => NEGATORS.has(t));
const sameWord = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= MIN_PREFIX && long.startsWith(short) && SUFFIX_CHAIN.test(long.slice(short.length));
};
/** Exact identity of a residual's wording (category excluded). */
export const residualKey = (text: string): string => foldResidualText(text);
/** A lone-token REQUIRED row ("wallpaper", "parquet") may be answered by a longer card row containing it only when the token is this long; short nouns (tv, rug, wall) need the whole text. */
const LONE_TOKEN_MIN = 6;

/**
 * Does `observed` (a card row) answer `required` (the user's requirement)? DIRECTIONAL, in [0, 1], 0 = no:
 *   - every content token of `required` occurs in `observed` (inflection tolerant). Different object / colour / operation (ceiling vs wall, green vs blue,
 *     sofa vs TV, wallpaper vs paint) blocks it, and a card row that covers only PART of a merged requirement ("paint the wall" for "paint the wall and the
 *     ceiling") does not answer it. Extra qualifiers on the card side (behind the bookcase) do not block;
 *   - polarity agrees (a negator on one side only blocks: "paint the wall" vs "do not paint the wall");
 *   - a single-token requirement needs identical wording unless the token has >= 6 letters (then containment is enough).
 */
export function residualSimilarity(required: string, observed: string): number {
  const fr = foldResidualText(required), fo = foldResidualText(observed);
  if (!fr || !fo) return 0;
  if (negated(required) !== negated(observed)) return 0;
  if (fr === fo) return 1;
  const tr = contentTokens(required), to = contentTokens(observed);
  if (!tr.length || !to.length) return 0;
  if (!tr.every(t => to.some(u => sameWord(t, u)))) return 0;
  if (tr.length === 1 && to.length > 1 && tr[0]!.length < LONE_TOKEN_MIN) return 0;
  return tr.length / to.length;
}
export const sameResidual = (required: string, observed: string): boolean => residualSimilarity(required, observed) > 0;

/** `unsupported` wins when one requirement carries both categories: a claim that a tool will do it is never made on weaker evidence. */
export const strongerStatus = (a: ResidualStatus, b: ResidualStatus): ResidualStatus => (a === 'unsupported' || b === 'unsupported' ? 'unsupported' : 'deferred');

/**
 * The card's residuals in ledger order (`unsupported` first, then `deferred`), blank entries removed, exact duplicates (same folded text, in
 * either category) collapsed into one entry whose status is the stronger one. Paraphrases are NOT collapsed: nothing is ever dropped.
 */
export function canonicalResiduals(lists: { unsupported?: readonly string[] | undefined; deferred?: readonly string[] | undefined }): Residual[] {
  const out: Residual[] = [];
  const at = new Map<string, number>();
  for (const [status, texts] of [['unsupported', lists.unsupported ?? []], ['deferred', lists.deferred ?? []]] as const) {
    for (const raw of texts) {
      const text = raw.trim();
      const key = residualKey(text);
      if (!key) continue;
      const index = at.get(key);
      if (index === undefined) { at.set(key, out.length); out.push({ text, status }); } else out[index] = { text: out[index]!.text, status: strongerStatus(out[index]!.status, status) };
    }
  }
  return out;
}

/** The string-list form of `canonicalResiduals` (what a tool call carries): `unsupported` / `deferred` without the entries a duplicate made redundant. */
export function canonicalResidualLists(lists: { unsupported?: readonly string[] | undefined; deferred?: readonly string[] | undefined }): { unsupported: string[]; deferred: string[] } {
  const canonical = canonicalResiduals(lists);
  return { unsupported: canonical.filter(r => r.status === 'unsupported').map(r => r.text), deferred: canonical.filter(r => r.status === 'deferred').map(r => r.text) };
}

export interface ResidualMatch {
  /** Indexes of `required` no `observed` entry answers (a requirement the card omitted). */
  missing: number[];
  /** Indexes of `observed` that answer no `required` entry (a residual the user never asked for). */
  unmatched: number[];
  /** For every `required` index, the ONE `observed` index answering it (empty when omitted). */
  paired: ReadonlyMap<number, number[]>;
}

/**
 * ONE-TO-ONE by `residualSimilarity` (best score first): a card row answers at most one required row, and a required row is answered by at most one card
 * row. Two distinct requirements can therefore never both be satisfied by one card row; a split or merged restatement is reported, not guessed.
 */
export function matchResiduals(required: readonly Residual[], observed: readonly Residual[]): ResidualMatch {
  const scored = required.flatMap((r, i) => observed.map((o, j) => ({ i, j, score: residualSimilarity(r.text, o.text) }))).filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j);
  const paired = new Map<number, number[]>(required.map((_, i) => [i, []]));
  const usedObserved = new Set<number>();
  for (const { i, j } of scored) {
    if (paired.get(i)!.length || usedObserved.has(j)) continue;
    paired.get(i)!.push(j);
    usedObserved.add(j);
  }
  return {
    missing: required.flatMap((_, i) => (paired.get(i)!.length ? [] : [i])),
    unmatched: observed.flatMap((_, j) => (usedObserved.has(j) ? [] : [j])),
    paired,
  };
}

/** Merge rows with the EXACT same folded wording only (never fuzzy: distinct requirements stay distinct); the stronger status wins. */
export function mergeResiduals(rows: readonly Residual[]): Residual[] {
  const out: Residual[] = [];
  for (const row of rows) {
    const index = out.findIndex(existing => residualKey(existing.text) === residualKey(row.text));
    if (index < 0) out.push({ text: row.text, status: row.status });
    else out[index] = { text: out[index]!.text, status: strongerStatus(out[index]!.status, row.status) };
  }
  return out;
}

/**
 * Residuals of `before` that `after` no longer carries. One `after` entry answers one `before` entry (repeats count). A correction may not change
 * the category of a residual (`sameStatus`): the server's card integrity compares the issued strings exactly, so the category is part of what a repair keeps.
 */
export function droppedResiduals(before: readonly Residual[], after: readonly Residual[], opts: { sameStatus?: boolean } = {}): Residual[] {
  const remaining = [...after];
  const dropped: Residual[] = [];
  for (const row of before) {
    const index = remaining.findIndex(candidate => residualKey(candidate.text) === residualKey(row.text) && (!opts.sameStatus || candidate.status === row.status));
    if (index < 0) dropped.push(row); else remaining.splice(index, 1);
  }
  return dropped;
}
