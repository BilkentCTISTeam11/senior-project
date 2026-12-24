// Words the public pages and VSL scripts must never contain (handoff D4, D5, D8, §7):
// prices/"free" before paid plans open, "buy" while in-app purchase is closed, competitor or vendor brand names, and the
// open-data catalogue (ABO, CC BY 4.0). Matching is Unicode-aware and folded with both Turkish and English casing.
import { dict } from '../site/i18n.ts';
import { pictureCredit } from '../site/layout.ts';

/** Prefix terms: also match Turkish suffixes (ücretsizdir, satın alın, bedavaya). */
const PREFIX_TERMS = ['ücretsiz', 'bedava', 'satın al', 'sepete ekle', 'açık katalog'];

/** Whole words (with the listed inflections). */
const WORD_TERMS = [
  'free',
  'for free',
  'buy',
  'buys',
  'buying',
  'purchase',
  'purchases',
  'add to cart',
  // International planners, retailers and render tools.
  'ikea',
  'wayfair',
  'amazon',
  'houzz',
  'homestyler',
  'planner 5d',
  'roomsketcher',
  'roomstyler',
  'magicplan',
  'polycam',
  'coohom',
  'floorplanner',
  'sketchup',
  'enscape',
  'lumion',
  'v-ray',
  'vray',
  // Turkish furniture and home retailers and marketplaces.
  'hepsiburada',
  'trendyol',
  'n11',
  'koçtaş',
  'bauhaus',
  'vivense',
  'istikbal',
  'bellona',
  'doğtaş',
  'kelebek',
  'mudo',
  'english home',
  'madame coco',
  'karaca',
  'alfemo',
  'enza',
  'yataş',
  'çilek',
  'weltew',
  'tepe home',
  'koleksiyon',
  // The open-data catalogue.
  'abo',
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NOT_LETTER_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_LETTER_AFTER = '(?![\\p{L}\\p{N}])';

const PATTERNS: { term: string; re: RegExp }[] = [
  ...PREFIX_TERMS.map((term) => ({
    term,
    re: new RegExp(`${NOT_LETTER_BEFORE}${escapeRe(term)}`, 'u'),
  })),
  ...WORD_TERMS.map((term) => ({
    term,
    re: new RegExp(`${NOT_LETTER_BEFORE}${escapeRe(term)}${NOT_LETTER_AFTER}`, 'u'),
  })),
];

/** The forbidden terms found in `text` (empty when clean). */
export function forbiddenTerms(text: string): string[] {
  const folded = [text.toLocaleLowerCase('tr'), text.toLocaleLowerCase('en')];
  return PATTERNS.filter(({ re }) => folded.some((f) => re.test(f))).map(({ term }) => term);
}

/** `text` without the picture credit exactly as the site renders it: the one place that must name the ABO dataset (CC BY 4.0). */
export function withoutPictureCredit(text: string): string {
  return (['tr', 'en'] as const).reduce(
    (rest, lang) => rest.replaceAll(pictureCredit(dict(lang)), ''),
    text,
  );
}

/** Any price on a vendor page (D9): "499 TL", "2.499 TL", "₺". */
export function priceMentions(text: string): string[] {
  return [...text.matchAll(/\d[\d.,]*\s*TL(?![\p{L}])|₺/gu)].map((m) => m[0]);
}
