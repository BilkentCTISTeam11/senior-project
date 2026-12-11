import { ENRICH_COLOURS, ENRICH_MATERIALS } from '../enrich/vocab';
import { DEFAULT_STYLE_VOCABULARY } from './vocabulary';

/**
 * RD-3: what a curated style looks like in catalogue tags. Used ONLY by the style-aware candidate ranking (`style-ranking.ts`,
 * flag `AI_STYLE_RANKING`); never sent to a model and never a filter. Every colour is a `ENRICH_COLOURS` value (so a
 * `COLOUR_VOCABULARY` or enrichment tag) and every material an `ENRICH_MATERIALS` value; `style-profiles.spec.ts` enforces both
 * and that every `DEFAULT_STYLE_VOCABULARY` entry has a profile. The lists are editorial judgements (Turkish retail
 * vocabulary), kept short on purpose: `prefer*` earns a small bonus per match, `avoid*` a penalty, none excludes a product.
 */
export interface StyleProfile {
  readonly colours: readonly string[];
  readonly materials: readonly string[];
  readonly avoidColours: readonly string[];
  readonly avoidMaterials: readonly string[];
}

export const STYLE_PROFILES: Readonly<Record<string, StyleProfile>> = {
  japandi: {
    colours: ['bej', 'krem', 'kum', 'ekru', 'açık meşe', 'doğal meşe', 'doğal ahşap', 'kırık beyaz', 'antrasit'],
    materials: ['meşe', 'ahşap', 'keten', 'pamuk', 'rattan', 'bambu', 'jüt', 'seramik', 'taş', 'hasır'],
    avoidColours: ['altın', 'krom', 'kırmızı', 'pembe'],
    avoidMaterials: ['kadife', 'akrilik', 'plastik', 'pirinç'],
  },
  sandinavyan: {
    colours: ['beyaz', 'kırık beyaz', 'açık gri', 'gri', 'açık meşe', 'doğal ahşap', 'bej', 'mavi-gri'],
    materials: ['ahşap', 'meşe', 'çam', 'pamuk', 'yün', 'keten', 'seramik'],
    avoidColours: ['altın', 'bordo', 'mat siyah', 'krom'],
    avoidMaterials: ['kadife', 'akrilik', 'pirinç'],
  },
  minimalist: {
    colours: ['beyaz', 'kırık beyaz', 'açık gri', 'gri', 'antrasit', 'mat siyah', 'bej'],
    materials: ['metal', 'cam', 'MDF', 'ahşap', 'beton', 'seramik', 'pamuk'],
    avoidColours: ['mercan', 'hardal', 'kırmızı', 'pembe', 'altın'],
    avoidMaterials: ['rattan', 'hasır', 'jüt', 'kadife'],
  },
  modern: {
    colours: ['gri', 'antrasit', 'beyaz', 'siyah', 'mat siyah', 'bej', 'lacivert', 'füme'],
    materials: ['metal', 'cam', 'MDF', 'kumaş', 'deri', 'çelik', 'ahşap'],
    avoidColours: ['terracotta', 'kiremit'],
    avoidMaterials: ['rattan', 'hasır', 'jüt'],
  },
  'endüstriyel': {
    colours: ['mat siyah', 'siyah', 'antrasit', 'füme', 'gri', 'kahverengi', 'ceviz'],
    materials: ['metal', 'çelik', 'beton', 'deri', 'ahşap', 'cam', 'pirinç'],
    avoidColours: ['pembe', 'mor', 'krem'],
    avoidMaterials: ['kadife', 'rattan', 'bambu', 'seramik'],
  },
  rustik: {
    colours: ['kahverengi', 'ceviz', 'bal meşe', 'doğal ahşap', 'doğal meşe', 'bej', 'kiremit', 'yeşil'],
    materials: ['ahşap', 'meşe', 'ceviz', 'çam', 'jüt', 'hasır', 'yün', 'taş', 'deri'],
    avoidColours: ['mat siyah', 'krom', 'pembe'],
    avoidMaterials: ['plastik', 'akrilik', 'cam'],
  },
  country: {
    colours: ['krem', 'kırık beyaz', 'bej', 'ekru', 'bal meşe', 'yeşil', 'mavi', 'pembe'],
    materials: ['ahşap', 'çam', 'pamuk', 'keten', 'hasır', 'rattan', 'seramik'],
    avoidColours: ['mat siyah', 'antrasit', 'krom'],
    avoidMaterials: ['metal', 'beton', 'akrilik', 'plastik', 'çelik'],
  },
  bohem: {
    colours: ['terracotta', 'hardal', 'kiremit', 'mercan', 'yeşil', 'bej', 'doğal ahşap', 'mavi'],
    materials: ['rattan', 'jüt', 'hasır', 'bambu', 'pamuk', 'keten', 'ahşap', 'kadife'],
    avoidColours: ['mat siyah', 'antrasit', 'krom'],
    avoidMaterials: ['plastik', 'akrilik', 'çelik', 'beton'],
  },
  klasik: {
    colours: ['krem', 'fildişi', 'kırık beyaz', 'ceviz', 'bordo', 'altın', 'pirinç', 'lacivert'],
    materials: ['ceviz', 'ahşap', 'kadife', 'deri', 'mermer', 'pirinç', 'kumaş'],
    avoidColours: ['mat siyah', 'krom', 'mercan'],
    avoidMaterials: ['plastik', 'akrilik', 'beton', 'MDF'],
  },
  vintage: {
    colours: ['ceviz', 'bal meşe', 'bordo', 'hardal', 'yeşil', 'kiremit', 'pirinç', 'krem'],
    materials: ['ahşap', 'ceviz', 'pirinç', 'deri', 'kadife', 'metal', 'cam'],
    avoidColours: ['mat siyah', 'krom', 'füme'],
    avoidMaterials: ['plastik', 'akrilik', 'MDF'],
  },
};

