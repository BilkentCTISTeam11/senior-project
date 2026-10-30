/**
 * CV2-05v-5: pure option labels, prices and names of family variants (wave 2 spec, section 8). No I/O.
 *
 * A "family" is an anchor model plus its siblings (the same article in another colour, material, size or mount). For every member
 * this module derives the public option label, the axis (which of colour, material, size the label expresses), the swatch colour,
 * the facet token, the material keys and two flags: `photoChip` (no word label tells the member apart, so the UI shows its own
 * first photo, label `Seçenek <n>`) and `held` (even a photo cannot tell it apart: its first image equals an earlier member's).
 * The anchor is never a photo chip and never held.
 *
 * Inputs are private (ABO names, listing facts); outputs are public (labels, hex, tokens) and contain no source text.
 * Everything is deterministic: members are ordered anchor first, then by `byteCompare(modelId)`, and `sortOrder`/ordinals are
 * computed over the WHOLE family passed in, so a later partial attach yields the same labels.
 */
import { z } from 'zod';
import colourDictionarySource from './data/colour-dictionary-tr.json';
import materialDictionarySource from './data/material-dictionary.json';
import { byteCompare } from './identity';
import { stripBrandTokens } from './names';
import { MAX_FAMILY_MEMBERS } from './selection-r4';
import { seedSlug } from './slug';

/* ------------------------------------------------------------------ types */

/** The eight picker axis values (`FamilyAxis` in the API without a future `MOUNT`). */
export const VARIANT_AXES = [
  'COLOUR',
  'SIZE',
  'COLOUR_SIZE',
  'OTHER',
  'MATERIAL',
  'COLOUR_MATERIAL',
  'MATERIAL_SIZE',
  'COLOUR_MATERIAL_SIZE',
] as const;
export type VariantAxis = (typeof VARIANT_AXES)[number];
export interface VariantAxisFlags {
  colour: boolean;
  material: boolean;
  size: boolean;
}
export function variantAxisFromFlags(flags: VariantAxisFlags): VariantAxis {
  const name = [
    flags.colour ? 'COLOUR' : '',
    flags.material ? 'MATERIAL' : '',
    flags.size ? 'SIZE' : '',
  ]
    .filter(Boolean)
    .join('_');
  return name === '' ? 'OTHER' : (name as VariantAxis);
}
export function variantAxisFlags(axis: VariantAxis): VariantAxisFlags {
  return {
    colour: axis.includes('COLOUR'),
    material: axis.includes('MATERIAL'),
    size: axis.includes('SIZE'),
  };
}

export type VariantMount = 'floor' | 'wall' | 'ceiling' | 'surface';
export interface VariantDims {
  /** Metres, the final measured bounds (x width, y height, z depth of the glTF). */
  width: number;
  depth: number;
  height: number;
}
/** The eight ABO listing fields the labels read (English-tagged value, else the first); anything else is never used. */
export interface ListingFacts {
  color?: string | null;
  color_code?: string | null;
  material?: string | null;
  fabric_type?: string | null;
  finish_type?: string | null;
  pattern?: string | null;
  style?: string | null;
  item_shape?: string | null;
}
export const LISTING_FACT_FIELDS = [
  'color',
  'color_code',
  'material',
  'fabric_type',
  'finish_type',
  'pattern',
  'style',
  'item_shape',
] as const;

export interface FamilyMemberSource {
  modelId: string;
  /** The ABO name (private; never published). */
  privateName: string;
  listing: ListingFacts;
  dims: VariantDims;
  /** The pinned import mount of this member. */
  mount: VariantMount;
  /** sha256 of the member's first image; two members with the same value show the same photo. */
  firstImageSha256: string;
}
export interface FamilyOption {
  modelId: string;
  /** 0 for the anchor, then the position by `byteCompare(modelId)` over the whole family. */
  sortOrder: number;
  label: string;
  axis: VariantAxis;
  /** Lower-case `#rrggbb`, only when the axis carries a colour and the member has a word-label colour. */
  colourHex: string | null;
  /** A token of seed/catalog.json for `Product.colours`, or null. */
  facetToken: string | null;
  materialKeys: string[];
  photoChip: boolean;
  /** Not attachable now: even its first photo equals an earlier member's (`label_indistinguishable`). */
  held: boolean;
  /** The mount phrase of a member whose mount differs from the anchor's; a photo chip carries it in its label too (`Seçenek n · Duvara monte`). */
  mountPhrase: string | null;
  notes: string[];
  /** Listing values no dictionary word matched (private report only). */
  unmapped: { colour: string[]; material: string[] };
}
export interface FamilyOptionSet {
  options: Map<string, FamilyOption>;
  /** Which dimensions vary inside the family. */
  varying: { colour: boolean; material: boolean; size: boolean; mount: boolean };
  /** The family axis of the word-label members (OTHER when nothing varies or only the mount does). */
  axis: VariantAxis;
}

/* -------------------------------------------------------------- dictionaries */

const ColourDictionarySchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string(),
  note: z.string(),
  entries: z
    .array(
      z.strictObject({
        words: z.array(z.string().regex(/^[a-z]+( [a-z]+){0,2}$/)).min(1),
        listingOnlyWords: z.array(z.string().regex(/^[a-z]+( [a-z]+){0,2}$/)).optional(),
        tr: z.string().min(1).max(30),
        hex: z.string().regex(/^#[0-9a-f]{6}$/),
        facet: z.string().nullable(),
        nearest: z.boolean().optional(),
      }),
    )
    .min(1),
});
const MaterialDictionarySchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string(),
  note: z.string(),
  entries: z
    .array(
      z.strictObject({
        key: z.string().regex(/^[a-z_]+$/),
        tr: z.string().min(1).max(30),
        en: z.string().min(1).max(30),
        words: z.array(z.string().regex(/^[a-z]+( [a-z]+)*$/)).min(1),
        kind: z.enum(['textile', 'generic', 'fallback']).optional(),
      }),
    )
    .min(1),
});
export const COLOUR_DICTIONARY = ColourDictionarySchema.parse(colourDictionarySource);
export const MATERIAL_DICTIONARY = MaterialDictionarySchema.parse(materialDictionarySource);

type ColourEntry = (typeof COLOUR_DICTIONARY.entries)[number];
const COLOUR_ENTRIES = COLOUR_DICTIONARY.entries;
/** phrase -> entry index; `listingOnly` words are matched only in listing colour fields. */
const COLOUR_PHRASES = new Map<string, number>();
const COLOUR_LISTING_PHRASES = new Map<string, number>();
COLOUR_ENTRIES.forEach((entry, index) => {
  for (const word of entry.words) COLOUR_PHRASES.set(word, index);
  for (const word of entry.listingOnlyWords ?? []) COLOUR_LISTING_PHRASES.set(word, index);
});
const COLOUR_ENTRY_BY_LABEL = new Map(COLOUR_ENTRIES.map((entry, index) => [entry.tr, index]));
const MATERIAL_BY_KEY = new Map(MATERIAL_DICTIONARY.entries.map((entry) => [entry.key, entry]));

/** Turkish label of a material key (`lang` tr, default) or the English one. */
export function materialLabel(key: string, lang: 'tr' | 'en' = 'tr'): string {
  const entry = MATERIAL_BY_KEY.get(key);
  if (!entry) throw new Error('material_key_unknown');
  return lang === 'en' ? entry.en : entry.tr;
}

/** Turkish mount phrase of a member whose mount differs from its anchor's (owner Q9). */
export const MOUNT_PHRASE_TR: Readonly<Record<VariantMount, string>> = Object.freeze({
  floor: 'Zemin',
  wall: 'Duvara monte',
  ceiling: 'Tavana monte',
  surface: 'Yüzey üstü',
});
const ORDINAL_OPTION_LABEL = new RegExp(
  `^Seçenek [1-9][0-9]*(?: · (?:${Object.values(MOUNT_PHRASE_TR).join('|')}))?$`,
  'u',
);

/** All facet tokens the colour dictionary can produce (checked against seed/catalog.json in the tests). */
export const COLOUR_FACET_TOKENS: readonly string[] = [
  ...new Set(COLOUR_ENTRIES.flatMap((entry) => (entry.facet === null ? [] : [entry.facet]))),
].sort(byteCompare);

/* ------------------------------------------------------------ text helpers */

const foldText = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
/**
 * Lower-case ASCII word tokens (digits are split off: "grey2" is not a colour; brand names are removed first) with the index of the list segment they belong to: `,`, `;`, `/`, `&`, `+` and the words `and`/`with` separate
 * segments, so a colour phrase never spans two list items ("Blue, Gray" is two colours, not "blue gray").
 */
function segmentedTokens(value: string): Array<{ token: string; segment: number }> {
  const out: Array<{ token: string; segment: number }> = [];
  let segment = 0;
  foldText(stripBrandTokens(value))
    .split(/([,;/&+]|\band\b|\bwith\b)/u)
    .forEach((chunk) => {
      if (/^([,;/&+]|and|with)$/u.test(chunk)) {
        segment += 1;
        return;
      }
      for (const token of chunk.match(/[a-z]+/g) ?? []) out.push({ token, segment });
    });
  return out;
}
const lowerFirstTr = (value: string): string =>
  value === '' ? value : value.charAt(0).toLocaleLowerCase('tr-TR') + value.slice(1);

/* ----------------------------------------------------------------- colour */

