/**
 * Bilingual explanations generated from the measurements. Three kinds of statement are kept apart in wording:
 *  - "Measured" (a geometric fact, possibly with a standard / internal-policy reference),
 *  - "Provisional" (a Renoda-chosen heuristic band or direction),
 *  - "Preference-based" (a direction that exists only because the person chose it).
 * Fixes over visual-v1: the cohesion line separates the REFERENCED gap (internal policy) from the PROVISIONAL compactness heuristic; the
 * symmetry applicability text says exactly when symmetry is judged (and that asymmetry is otherwise never judged); Turkish 'İma' is spelled
 * with its dotted capital.
 */
import { VISUAL_KNOWLEDGE_V2 as K, type MeasureId } from './knowledge-v2';
import type { V2Measure } from './assessment-v2';

export interface V2Line { readonly id: MeasureId; readonly scopeKey: string; readonly kind: 'measured' | 'provisional' | 'preference'; readonly en: string; readonly tr: string }
const nf = { en: new Intl.NumberFormat('en', { maximumFractionDigits: 3 }), tr: new Intl.NumberFormat('tr', { maximumFractionDigits: 3 }) };
const kindOf = (m: V2Measure): V2Line['kind'] => m.evidence === 'objective' ? 'measured' : m.evidence === 'subjective-preference' ? 'preference' : 'provisional';
const tag = { measured: { en: 'Measured', tr: 'Ölçüldü' }, provisional: { en: 'Provisional (Renoda heuristic)', tr: 'Geçici (Renoda sezgisi)' }, preference: { en: 'Preference-based', tr: 'Tercihe dayalı' } };

export const SYMMETRY_APPLICABILITY = Object.freeze({
  en: 'Symmetry is judged only where the role pattern implies it (a bed with two bedside pieces), where a pair is declared, or where you asked for it. Elsewhere asymmetry is not judged.',
  tr: 'Simetri yalnızca rol örüntüsü ima ettiğinde (yatak ve iki komodin), bir çift beyan edildiğinde veya siz istediğinizde değerlendirilir. Başka yerde asimetri değerlendirilmez.',
});
export const BALANCE_LABEL_TR = 'İma edilen yerde simetrik denge';

