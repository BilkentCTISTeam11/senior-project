import type { CompactCandidate } from '../candidate-query.types';
import { sentencesOf } from '../sentences';
import { sanitizeStats } from './sanitize';

type Dimension = 'width' | 'depth' | 'height';

/** GENEL-29: what a model-written note may state, in TRY, m² and metres. */
export interface NoteFacts {
  prices: readonly number[];
  areas: readonly number[];
  /** The one product the note stands under; null when it is about the whole design, where no size can be checked against a named thing. */
  size: Partial<Record<Dimension, readonly number[]>> | null;
}

/** The facts of one chosen product, at the price of the chosen variant. */
export function productFacts(c: CompactCandidate, unitPrice: number): NoteFacts {
  if (c.kind === 'SURFACE') {
    return { prices: [unitPrice], areas: c.coverageM2PerLitre === null ? [] : [c.coverageM2PerLitre], size: { width: [c.repeatM[0]], height: [c.repeatM[1]] } };
  }
  const [width, depth, height] = c.dimsM;
  const frame = c.opening?.frameSizeM;
  return { prices: [unitPrice], areas: [width * depth], size: { width: [width, ...(frame ? [frame[0]] : [])], depth: [depth], height: [height, ...(frame ? [frame[1]] : [])] } };
}

// All patterns read text in Turkish lower case with `ı` written as `i` (see `fold`), so Turkish and English words need one spelling each.
const fold = (text: string): string => text.normalize('NFC').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i');
const re = (source: string, flags = 'gu') => new RegExp(source, flags);
const START = String.raw`(?<![\p{L}\d])`;
const END = String.raw`(?![\p{L}\d])`;
const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
/** A short unit stands alone or takes a suffix after an apostrophe ("3 m'lik", not "3 masa"); a long one takes any suffix. */
const UNIT = String.raw`(?:(?:cm|mm|m)(?:['’]\p{L}+)?${END}|(?:santim|milim|metre(?!\s*kare)|meter|centim|millim)\p{L}*)`;
const CURRENCY = String.raw`(?:₺|\$|€|£|(?:y?tl|try|usd|eur)(?!\p{L})|(?:lira|dolar|euro|avro|kuruş)\p{L}*)`;

const AREA = re(String.raw`${START}(${NUMBER})\s*(?:m2|m²|metre\s*kare|sqm|square\s+met(?:er|re)s?)\p{L}*`);
const SIZE = re(String.raw`${START}(${NUMBER}(?:\s*(?:cm|mm|m)?\s*[x×*–-]\s*${NUMBER})*)\s*(${UNIT})|${START}(${NUMBER}(?:\s*[x×]\s*${NUMBER})+)${END}`);
const PRICE = re(String.raw`(?:₺|\$|€|£|${START}(?:y?tl|usd|eur))\s*(${NUMBER})|${START}(${NUMBER})\s*(bin|milyon)?\s*${CURRENCY}`);
const FOREIGN_MONEY = /[$€£]|usd|eur|dolar|avro/u;
/** A length or a price in words ("yüz elli santim", "99 bin", "84 inches", "G340 x D90"): it cannot be compared, so it counts as different. */
const UNREADABLE = re(String.raw`${START}${UNIT}|₺|\$|€|£|${START}(?:y?tl${END}|(?:lira|dolar|euro|avro|kuruş))|\d\s*(?:(?:bin(?:e|i|den|lik)?|inch(?:es)?|feet|foot|ft|yards?)(?!\p{L})|milyon|["″”′]|['’]\s)|\p{L}\d+\s*[x×]|\p{L}\d{3}`, 'u');
/** Numbers that are neither a price nor a size: "%100", "3-4 kişilik", "2700 K". */
const HARMLESS = re(String.raw`%\s*${NUMBER}|${START}${NUMBER}(?:\s*[–-]\s*${NUMBER})?\s*(?:%|[-\s]?(?:kişi|yil|yaş|adet|parça|gün|ay${END}|derece|degree|kelvin|lümen|lumen|person|people|seat|year|piece)\p{L}*|(?:lm|lux|w|v|hz|db|kg|lt|litre)${END})|${START}(?:\d[.,]?\d{3}\s*[–-]\s*)?\d[.,]?\d{3}\s*k${END}`);
const DISCOUNT = /indirim|ucuz|tasarruf|discount|cheaper|(?<!\p{L})off(?!\p{L})/u;
const PRICE_TALK = /(?<!\p{L})(?:fiyat|ücret|tutar|price|cost)/u;