interface ColourPart {
  /** Canonical key: equal keys are the same colour. */
  key: string;
  label: string;
  hex: string;
  facet: string | null;
}
interface ColourMatchResult {
  parts: ColourPart[];
  /** Token indexes consumed by colour words (so the material pass can skip them). */
  consumed: Set<number>;
}
const MODIFIERS: Readonly<Record<string, { tr: string; mixWith: string; amount: number }>> = {
  dark: { tr: 'Koyu', mixWith: '#000000', amount: 0.3 },
  deep: { tr: 'Koyu', mixWith: '#000000', amount: 0.3 },
  light: { tr: 'Açık', mixWith: '#ffffff', amount: 0.4 },
  pale: { tr: 'Açık', mixWith: '#ffffff', amount: 0.4 },
};
function mixHex(base: string, other: string, amount: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  const part = (at: number) => {
    const value = Math.round(channel(base, at) * (1 - amount) + channel(other, at) * amount);
    return value.toString(16).padStart(2, '0');
  };
  return `#${part(1)}${part(3)}${part(5)}`;
}
function colourPartOf(entry: ColourEntry, index: number, modifier: string | null): ColourPart {
  if (modifier === null) {
    return { key: entry.tr, label: entry.tr, hex: entry.hex, facet: entry.facet };
  }
  const m = MODIFIERS[modifier]!;
  const label = `${m.tr} ${lowerFirstTr(entry.tr)}`;
  // "dark medium grey" reads like the explicit "Koyu gri": the explicit entry wins, so one label is one colour
  const explicit = COLOUR_ENTRY_BY_LABEL.get(label);
  if (explicit !== undefined) return colourPartOf(COLOUR_ENTRIES[explicit]!, explicit, null);
  return {
    // the label is the identity of a colour: two spellings that read the same are the same colour
    key: label,
    label,
    hex: mixHex(entry.hex, m.mixWith, m.amount),
    facet: entry.facet,
  };
}

/**
 * Colour words of a text. Longest phrase first (up to three words); a `dark|deep|light|pale` word in front of a colour word
 * that has no explicit phrase becomes `Koyu|Açık <colour>`. At most three distinct colours are kept (`Siyah / Beyaz`).
 * `listing` also enables the listing-only words (`wood`, `multi`, ...).
 */
export function matchColours(text: string, listing: boolean): ColourMatchResult {
  const seg = segmentedTokens(text);
  const tokens = seg.map((t) => t.token);
  const parts: ColourPart[] = [];
  const consumed = new Set<number>();
  const lookup = (from: number): { index: number; length: number } | null => {
    for (let n = Math.min(3, tokens.length - from); n >= 1; n--) {
      if (seg[from + n - 1]!.segment !== seg[from]!.segment) continue;
      const phrase = tokens.slice(from, from + n).join(' ');
      const hit =
        COLOUR_PHRASES.get(phrase) ?? (listing ? COLOUR_LISTING_PHRASES.get(phrase) : undefined);
      if (hit !== undefined) return { index: hit, length: n };
    }
    return null;
  };
  let i = 0;
  while (i < tokens.length) {
    const direct = lookup(i);
    if (direct) {
      parts.push(colourPartOf(COLOUR_ENTRIES[direct.index]!, direct.index, null));
      for (let k = 0; k < direct.length; k++) consumed.add(i + k);
      i += direct.length;
      continue;
    }
    const modifier = tokens[i]!;
    if (Object.hasOwn(MODIFIERS, modifier)) {
      const next = lookup(i + 1);
      if (next) {
        parts.push(colourPartOf(COLOUR_ENTRIES[next.index]!, next.index, modifier));
        for (let k = 0; k <= next.length; k++) consumed.add(i + k);
        i += next.length + 1;
        continue;
      }
    }
    i += 1;
  }
  const distinct: ColourPart[] = [];
  for (const part of parts) if (!distinct.some((p) => p.key === part.key)) distinct.push(part);
  return { parts: distinct.slice(0, MAX_COLOURS), consumed };
}

const MAX_COLOURS = 3;
const COLOUR_NEAREST_MAX_DISTANCE = 60;
/** `#rrggbb` (ABO `color_code`) named by the nearest dictionary colour; null when none is close. */
export function nearestColourPart(hex: string): ColourPart | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  const rgb = (value: string) =>
    [0, 2, 4].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
  const target = rgb(match[1]!);
  let best: { index: number; distance: number } | null = null;
  COLOUR_ENTRIES.forEach((entry, index) => {
    if (entry.nearest === false) return;
    const c = rgb(entry.hex.slice(1));
    const distance = Math.hypot(c[0]! - target[0]!, c[1]! - target[1]!, c[2]! - target[2]!);
    if (best === null || distance < best.distance) best = { index, distance };
  });
  const found = best as { index: number; distance: number } | null;
  return found !== null && found.distance <= COLOUR_NEAREST_MAX_DISTANCE
    ? colourPartOf(COLOUR_ENTRIES[found.index]!, found.index, null)
    : null;
}

const colourKeyOf = (parts: readonly ColourPart[]): string | null =>
  parts.length === 0 ? null : parts.map((p) => p.key).join('+');

/* --------------------------------------------------------------- material */

