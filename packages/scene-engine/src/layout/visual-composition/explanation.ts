import { VISUAL_KNOWLEDGE_V1 as K, type VisualRuleId, type VisualUnit } from './knowledge';

export type ObservationStatus = 'observed' | 'consistent' | 'divergent' | 'not_applicable' | 'unmeasurable';
export type ObservationReason = 'missing_dimensions' | 'no_group' | 'no_focal' | 'unresolved_binding' | 'no_appearance_data' | 'no_symmetry_intent'
  | 'no_pair' | 'volume_unmeasurable' | 'not_collinear' | 'budget' | 'not_applicable';
export interface Measurement { readonly name: string; readonly value: number; readonly unit: VisualUnit }
export interface ExplanationInput {
  readonly id: VisualRuleId; readonly status: ObservationStatus; readonly measurements: readonly Measurement[]; readonly reason?: ObservationReason;
  readonly band?: 'inside' | 'outside'; readonly preference?: string; readonly preferenceBasis?: 'role_pattern' | 'caller';
  readonly evidenceStatus?: 'objective' | 'provisional-recommendation' | 'subjective-preference' | 'unavailable';
  readonly referenceKind?: 'standard' | 'internal_policy' | 'renoda_provisional' | 'caller_context';
}
export interface Explanation { readonly en: string; readonly tr: string; readonly params: Readonly<Record<string, number | string>> }

