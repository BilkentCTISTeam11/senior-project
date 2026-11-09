/**
 * AI-25: the catalogue is mostly imported with English names and empty colour/style tags, while users write Turkish.
 * A literal search for "bej berjer" therefore finds nothing even when "Elmore ... Accent Chair, Beige" fits: the colour
 * lives only in the name and the product is filed under another seating category. The search tool tries the request as
 * given first and then these wider variants (English words, colours moved into the text, category as words), keeping
 * every price and size limit.
 */

/** Turkish word (lower case, ASCII-folded) -> English words the catalogue names use. */
const TERMS: Readonly<Record<string, readonly string[]>> = {
  berjer: ['accent chair', 'armchair'],
  koltuk: ['armchair', 'sofa'],
  kanepe: ['sofa', 'couch', 'loveseat'],
  sehpa: ['coffee table', 'side table'],
  'orta sehpa': ['coffee table'],
  'yan sehpa': ['side table'],
  hali: ['rug'],
  kitaplik: ['bookcase', 'bookshelf'],
  'yemek masasi': ['dining table'],
  masa: ['table', 'desk'],
  'calisma masasi': ['desk'],
  sandalye: ['chair'],
  tabure: ['stool'],
  komodin: ['nightstand'],
  gardirop: ['wardrobe'],
  dolap: ['cabinet'],
  yatak: ['bed'],
  lambader: ['floor lamp'],
  avize: ['chandelier', 'pendant'],
  lamba: ['lamp'],
  ayna: ['mirror'],
  perde: ['curtain'],
  'tv unitesi': ['tv stand'],
  raf: ['shelf'],
  puf: ['ottoman', 'pouf'],
};

const COLOURS: Readonly<Record<string, readonly string[]>> = {
  bej: ['beige'],
  krem: ['cream'],
  gri: ['grey', 'gray'],
  siyah: ['black'],
  beyaz: ['white'],
  kahverengi: ['brown'],
  kahve: ['brown'],
  lacivert: ['navy'],
  mavi: ['blue'],
  yesil: ['green'],
  kirmizi: ['red'],
  sari: ['yellow'],
  turuncu: ['orange'],
  pembe: ['pink'],
  mor: ['purple'],
  antrasit: ['charcoal'],
  'dogal ahsap': ['natural', 'wood'],
  mese: ['oak'],
  ceviz: ['walnut'],
};

/** Lower case with Turkish letters folded to ASCII, so "Kitaplık" and "kitaplik" meet. */
export function fold(text: string): string {
  return text
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

function translate(text: string, table: Readonly<Record<string, readonly string[]>>): { english: string[]; rest: string } {
  let rest = ` ${fold(text)} `;
  const english: string[] = [];
  // Longer phrases first so "orta sehpa" wins over "sehpa".
  for (const key of Object.keys(table).sort((a, b) => b.length - a.length)) {
    const hit = ` ${key} `;
    if (rest.includes(hit)) {
      english.push(table[key]![0]!);
      rest = rest.split(hit).join(' ');
    }
  }
  return { english, rest: rest.trim() };
}

export interface SearchVariant {
  query?: string;
  /** Keep the model's category filter. */
  category: boolean;
  /** Keep the model's colour/style tag filters. */
  tags: boolean;
  reason: 'as_given' | 'colour_in_text' | 'english' | 'category_as_words';
}

/**
 * Ordered, de-duplicated search variants for one tool call. The first is always the request as given; the rest only
 * appear when they differ from it.
 */
export function searchVariants(input: { query?: string; category?: string; colours?: readonly string[] }): SearchVariant[] {
  const out: SearchVariant[] = [{ query: input.query, category: true, tags: true, reason: 'as_given' }];
  const colourWords = (input.colours ?? []).flatMap((c) => COLOURS[fold(c)] ?? [fold(c)]);
  const queryColours = input.query ? translate(input.query, COLOURS) : { english: [], rest: '' };
  const queryTerms = translate(queryColours.rest || input.query || '', TERMS);
  const colours = [...new Set([...colourWords, ...queryColours.english])];
  const words = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || undefined;

  if (input.colours?.length) out.push({ query: words(input.query, ...colourWords), category: true, tags: false, reason: 'colour_in_text' });
  if (queryTerms.english.length || queryColours.english.length) {
    out.push({ query: words(queryTerms.english[0], queryTerms.rest, colours[0]), category: false, tags: false, reason: 'english' });
    for (const alt of (queryTerms.english.length ? TERMS[Object.keys(TERMS).find((k) => TERMS[k]![0] === queryTerms.english[0])!]!.slice(1) : []))
      out.push({ query: words(alt, colours[0]), category: false, tags: false, reason: 'english' });
  }
  if (input.category) {
    const fromCategory = TERMS[fold(input.category).replace(/-/g, ' ')] ?? [];
    for (const term of fromCategory) out.push({ query: words(term, colours[0]), category: false, tags: false, reason: 'category_as_words' });
  }
  const seen = new Set<string>();
  return out.filter((v) => {
    const key = `${v.query ?? ''}|${v.category}|${v.tags}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 5);
}