interface MaterialMatch {
  keys: string[];
}
const MATERIAL_WORD_ROWS = MATERIAL_DICTIONARY.entries.flatMap((entry) =>
  entry.words.map((word) => ({ key: entry.key, tokens: word.split(' ') })),
);
const MATERIAL_SUFFIX_MAX = 4;
/** A dictionary word matches a text token when equal, or when it is the start of the token with at most 4 more letters. */
function wordMatches(word: string, token: string): boolean {
  if (word === token) return true;
  return (
    word.length >= 4 && token.startsWith(word) && token.length - word.length <= MATERIAL_SUFFIX_MAX
  );
}
/**
 * Material keys of a text (at most the two first distinct matches). Phrases win over single words, then the longer word.
 * A generic `fabric` is dropped when a specific textile matched; `foam` only counts when nothing else matched.
 */
export function matchMaterials(text: string, skip: ReadonlySet<number> = new Set()): MaterialMatch {
  const tokens = segmentedTokens(text).map((t) => t.token);
  const keys: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (skip.has(i)) {
      i += 1;
      continue;
    }
    let best: { key: string; length: number; weight: number } | null = null;
    for (const row of MATERIAL_WORD_ROWS) {
      if (i + row.tokens.length > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < row.tokens.length; k++) {
        const token = tokens[i + k]!;
        const word = row.tokens[k]!;
        const last = k === row.tokens.length - 1;
        if (skip.has(i + k) || !(last ? wordMatches(word, token) : word === token)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const weight = row.tokens.join(' ').length;
      if (
        best === null ||
        row.tokens.length > best.length ||
        (row.tokens.length === best.length && weight > best.weight)
      ) {
        best = { key: row.key, length: row.tokens.length, weight };
      }
    }
    if (best) {
      if (!keys.includes(best.key)) keys.push(best.key);
      i += best.length;
    } else i += 1;
  }
  const kindOf = (key: string) => MATERIAL_BY_KEY.get(key)?.kind;
  let result = keys;
  if (result.some((k) => kindOf(k) === 'textile'))
    result = result.filter((k) => kindOf(k) !== 'generic');
  if (result.some((k) => kindOf(k) !== 'fallback'))
    result = result.filter((k) => kindOf(k) !== 'fallback');
  return { keys: result.slice(0, 2) };
}
const materialKeyOf = (keys: readonly string[]): string | null =>
  keys.length === 0 ? null : keys.join('+');
const materialLongLabel = (keys: readonly string[]): string =>
  keys.map((k) => materialLabel(k)).join(' / ');
const materialShortLabel = (keys: readonly string[]): string => materialLabel(keys[0]!);

/* ------------------------------------------------------------------- size */

export interface SizePart {
  key: string;
  label: string;
  /** Shorter form used when the whole label would exceed 40 characters. */
  short: string;
}
const CM_PER = { cm: 1, mm: 0.1, in: 2.54, ft: 30.48 } as const;
// Letter units end at a word boundary, so "2 Ink Blue", "3 Individual" and "5 inside" are not sizes. The lookahead excludes every
// letter except `x` (the dimension separator) and `x` counts only when a number follows, so "10cmx20cm" reads as 10 x 20 cm
// (05v-5 review, fixed in 05v-6b) while "4 inx" or "5 cmx" are not sizes.
const UNIT = String.raw`((?:cm|mm|inches|inch|in|ft|feet|foot)(?![a-wyz]|x(?!\s*\d))|"|”|″|''|')`;
const NUM = String.raw`(\d+(?:\.\d+)?)`;
const DIM_CHAIN = new RegExp(
  String.raw`(?<![\d.])${NUM}\s*${UNIT}?\s*(?:[whdl](?![a-z]))?(?:\s*(?:x|×|by)\s*${NUM}\s*${UNIT}?\s*(?:[whdl](?![a-z]))?){0,2}`,
  'giu',
);
const DIM_PART = new RegExp(String.raw`${NUM}\s*${UNIT}?`, 'giu');
function unitOf(raw: string | undefined): keyof typeof CM_PER | null {
  if (!raw) return null;
  const u = raw.toLowerCase();
  if (u === 'cm') return 'cm';
  if (u === 'mm') return 'mm';
  if (u === 'ft' || u === 'feet' || u === 'foot' || u === "'") return 'ft';
  return 'in';
}
const WORD_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};
const NAMED_SIZES: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /\b(?:xx|2x)[- ]?large\b/u, label: 'Çok çok büyük' },
  { re: /\b(?:x|extra)[- ]?large\b/u, label: 'Çok büyük' },
  { re: /\blarge\b/u, label: 'Büyük' },
  { re: /\bmedium\b/u, label: 'Orta' },
  { re: /\bsmall\b/u, label: 'Küçük' },
  { re: /\bqueen\b/u, label: 'Queen' },
  { re: /\bking\b/u, label: 'King' },
  { re: /\btwin\b/u, label: 'Tek kişilik' },
];
/**
 * A size expressed in a name fragment: dimensions with a unit (inches, feet and millimetres are converted to whole centimetres),
 * seat counts, `set of N`, `N-pack`, or a size word. Null when the text has none.
 */
