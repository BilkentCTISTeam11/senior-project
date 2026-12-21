import type { ComparativeAmount, DisplacementDirection, Prohibition } from '@keyif/scene-engine';
import { amountOfFolded, foldBrief } from './intent-vocabulary';

/**
 * S1.2.1 W1: SEMANTIC SAFETY of a targeted movement request.
 *
 * Live baseline 2026-12-04: "Don't move the coffee table closer to the TV unit; leave it where it is." moved the table 5.6 cm closer, because
 * the old detector looked for a negator at most three words before the comparative. This module replaces that window with a small generic
 * CLAUSE ANALYSER, so that no instruction of the user is acted against, however many words sit between the negation and what it negates.
 *
 * Pipeline (all on the ASCII-folded brief, `foldBrief`):
 *  1. CLAUSES. The brief is cut at punctuation (. ; : ! ? , dash) and at coordinators. A separator is `hard` (. ; : ! ?), `contrast`
 *     (EN but, then, instead, however, yet, except; TR ama, fakat, ancak, lakin, sadece, yalnizca, sonra, bunun yerine) or `weak` (a comma,
 *     EN and / or / also / nor, TR ve / veya / ya da / ayrica). Only a weak separator lets a negation reach into the next clause.
 *  2. PREDICATES per clause (vocabulary tables below): closer, farther, a direction (left right forward backward, north south east west),
 *     a movement verb (bare), and positive "other" actions (centre, align, rotate, place).
 *  3. NEGATION SCOPE per clause. EN: a cue (not, no, never, don't, without, avoid, stop, instead of, ...) negates every predicate AFTER it in
 *     the same clause, however far; predicates before it stay positive ("move it left not right"). TR: the verb is last, so a cue (verb
 *     suffix -ma/-me on a movement verb, olmasin, degil, istemiyorum, yapma, ...) negates the whole clause. A cue that introduces a noun
 *     phrase ("not the chair", "sandalyeyi degil sehpayi yaklastir") negates no predicate. A verbless clause right after a negated clause
 *     joined by a weak separator inherits the negation ("don't move it closer or left"). "don't mind", "no problem", "fark etmez" are
 *     PERMISSIVE: the clause is neutral (neither a request nor a prohibition; documented decision for "I don't mind if it moves closer").
 *  4. OUTPUT: structured prohibitions (noMove, notCloser, notFarther, notDirection) and POSITIVE actions kept separately, so a compound
 *     command ("don't move it closer, but centre it on the wall") yields a prohibition AND a positive centring.
 *
 *  5. ANAPHORIC NEGATION (S1.2.1 W1b, live held-out finding). A negated clause that has no movement predicate of its own and whose object is
 *     a pro-form or empty ("please do not do that", "please don't", "I'd rather not", "No.", TR "lutfen yapma", "bunu istemiyorum") negates the
 *     movement predicate(s) of the nearest PRECEDING clause that has one, across contrast coordinators ("I know you could move it closer, BUT
 *     please do not do that"). Those predicates become prohibitions and stop being positive requests (never both). A bare "no" only counts when
 *     what follows is not a movement request ("No, closer" stays positive). With no antecedent the negation is `unscoped` (the user is asked).
 *  6. CONCESSIVE FRAMING ("I know you could ...", "you can ... but", TR "yaklastirabilirdin ama"): the positive predicates of such a clause
 *     are dropped when the next clause keeps the item in place, forbids a move, or forbids the same predicate; they are suggestions.
 *  7. KEEP vocabulary (EN + TR): stay / remain / keep / leave ... where it is / as it is / in place / there / put, "don't touch it",
 *     TR "olduğu yerde kalsın/dursun", "olduğu gibi kalsın", "dokunma", "yerinde bırak". A keep clause is recognised on its OWN negation
 *     cues only (a negation carried over from an earlier "please do not" never turns "stay where it is" into something else).
 *
 * Prohibitions are hard restrictions in the layout objective (L2). A negated bare movement verb ("don't move it", "olduğu yerde kalsın",
 * "leave it where it is") is `noMove`. A negated verb with a destination we cannot model ("don't push it past the sofa", "don't rotate it")
 * is `unscoped`: it blocks the compatibility fallback and, when the request would move something, asks the user (AMBIGUOUS_INSTRUCTION).
 *
 * KNOWN LIMIT: the analyser does not know which OBJECT a negation is about ("don't move the chair, move the table closer"). Without help that
 * reads as noMove + closer, i.e. CONTRADICTORY, and the user is asked; it never moves anything against a "don't".
 * S1.3: the CHAT MODEL knows which object ("keepTargets": the chair). When the request carries `keepItemIds`, the brief's `noMove` /
 * keep statements are attributed to those locked objects (`scopeKeepToItems`), so "Don't move the chair; move the table closer" is valid
 * for the table. Other prohibitions (not closer / farther / a direction) still apply to the target.
 *
 * S1.3 PRINCIPLE: the LLM understands the language, code validates structured intent. This module no longer CREATES movement: a missing
 * movement clause is not permission to move. For an answer without any clause it returns recovery MISSING_DESTINATION (scene kept); what
 * the old compatibility fallback would have suggested is reported as `suggested`, diagnostic only. Prohibitions, keep and contradictions
 * are still detected here.
 */

export type SafetyRecoveryReason = 'PROHIBITED_BY_USER' | 'CONTRADICTORY' | 'AMBIGUOUS_INSTRUCTION' | 'MISSING_DESTINATION' | 'MISSING_REFERENCE' | 'MISSING_QUANTITY' | 'MOVE_UNAVAILABLE';
export interface SafetyRecovery { reason: SafetyRecoveryReason; detail?: string }

/** What the compatibility fallback may add for an A5 answer without a destination clause. */
export type MoveFallback =
  | { kind: 'closer' | 'farther'; amount: ComparativeAmount }
  | { kind: 'displacement'; direction: 'left' | 'right' | 'forward' | 'backward'; amount: ComparativeAmount };

const VIEW_DIRS = ['left', 'right', 'forward', 'backward'] as const;
type ViewDir = (typeof VIEW_DIRS)[number];
const isView = (d: DisplacementDirection): d is ViewDir => (VIEW_DIRS as readonly string[]).includes(d);

// -- vocabulary tables (TR + EN, ASCII-folded; the single source of truth for what the analyser understands) -------------------------------

/** Separators between clauses. */
const CONTRAST_WORDS = ['but', 'then', 'instead', 'however', 'yet', 'except', 'ama', 'fakat', 'ancak', 'lakin', 'sadece', 'yalnizca', 'yalniz', 'sonra', 'ardindan', 'bunun yerine', 'yerine'];
const WEAK_WORDS = ['and', 'or', 'also', 'nor', 've', 'veya', 'ya da', 'ayrica'];
const SPLITTER = new RegExp(`([.;:!?\\n]+|,|\\s[-\\u2013\\u2014]\\s|\\b(?:${[...CONTRAST_WORDS, ...WEAK_WORDS].sort((a, b) => b.length - a.length).map((w) => w.replace(/\s+/g, '\\s+')).join('|')})\\b)`);
type Sep = 'start' | 'weak' | 'contrast' | 'hard';
const SEP_RANK: Record<Sep, number> = { start: 0, weak: 1, contrast: 2, hard: 3 };
const sepOf = (token: string): Sep => /^[.;:!?\n]+$/.test(token) ? 'hard' : token === ',' || /^\s[-–—]\s$/.test(token) ? 'weak' : CONTRAST_WORDS.includes(token.replace(/\s+/g, ' ')) ? 'contrast' : 'weak';

