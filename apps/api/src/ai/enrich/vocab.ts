/** Exact catalogue/filter values; extensions require an owner decision. */
export const ENRICH_COLOURS = [
  'beyaz', 'kırık beyaz', 'krem', 'bej', 'kahverengi', 'gri', 'antrasit', 'siyah', 'mavi', 'lacivert',
  'yeşil', 'haki', 'kırmızı', 'bordo', 'turuncu', 'kiremit', 'sarı', 'hardal', 'pembe', 'mor', 'altın', 'krom', 'gümüş',
] as const;
export const ENRICH_MATERIALS = [
  'ahşap', 'meşe', 'ceviz', 'çam', 'MDF', 'metal', 'çelik', 'alüminyum', 'pirinç', 'cam', 'mermer', 'taş', 'beton', 'seramik',
  'kumaş', 'kadife', 'keten', 'pamuk', 'yün', 'jüt', 'deri', 'suni deri', 'rattan', 'hasır', 'bambu', 'plastik', 'akrilik',
] as const;
export const ENRICH_STYLES = ['modern', 'minimal', 'klasik', 'çağdaş', 'endüstriyel', 'iskandinav', 'doğal', 'sıcak'] as const;
export const ENRICH_CAPS = { colours: 3, materials: 4, styleTags: 3 } as const;