export function parseSizeText(text: string): SizePart | null {
  // 5'3" is five feet three inches: fold it into inches before the chains are read.
  const lower = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(
      /(\d+)\s*'\s*(\d+(?:\.\d+)?)\s*(?:"|”|″|'')/gu,
      (_m, feet: string, inches: string) => `${Number(feet) * 12 + Number(inches)} in`,
    );
  for (const chain of lower.matchAll(DIM_CHAIN)) {
    const parts = [...chain[0].matchAll(DIM_PART)];
    const units = parts.map((p) => unitOf(p[2]));
    if (units.every((u) => u === null)) continue;
    const fallback = [...units].reverse().find((u) => u !== null) ?? null;
    const values = parts.map((p, k) => {
      const unit = units[k] ?? fallback;
      return unit === null ? NaN : Math.round(Number(p[1]) * CM_PER[unit]);
    });
    if (values.some((v) => !Number.isFinite(v) || v <= 0)) continue;
    return {
      key: `d:${values.join('x')}`,
      label: `${values.join(' × ')} cm`,
      short: `${values.join('×')} cm`,
    };
  }
  const seats = /\b(\d+|one|two|three|four|five|six|seven|eight)[- ]?seat(?:er|s)?\b/u.exec(lower);
  if (seats) {
    const n = WORD_NUMBERS[seats[1]!] ?? Number(seats[1]);
    if (n >= 1 && n <= 12) return { key: `s:${n}`, label: `${n} kişilik`, short: `${n} kişilik` };
  }
  const set = /\bset of (\d+)\b/u.exec(lower);
  if (set && Number(set[1]) > 0) {
    return { key: `p:${set[1]}`, label: `${set[1]} parçalı set`, short: `${set[1]} parça` };
  }
  const pack = /\b(?:pack of (\d+)|(\d+)[- ]?(?:pack|pcs?|pieces?|count))\b/u.exec(lower);
  const packCount = Number(pack?.[1] ?? pack?.[2]);
  if (pack && packCount > 0) {
    return { key: `p:${packCount}`, label: `${packCount} adet`, short: `${packCount} adet` };
  }
  for (const named of NAMED_SIZES)
    if (named.re.test(lower))
      return { key: `n:${named.label}`, label: named.label, short: named.label };
  return null;
}

const SIZE_TOLERANCE = 0.05;
/** True when any of the three extents differs from the reference by more than 5%. */
export function dimsDiffer(a: VariantDims, reference: VariantDims): boolean {
  const pairs: Array<[number, number]> = [
    [a.width, reference.width],
    [a.depth, reference.depth],
    [a.height, reference.height],
  ];
  return pairs.some(([x, y]) => Math.abs(x - y) > SIZE_TOLERANCE * y);
}
/** `87 × 77 × 90 cm` (width × depth × height in whole centimetres). */
export function measuredSizePart(dims: VariantDims): SizePart {
  const cm = [dims.width, dims.depth, dims.height].map((v) => Math.round(v * 100));
  return { key: `m:${cm.join('x')}`, label: `${cm.join(' × ')} cm`, short: `${cm.join('×')} cm` };
}

/* ------------------------------------------------------------ name tails */

const BRAND_PREFIX =
  /^(?:amazon\s*(?:brand|basics)|marque\s+amazon|marca\s+amazon|amazon)\s*[-–—:]?\s*/iu;
const fragmentKey = (fragment: string): string =>
  fragment.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
/** Comma fragments of a name (brand prefix removed, whitespace collapsed, empty ones dropped). */
export function nameFragments(name: string): string[] {
  return name
    .normalize('NFKC')
    .replace(BRAND_PREFIX, '')
    .split(',')
    .map((fragment) => fragment.replace(/\s+/gu, ' ').trim())
    .filter((fragment) => fragment !== '');
}

/* --------------------------------------------------------------- labels */

export const OPTION_LABEL_MAX = 40;
const PART_SEPARATOR = ' · ';
const ANCHOR_DEFAULT_LABEL = 'Standart';
/**
 * True for the photo-chip fallback label `Seçenek <n>`, or `Seçenek <n> · <mount phrase>` for a photo-chip member whose mount differs
 * from its anchor's (05v-6b; owner Q9: the mount phrase is part of the label). The API marks such a member `chip: 'photo'`; its
 * `isOrdinalLabel` (apps/api/src/catalog/product-families.ts) must accept exactly the same set (parity test).
 */
export const isOrdinalOptionLabel = (label: string): boolean => ORDINAL_OPTION_LABEL.test(label);
/**
 * A duplicate among the final labels of a family is a bug, not data: the plan stops with `variant_label_collision`. The planner
 * also passes the labels of members that are already attached.
 */