/** English negation cues. Contractions are expanded first ("don't" -> "do not"). `instead of` / `rather than` negate what follows. */
const EN_CUE = /\b(?:not|no|never|without|avoid\w*|stop\w*|cannot|nothing|neither|refrain\w*|instead of|rather than|nor)\b/;
/** A cue directly followed by a determiner introduces a noun phrase ("not the chair"), it negates no predicate. */
const EN_NP_AFTER_CUE = /^\s*(?:the|a|an|my|your|our|their|his|her|that|this|these|those)\b/;
/** Turkish clause-level negation cues (the verb suffix cue is separate). */
const TR_CUE = /\b(?:olmasin\w*|olmamali\w*|olmamasi\w*|degil\w*|istemiyor\w*|istemem|istemeyiz|gerekmez|gerekmiyor|yapma\w*|etme(?:yin|yiniz)?|sakin|asla|katiyen|hayir)\b/;
/** Turkish negative verb suffixes on a verb stem (anchored; "-maz" only when it is not the polite question "yaklastirmaz misin"). */
const TR_NEG_SUFFIX = /^(?:m[ae](?:yin|yiniz|sin|sinlar|m|yalim|ksizin|dan|mali|meli|k\s+istemi\w*)?|m[ae]m[ae]l[ie]\w*|m[ae]y[ae]cak|miyor\w*|mem|memis|maz|mez)$/;
/** PERMISSIVE phrases: "I don't mind if it moves closer" is neither a request nor a prohibition. */
const PERMISSIVE = /\b(?:(?:do not|does not|did not|would not|will not)\s+(?:really\s+)?(?:mind|care)|never mind|no (?:problem|worries|worry|matter)|(?:do not|does not) matter|fine (?:with|if)|ok(?:ay)? (?:with|if)|do not worry|sorun (?:degil|olmaz|yok)|sakincasi yok|fark etmez|umrumda degil|onemli degil)\b/;

/** Generic movement verbs. `NEGATABLE` ones become noMove when negated without a destination. */
const EN_MOVE_VERB = /\b(?:mov(?:e|es|ed|ing)|shift(?:s|ed|ing)?|slid(?:e|es|ing)|push(?:es|ed|ing)?|pull(?:s|ed|ing)?|nudg(?:e|es|ed|ing)|scoot(?:s|ed|ing)?|drag(?:s|ged|ging)?|relocat(?:e|es|ed|ing)|reposition(?:s|ed|ing)?|budg(?:e|es|ed|ing)|touch(?:es|ed|ing)?|chang(?:e|es|ed|ing)|adjust(?:s|ed|ing)?|disturb(?:s|ed|ing)?|rearrang(?:e|es|ed|ing))\b/;
const TR_MOVE_STEMS = ['kaydir', 'itele', 'tasi', 'oynat', 'kimildat', 'surukle', 'dokun', 'degistir', 'cek', 'hareket\\s+ettir', 'koy', 'getir', 'yerlestir'];
const TR_VERBS = [...TR_MOVE_STEMS, 'ortala', 'hizala', 'dondur', 'cevir', 'yaklastir', 'uzaklastir', 'yaklas', 'uzaklas', 'yakinlastir'];
/** Positive "other" actions: recorded so that a compound command is understood, never used to build a clause. */
const OTHER_ACTIONS: readonly [PositiveKind, RegExp][] = [
  ['centre', /\b(?:centre|center|centred|centered|centring|centering|middle)\b|\bortala\w*|\bortasina\b|\bortaya\b/],
  ['align', /\b(?:align|aligned|flush|straighten)\w*|\bhizala\w*|\byasla\w*|\bagainst the wall\b/],
  ['rotate', /\b(?:rotate|rotated|turn|face|spin)\b|\bdondur\w*|\bcevir\w*/],
  ['place', /\b(?:put|place|set|position|between|beside|next to|bring|take)\b|\bkoy\w*|\byerlestir\w*|\barasina\b|\byanina\b/],
];
/** Locative words: a negated bare movement verb that carries one has a destination we cannot model ("don't push it past the sofa"). */
const EN_LOCATIVE = /\b(?:to|toward|towards|into|onto|past|beyond|over|under|against|from|by|behind|above|below|between|across|through|out|off|up|down|next|in|on|at|than|too|until|near)\b/;
const EN_HARMLESS_TAIL = /\bat all\b|\bany ?more\b|\bagain\b|\banywhere\b|\bat any time\b|\ban inch\b/;

/** "Keep it where it is": a keep verb plus a stay phrase in one clause, or the bare forms. */
const EN_KEEP_VERB = /\b(?:leave|keep|let|have|hold|stay|stays|remain|remains)\b/;
const EN_STAY_PHRASE = /\b(?:where (?:it|they|he|she) (?:is|are|was|were|stands?|sits?)|in place|as is|as it is|as they are|the way (?:it|they) (?:is|are)|alone|untouched|unchanged|exactly there|put|still|in its (?:place|position|spot)|there)\b/;
/** "I want it to stay." / "It should remain." (no phrase needed when the stay verb ends the clause). */
const EN_STAY_ONLY = /\b(?:stay|stays|remain|remains)(?:\s+(?:put|there|here|still))?\s*$/;
const EN_KEEP_BARE = /^\s*(?:please\s+)?(?:just\s+)?(?:leave|keep)\s+(?:it|them|that|this)(?:\s+(?:be|there|here|alone|as is|put|where it is|as it is|in place))?\s*$/;
const TR_KEEP = /\b(?:oldugu|ayni|simdiki|su anki|mevcut)\s+(?:yer|yerde|yerinde|konum\w*|pozisyon\w*|hal\w*)\b|\byerinde\s+(?:kals|durs|birak|kal)\w*|\byerinden\s+oynatma\w*|\bayni\s+(?:kals|durs)\w*|\bkimildama\w*|\boldugu gibi\b|\bhic\s+(?:dokun|oynat)\w*|^\s*(?:onu\s+|bunu\s+)?(?:oyle\s+)?(?:birak|birakin|kalsin|dursun)\s*$/;

/**
 * S1.3 STOP cues (TR + EN parity): a clause that ends the movement ("yeter", "bu kadar", "bırak", "dur", "tamam böyle kalsın"; "that is
 * enough", "enough", "leave it now", a bare "stop") is a KEEP, like "leave it where it is": noMove, satisfied with no movement. Vocabulary
 * entries of the same kind as TR_KEEP / EN_STAY_PHRASE; a follow-up or destination hint can never move an item under one.
 */
const STOP_KEEP_TR = /\b(?:yeter|bu kadar|birak\w*|dur|(?:tamam\s+)?boyle\s+kalsin)\b/;
const STOP_KEEP_EN = /\b(?:that is enough|enough|that will do|leave (?:it|them|that|this) now)\b|^\s*(?:ok(?:ay)?\s+)?(?:please\s+)?stop(?:\s+(?:it|now|there|that|here|please))?\s*$/;

/**
 * S4.0 SCOPE of a keep / do-not-touch clause. A keep cue ("leave it where it is", "don't touch it") is about the item the sentence names, and
 * the plan then must not move THAT item. When the object of the cue is the REMAINDER ("leave the rest of the room alone", "everything else stays",
 * TR "geri kalan her sey olduğu yerde kalsın", "başka hiçbir şeye dokunma") it is about the items nobody asked to move: it protects them and prohibits
 * nothing about the requested targets. The remainder is a closed class of quantifiers (EN rest / everything else / all other / remaining, TR geri
 * kalan / kalan / gerisi / digerleri / baska sey), not a topic list; a bare "everything" or "the other armchair" is NOT the remainder (the latter is a
 * reference), so those stay a keep of the named item exactly as before.
 */
