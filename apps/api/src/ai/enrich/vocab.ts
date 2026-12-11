import { COLOUR_VOCABULARY, DEFAULT_STYLE_VOCABULARY } from '../propose/vocabulary';

/**
 * Exact catalogue/filter values; extensions require an owner decision.
 * RD-2: styles are the whole-room curated style vocabulary and colours include every catalogue colour facet token, so
 * enriched tags match the FULL_ROOM slot filters and the catalogue facets word for word.
 */
const BASIC_COLOURS = [
  'beyaz', 'kırık beyaz', 'krem', 'bej', 'kahverengi', 'gri', 'antrasit', 'siyah', 'mavi', 'lacivert',
  'yeşil', 'haki', 'kırmızı', 'bordo', 'turuncu', 'kiremit', 'sarı', 'hardal', 'pembe', 'mor', 'altın', 'krom', 'gümüş',
] as const;
export const ENRICH_COLOURS: readonly [string, ...string[]] = [...new Set<string>([...COLOUR_VOCABULARY, ...BASIC_COLOURS])].sort() as [string, ...string[]];
export const ENRICH_MATERIALS = [
  'ahşap', 'meşe', 'ceviz', 'çam', 'MDF', 'metal', 'çelik', 'alüminyum', 'pirinç', 'cam', 'mermer', 'taş', 'beton', 'seramik',
  'kumaş', 'kadife', 'keten', 'pamuk', 'yün', 'jüt', 'deri', 'suni deri', 'rattan', 'hasır', 'bambu', 'plastik', 'akrilik',
] as const;
export const ENRICH_STYLES: readonly [string, ...string[]] = DEFAULT_STYLE_VOCABULARY;
export const ENRICH_CAPS = { colours: 3, materials: 4, styleTags: 3 } as const;
