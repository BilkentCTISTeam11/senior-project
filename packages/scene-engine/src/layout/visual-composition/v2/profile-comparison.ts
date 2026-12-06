/**
 * Maps a DesignPreferenceProfile onto per-measure comparison preferences. A preference is never a constraint: it can only order
 * candidates that the neutral (tier 1) comparison could not separate, and only on measures that exist for every compared candidate.
 * An unspecified (or absent) profile yields NO entries, so the comparison is identical to the neutral one. Provenance decides order:
 * explicit > accepted_suggestion > inferred, and an inferred value can neither beat a stronger value of the same field (resolved by
 * `effectivePreferences`) nor remove a neutral measure. A preference may drop only a provisional or subjective measure (explicit asymmetry
 * drops the role-pattern symmetry pairs, never declared pairs); objective measures (axis and centre-line near misses, cohesion gap, cone
 * breach) always stay. Activity priorities at or below `activityMin` are not priorities and are ignored (they are profile-level only; room
 * and group overrides do not carry activities).
 */
import { hashOf } from '../../graph/hash';
import { effectivePreferences, type DesignPreferenceProfile, type Provenance } from '../../preferences/profile';
import { VISUAL_KNOWLEDGE_V2 as K, type MeasureId } from './knowledge-v2';
import type { MeasureBasis } from './assessment-v2';

const RANK: Record<Provenance, number> = { explicit: 3, accepted_suggestion: 2, inferred: 1, unspecified: 0 };
export interface PreferenceEntry {
  readonly id: string;
  readonly measureId: MeasureId;
  readonly groupKind?: string;
  readonly direction: 'lower' | 'higher';
  readonly provenance: Provenance;
  /** 0..1, bounded. Orders entries of equal provenance; it never scales a score (there is none). */
  readonly weight: number;
  readonly field: string;
  readonly explanation: { readonly en: string; readonly tr: string };
}
export interface DroppedMeasure { readonly measureId: MeasureId; readonly bases?: readonly MeasureBasis[]; readonly field: string; readonly provenance: Provenance }
export interface ProfileComparison {
  readonly entries: readonly PreferenceEntry[];
  readonly dropped: readonly DroppedMeasure[];
  /** Fields present in the profile that cannot influence the comparison, and why. */
  readonly unavailable: readonly { readonly field: string; readonly reason: 'no_catalogue_tags' | 'no_positional_effect' | 'inferred_cannot_change_neutral' | 'objective_measure_not_droppable' | 'no_measure' }[];
  /** Like pieces on opposite sides of an anchor are measured as pairs too. */
  readonly symmetricIntent: boolean;
  readonly hash: string;
}
export interface ProfileOptions { readonly roomId?: string; readonly catalogueTagsAvailable?: boolean }

const NEUTRAL: Omit<ProfileComparison, 'hash'> = Object.freeze({ entries: Object.freeze([]), dropped: Object.freeze([]), unavailable: Object.freeze([]), symmetricIntent: false });
export const NEUTRAL_PROFILE: ProfileComparison = Object.freeze({ ...NEUTRAL, hash: hashOf(NEUTRAL) });

const GROUP_KIND_OF: Readonly<Record<string, string>> = Object.freeze({ seating: 'seating', dining: 'dining', work: 'work', sleeping: 'sleeping', reading: 'reading' });