type Labels = Readonly<{ en: string; tr: string }>;
const statuses: Record<ObservationStatus, Labels> = {
  observed: { en: 'measured', tr: 'ölçüldü' }, consistent: { en: 'consistent', tr: 'tutarlı' }, divergent: { en: 'outside the provisional band', tr: 'geçici aralığın dışında' },
  not_applicable: { en: 'not applicable', tr: 'geçerli değil' }, unmeasurable: { en: 'unmeasurable', tr: 'ölçülemedi' },
};
const reasons: Record<ObservationReason, Labels> = {
  missing_dimensions: { en: 'Item dimensions are missing.', tr: 'Ürün ölçüleri eksik.' },
  no_group: { en: 'No functional group applies.', tr: 'Uygulanabilir işlevsel grup yok.' },
  no_focal: { en: 'No registered focal object is bound.', tr: 'Bağlı kayıtlı bir odak nesnesi yok.' },
  unresolved_binding: { en: 'Role binding is unresolved.', tr: 'Rol bağlama çözümlenemedi.' },
  no_appearance_data: { en: 'No catalogue appearance tags were supplied.', tr: 'Katalog görünüm etiketi sağlanmadı.' },
  no_symmetry_intent: { en: 'No symmetric pattern is implied and no preference was given.', tr: 'Simetrik bir düzen ima edilmiyor ve tercih verilmedi.' },
  no_pair: { en: 'No flanking pair exists to compare.', tr: 'Karşılaştırılacak karşılıklı çift yok.' },
  volume_unmeasurable: { en: 'Volume needs every height; footprint area is reported instead.', tr: 'Hacim için tüm yükseklikler gerekir; yerine taban alanı verildi.' },
  not_collinear: { en: 'The items do not lie on one line.', tr: 'Öğeler tek bir doğru üzerinde değil.' },
  budget: { en: 'The raster stage was skipped by the budget.', tr: 'Izgara aşaması bütçe nedeniyle atlandı.' },
  not_applicable: { en: 'This check does not apply.', tr: 'Bu kontrol geçerli değil.' },
};
/** Wording of a divergent status depends on what the limit is: a referenced standard, a Renoda provisional band or a caller preference. */
function divergent(row: ExplanationInput): Labels {
  if (row.evidenceStatus === 'subjective-preference' || row.referenceKind === 'caller_context') return { en: 'differs from the stated preference', tr: 'belirtilen tercihten farklı' };
  if (row.referenceKind === 'standard' || row.referenceKind === 'internal_policy') return { en: 'outside the referenced limit', tr: 'başvurulan sınırın dışında' };
  return statuses.divergent;
}
const measurementLabels: Record<string, Labels> = {
  alignedCount: { en: 'aligned items', tr: 'hizalı öğe' }, nearMissCount: { en: 'near-miss items', tr: 'hafif kaçık öğe' },
  deliberateAngleCount: { en: 'deliberately angled items', tr: 'bilinçli açılı öğe' }, maxNearMissDeg: { en: 'largest near-miss angle', tr: 'en büyük kaçıklık açısı' },
  sharedLinePairs: { en: 'pairs sharing a line', tr: 'ortak hatta çift' }, occupancy: { en: 'floor occupancy', tr: 'zemin doluluğu' },
  occupiedM2: { en: 'occupied area', tr: 'dolu alan' }, quadrantMaxShare: { en: 'largest quadrant share', tr: 'en yüklü çeyrek payı' },
  compactness: { en: 'compactness', tr: 'sıkılık' }, maxGapM: { en: 'largest gap', tr: 'en büyük boşluk' }, detachedCount: { en: 'detached pieces', tr: 'kopuk parça' },
  footprintM2: { en: 'footprint area', tr: 'taban alanı' }, volumeM3: { en: 'bounding volume', tr: 'sınır hacmi' }, lateralOffsetM: { en: 'lateral offset', tr: 'yanal kayma' },
  lateralFraction: { en: 'lateral fraction', tr: 'yanal oran' }, maxSeatAngleDeg: { en: 'largest seat angle', tr: 'en büyük koltuk açısı' },
  seatSpreadDeg: { en: 'seat spread', tr: 'koltuk yayılımı' }, focalCount: { en: 'focal objects', tr: 'odak nesnesi' }, minFocalSeparationDeg: { en: 'focal separation', tr: 'odaklar arası açı' },
  positionResidualM: { en: 'position residual', tr: 'konum farkı' }, sizeResidualRatio: { en: 'size residual', tr: 'boyut farkı' }, facingResidualDeg: { en: 'facing residual', tr: 'yön farkı' },
  gapCv: { en: 'spacing variation', tr: 'aralık değişimi' }, meanSpacingM: { en: 'mean spacing', tr: 'ortalama aralık' }, repeatCount: { en: 'repeated items', tr: 'tekrar eden öğe' },
  itemsWithTags: { en: 'items with tags', tr: 'etiketli öğe' }, itemsTotal: { en: 'items', tr: 'öğe' }, withMaterials: { en: 'with materials', tr: 'malzemeli' },
  withColours: { en: 'with colours', tr: 'renkli' }, withStyleTags: { en: 'with style tags', tr: 'stil etiketli' }, sharedTagValues: { en: 'shared tag values', tr: 'ortak etiket değeri' },
  lengthRatio: { en: 'length ratio to anchor', tr: 'çapaya uzunluk oranı' }, areaRatio: { en: 'area ratio to anchor', tr: 'çapaya alan oranı' },
};
function nameOf(name: string, lang: 'en' | 'tr'): string {
  const [head, ...rest] = name.split(':');
  const label = measurementLabels[head!]?.[lang] ?? head!;
  return rest.length ? `${label} (${rest.join(':')})` : label;
}
const intents: Record<string, Labels> = {
  symmetric: { en: 'symmetric', tr: 'simetrik' }, asymmetric: { en: 'asymmetric', tr: 'asimetrik' }, centred: { en: 'centred weight', tr: 'ortalanmış ağırlık' },
  regular: { en: 'regular rhythm', tr: 'düzenli ritim' }, any: { en: 'any', tr: 'herhangi' },
};
const unitText: Record<VisualUnit, string> = { m: ' m', m2: ' m²', m3: ' m³', deg: '°', ratio: '', count: '' };
const nf = { en: new Intl.NumberFormat('en', { maximumFractionDigits: 3 }), tr: new Intl.NumberFormat('tr', { maximumFractionDigits: 3 }) };

/** Structured EN/TR text. `params` repeats every number so a client can render its own sentence. */
export function describeObservation(row: ExplanationInput): Explanation {
  const label = K.rules[row.id].labels;
  const text = (lang: 'en' | 'tr') => {
    const values = row.measurements.map((m) => `${nameOf(m.name, lang)} ${nf[lang].format(m.value)}${unitText[m.unit]}`).join(', ');
    const intent = row.preference ? (intents[row.preference]?.[lang] ?? row.preference) : '';
    const pref = !row.preference ? '' : row.preferenceBasis === 'role_pattern'
      ? (lang === 'en' ? ` Implied by the furniture pattern: ${intent}.` : ` Mobilya düzeninin ima ettiği: ${intent}.`)
      : (lang === 'en' ? ` Caller preference: ${intent}.` : ` Kullanıcı tercihi: ${intent}.`);
    return `${label[lang]} — ${(row.status === 'divergent' ? divergent(row) : statuses[row.status])[lang]}${values ? ` (${values})` : ''}.${row.reason ? ` ${reasons[row.reason][lang]}` : ''}${pref}`;
  };
  return { en: text('en'), tr: text('tr'), params: Object.fromEntries(row.measurements.map((m) => [m.name, m.value])) };
}