export function assertDistinctOptionLabels(labels: readonly string[]): void {
  if (new Set(labels).size !== labels.length) throw new Error('variant_label_collision');
}
export const ordinalLabel = (sortOrder: number, mountPhrase: string | null = null): string =>
  mountPhrase === null
    ? `Seçenek ${sortOrder}`
    : `Seçenek ${sortOrder}${PART_SEPARATOR}${mountPhrase}`;
const FORBIDDEN_LABEL_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const NON_ASCII_SPACE = /[^\P{Zs} ]/u;
/** The label rules of the database CHECK, restated (1..40 code points, trimmed, NFC, no invisible characters). */
export function isValidOptionLabel(label: string): boolean {
  const length = [...label].length;
  return (
    length >= 1 &&
    length <= OPTION_LABEL_MAX &&
    label === label.replace(/^ +| +$/gu, '') &&
    label === label.normalize('NFC') &&
    !FORBIDDEN_LABEL_CHARS.test(label) &&
    !NON_ASCII_SPACE.test(label)
  );
}

interface MemberFacts {
  source: FamilyMemberSource;
  sortOrder: number;
  colourByListing: ColourPart[];
  colourByCode: ColourPart[];
  colourByName: ColourPart[];
  colour: ColourPart[];
  materialKeys: string[];
  size: SizePart | null;
  mountPhrase: string | null;
  unmapped: { colour: string[]; material: string[] };
}

/**
 * Listing `material` values that are not a material: 689 of the 695 listings whose material is exactly "stone" belong to the
 * Stone & Beam brand (a colour name, on rugs and sofas alike), so a bare "stone" field is ignored (a name tail still counts).
 */
const BRAND_ARTEFACT_MATERIALS: ReadonlySet<string> = new Set(['stone']);

const cleanToken = (value: string): string =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().slice(0, 60);

/** Distinct non-null colour keys a source yields (its separating power). */
const separation = (lists: Array<ColourPart[]>): number =>
  new Set(lists.map((parts) => colourKeyOf(parts)).filter((k): k is string => k !== null)).size;
/** The listing colour (colour field, else the colour code) comes first (owner instruction), then the name tail; the best-separating source wins, ties by this order. */
export const COLOUR_SOURCE_ORDER = ['listing', 'name', 'code'] as const;

/**
 * Option labels of one family. `members` is the WHOLE frozen family (anchor included); `anchorModelId` names the anchor.
 * Pure and deterministic: input order does not matter.
 */