export function profileComparisonOf(profile: DesignPreferenceProfile | undefined, options: ProfileOptions = {}): ProfileComparison {
  if (!profile) return NEUTRAL_PROFILE;
  const eff = effectivePreferences(profile, options.roomId ? { roomId: options.roomId } : {});
  const entries: PreferenceEntry[] = [];
  const dropped: DroppedMeasure[] = [];
  const unavailable: { field: string; reason: ProfileComparison['unavailable'][number]['reason'] }[] = [];
  let symmetricIntent = false;
  const add = (e: Omit<PreferenceEntry, 'id'>) => entries.push({ id: `${e.field}:${e.measureId}${e.groupKind ? `:${e.groupKind}` : ''}`, ...e });
  const strong = (p: Provenance) => RANK[p] >= RANK.accepted_suggestion;

  if (eff.balance) {
    const { value, provenance } = eff.balance;
    if (value === 'symmetric') {
      symmetricIntent = true;
      add({ measureId: 'vc2:balance.pair', direction: 'lower', provenance, weight: 1, field: 'balance',
        explanation: { en: 'You prefer symmetric arrangements, so mirror residuals of symmetric pairs are compared.', tr: 'Simetrik yerleşimi tercih ediyorsunuz; bu yüzden simetrik çiftlerin ayna sapmaları karşılaştırılır.' } });
    } else if (value === 'asymmetric') {
      if (strong(provenance)) dropped.push({ measureId: 'vc2:balance.pair', bases: ['role_pattern'], field: 'balance', provenance });
      else unavailable.push({ field: 'balance', reason: 'inferred_cannot_change_neutral' });
    }
  }
  if (eff.visualWeight && eff.visualWeight.value !== 'unconstrained') {
    const centred = eff.visualWeight.value === 'centred';
    add({ measureId: 'vc2:weight.lateral', direction: centred ? 'lower' : 'higher', provenance: eff.visualWeight.provenance, weight: 1, field: 'visualWeight',
      explanation: centred ? { en: 'You prefer weight centred on the group axis.', tr: 'Ağırlığın grup ekseninde toplanmasını tercih ediyorsunuz.' }
        : { en: 'You prefer weight deliberately off the group axis.', tr: 'Ağırlığın bilerek eksenin dışında olmasını tercih ediyorsunuz.' } });
  }
  if (eff.alignment) {
    // Alignment near misses are measured against DESIGN_STANDARDS (objective): a preference cannot switch an objective measure off.
    if (eff.alignment.value === 'relaxed') unavailable.push({ field: 'alignment', reason: 'objective_measure_not_droppable' });
  }
  if (eff.rhythm && eff.rhythm.value === 'regular') {
    add({ measureId: 'vc2:rhythm.spacing', direction: 'lower', provenance: eff.rhythm.provenance, weight: 1, field: 'rhythm',
      explanation: { en: 'You prefer evenly spaced repeated items.', tr: 'Tekrarlanan öğelerin eşit aralıklı olmasını tercih ediyorsunuz.' } });
  } else if (eff.rhythm) unavailable.push({ field: 'rhythm', reason: 'no_measure' });
  if (eff.openness) {
    const v = eff.openness.value, dz = K.provisional.opennessDeadZone.value;
    const weight = Math.min(1, Math.abs(v - 0.5) * 2);
    if (v > 0.5 + dz) {
      for (const measureId of ['vc2:space.largestFree', 'vc2:space.doorOpenness'] as const) add({ measureId, direction: 'higher', provenance: eff.openness.provenance, weight, field: 'openness',
        explanation: { en: 'You prefer an open room, so larger connected free floor and open door areas are compared.', tr: 'Açık bir oda tercih ediyorsunuz; bu yüzden bağlantılı boş zemin ve açık kapı çevresi karşılaştırılır.' } });
    } else if (v < 0.5 - dz) {
      add({ measureId: 'vc2:cohesion.compact', direction: 'higher', provenance: eff.openness.provenance, weight, field: 'openness',
        explanation: { en: 'You prefer compact grouping, so more compact groups are compared.', tr: 'Sıkı gruplanmış yerleşimi tercih ediyorsunuz; bu yüzden daha sıkı gruplar karşılaştırılır.' } });
    }
  }
  const act = profile.activityPriorities ?? {};
  const prio = (id: keyof typeof act) => { const s = act[id]; return s && s.provenance !== 'unspecified' && typeof s.value === 'number' ? s : undefined; };
  const tv = prio('tv'), conv = prio('conversation');
  const floor = K.provisional.activityMin.value;
  if (tv && conv && Math.max(tv.value!, conv.value!) > floor) {
    const gap = K.provisional.activityGap.value;
    const provenance = RANK[tv.provenance] <= RANK[conv.provenance] ? tv.provenance : conv.provenance;
    if (tv.value! - conv.value! > gap) add({ measureId: 'vc2:focal.seatAngle', direction: 'lower', provenance, weight: Math.min(1, tv.value! - conv.value!), field: 'activityPriorities.tv',
      explanation: { en: 'Watching is prioritised over conversation, so seats facing the focal are compared.', tr: 'İzleme sohbetten önceliklidir; bu yüzden koltukların odağa bakışı karşılaştırılır.' } });
    else if (conv.value! - tv.value! > gap) add({ measureId: 'vc2:focal.conversation', direction: 'lower', provenance, weight: Math.min(1, conv.value! - tv.value!), field: 'activityPriorities.conversation',
      explanation: { en: 'Conversation is prioritised over watching, so seats facing each other are compared.', tr: 'Sohbet izlemeden önceliklidir; bu yüzden koltukların birbirine bakışı karşılaştırılır.' } });
  }
  for (const [activity, kind] of Object.entries(GROUP_KIND_OF)) {
    const s = prio(activity as keyof typeof act);
    if (!s || s.value! <= floor) continue;
    add({ measureId: 'vc2:cohesion.gap', groupKind: kind, direction: 'lower', provenance: s.provenance, weight: Math.min(1, Math.max(0, s.value!)), field: `activityPriorities.${activity}`,
      explanation: { en: `The ${activity} area is prioritised, so its grouping is compared.`, tr: `${activity} alanı önceliklidir; bu yüzden gruplaşması karşılaştırılır.` } });
  }
  for (const field of ['styleTags', 'materials', 'colours'] as const) {
    if (eff[field]) unavailable.push({ field, reason: options.catalogueTagsAvailable ? 'no_positional_effect' : 'no_catalogue_tags' });
  }
  entries.sort((a, b) => RANK[b.provenance] - RANK[a.provenance] || b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const body = { entries, dropped, unavailable, symmetricIntent };
  return Object.freeze({ ...body, hash: hashOf(body) });
}