const DIMENSIONS: readonly [Dimension | 'longest' | 'diameter', RegExp][] = [
  ['width', /(?<!\p{L})(?:geniş|en(?:i|inde|li)(?!\p{L})|(?:wide|width)(?!\p{L}))/u],
  ['depth', /(?<!\p{L})(?:derin|(?:deep|depth)(?!\p{L}))/u],
  ['height', /(?<!\p{L})(?:yükse|(?:tall|high|height)(?!\p{L}))/u],
  ['longest', /(?<!\p{L})(?:uzun|boy(?:u|unda|lu)?(?!\p{L})|(?:long|length)(?!\p{L}))/u],
  ['diameter', /(?<!\p{L})(?:çap(?:i|inda|li)?|diameter)(?!\p{L})/u],
];
/** Where the words that belong to one number stop. */
const CLAUSE = /[,;:()]|\d|(?<!\p{L})(?:ve|and)(?!\p{L})/u;

const GAP = /(?<!\p{L})(?:boşlu|mesafe|arasi|araliğ|aralik|uzakli|geçiş|yürüme|(?:gap|clearance|space|distance|between|free|walkway|apart|in front)(?!\p{L}))/u;
const RECOMMENDS = /(?<!\p{L})(?:birak(?:in|iniz)?|olsun|(?:mesafe|boşluk) idealdir|aim for|leave|keep)(?!\p{L})/u;
/** The gap is said to be there: a measurement of the finished design, which nothing here can check. */
const EXISTS = /(?<!\p{L})(?:(?:kal(?:ir|iyor|di|miş|an|acak|makta)|bulun|mevcut|sağl(?:ar|iyor))|(?:var|vardir|is|are|has|have|already)(?!\p{L})|(?:the|its|this|that) \d)|[dt][ae]ki(?!\p{L})/u;

/** Every value a written number can mean: "1.250" is 1250 or 1.25, "1.250,50" only 1250.5. */
function readings(raw: string): number[] {
  const marks = raw.replace(/\d/g, '');
  const whole = Number(raw.replace(/[.,]/g, ''));
  if (marks === '') return [whole];
  const at = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
  const decimal = Number(`${raw.slice(0, at).replace(/[.,]/g, '')}.${raw.slice(at + 1)}`);
  if (marks.length > 1 && new Set(marks).size === 1) return [whole];
  return /^\d{1,3}(?:[.,]\d{3})+$/.test(raw) ? [whole, decimal] : [decimal];
}
const near = (values: readonly number[], facts: readonly number[], tolerance: number) => values.some((v) => facts.some((f) => Math.abs(v - f) <= tolerance + 1e-9));
const decimals = (raw: string) => /[.,](\d{1,2})$/.exec(raw)?.[1]!.length ?? 0;

/** Rounding a true size is no lie: 2.1 m for 2.13 m, else half a centimetre. */
function isLength(raw: string, unit: string, facts: readonly number[]): boolean {
  const scale = /^(?:cm|santim|centi)/u.test(unit) ? 0.01 : /^(?:mm|mili|milli)/u.test(unit) ? 0.001 : 1;
  return near(readings(raw).map((v) => v * scale), facts, scale === 1 && decimals(raw) < 2 && !/[.,]\d{3}$/.test(raw) ? 0.05 : 0.005);
}