export function deriveFamilyOptionSet(
  members: readonly FamilyMemberSource[],
  anchorModelId: string,
): FamilyOptionSet {
  if (members.length === 0) throw new Error('family_empty');
  if (members.length > MAX_FAMILY_MEMBERS) throw new Error('family_too_large');
  if (new Set(members.map((m) => m.modelId)).size !== members.length)
    throw new Error('family_duplicate_member');
  const anchor = members.find((m) => m.modelId === anchorModelId);
  if (!anchor) throw new Error('family_anchor_missing');
  const ordered = [
    anchor,
    ...members.filter((m) => m !== anchor).sort((a, b) => byteCompare(a.modelId, b.modelId)),
  ];
  for (const m of ordered) {
    const finite = [m.dims.width, m.dims.depth, m.dims.height].every(
      (v) => Number.isFinite(v) && v > 0,
    );
    if (!finite) throw new Error('family_dims_invalid');
  }

  // Name tails: the comma fragments that are not shared by every member.
  const fragments = ordered.map((m) => nameFragments(m.privateName));
  const common = fragments
    .map((list) => new Set(list.map(fragmentKey)))
    .reduce((acc, set) => new Set([...acc].filter((k) => set.has(k))));
  const tails = fragments.map((list) =>
    list.filter((f) => !common.has(fragmentKey(f))).join(' , '),
  );

  const facts: MemberFacts[] = ordered.map((source, index) => {
    const unmapped = { colour: [] as string[], material: [] as string[] };
    const listing = source.listing;
    const colourField = listing.color?.trim() ? listing.color : null;
    const byField = colourField ? matchColours(colourField, true).parts : [];
    if (colourField && byField.length === 0) unmapped.colour.push(cleanToken(colourField));
    const codeField = listing.color_code?.trim() ? listing.color_code : null;
    const nearest = codeField ? nearestColourPart(codeField) : null;
    const byCode = nearest ? [nearest] : [];
    const colourName = matchColours(tails[index]!, false);
    // Material: listing material, else fabric_type, else the name tail without the colour words.
    let materialKeys: string[] = [];
    for (const field of [listing.material, listing.fabric_type]) {
      if (materialKeys.length > 0 || !field?.trim()) continue;
      if (BRAND_ARTEFACT_MATERIALS.has(cleanToken(field))) continue;
      materialKeys = matchMaterials(field).keys;
      if (materialKeys.length === 0) unmapped.material.push(cleanToken(field));
    }
    if (materialKeys.length === 0)
      materialKeys = matchMaterials(tails[index]!, colourName.consumed).keys;
    const text = parseSizeText(tails[index]!);
    const measured =
      index > 0 && dimsDiffer(source.dims, anchor.dims) ? measuredSizePart(source.dims) : null;
    return {
      source,
      sortOrder: index,
      colourByListing: byField,
      colourByCode: byCode,
      colourByName: colourName.parts,
      colour: [],
      materialKeys,
      size: text ?? measured,
      mountPhrase: source.mount !== anchor.mount ? MOUNT_PHRASE_TR[source.mount] : null,
      unmapped,
    };
  });

  // Colour: the source that separates the members best; a member without a colour in it falls back to the other sources.
  const bySource = {
    listing: facts.map((f) => f.colourByListing),
    name: facts.map((f) => f.colourByName),
    code: facts.map((f) => f.colourByCode),
  };
  let chosen: (typeof COLOUR_SOURCE_ORDER)[number] = COLOUR_SOURCE_ORDER[0];
  for (const source of COLOUR_SOURCE_ORDER)
    if (separation(bySource[source]) > separation(bySource[chosen])) chosen = source;
  const colourOrder = [chosen, ...COLOUR_SOURCE_ORDER.filter((s) => s !== chosen)];
  facts.forEach((f, i) => {
    f.colour = colourOrder.map((s) => bySource[s][i]!).find((parts) => parts.length > 0) ?? [];
  });

  // Which dimensions vary: at least two distinct values (a missing value counts as one) and at least one present value.
  const varies = (values: Array<string | null>): boolean =>
    values.some((v) => v !== null) && new Set(values).size > 1;
  const varying = {
    colour: varies(facts.map((f) => colourKeyOf(f.colour))),
    material: varies(facts.map((f) => materialKeyOf(f.materialKeys))),
    size: varies(facts.map((f) => f.size?.key ?? null)),
    mount: facts.some((f) => f.mountPhrase !== null),
  };
  const axis = variantAxisFromFlags(varying);

  // Word labels (long form, then short form); a non-anchor member that gets no valid label becomes a photo chip.
  const labelOf = (f: MemberFacts, short: boolean): string => {
    const parts: string[] = [];
    if (varying.colour && f.colour.length > 0) {
      // the short form keeps the first two colours of a multi-colour member
      parts.push(
        f.colour
          .slice(0, short ? 2 : MAX_COLOURS)
          .map((c) => c.label)
          .join(' / '),
      );
    }
    if (varying.material && f.materialKeys.length > 0)
      parts.push(short ? materialShortLabel(f.materialKeys) : materialLongLabel(f.materialKeys));
    if (varying.size && f.size) parts.push(short ? f.size.short : f.size.label);
    if (f.mountPhrase) parts.push(f.mountPhrase);
    // a word that is both a colour and a material (wood) is said once
    const unique = parts.filter((part, i) => parts.indexOf(part) === i);
    return unique.join(PART_SEPARATOR).normalize('NFC');
  };
  const word = facts.map((f) => {
    const long = labelOf(f, false);
    if ([...long].length <= OPTION_LABEL_MAX) return long;
    return labelOf(f, true);
  });
  const reasons = facts.map(() => [] as string[]);
  const chip = facts.map(() => false);
  facts.forEach((f, i) => {
    if (i === 0) {
      if (word[i] === '' || !isValidOptionLabel(word[i]!)) word[i] = ANCHOR_DEFAULT_LABEL;
      return;
    }
    if (word[i] === '') {
      chip[i] = true;
      reasons[i]!.push('photo_chip:no_distinguishing_part');
    } else if (!isValidOptionLabel(word[i]!)) {
      chip[i] = true;
      reasons[i]!.push('photo_chip:label_too_long');
    }
  });
  const groups = new Map<string, number[]>();
  facts.forEach((_f, i) => {
    if (chip[i]) return;
    groups.set(word[i]!, [...(groups.get(word[i]!) ?? []), i]);
  });
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    for (const i of members) {
      if (i === 0) continue; // the anchor keeps its word label; the colliding siblings take photo chips
      chip[i] = true;
      reasons[i]!.push('photo_chip:label_collision');
    }
  }

  // Hold: a photo-chip member whose first image equals an earlier member's cannot be told apart even by its photo.
  const held = facts.map((f, i) => {
    if (!chip[i] || f.source.firstImageSha256 === '') return false;
    return facts.slice(0, i).some((e) => e.source.firstImageSha256 === f.source.firstImageSha256);
  });

  const options = new Map<string, FamilyOption>();
  facts.forEach((f, i) => {
    const isChip = chip[i]!;
    const withColour =
      !isChip && variantAxisFlags(axis).colour && f.colour.length > 0 && varying.colour;
    const notes = [...reasons[i]!];
    if (f.mountPhrase) notes.push('mount_differs');
    if (held[i]) notes.push('label_indistinguishable');
    options.set(f.source.modelId, {
      modelId: f.source.modelId,
      sortOrder: i,
      label: isChip ? ordinalLabel(i, f.mountPhrase) : word[i]!,
      axis: isChip ? 'OTHER' : axis,
      colourHex: withColour ? f.colour[0]!.hex : null,
      facetToken: f.colour[0]?.facet ?? null,
      materialKeys: f.materialKeys,
      photoChip: isChip,
      held: held[i]!,
      mountPhrase: f.mountPhrase,
      notes,
      unmapped: f.unmapped,
    });
  });
  assertDistinctOptionLabels([...options.values()].map((o) => o.label));
  return { options, varying, axis };
}