const norm = (s: string): string => s.normalize('NFKC').trim().toLocaleLowerCase('tr');

/** The profile of a style word (case-insensitive, NFKC); null for a catalogue-only style the curated list does not define. */
export function styleProfileOf(style: string): StyleProfile | null {
  return Object.prototype.hasOwnProperty.call(STYLE_PROFILES, norm(style)) ? STYLE_PROFILES[norm(style)]! : null;
}

/** Union of the profiles of the brief's styles (normalised, de-duplicated; first style first). Empty lists when none is known. */
export function mergedProfile(styles: readonly string[]): StyleProfile {
  const colours = new Set<string>(); const materials = new Set<string>(); const avoidColours = new Set<string>(); const avoidMaterials = new Set<string>();
  for (const style of styles) {
    const p = styleProfileOf(style);
    if (!p) continue;
    p.colours.forEach((c) => colours.add(norm(c))); p.materials.forEach((m) => materials.add(norm(m)));
    p.avoidColours.forEach((c) => avoidColours.add(norm(c))); p.avoidMaterials.forEach((m) => avoidMaterials.add(norm(m)));
  }
  // A value that one style prefers is never penalised because another style avoids it.
  colours.forEach((c) => avoidColours.delete(c)); materials.forEach((m) => avoidMaterials.delete(m));
  return { colours: [...colours], materials: [...materials], avoidColours: [...avoidColours], avoidMaterials: [...avoidMaterials] };
}

/** Exposed for the spec: the closed lists a profile value must come from. */
export const PROFILE_COLOUR_VALUES: ReadonlySet<string> = new Set(ENRICH_COLOURS);
export const PROFILE_MATERIAL_VALUES: ReadonlySet<string> = new Set(ENRICH_MATERIALS);
export const PROFILE_STYLES: readonly string[] = DEFAULT_STYLE_VOCABULARY;