export function describeMeasure(m: V2Measure): V2Line {
  const f = (lang: 'en' | 'tr', n: number) => nf[lang].format(n);
  const d = m.detail;
  const kind = kindOf(m);
  const label = K.measures[m.id].labels;
  const body: Record<MeasureId, { en: string; tr: string }> = {
    'vc2:align.axis': { en: `${label.en}: ${f('en', m.value)}° on average over floor items (deliberate angles and exact axes count zero).`,
      tr: `${label.tr}: zemin öğelerinde ortalama ${f('tr', m.value)}° (bilinçli açılar ve tam eksenler sıfır sayılır).` },
    'vc2:align.centreline': { en: `${label.en}: ${f('en', m.value)} of the group size across ${d.nearMissPairs} near-miss pair(s); ${d.intentionalPairs} intentional offset(s) are not counted.`,
      tr: `${label.tr}: grup boyunun ${f('tr', m.value)} katı, ${d.nearMissPairs} yakın-kaçırma çiftinde; ${d.intentionalPairs} bilinçli kayma sayılmaz.` },
    'vc2:cohesion.gap': m.value === 0
      ? { en: `All group members are within the related-gap reference (${f('en', Number(d.relatedGapM))} m, internal policy); the largest gap is ${f('en', Number(d.maxGapM))} m.`,
          tr: `Tüm grup üyeleri ilişkili-boşluk referansı içinde (${f('tr', Number(d.relatedGapM))} m, iç politika); en büyük boşluk ${f('tr', Number(d.maxGapM))} m.` }
      : { en: `On average members sit ${f('en', m.value)}x the related-gap reference (${f('en', Number(d.relatedGapM))} m, internal policy) beyond it (0 = all within, 1 = all at least one reference beyond); the largest gap is ${f('en', Number(d.maxGapM))} m.`,
          tr: `Üyeler ortalama ilişkili-boşluk referansının (${f('tr', Number(d.relatedGapM))} m, iç politika) ${f('tr', m.value)} katı kadar ötesinde (0 = hepsi içinde, 1 = hepsi en az bir referans ötesinde); en büyük boşluk ${f('tr', Number(d.maxGapM))} m.` },
    'vc2:cohesion.compact': { en: `Group compactness ${f('en', m.value)} (footprint over hull; a Renoda heuristic, higher is more compact, not a referenced limit).`,
      tr: `Grup sıkılığı ${f('tr', m.value)} (ayak izi / dış zarf; Renoda sezgisi, yüksek = daha sıkı, referanslı sınır değil).` },
    'vc2:weight.lateral': { en: `${label.en}: ${f('en', m.value)} of the lateral half-extent (${d.basis}-weighted proxy, not mass).`, tr: `${label.tr}: yanal yarı genişliğin ${f('tr', m.value)} katı (${d.basis} ağırlıklı vekil, kütle değil).` },
    'vc2:proportion.context': { en: `The group covers ${f('en', m.value * 100)}% of the room; the anchor is ${f('en', Number(d.anchorLengthM))} m long. No standard limit exists, so this is an observation.`,
      tr: `Grup odanın %${f('tr', m.value * 100)} kısmını kaplıyor; ana parça ${f('tr', Number(d.anchorLengthM))} m uzunluğunda. Standart sınır yoktur, bu bir gözlemdir.` },
    'vc2:space.occupancy': { en: `Floor items cover ${f('en', m.value * 100)}% of the room.`, tr: `Zemin öğeleri odanın %${f('tr', m.value * 100)} kısmını kaplıyor.` },
    'vc2:space.fragmentation': { en: `${f('en', m.value * 100)}% of the free floor is outside its largest connected region.`, tr: `Boş zeminin %${f('tr', m.value * 100)} kısmı en büyük bağlantılı bölgenin dışında.` },
    'vc2:space.largestFree': { en: `The largest connected free region covers ${f('en', m.value * 100)}% of the room.`, tr: `En büyük bağlantılı boş bölge odanın %${f('tr', m.value * 100)} kısmını kaplıyor.` },
    'vc2:space.doorOpenness': { en: `${f('en', m.value * 100)}% of the floor next to the doors is free.`, tr: `Kapıların yanındaki zeminin %${f('tr', m.value * 100)} kısmı boş.` },
    'vc2:focal.coneBreach': { en: `${f('en', m.value * 100)}% of the seats face no focal within the ${f('en', K.references.focalConeDeg.value)}° viewing-cone reference (worst seat ${f('en', Number(d.maxAngleDeg))}°).`,
      tr: `Koltukların %${f('tr', m.value * 100)} kısmı ${f('tr', K.references.focalConeDeg.value)}° bakış açısı referansı içinde hiçbir odağa bakmıyor (en kötü koltuk ${f('tr', Number(d.maxAngleDeg))}°).` },
    'vc2:focal.seatAngle': { en: `Seats are turned ${f('en', m.value)}° from their nearest focal on average (worst ${f('en', Number(d.maxAngleDeg))}°).`, tr: `Koltuklar en yakın odaktan ortalama ${f('tr', m.value)}° dönük (en kötü ${f('tr', Number(d.maxAngleDeg))}°).` },
    'vc2:focal.conversation': { en: `Seats are turned ${f('en', m.value)}° from the centre of the other seats on average.`, tr: `Koltuklar diğer koltukların merkezinden ortalama ${f('tr', m.value)}° dönük.` },
    'vc2:focal.ambiguity': { en: `${f('en', m.value)} focals compete; none is required to dominate.`, tr: `${f('tr', m.value)} odak yarışıyor; hiçbirinin baskın olması gerekmez.` },
    'vc2:balance.pair': { en: `${label.en}: ${f('en', m.value)} of the pair span (position ${f('en', Number(d.positionResidualM))} m). ${SYMMETRY_APPLICABILITY.en}`,
      tr: `${BALANCE_LABEL_TR}: çift aralığının ${f('tr', m.value)} katı (konum ${f('tr', Number(d.positionResidualM))} m). ${SYMMETRY_APPLICABILITY.tr}` },
    'vc2:rhythm.spacing': { en: `Repeated items vary ${f('en', m.value)} in spacing (coefficient of variation).`, tr: `Tekrarlanan öğelerde aralık değişimi ${f('tr', m.value)} (değişim katsayısı).` },
  };
  const b = body[m.id];
  return { id: m.id, scopeKey: m.scopeKey, kind, en: `${tag[kind].en}: ${b.en}`, tr: `${tag[kind].tr}: ${b.tr}` };
}
export const describeV2Measures = (measures: readonly V2Measure[]): V2Line[] => measures.map(describeMeasure);