const KEEP_REST = /\b(?:the\s+)?rest\b|\b(?:every|any|no)thing\s+else\b|\bnothing\s+else\b|\ball\s+(?:the\s+)?(?:other|else)\b|\bevery\s+other\b|\bthe\s+others\b|\bremaining\b|\bgeri\s*kalan\w*|\bgeriye\s+kalan\w*|\bkalan\s+(?:her|tum|butun|esya|hepsi)\w*|\bgerisi\w*|\bdigerleri\w*|\bdiger\s+(?:her|tum|butun|hepsi)\w*|\bbaska\s+(?:hicbir\s+|bir\s+)?(?:sey|esya)\w*/;

/** Pro-form objects: a negated clause with only these (and fillers) refers back to an earlier clause. */
const PROFORM = /\b(?:do|does|did)\s+(?:that|it|this|so)\b|\b(?:that|this|it|so)\b|\b(?:bunu|onu|sunu|oyle)\b/;
const ANAPH_FILLER_EN = new Set(['please', 'kindly', 'just', 'really', 'actually', 'pls', 'i', 'you', 'we', 'd', 'll', 'would', 'will', 'do', 'does', 'did', 'not', 'no', 'nope', 'nah', 'never', 'rather', 'prefer', 'that', 'it', 'this', 'so', 'thanks', 'thank', 'too', 'now', 'want', 'like', 'need', 'to', 'be', 'really']);
const ANAPH_FILLER_TR = /^(?:lutfen|bunu|onu|sunu|oyle|asla|sakin|katiyen|kesinlikle|hayir|ben|bence|artik|yine|hic|olmaz|yok|yap\w*|etme\w*|istemi\w*|istem|gerek\w*)$/;
const isAnaphoricContent = (text: string): boolean => text.split(/\s+/).filter(Boolean).every((t) => ANAPH_FILLER_EN.has(t) || ANAPH_FILLER_TR.test(t));
/** Concessive / hypothetical framing: the clause only suggests, "could" is not a request ("could you ..." is, and does not match). */
const CONCESSIVE = /\b(?:i know|i understand|i realise|i realize|i see|i agree)\b|\b(?:you|u)\s+(?:could|can|might|may|would)\b|\w(?:abilirsin|ebilirsin|abilirsiniz|ebilirsiniz|abilirdin|ebilirdin)(?!\w)(?!\s+m[iu]\b)|\bfikri\b/;

/** Direction vocabulary. View directions need a movement verb somewhere in the brief; negated directions never do (conservative). */
const DIRECTION_WORDS: readonly [DisplacementDirection, RegExp][] = [
  ['left', /\bsola\b|\bleft\b/], ['right', /\bsaga\b|\bright\b/],
  ['forward', /\bileri(?:ye)?\b|\bforwards?\b|\bahead\b/], ['backward', /\bgeri(?:ye)?\b|\bbackwards?\b|\bback\b/],
  ['north', /\bkuzey\w*|\bnorth\w*/], ['south', /\bguney\w*|\bsouth\w*/], ['east', /\bdogu(?:ya)?\b|\beast\w*/], ['west', /\bbati(?:ya)?\b|\bwest\w*/],
];
/** "left side", "right of the sofa", "right there": a place, not a direction. */
const POSITIONAL_AFTER = /^\s*(?:hand\s+)?(?:side|half|corner|wall|part|end|of|there|now|here|away|alone|untouched|as|where)\b/;
const GENERIC_MOVE_BRIEF = /\b(?:kaydir\w*|itele\w*|tasi\w*|cek\w*|move|shift|slide|push|nudge|pull|scoot)\b/;

const CLOSER_POS = /\b(?:closer|nearer)\b|\byaklastir\w*|\byakinlastir\w*|\bdaha\s+yakin\w*/;
const CLOSER_NEG_ONLY = /\b(?:near|nearby|close to|next to|towards?|up to)\b|\byakin\w*|\byaklas\w*/;
const FARTHER_POS = /\b(?:farther|further away|further from|away from)\b|\buzaklastir\w*|\bdaha\s+uzak\w*/;
const FARTHER_NEG_ONLY = /\b(?:further|away|apart|far|farther)\b|\buzak\w*|\buzaklas\w*/;

// -- analysis ----------------------------------------------------------------------------------------------------------------------------

export type PositiveKind = 'closer' | 'farther' | 'direction' | 'centre' | 'align' | 'rotate' | 'place' | 'move';
export interface PositiveAction { kind: PositiveKind; direction?: DisplacementDirection; amount?: ComparativeAmount }

interface Clause {
  text: string; sep: Sep;
  cue: boolean; /** a verb negator with nothing to negate in this clause ("please do not"): it reaches the next clauses */ dangling: boolean; /** the negation is Turkish (clause-wide, verb-final) */ tr: boolean; neutral: boolean; keep: boolean; hasVerb: boolean;
  negated: Prohibition[]; positive: PositiveAction[];
  /** S4.0: the keep / do-not-touch cue of this clause is about the REMAINDER ("the rest of the room"), not about the item it moves. */
  keepRest: boolean;
  /** The clause names the remainder (KEEP_REST) whatever else it says. */
  restHit: boolean;
  /** A negated action we cannot model (rotate, centre, a bare verb with a destination). */
  unscoped: boolean;
  hasPredicate: boolean;
  /** Negated, with no movement predicate and only a pro-form / empty object ("please do not do that"): resolved against an earlier clause. */
  anaphoric: boolean;
  /** The anaphoric clause is a bare "no": it only counts when no movement request follows. */
  bareNo: boolean;
  /** A dangling cue that a later clause absorbed ("please do not, under any circumstances, move it"). */
  forwarded: boolean;
  /** Concessive / hypothetical framing ("I know you could ...", "yaklastirabilirdin"). */
  concessive: boolean;
}

export interface BriefAnalysis {
  /** Hard restrictions, deduplicated. */
  prohibitions: Prohibition[];
  /** Positive requests, from non-negated clauses only. */
  positives: PositiveAction[];
  /** Clauses whose negation could not be turned into a restriction. */
  unscoped: string[];
  /** True when the brief asks to leave the item where it is (noMove from a keep phrase or a negated bare verb). */
  keep: boolean;
  /** S4.0: the brief keeps "the rest" / "everything else" in place: the server protects every non-target item; the targets are not prohibited. */
  keepRest: boolean;
  /** A number with a unit: the model's explicit quantity, never the fallback's. */
  numeric: boolean;
  /** Any negation of a movement predicate, the keep phrase or an unscoped negation (the old `negatedMoveBrief`). */
  negated: boolean;
  clauses: { text: string; sep: Sep; negated: boolean; neutral: boolean }[];
}

const NUMERIC = /\d\s*(?:m|cm|mm|meters?|metres?|metreye|santimetre)\b/;