/** Per-member options of one family (the shape the spec names). */
export function deriveFamilyOptions(
  members: readonly FamilyMemberSource[],
  anchorModelId: string,
): Map<string, FamilyOption> {
  return deriveFamilyOptionSet(members, anchorModelId).options;
}

/* ---------------------------------------------------------------- price */

export interface FamilyPriceOptions {
  anchorMount: VariantMount;
  memberMount: VariantMount;
  /** The defaults' `priceRoundingTry` (50). */
  step?: number;
  /** The category price band (required; the result is clamped to it and is never below one step). */
  band: { min: number; max: number };
}
export const PRICE_SCALE_MIN = 0.5;
export const PRICE_SCALE_MAX = 2.5;
const faceArea = (dims: VariantDims, mount: VariantMount): number =>
  mount === 'wall' ? dims.width * dims.height : dims.width * dims.depth;
/**
 * Sibling price. The same size (all three extents within 5% of the anchor's) and a member with another mount keep the anchor's
 * import price; every other member scales it by the ratio of face areas, clamped to 0.5-2.5, rounded to `step` and clamped to the
 * band. Face area by the member's pinned import mount: wall width x height, floor/surface/ceiling width x depth. Non-positive or
 * non-finite dimensions throw `price_area_invalid`.
 */
export function deriveFamilyPrice(
  anchor: { importPrice: number; dims: VariantDims },
  member: { dims: VariantDims },
  options: FamilyPriceOptions,
): number {
  const step = options.step ?? 50;
  const valid = (d: VariantDims) =>
    [d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v > 0);
  if (!valid(anchor.dims) || !valid(member.dims)) throw new Error('price_area_invalid');
  if (!Number.isFinite(anchor.importPrice) || anchor.importPrice <= 0)
    throw new Error('price_base_invalid');
  if (!Number.isFinite(step) || step <= 0) throw new Error('price_step_invalid');
  let price = anchor.importPrice;
  const sameSize = !dimsDiffer(member.dims, anchor.dims);
  if (!sameSize && options.memberMount === options.anchorMount) {
    const ratio =
      faceArea(member.dims, options.memberMount) / faceArea(anchor.dims, options.anchorMount);
    if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('price_area_invalid');
    const scale = Math.min(PRICE_SCALE_MAX, Math.max(PRICE_SCALE_MIN, ratio));
    price = Math.max(step, Math.round((anchor.importPrice * scale) / step) * step);
  }
  const { band } = options;
  if (
    !band ||
    !Number.isFinite(band.min) ||
    !Number.isFinite(band.max) ||
    band.min < 1 ||
    band.min > band.max
  )
    throw new Error('price_band_invalid');
  price = Math.min(band.max, Math.max(band.min, price));
  if (!Number.isFinite(price) || price < 1) throw new Error('price_result_invalid');
  return price;
}

/* ---------------------------------------------------------------- names */

export const SIBLING_NAME_MAX = 120;
/**
 * `${anchorName}, ${label}`, at most 120 characters (code points): a long anchor name is cut at a word boundary. Contains no
 * source text beyond the anchor's public name.
 */
export function deriveSiblingName(anchorName: string, label: string): string {
  const base = anchorName.replace(/\s+/gu, ' ').trim();
  if (base === '') throw new Error('sibling_name_anchor_empty');
  if (!isValidOptionLabel(label)) throw new Error('sibling_name_label_invalid');
  const budget = SIBLING_NAME_MAX - 2 - [...label].length;
  let anchorPart = [...base];
  if (anchorPart.length > budget) {
    const cut = anchorPart.slice(0, budget).join('');
    const space = cut.lastIndexOf(' ');
    anchorPart = [...(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:|–—-]+$/gu, '')];
    if (anchorPart.length === 0) throw new Error('sibling_name_too_long');
  }
  return `${anchorPart.join('')}, ${label}`;
}
/**
 * The sibling slug: the seed slug function applied to the sibling name and its model key (suffix = sha256(modelKey)[:8]). The Turkish
 * dotless ı (which NFKD does not decompose, so `seedSlug` would drop it: `k-rm-z`) becomes i here and only here; `seedSlug`
 * itself is unchanged because the 267 seeded slugs are pinned.
 */
export const deriveSiblingSlug = (name: string, modelKey: string): string =>
  seedSlug(name.replace(/ı/gu, 'i').replace(/İ/gu, 'I'), modelKey);
