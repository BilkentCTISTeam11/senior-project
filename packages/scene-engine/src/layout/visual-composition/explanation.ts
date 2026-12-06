import { VISUAL_KNOWLEDGE_V1 as K, type VisualRuleId, type VisualUnit } from './knowledge';

export type ObservationStatus = 'observed' | 'consistent' | 'divergent' | 'not_applicable' | 'unmeasurable';
export type ObservationReason = 'missing_dimensions' | 'no_group' | 'no_focal' | 'unresolved_binding' | 'no_appearance_data' | 'no_symmetry_intent'
  | 'no_pair' | 'volume_unmeasurable' | 'not_collinear' | 'budget' | 'not_applicable';
export interface Measurement { readonly name: string; readonly value: number; readonly unit: VisualUnit }
export interface ExplanationInput {
  readonly id: VisualRuleId; readonly status: ObservationStatus; readonly measurements: readonly Measurement[]; readonly reason?: ObservationReason;
  readonly band?: 'inside' | 'outside'; readonly preference?: string;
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
const unitText: Record<VisualUnit, string> = { m: ' m', m2: ' m²', m3: ' m³', deg: '°', ratio: '', count: '' };
const nf = { en: new Intl.NumberFormat('en', { maximumFractionDigits: 3 }), tr: new Intl.NumberFormat('tr', { maximumFractionDigits: 3 }) };

/** Structured EN/TR text. `params` repeats every number so a client can render its own sentence. */
export function describeObservation(row: ExplanationInput): Explanation {
  const label = K.rules[row.id].labels;
  const text = (lang: 'en' | 'tr') => {
    const values = row.measurements.map((m) => `${m.name} ${nf[lang].format(m.value)}${unitText[m.unit]}`).join(', ');
    const pref = row.preference ? (lang === 'en' ? ` Caller preference: ${row.preference}.` : ` Çağıran tercihi: ${row.preference}.`) : '';
    return `${label[lang]} — ${statuses[row.status][lang]}${values ? ` (${values})` : ''}.${row.reason ? ` ${reasons[row.reason][lang]}` : ''}${pref}`;
  };
  return { en: text('en'), tr: text('tr'), params: Object.fromEntries(row.measurements.map((m) => [m.name, m.value])) };
}
