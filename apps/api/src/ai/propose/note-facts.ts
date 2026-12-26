import { floorArea, itemDims, roomOpenings, wallsOf, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';
import type { CompactCandidate } from '../candidate-query.types';
import { sentencesOf } from '../sentences';
import { sanitizeStats } from './sanitize';
import { categoryNameTr } from './vocabulary';

/** GENEL-29: what a model-written note may state. Metres, m² and TRY, from the catalogue and the room. */
export interface NoteFacts {
  prices: readonly number[];
  areas: readonly number[];
  /** Sizes of things a sentence can name ("Kanepe"); a sentence that names some of them is compared with those only. */
  named: readonly { name: string; lengths: readonly number[] }[];
  /** Every other size: the product itself, or the room. */
  other: readonly number[];
  /** True for notes that may give advice about distances ("90 cm boşluk bırakın"). */
  advice: boolean;
}

const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const LETTER = String.raw`[\p{L}\d]`;
/** The unit after a number: a short one stands alone or takes a suffix after an apostrophe ("3 m'lik", not "3 masa"), a long one takes any suffix. */
const LENGTH_UNIT = String.raw`(?:(?:cm|mm|m)(?:['’]\p{L}+)?(?!${LETTER})|(?:santimetre|santim|milimetre|metre|centimet(?:er|re)|millimet(?:er|re)|meter)(?!kare|\s*kare)\p{L}*)`;
const WORD_NUMBER = String.raw`(?:bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on|yarım|buçuk|one|two|three|four|five|six|half)`;
const CURRENCY_WORD = String.raw`(?:₺|\$|€|£|(?:y?tl|try|usd|eur)(?!\p{L})|(?:türk\s+)?liras?\p{L}*|(?:dolar|euro|avro|kuruş)\p{L}*)`;
const re = (source: string, flags = 'giu') => new RegExp(source, flags);

const AREA = re(String.raw`(?<!${LETTER})(${NUMBER})\s*(?:m2|m²|metre\s*kare|metrekare|sqm|square\s+met(?:er|re)s?)\p{L}*`);
const LENGTHS = re(String.raw`(?<!${LETTER})(${NUMBER}(?:\s*(?:cm|mm|m)?\s*[x×*–-]\s*${NUMBER})*)\s*(${LENGTH_UNIT})`);
const BARE_SIZE = re(String.raw`(?<!${LETTER})${NUMBER}(?:\s*[x×]\s*${NUMBER})+(?!${LETTER})`);
const WORD_LENGTH = re(String.raw`(?<!\p{L})${WORD_NUMBER}\s+${LENGTH_UNIT}`);
const PRICE = re(String.raw`(?:₺|\$|€|£|(?<!\p{L})(?:y?tl|usd|eur))\s*(${NUMBER})|(?<!${LETTER})(${NUMBER})\s*(bin|milyon)?\s*(${CURRENCY_WORD})`);
const FOREIGN = /[$€£]|usd|eur|dolar|avro/iu;
const PRICE_LEFT = re(String.raw`₺|\$|€|£|(?<!\p{L})(?:y?tl(?!\p{L})|liras?\p{L}*|(?:dolar|euro|avro|kuruş)\p{L}*)`, 'iu');
/** "Fiyatı sadece 99": a number in a sentence about the price needs no currency to be one. */
const PRICE_TALK = /(?<!\p{L})(?:fiyat|ücret|tutar|price|cost)/iu;
const GROUPED = /(?<![\d.,])\d{1,3}(?:[.,]\d{3})+(?![\d.,]*\d)/gu;
const OTHER_MEASURE = re(String.raw`(?<!${LETTER})${NUMBER}(?:\s*[-–]\s*${NUMBER})?\s*(?:K|lm|lux|W|%)(?!${LETTER})`);

const ADVICE = /(?<!\p{L})(?:bırak(?:ın|ıl|mak|ma|$)|tut(?:un|ul|mak)|koru|as(?:ın|ıl|mak)|çek(?:in|il|mek)|kaydır|yerleştir|konumlandır|koy|öner|en az|kalsın|olmalı|gerek|keep|leave (?!s)|allow|hang|place|move|pull|mount|shift|at least|should|recommend)/iu;
/** What follows the number of a size, not of a distance ("genişliğinde", "wide", "metrelik kanepe"). */
const SIZE_AFTER = /^\s*(?:geniş|derin|uzun|boy|çap|ölçü|eni?(?!\p{L})|en(?:inde|li)|wide|width|deep|depth|long|length|tall|yüksekliğ?i)/iu;
const ROOM = /(?<!\p{L})(?:oda|duvar|pencere|kapı|tavan|zemin|salon|room|wall|window|door|ceiling|floor)/iu;

/** Every value a written number can mean: "1.250" is 1250 or 1.25, "1.250,50" only 1250.5. */
function readings(raw: string): number[] {
  const marks = raw.replace(/\d/g, '');
  const whole = Number(raw.replace(/[.,]/g, ''));
  if (marks === '') return [whole];
  const at = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
  const decimal = Number(`${raw.slice(0, at).replace(/[.,]/g, '')}.${raw.slice(at + 1)}`);
  const grouped = /^\d{1,3}(?:[.,]\d{3})+$/.test(raw);
  return marks.length > 1 && new Set(marks).size === 1 ? [whole] : grouped ? [whole, decimal] : [decimal];
}
const near = (values: readonly number[], facts: readonly number[], tolerance: number) => values.some((v) => facts.some((f) => Math.abs(v - f) <= tolerance + 1e-9));
const decimals = (raw: string) => /[.,](\d{1,2})$/.exec(raw)?.[1]!.length ?? 0;

/** Rounding a true size is no lie: 2.1 m and 2 m for 2.13 m and 2.04 m, half a centimetre in every smaller unit. */
function isLength(raw: string, unit: string, facts: readonly number[]): boolean {
  const u = unit.toLocaleLowerCase('tr-TR');
  const scale = /^(?:cm|santim|centi)/u.test(u) ? 0.01 : /^(?:mm|mili|milli)/u.test(u) ? 0.001 : 1;
  return near(readings(raw).map((v) => v * scale), facts, scale === 1 && decimals(raw) < 2 && !/[.,]\d{3}$/.test(raw) ? 0.05 : 0.005);
}

const fold = (text: string) => text.toLocaleLowerCase('tr-TR');
/** "Kitaplık" is also "kitaplığın": the last letter of a name that may soften is left out. */
const stem = (name: string) => fold(name).replace(/[kçtp]$/u, '');

function isTrue(sentence: string, facts: NoteFacts): boolean {
  const lower = fold(sentence);
  const named = facts.named.filter((n) => n.name !== '' && new RegExp(String.raw`(?<!\p{L})${stem(n.name).replace(/[^\p{L}\s]/gu, '.')}`, 'u').test(lower));
  const lengths = named.length ? [...named.flatMap((n) => n.lengths), ...(ROOM.test(lower) ? facts.other : [])] : [...facts.named.flatMap((n) => n.lengths), ...facts.other];
  const advice = facts.advice && ADVICE.test(lower);
  const numbersOf = (text: string) => text.match(re(NUMBER)) ?? [];
  let ok = true;
  let rest = sentence;
  /** Takes every match out of the rest, so no number is read twice. */
  const take = (pattern: RegExp, check: (match: RegExpMatchArray, after: string) => boolean) => {
    for (const match of [...rest.matchAll(pattern)]) ok &&= check(match, rest.slice(match.index + match[0].length));
    rest = rest.replace(pattern, ' | ');
  };
  take(AREA, (m) => near(readings(m[1]!), facts.areas, decimals(m[1]!) ? 0.05 : 0.5));
  take(LENGTHS, (m, after) => {
    const numbers = numbersOf(m[1]!);
    return numbers.every((n) => isLength(n, m[2]!, lengths))
      || (advice && !/[x×*]/u.test(m[1]!) && !/lik/iu.test(m[2]!) && !SIZE_AFTER.test(after));
  });
  take(BARE_SIZE, (m) => ['m', 'cm', 'mm'].some((unit) => numbersOf(m[0]).every((n) => isLength(n, unit, lengths))));
  take(WORD_LENGTH, (_m, after) => advice && !SIZE_AFTER.test(after));
  const isPrice = (raw: string, times = 1) => near(readings(raw).map((v) => v * times), facts.prices, 0.5);
  take(PRICE, (m) => !FOREIGN.test(m[0]) && isPrice(m[1] ?? m[2]!, /bin/iu.test(m[3] ?? '') ? 1000 : m[3] ? 1_000_000 : 1));
  if (PRICE_LEFT.test(rest)) return false;
  take(OTHER_MEASURE, () => true);
  take(PRICE_TALK.test(rest) ? re(NUMBER) : GROUPED, (m) => isPrice(m[0]));
  return ok;
}

/**
 * The note without the sentences that state a price or a size the facts do not hold; null when nothing is left. The words of a kept sentence are never
 * changed. A price or a length that cannot be read ("iki metre", "yüz lira") counts as different.
 */
export function truthfulNote(note: string | null, facts: NoteFacts): string | null {
  if (note === null) return null;
  const sentences = sentencesOf(note);
  const kept = sentences.filter((sentence) => isTrue(sentence, facts));
  if (kept.length < sentences.length) sanitizeStats.notesDropped += 1;
  const text = kept.join('').trim();
  return text === '' ? null : text;
}

/** The facts of one chosen product, at the price of the chosen variant. */
export function productFacts(c: CompactCandidate, unitPrice: number): NoteFacts {
  if (c.kind === 'SURFACE') return { prices: [unitPrice], areas: c.coverageM2PerLitre === null ? [] : [c.coverageM2PerLitre], named: [], other: c.repeatM, advice: false };
  return { prices: [unitPrice], areas: [c.dimsM[0] * c.dimsM[1]], named: [], other: [...c.dimsM, ...(c.opening?.frameSizeM ?? [])], advice: false };
}

/** The facts of a room and of what stands in it; prices only where the caller gives them. */
export function roomFacts(room: RoomDocument, items: readonly PlacedItem[], dims: ReadonlyMap<string, ProductDims>, over: Partial<NoteFacts> = {}): NoteFacts {
  const xs = room.floorPolygon.map((p) => p[0]);
  const zs = room.floorPolygon.map((p) => p[1]);
  return {
    prices: [], areas: [floorArea(room)], advice: true,
    named: items.flatMap((item) => {
      const d = itemDims(item, dims);
      return d ? [{ name: d.categorySlug ? categoryNameTr(d.categorySlug) : '', lengths: [d.width, d.depth, d.height] }] : [];
    }),
    other: [
      Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs), room.ceilingHeight, ...wallsOf(room.floorPolygon).map((w) => w.length),
      ...roomOpenings(room).flatMap((o) => [o.width, o.height, o.sillHeight]),
    ],
    ...over,
  };
}