const dimensionIn = (words: string) => DIMENSIONS.find(([, pattern]) => pattern.test(words))?.[0];
/** The dimension a number is said to be: named right after it, else right before it, else (no dimension word in the sentence) any of them. */
function valuesFor(size: NonNullable<NoteFacts['size']>, text: string, from: number, to: number): readonly number[] {
  const before = text.slice(0, from).split(CLAUSE).at(-1)!;
  const name = dimensionIn(text.slice(to).split(CLAUSE)[0]!) ?? dimensionIn(before);
  const { width = [], depth = [], height = [] } = size;
  const all = [...width, ...depth, ...height];
  if (name === undefined) return dimensionIn(text) === undefined ? all : [];
  if (name === 'longest') return [Math.max(...all)];
  if (name === 'diameter') return width.filter((w) => near([w], depth, 0.005));
  return size[name] ?? [];
}
/** "210 x 90 x 80": every number is another dimension of the product. */
function isShape(numbers: readonly string[], unit: string, size: NonNullable<NoteFacts['size']>, used: readonly Dimension[] = []): boolean {
  const [first, ...others] = numbers;
  if (first === undefined) return true;
  return (['width', 'depth', 'height'] as const).some((d) => !used.includes(d) && isLength(first, unit, size[d] ?? []) && isShape(others, unit, size, [...used, d]));
}

/** "45 cm between the sofa and the table is ideal": the number stands with a word for a distance, and the sentence recommends it. */
function isDistanceAdvice(text: string, from: number, to: number): boolean {
  const clause = `${text.slice(0, from).split(CLAUSE).at(-1)!} ${text.slice(to).split(CLAUSE)[0]!}`;
  return GAP.test(clause) && RECOMMENDS.test(text) && !EXISTS.test(text) && dimensionIn(text) === undefined;
}

function isTrue(sentence: string, facts: NoteFacts): boolean {
  const text = fold(sentence);
  let rest = text;
  let ok = true;
  /** Checks every match and blanks it out, so that no number is read twice and positions stay those of `text`. */
  const take = (pattern: RegExp, check: (match: RegExpMatchArray, from: number, to: number) => boolean) => {
    for (const m of [...rest.matchAll(pattern)]) {
      if (!check(m, m.index, m.index + m[0].length)) ok = false;
      rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
    }
  };
  take(AREA, (m) => near(readings(m[1]!), facts.areas, decimals(m[1]!) ? 0.05 : 0.5));
  take(SIZE, (m, from, to) => {
    const written = m[1] ?? m[3]!;
    const numbers = written.match(re(NUMBER)) ?? [];
    const shape = /[x×*]/u.test(written);
    const { size } = facts;
    if (size === null) return !shape && isDistanceAdvice(text, from, to);
    if (GAP.test(text)) return false;
    if (shape) return (m[2] ? [m[2]] : ['m', 'cm', 'mm']).some((unit) => isShape(numbers, unit, size));
    return numbers.every((n) => isLength(n, m[2]!, valuesFor(size, text, from, to)));
  });
  const isPrice = (raw: string, times = 1) => near(readings(raw).map((v) => v * times), facts.prices, 0.5);
  take(PRICE, (m) => !FOREIGN_MONEY.test(m[0]) && isPrice(m[1] ?? m[2]!, m[3] === 'bin' ? 1000 : m[3] ? 1_000_000 : 1));
  if (!ok || UNREADABLE.test(rest)) return false;
  take(HARMLESS, (m) => !(m[0].includes('%') && DISCOUNT.test(text)));
  // What is left has no unit: "3 masa" counts something; anything else has to be the price, or a size where a dimension is named.
  take(re(`${START}${NUMBER}`), (m, from, to) => {
    const after = text.slice(to);
    const named = facts.size !== null && dimensionIn(text) !== undefined ? valuesFor(facts.size, text, from, to) : [];
    if (named.length) return ['m', 'cm', 'mm'].some((unit) => isLength(m[0], unit, named));
    const counts = Number(m[0]) <= 20 && /^(?:\s|['’-])?\p{L}{2,}/u.test(after) && dimensionIn(after.split(CLAUSE)[0]!) === undefined;
    return (counts && !PRICE_TALK.test(text)) || isPrice(m[0]);
  });
  return ok;
}

/**
 * The note without the sentences that state a price or a size the facts do not confirm; null when nothing is left. The words of a kept sentence are
 * never changed. It fails closed: a number that cannot be read or assigned counts as wrong, because a missing sentence costs less than a wrong size.
 */
export function truthfulNote(note: string | null, facts: NoteFacts): string | null {
  if (note === null) return null;
  const sentences = sentencesOf(note);
  const kept = sentences.filter((sentence) => isTrue(sentence, facts));
  if (kept.length < sentences.length) sanitizeStats.notesDropped += 1;
  const text = kept.join('').trim();
  return text === '' ? null : text;
}