/** Lower case, strip diacritics, expand English contractions. */
export function normaliseBrief(brief: string): string {
  return foldBrief(brief).replace(/[’‘`´]/g, "'")
    .replace(/\bcan'?t\b/g, 'can not').replace(/\bwon'?t\b/g, 'will not').replace(/\bcannot\b/g, 'can not')
    .replace(/\b(do|does|did|is|are|was|were|has|have|had|would|should|could|must|ai|need)n'?t\b/g, '$1 not')
    .replace(/'/g, ' ');
}

function splitClauses(text: string): { text: string; sep: Sep }[] {
  const parts = text.split(SPLITTER);
  const out: { text: string; sep: Sep }[] = [];
  let sep: Sep = 'start';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) { const s = sepOf(parts[i]!.trim() || parts[i]!); if (SEP_RANK[s] > SEP_RANK[sep]) sep = s; continue; }
    const t = parts[i]!.trim();
    if (!t) continue;
    out.push({ text: t, sep: out.length ? (sep === 'start' ? 'weak' : sep) : 'start' });
    sep = 'start';
  }
  return out;
}

/** Matches of `re` in `text` as [index, matched text]. */
const matchesOf = (text: string, re: RegExp): [number, string][] => [...text.matchAll(new RegExp(re.source, 'g'))].map((m) => [m.index ?? 0, m[0]]);
const dedupe = <T>(xs: T[]): T[] => [...new Map(xs.map((x) => [JSON.stringify(x), x])).values()];

/** True when a Turkish verb (one of `stems`) carries a negative suffix; the polite question "yaklastirmaz misin" is not a negation. */
function turkishVerbNegated(text: string, stems: readonly string[]): boolean {
  for (const m of text.matchAll(new RegExp(`\\b(${stems.join('|')})(\\w*)`, 'g'))) {
    const suffix = m[2]!;
    if (!suffix || !TR_NEG_SUFFIX.test(suffix)) continue;
    if (/^(?:maz|mez)$/.test(suffix) && /^\s+mi/.test(text.slice((m.index ?? 0) + m[0].length))) continue;
    return true;
  }
  return false;
}

/** Words of a keep / do-not-touch clause that name no item: cue and keep verbs, stay phrases, determiners, scope nouns (room, furniture, things). EN + TR, folded. */
const SCAFFOLD = new Set(['leave', 'keep', 'let', 'have', 'hold', 'stay', 'stays', 'remain', 'remains', 'touch', 'move', 'moved', 'change', 'disturb', 'do', 'does', 'not', 'no', 'never', 'nothing', 'anything', 'everything', 'else',
  'where', 'it', 'its', 'is', 'are', 'was', 'they', 'them', 'be', 'as', 'in', 'place', 'put', 'still', 'there', 'here', 'alone', 'untouched', 'unchanged', 'exactly', 'way', 'the', 'a', 'an', 'and', 'or', 'of', 'with', 'along', 'also',
  'all', 'other', 'others', 'this', 'that', 'please', 'just', 'too', 'room', 'furniture', 'things', 'items', 'stuff', 'house', 'space', 'rest', 'remaining',
  've', 'ile', 'de', 'da', 'her', 'tum', 'butun', 'hepsi', 'sey', 'seyler', 'esya', 'esyalar', 'mobilya', 'oda', 'bir', 'hicbir', 'oldugu', 'gibi', 'yer', 'yerde', 'yerinde', 'ayni', 'simdiki', 'mevcut', 'bu', 'su', 'o']);
const SCAFFOLD_PREFIX = /^(?:kal|dur|birak|dokun|kimilda|oynat|degist|gerisi|esya|sey)/;
/** True when a keep clause that names the remainder ALSO names an item ("keep the sofa and the rest"): that item keeps its own noMove. */
function namesItem(text: string): boolean {
  const rest = text.replace(KEEP_REST, ' ');
  return rest.split(/[^a-z0-9]+/).some((t) => t.length >= 3 && !SCAFFOLD.has(t) && !SCAFFOLD_PREFIX.test(t));
}

function analyseClause(text: string, sep: Sep, briefHasMoveVerb: boolean, carriedCue = false): Clause {
  const neutral = PERMISSIVE.test(text);
  const c: Clause = { text, sep, cue: false, dangling: false, tr: false, neutral, keep: false, hasVerb: false, negated: [], positive: [], keepRest: false, restHit: false, unscoped: false, hasPredicate: false, anaphoric: false, bareNo: false, forwarded: false, concessive: CONCESSIVE.test(text) };
  if (neutral) return c;

  // English cues (position matters), minus noun-phrase cues and "not only". Turkish cues apply to the whole clause.
  const enCues = matchesOf(text, EN_CUE).filter(([i, w]) => {
    const after = text.slice(i + w.length);
    if (w === 'not' && /^\s+only\b/.test(after)) return false;
    return !(/^(?:not|never|without|avoid\w*|stop\w*)$/.test(w) && EN_NP_AFTER_CUE.test(after));
  });
  let trCue = false;
  for (const [i, w] of matchesOf(text, TR_CUE)) {
    // "sandalyeyi degil sehpayi yaklastir": a noun-phrase negation when a verb follows "degil".
    if (/^degil/.test(w) && new RegExp(`\\b(?:${TR_VERBS.join('|')})\\w*`).test(text.slice(i + w.length))) continue;
    trCue = true;
  }
  const verbNeg = turkishVerbNegated(text, [...TR_MOVE_STEMS, 'yaklastir', 'uzaklastir', 'yaklas', 'uzaklas', 'yakinlastir']);
  const ownEnCues = enCues.length;
  if (carriedCue) enCues.unshift([-1, 'not']);
  c.tr = trCue || verbNeg;
  c.cue = enCues.length > 0 || c.tr;
  const negatedAt = (index: number): boolean => c.tr || enCues.some(([i]) => i < index);

  c.keep = EN_KEEP_BARE.test(text) || (EN_KEEP_VERB.test(text) && (EN_STAY_PHRASE.test(text) || EN_STAY_ONLY.test(text)) && !ownEnCues) || TR_KEEP.test(text) || STOP_KEEP_TR.test(text) || STOP_KEEP_EN.test(text);

  const consumed: [number, number][] = [];
  const free = (i: number, w: string) => !consumed.some(([a, b]) => i < b && i + w.length > a);
  const take = (i: number, w: string) => { consumed.push([i, i + w.length]); };
  // S4.0: the remainder phrase is a scope, never a direction ("geri kalan" is not "backward") nor a predicate.
  const restPhrases = matchesOf(text, KEEP_REST);
  for (const [i, w] of restPhrases) take(i, w);
  c.restHit = restPhrases.length > 0;
  const moveVerbs = matchesOf(text, EN_MOVE_VERB);
  const trMoveVerbs = matchesOf(text, new RegExp(`\\b(?:${TR_MOVE_STEMS.filter((s) => s !== 'cek').join('|')})\\w*|\\bcek(?:in|iniz|er|ebilir\\w*|meyin|me|mem)?\\b`));
  c.hasVerb = moveVerbs.length > 0 || trMoveVerbs.length > 0 || new RegExp(`\\b(?:${TR_VERBS.join('|')})\\w*`).test(text)
    || /\b(?:put|place|set|bring|take|get|make|centre|center|align|rotate|turn|face)\b/.test(text);

  const addPred = (pred: Prohibition, positive: PositiveAction, index: number) => {
    c.hasPredicate = true;
    if (negatedAt(index)) c.negated.push(pred); else c.positive.push(positive);
  };

  // closer / farther: the positive vocabulary always counts; the wider "near / yakin / away" vocabulary only inside a negation.
  const amount = amountOfFolded(text);
  for (const [i, w] of matchesOf(text, CLOSER_POS)) { if (free(i, w)) { take(i, w); addPred({ kind: 'notCloser' }, { kind: 'closer', amount }, i); } }
  for (const [i, w] of matchesOf(text, FARTHER_POS)) { if (free(i, w)) { take(i, w); addPred({ kind: 'notFarther' }, { kind: 'farther', amount }, i); } }
  for (const [i, w] of matchesOf(text, CLOSER_NEG_ONLY)) { if (free(i, w) && negatedAt(i)) { take(i, w); c.hasPredicate = true; c.negated.push({ kind: 'notCloser' }); } }
  for (const [i, w] of matchesOf(text, FARTHER_NEG_ONLY)) { if (free(i, w) && negatedAt(i)) { take(i, w); c.hasPredicate = true; c.negated.push({ kind: 'notFarther' }); } }

  // directions: a view direction needs a movement verb somewhere in the brief unless it is negated (conservative)
  for (const [direction, re] of DIRECTION_WORDS) {
    for (const [i, w] of matchesOf(text, re)) {
      if (!free(i, w) || POSITIONAL_AFTER.test(text.slice(i + w.length))) continue;
      take(i, w);
      if (!negatedAt(i) && isView(direction) && !briefHasMoveVerb) continue;
      addPred({ kind: 'notDirection', direction }, { kind: 'direction', direction, amount }, i);
    }
  }

  // positive "other" actions, then bare movement
  const named = c.hasPredicate;
  for (const [kind, re] of c.keep ? [] : OTHER_ACTIONS) {
    for (const [i, w] of matchesOf(text, re)) {
      if (!free(i, w)) continue;
      take(i, w);
      if (negatedAt(i)) c.unscoped = true; else c.positive.push({ kind });
    }
  }
  const bareVerbs = [...moveVerbs, ...trMoveVerbs].filter(([i, w]) => free(i, w));
  const negatedBare = bareVerbs.some(([i]) => negatedAt(i));
  if (bareVerbs.length && !negatedBare && !named && !c.positive.length) c.positive.push({ kind: 'move' });
  if (c.negated.length) c.unscoped = false; // "don't bring it closer": the verb belongs to the modelled predicate
  if (negatedBare && !c.negated.length && !c.unscoped) {
    // "don't move it": noMove, unless the clause names a destination we cannot model ("don't push it past the sofa").
    const tail = text.replace(EN_HARMLESS_TAIL, ' ');
    const tokens = tail.split(/\s+/).filter((t) => t && !['sakin', 'asla', 'katiyen', 'kesinlikle', 'lutfen', 'please'].includes(t));
    const locative = EN_LOCATIVE.test(tail) || (moveVerbs.length === 0 && tokens.length > 3);
    // "don't touch anything else (in the room)": the cue is about the remainder, so it protects it and forbids nothing of the targets.
    if (restPhrases.length) { c.keepRest = true; if (namesItem(text)) c.negated.push({ kind: 'noMove' }); }
    else if (locative) c.unscoped = true; else c.negated.push({ kind: 'noMove' });
  }
  // "keep the sofa where it is along with the rest": the remainder is protected AND the named item keeps its own noMove.
  if (c.keep) { if (restPhrases.length) { c.keepRest = true; if (namesItem(text)) c.negated.push({ kind: 'noMove' }); } else c.negated.push({ kind: 'noMove' }); }
  const bare = !c.hasVerb && !c.hasPredicate && !c.keep && !c.unscoped && !c.keepRest;
  c.dangling = !carriedCue && enCues.some(([, w]) => w !== 'no') && bare && !PROFORM.test(text);
  // Anaphoric negation: an own cue, no predicate, only pro-forms / fillers ("please do not do that", "please don't", "bunu yapma").
  c.anaphoric = !carriedCue && (ownEnCues > 0 || c.tr) && bare && isAnaphoricContent(text);
  c.bareNo = c.anaphoric && !c.tr && enCues.every(([, w]) => w === 'no');
  c.negated = dedupe(c.negated);
  c.positive = dedupe(c.positive);
  c.hasPredicate = c.hasPredicate || c.negated.length > 0 || c.positive.length > 0;
  return c;
}

const negatedForm = (p: PositiveAction): Prohibition | undefined =>
  p.kind === 'closer' ? { kind: 'notCloser' } : p.kind === 'farther' ? { kind: 'notFarther' }
    : p.kind === 'direction' && p.direction ? { kind: 'notDirection', direction: p.direction } : undefined;

/** A verbless predicate clause that joins a negated clause weakly shares its negation (forward in English, backward in Turkish). */
function inherit(from: Clause, into: Clause): void {
  const moved: PositiveAction[] = [];
  for (const p of into.positive) { const n = negatedForm(p); if (n) { into.negated.push(n); moved.push(p); } }
  into.positive = into.positive.filter((p) => !moved.includes(p));
}
const eligible = (c: Clause): boolean => !c.cue && !c.neutral && !c.hasVerb && !c.negated.length && c.positive.length > 0 && c.positive.every((p) => negatedForm(p));
const carriesNegation = (c: Clause): boolean => !c.neutral && c.negated.some((p) => p.kind !== 'noMove');

/** The prohibition a conceded / anaphorically negated positive turns into; non-modelled actions return undefined (they become `unscoped`). */
const prohibitionOf = (p: PositiveAction): Prohibition | undefined => p.kind === 'move' ? { kind: 'noMove' } : negatedForm(p);

/**
 * Anaphoric negation ("I know you could move it closer, but please do not do that"): the negated pro-form clause takes the movement
 * predicates of the nearest earlier clause that has one, across any coordinator, and those predicates stop being requests.
 */
function resolveAnaphora(clauses: Clause[]): void {
  clauses.forEach((c, i) => {
    if (!c.anaphoric || c.forwarded || c.neutral) return;
    if (c.bareNo) {
      // "No, closer" / "No, move it left" is not a refusal of an earlier request; "No, leave it where it is" / "No." is.
      const next = clauses[i + 1];
      if (next && !next.neutral && !next.keep && (next.positive.length > 0 || next.hasVerb || next.negated.some((p) => p.kind !== 'noMove'))) return;
    }
    const source = [...clauses.slice(0, i)].reverse().find((p) => !p.neutral && p.positive.length > 0);
    c.hasPredicate = true;
    // No earlier request to refuse: an earlier negation already covers it ("... fikri guzel ama bunu yapma"); with nothing before it the refusal is unclear.
    if (!source) { if (!clauses.slice(0, i).some((p) => !p.neutral && (p.negated.length > 0 || p.hasPredicate))) c.unscoped = true; return; }
    for (const p of source.positive) {
      const prohibition = prohibitionOf(p);
      if (prohibition) c.negated.push(prohibition); else c.unscoped = true;
    }
    c.negated = dedupe(c.negated);
    source.positive = [];
  });
}

/** Concessive framing: "I know you could move it closer, but I want it to stay there" - the suggestion is dropped, never obeyed or contradicted. */
function resolveConcessions(clauses: Clause[]): void {
  clauses.forEach((c, i) => {
    const next = clauses[i + 1];
    if (!c.concessive || c.neutral || !next || next.neutral || !c.positive.length) return;
    if ((next.keep && !next.keepRest) || next.negated.some((p) => p.kind === 'noMove')) { c.positive = []; return; }
    const forbidden = next.negated.map((p) => JSON.stringify(p));
    c.positive = c.positive.filter((p) => { const n = negatedForm(p); return !n || !forbidden.includes(JSON.stringify(n)); });
  });
}

/**
 * S4.0 compound keep, EN (keep verb FIRST): "keep the sofa and the rest where they are", "leave the rest and the sofa alone, move the lamp", "keep the lamp, the sofa and
 * the rest where they are", "move the lamp, keep the sofa, the table and the rest ...", "don't touch the rest and the lamp". The coordinator splits the sentence, so the
 * named items arrive as verbless weak-joined clauses after a keep / do-not-touch clause. That run (only when it names the remainder) is analysed as ONE clause,
 * so the named items keep their noMove and the remainder keeps its scope. A move clause ends the run ("... and the sofa" after "move the lamp" is a target).
 */
function groupKeepTails(raw: { text: string; sep: Sep }[], briefHasMoveVerb: boolean): { text: string; sep: Sep }[] {
  const out: { text: string; sep: Sep }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const head = analyseClause(raw[i]!.text, raw[i]!.sep, briefHasMoveVerb);
    const starts = !head.neutral && !head.positive.length && (EN_KEEP_VERB.test(raw[i]!.text) || head.keep || head.keepRest || head.negated.some((p) => p.kind === 'noMove'));
    let j = i + 1;
    if (starts) {
      while (j < raw.length && raw[j]!.sep === 'weak') {
        const next = analyseClause(raw[j]!.text, raw[j]!.sep, briefHasMoveVerb);
        if (next.neutral || next.hasVerb || next.cue || next.keep || next.positive.length || next.negated.length || next.unscoped || next.hasPredicate) break;
        j++;
      }
    }
    const run = raw.slice(i, j);
    if (starts && run.length > 1 && run.some((r) => KEEP_REST.test(r.text))) { out.push({ text: run.map((r) => r.text).join(' and '), sep: raw[i]!.sep }); i = j - 1; } else out.push(raw[i]!);
  }
  return out;
}

/**
 * S4.0 compound keep, TR (verb LAST): "kanepe, masa ve geri kalan her sey yerinde kalsin": the verbless weak-joined clauses BEFORE a remainder keep name kept items.
 */
function resolveCompoundKeep(clauses: Clause[]): void {
  clauses.forEach((c, i) => {
    if (!c.keepRest || !TR_KEEP.test(c.text) || c.sep !== 'weak') return;
    for (let k = i - 1; k >= 0; k--) {
      const named = clauses[k]!;
      const nameOnly = !named.neutral && !named.keep && !named.keepRest && !named.negated.length && !named.positive.length && !named.unscoped && !named.hasPredicate && !named.hasVerb && !named.cue;
      if (!nameOnly) break;
      named.keep = true; named.negated.push({ kind: 'noMove' });
      if (clauses[k]!.sep !== 'weak') break;
    }
  });
}

/** The clause analyser (see the file header). Pure and deterministic. */
export function analyseBrief(brief: string): BriefAnalysis {
  const text = normaliseBrief(brief);
  const briefHasMoveVerb = GENERIC_MOVE_BRIEF.test(text) || matchesOf(text, EN_MOVE_VERB).length > 0;
  // A dangling cue ("please do not, under any circumstances, move it closer") negates the next clause that has something to negate.
  const clauses: Clause[] = [];
  let pending = false, pendingAt = -1;
  for (const raw of groupKeepTails(splitClauses(text), briefHasMoveVerb)) {
    if (raw.sep === 'hard' || raw.sep === 'contrast') pending = false;
    let clause = analyseClause(raw.text, raw.sep, briefHasMoveVerb);
    // "fark etmez, biraz daha yakin olsa da olur": a verbless clause right after a permissive remark is part of it.
    const previous = clauses[clauses.length - 1];
    if (previous?.neutral && raw.sep === 'weak' && !clause.hasVerb && !clause.cue) clause = { ...clause, neutral: true, positive: [], negated: [], hasPredicate: false };
    if (pending && !clause.keep && (clause.hasVerb || clause.hasPredicate)) {
      clause = analyseClause(raw.text, raw.sep, briefHasMoveVerb, true);
      if (pendingAt >= 0) clauses[pendingAt]!.forwarded = true;
    }
    if (clause.dangling) { pending = true; pendingAt = clauses.length; } else if (!clause.keep && (clause.hasVerb || clause.hasPredicate)) pending = false;
    clauses.push(clause);
  }
  resolveCompoundKeep(clauses);
  resolveAnaphora(clauses);
  resolveConcessions(clauses);
  clauses.forEach((clause, i) => {
    const previous = clauses[i - 1], next = clauses[i + 1];
    if (previous && clause.sep === 'weak' && eligible(clause) && carriesNegation(previous) && !previous.tr) inherit(previous, clause);
    // Turkish verb-final: "sola ve saga kaydirma" - the verb at the end negates the earlier verbless clause.
    else if (next && next.sep === 'weak' && eligible(clause) && carriesNegation(next) && next.tr) inherit(next, clause);
  });
  const prohibitions = dedupe(clauses.flatMap((c) => c.negated));
  const positives = clauses.filter((c) => !c.neutral).flatMap((c) => c.positive);
  const unscoped = clauses.filter((c) => c.unscoped && !c.neutral).map((c) => c.text);
  const keep = clauses.some((c) => c.keep && !c.keepRest) || prohibitions.some((p) => p.kind === 'noMove');
  const keepRest = clauses.some((c) => c.keepRest);
  return {
    prohibitions, positives, unscoped, keep, keepRest, numeric: NUMERIC.test(text),
    negated: prohibitions.length > 0 || unscoped.length > 0,
    clauses: clauses.map((c) => ({ text: c.text, sep: c.sep, negated: c.negated.length > 0 || c.unscoped, neutral: c.neutral })),
  };
}

/**
 * S1.3: the brief's noMove / keep statements belong to the objects the chat model named in `keepTargets` (locked anyway), so they are not
 * prohibitions of the TARGET. Every other prohibition (not closer, not farther, not a direction) still binds the target.
 */
export function scopeKeepToItems(analysis: BriefAnalysis): BriefAnalysis {
  return { ...analysis, prohibitions: analysis.prohibitions.filter((p) => p.kind !== 'noMove'), keep: false };
}

// -- the decision ------------------------------------------------------------------------------------------------------------------------

const label = (p: PositiveAction): string => p.kind === 'direction' ? `direction ${p.direction}` : p.kind;

/** The positive action a prohibition forbids, else undefined. */
function forbiddenBy(positive: PositiveAction, prohibitions: readonly Prohibition[]): Prohibition | undefined {
  return prohibitions.find((p) => p.kind === 'noMove'
    || (p.kind === 'notCloser' && positive.kind === 'closer')
    || (p.kind === 'notFarther' && positive.kind === 'farther')
    || (p.kind === 'notDirection' && positive.kind === 'direction' && positive.direction === p.direction));
}

interface Fallbackable { fallback?: MoveFallback; conflict?: string }
/**
 * The compatibility fallback of S1.2 (rules unchanged): only from NON-negated clauses; a number with a unit is the model's; closer and
 * farther need exactly one of the two; a bare VIEW direction maps to a displacement and is never combined with a comparative.
 * Two or more distinct movement requests are a `conflict` (the fallback cannot choose).
 */
function fallbackOf(a: BriefAnalysis, brief: string): Fallbackable {
  if (a.numeric) return {};
  const moves = a.positives.filter((p) => p.kind === 'closer' || p.kind === 'farther' || p.kind === 'direction');
  const distinct = new Set(moves.map((p) => p.kind === 'direction' ? `d:${p.direction}` : p.kind));
  if (distinct.size === 0) return {};
  if (distinct.size > 1) return { conflict: [...distinct].join(' + ') };
  const only = moves[0]!;
  if (only.kind === 'direction' && !(only.direction && isView(only.direction))) return {};
  const amount = only.amount && only.amount !== 'default' ? only.amount : amountOfFolded(normaliseBrief(brief));
  if (only.kind === 'direction') return { fallback: { kind: 'displacement', direction: only.direction as ViewDir, amount } };
  return only.kind === 'closer' || only.kind === 'farther' ? { fallback: { kind: only.kind, amount } } : {};
}

/** Pure form of the S1.2 fallback (kept for the unit specs and `comparativeMoveOf`). Undefined on any contradiction or ambiguity. */
export function fallbackFromBrief(brief: string): MoveFallback | undefined {
  const a = analyseBrief(brief);
  if (a.unscoped.length || a.positives.some((p) => forbiddenBy(p, a.prohibitions))) return undefined;
  return fallbackOf(a, brief).fallback;
}

/** The structural subset of a model relation the assessment reads and rewrites. */
export interface RelationLike {
  item: string;
  destination?: readonly { kind: string; direction?: string; [key: string]: unknown }[] | undefined;
  zone?: string | undefined;
  centeredOn?: { type: string; [key: string]: unknown } | undefined;
  beside?: unknown;
  [key: string]: unknown;
}

export interface IntentAssessment<R extends RelationLike> {
  /** The relation to solve with: the model's own, or bare when a recovery is needed. Never given a clause the model (or a structured hint) did not give. */
  relation: R;
  /** Hard restrictions from the brief (send them to the objective). */
  prohibitions: Prohibition[];
  /** Set when the request cannot be carried out safely: the scene must stay, the user is asked. */
  recovery?: SafetyRecovery;
  /** What the old compatibility fallback would have suggested for an answer without a clause. DIAGNOSTIC ONLY: it is never applied (S1.3). */
  suggested?: MoveFallback;
  /** The brief asks to leave the item where it is (nothing to do, no question). */
  keep: boolean;
  analysis: BriefAnalysis;
}

/** Relation fields that name where an item goes (a zone is not one: see `hasMovementClause`). */
const POSITION_FIELDS = ['beside', 'against', 'under', 'above', 'onSurface', 'onWindow'] as const;
/**
 * True when the model (or a structured hint) gave this item a clause that MOVES it. An explicit destination, an item / wall / opening
 * centring or a beside / against / under / above / on-surface clause always counts. A zone membership, a zone centring or a bare `facing`
 * is only a hint about WHERE the item belongs, not a movement: it counts when the brief's positive actions corroborate it (a centre / align /
 * place / rotate request, read by the analyser). The live capture answered a "move it closer" brief with `centeredOn: zone` and nothing else:
 * that is MISSING_DESTINATION, not permission to jump to the zone.
 */
export function hasMovementClause(relation: RelationLike, analysis?: Pick<BriefAnalysis, 'positives'>): boolean {
  if (relation.destination?.length) return true;
  if (relation.centeredOn && relation.centeredOn.type !== 'zone') return true;
  if (POSITION_FIELDS.some((field) => relation[field] !== undefined && relation[field] !== null)) return true;
  const hinted = relation.centeredOn !== undefined || relation.zone !== undefined || relation.facing !== undefined;
  return hinted && !!analysis?.positives.some((p) => p.kind === 'centre' || p.kind === 'align' || p.kind === 'place' || p.kind === 'rotate');
}

/** A model clause that does a forbidden thing, as a short label. */
export function modelBreach(relation: RelationLike, prohibitions: readonly Prohibition[]): string | undefined {
  for (const d of relation.destination ?? []) {
    for (const p of prohibitions) {
      if (p.kind === 'noMove') return `noMove vs ${d.kind}`;
      // `beside` (FIX-01 Part 5) puts the item next to its reference: it is a "closer". facing / rotate / against_wall carry no distance claim; their
      // geometric effect on a prohibition is judged by the objective's own L2 restriction on the candidate scene.
      if (p.kind === 'notCloser' && (d.kind === 'closer' || d.kind === 'near' || d.kind === 'beside' || (d.kind === 'displacement' && d.direction === 'toward'))) return `notCloser vs ${d.kind}`;
      if (p.kind === 'notFarther' && (d.kind === 'farther' || (d.kind === 'displacement' && d.direction === 'away'))) return `notFarther vs ${d.kind}`;
      if (p.kind === 'notDirection' && d.kind === 'displacement' && d.direction === p.direction) return `notDirection ${p.direction} vs ${d.kind}`;
    }
  }
  if (prohibitions.some((p) => p.kind === 'noMove') && (relation.centeredOn || relation.beside)) return 'noMove vs positional hint';
  return undefined;
}

/**
 * S1.4: the VETO of a canonical (structured) destination by the user's own words. Veto-only: it never reads a positive request, never
 * raises CONTRADICTORY / MISSING from regex positives and never creates a clause.
 *  - a keep / stop cue ("leave it where it is", "don't move it", noMove)                 -> PROHIBITED_BY_USER
 *  - a prohibition the clause violates (notCloser vs closer / near / toward, notFarther vs farther / away, notDirection vs displacement)
 *                                                                                         -> PROHIBITED_BY_USER
 *  - an unscoped negation we cannot apply ("don't rotate it", "don't push it past the sofa") -> AMBIGUOUS_INSTRUCTION (ask, never act)
 * `scopedKeep`: the request names objects to keep (`keepItemIds`), so noMove / keep statements are theirs, not the target's.
 */
export function canonicalProhibitionVeto(text: string, destination: readonly { kind: string; direction?: string; [key: string]: unknown }[], opts: { scopedKeep?: boolean } = {}): SafetyRecovery | undefined {
  const base = opts.scopedKeep || turnOnlyRequest(text, destination) ? scopeKeepToItems(analyseBrief(text)) : analyseBrief(text);
  return canonicalVetoOf(base, destination);
}

/**
 * FIX-01 Part 6: "don't move it, just turn it 90 degrees". When the structured destination is ONLY a turn (rotate / facing) and the user's
 * own words ask for a turn, a "don't move / keep it where it is" cue means "do not TRANSLATE it": the turn is the request. Every other
 * request keeps the full noMove meaning (no turn cue, or any positional clause, and the keep cue still vetoes).
 */
/** A turn the user ASKS for: the verb stems, never a negated one ("döndürme", "çevirme", "don't rotate it", "do not just turn it"). Degrees alone are not a cue. */
const NEGATOR = String.raw`(?:don['\u2019]?t|do\s+not|dont|never|not|no|without|stop|avoid)`;
const TURN_CUES: readonly RegExp[] = [
  /d[oö]nd[uü]r(?!m[ea]|mey)/i, /[cç]evir(?!m[ea]|mey)/i, /(?<![a-zçğıöşü])d[oö]n(?![a-zçğıöşü'\u2019])/i, /baks[ıi]n/i,
  new RegExp(String.raw`(?<!\b${NEGATOR}\s+(?:\w+\s+){0,3})\b(?:rotate|turn|spin|face|facing)\b`, 'i'),
];
export const asksForTurn = (text: string): boolean => TURN_CUES.some((cue) => cue.test(text));
export const turnOnlyDestination = (destination: readonly { kind: string }[]): boolean =>
  destination.length > 0 && destination.every((c) => c.kind === 'rotate' || c.kind === 'facing');
export const turnOnlyRequest = (text: string, destination: readonly { kind: string }[]): boolean => turnOnlyDestination(destination) && asksForTurn(text);
function canonicalVetoOf(analysis: BriefAnalysis, destination: readonly { kind: string; direction?: string; [key: string]: unknown }[]): SafetyRecovery | undefined {
  if (analysis.prohibitions.some((p) => p.kind === 'noMove') || analysis.keep) return { reason: 'PROHIBITED_BY_USER', detail: 'the request asks to keep the item where it is' };
  const breach = modelBreach({ item: '', destination }, analysis.prohibitions);
  if (breach) return { reason: 'PROHIBITED_BY_USER', detail: `the destination contradicts the request: ${breach}`.slice(0, 160) };
  if (analysis.unscoped.length) return { reason: 'AMBIGUOUS_INSTRUCTION', detail: `a negation could not be applied: "${analysis.unscoped[0]}"`.slice(0, 160) };
  return undefined;
}

/**
 * Decides what to do with a targeted request for one moved item, from the brief and the model's relation (S1.2.1 W1 integration point).
 *  1. brief contradicts itself (a positive request that a prohibition of the same brief forbids)        -> recovery CONTRADICTORY
 *  2. the model's clause does what the brief forbids (e.g. closer under "don't move it closer")          -> recovery PROHIBITED_BY_USER
 *  3. an unscoped negation while something would move, or the brief asks for conflicting moves           -> recovery AMBIGUOUS_INSTRUCTION
 *  4. only prohibitions, nothing allowed to do (and not a keep request)                                  -> recovery PROHIBITED_BY_USER
 *  5. the brief asks to keep the item where it is                                                         -> keep (satisfied, nothing moves)
 *  6. S1.3: the answer has NO clause for the item (and no structured destination hint was merged into it) -> recovery MISSING_DESTINATION.
 *     The scene is kept and the user is asked; nothing is made up. `suggested` records what the old fallback would have added.
 * A recovery returns the bare relation `{ item }`: the caller keeps the scene (the objective treats every target as noMove).
 * `scopedKeep`: the request names objects to keep (`keepItemIds`), so noMove / keep statements of the brief are theirs, not the target's.
 */
export function assessTargetedIntent<R extends RelationLike>(args: {
  brief: string; modelRelation: R; reference?: { alias: string; category?: string } | null; moveItemIds?: readonly string[]; scopedKeep?: boolean;
  /** Default true. False when the model was not asked at all (a pre-recovery such as a between request without two references explains the bare answer). */
  requireClause?: boolean;
  /**
   * S1.4: the structured destination the chat tool resolved. When present the answer is only VETOED (keep / stop cue, a violated
   * prohibition, an unscoped negation): CONTRADICTORY / AMBIGUOUS (from regex positives) / MISSING_DESTINATION are never raised from the
   * brief, and no clause is created. The relation is returned unchanged (the caller merges the canonical clause).
   */
  canonicalDestination?: readonly { kind: string; direction?: string; [key: string]: unknown }[];
}): IntentAssessment<R> {
  const analysis = args.scopedKeep ? scopeKeepToItems(analyseBrief(args.brief)) : analyseBrief(args.brief);
  const { prohibitions } = analysis;
  const model = args.modelRelation;
  if (args.canonicalDestination?.length) {
    const veto = canonicalVetoOf(analysis, args.canonicalDestination);
    const base = { prohibitions, keep: false, analysis };
    return veto ? { ...base, relation: { item: model.item } as R, recovery: veto } : { ...base, relation: model };
  }
  const base = { prohibitions, keep: analysis.keep && !analysis.positives.length, analysis };
  const modelMoves = !!model.destination?.length || !!model.centeredOn || !!model.beside;
  const decision = model.destination?.length ? {} : fallbackOf(analysis, args.brief);
  const suggested = decision.fallback ? { suggested: decision.fallback } : {};
  const recover = (recovery: SafetyRecovery): IntentAssessment<R> => ({ ...base, ...suggested, relation: { item: model.item } as R, recovery });

  const contradicted = analysis.positives.map((p) => [p, forbiddenBy(p, prohibitions)] as const).find(([, f]) => f);
  if (contradicted) return recover({ reason: 'CONTRADICTORY', detail: `${label(contradicted[0])} requested, but ${contradicted[1]!.kind}${contradicted[1]!.kind === 'notDirection' ? ` ${(contradicted[1] as { direction: string }).direction}` : ''} forbidden` });

  const breach = modelBreach(model, prohibitions);
  if (breach) return recover({ reason: 'PROHIBITED_BY_USER', detail: `the answer contradicts the brief: ${breach}` });

  if (analysis.unscoped.length && (analysis.positives.length || modelMoves || decision.fallback)) {
    return recover({ reason: 'AMBIGUOUS_INSTRUCTION', detail: `a negation could not be applied: "${analysis.unscoped[0]}"`.slice(0, 160) });
  }
  if (decision.conflict) return recover({ reason: 'AMBIGUOUS_INSTRUCTION', detail: `conflicting requests: ${decision.conflict}` });

  const allowed = analysis.positives.filter((p) => p.kind !== 'move');
  if (!modelMoves && !allowed.length && prohibitions.length && !analysis.keep && !analysis.positives.length) {
    return recover({ reason: 'PROHIBITED_BY_USER', detail: 'only prohibitions: nothing left to do' });
  }

  // S1.3: no clause from the model or a structured hint means nothing may move. A "leave it where it is" request is satisfied as it is.
  if (args.requireClause !== false && !hasMovementClause(model, analysis) && !base.keep) {
    return recover({ reason: 'MISSING_DESTINATION', detail: `the answer has no movement clause for ${model.item}${decision.fallback ? ` (the brief reads like ${decision.fallback.kind})` : ''}`.slice(0, 160) });
  }
  return { ...base, ...suggested, relation: model };
}

// -- per-request state shared with the layout objective -----------------------------------------------------------------------------------

/**
 * S1.2.1 contract (read by the pipeline's respond step, W2): the semantic safety state of ONE request, keyed by the request object so
 * the policy builder (`preservationPolicyOf`), the relations stage and the response all see the same record.
 *  - `prohibitions`: from the brief; the layout objective treats them as L2 restrictions.
 *  - `recovery`: set by the relations stage when the request cannot be carried out safely; then the objective treats every target as
 *    noMove (the scene is preserved) and the response must report `intentOutcome.status = 'recovery_needed'` with this `recovery`.
 * It is also the `PreservationPolicy.targeted.safety` object (a live holder: same reference).
 */
export interface IntentSafetyState { prohibitions: Prohibition[]; recovery?: SafetyRecovery; keep: boolean; keepOnly?: boolean; /** S4.0: see `BriefAnalysis.keepRest`. */ keepRest?: boolean }
const STATES = new WeakMap<object, IntentSafetyState>();
export function intentSafetyOf(request: object): IntentSafetyState {
  let state = STATES.get(request);
  if (!state) { state = { prohibitions: [], keep: false }; STATES.set(request, state); }
  return state;
}
/** Fills the brief-derived part of the state (idempotent). Called when the policy is built and again by the relations stage. */
export function primeIntentSafety(request: object, brief: string | undefined): IntentSafetyState {
  const state = intentSafetyOf(request);
  if (brief !== undefined && !state.prohibitions.length) {
    // S1.3: with `keepItemIds` on the request the brief's noMove / keep statements are about those (locked) objects, not about the target.
    const keeps = (request as { keepItemIds?: readonly string[] }).keepItemIds;
    const a = keeps?.length ? scopeKeepToItems(analyseBrief(brief)) : analyseBrief(brief);
    // FIX-01 Part 6: a turn-only structured request with a turn cue reads "don't move it" as "do not translate it" (noMove with turnOk).
    const destination = (request as { canonicalDestination?: readonly { kind: string }[] }).canonicalDestination;
    const turnOnly = !!destination?.length && turnOnlyRequest(brief, destination);
    state.prohibitions = turnOnly ? a.prohibitions.map((p): Prohibition => (p.kind === 'noMove' ? { kind: 'noMove', turnOk: true } : p)) : a.prohibitions;
    state.keep = turnOnly ? false : a.keep;
    state.keepRest = a.keepRest;
    state.keepOnly = !turnOnly && a.keep && !a.positives.length;
  }
  return state;
}
