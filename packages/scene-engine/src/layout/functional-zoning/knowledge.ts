import { MIN_HEADROOM } from '../../headroom';
import { WALKWAY_GRID_CELL_M } from '../../walkway';
import { DESIGN_KNOWLEDGE_V1 } from '../design-knowledge/catalog';
import { DESIGN_STANDARDS } from '../designStandards';
import { hashOf } from '../graph/hash';

type Purpose = 'opening_geometry' | 'circulation' | 'furniture_use' | 'conversation' | 'shared_use';
type Tier = 'physical_observation' | 'functional' | 'ergonomic' | 'user_preference';
type Labels = Readonly<{ en: string; tr: string }>;
type Descriptor = readonly [purpose: Purpose, tier: Tier, source: string, labels: Labels];

const definitions = {
  'opening:swing': ['opening_geometry', 'physical_observation', 'geometry.ts#doorSwingPolygon', { en: 'Door swing obstructions', tr: 'Kapı açılımındaki engeller' }],
  'opening:approach': ['circulation', 'functional', 'geometry.ts#openingFrameFootprint', { en: 'Opening approach obstructions', tr: 'Açıklığa yaklaşma alanındaki engeller' }],
  'window:sill-band': ['opening_geometry', 'functional', 'geometry.ts#openingFrameFootprint', { en: 'Obstructions in the window height band', tr: 'Pencere yüksekliği bandındaki engeller' }],
  'window:operation': ['opening_geometry', 'functional', 'RoomOpeningSchema', { en: 'Window operation and handle reach', tr: 'Pencereyi açma ve kola erişim' }],
  'route:connection': ['circulation', 'functional', 'walkway.ts#createWalkwayGrid', { en: 'Continuous route at the tested width', tr: 'Test edilen genişlikte kesintisiz rota' }],
  'use:intrusion': ['furniture_use', 'functional', 'layout/useZones.ts#useZoneShape', { en: 'Largest overlap with a furniture-use region', tr: 'Mobilya kullanım alanındaki en büyük çakışma' }],
  'zone:overlap': ['shared_use', 'user_preference', 'zones.ts#zoneOverlapArea', { en: 'Shared activity-zone area', tr: 'Ortak etkinlik alanı' }],
  'conversation:facing': ['conversation', 'ergonomic', 'layout/graph/measures.ts#towardsDeg', { en: 'Angle to a conversation partner', tr: 'Sohbet partnerine göre yön açısı' }],
  'conversation:spacing': ['conversation', 'ergonomic', 'geometry.ts#polygonDistance', { en: 'Gap between conversation seats', tr: 'Sohbet koltukları arasındaki boşluk' }],
  'conversation:coherence': ['conversation', 'ergonomic', 'layout/graph/measures.ts#towardsDeg', { en: 'Mutually oriented seating components', tr: 'Karşılıklı yönelmiş oturma kümeleri' }],
} as const satisfies Record<string, Descriptor>;

const rules = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([id, [purpose, tier, source, labels]]) =>
  [id, Object.freeze({ purpose, tier, source, labels: Object.freeze(labels) })]),
)) as Readonly<Record<keyof typeof definitions, Readonly<{ purpose: Purpose; tier: Tier; source: string; labels: Labels }>>>;

const content = Object.freeze({
  version: 'spatial-v1' as const,
  baseVersion: DESIGN_KNOWLEDGE_V1.id,
  baseHash: DESIGN_KNOWLEDGE_V1.hash,
  rules,
  defaults: Object.freeze({
    widthM: DESIGN_STANDARDS.circulation.walkwayM.comfort,
    widthSamplesM: DESIGN_STANDARDS.circulation.walkwayLadderM,
    approachDepthM: DESIGN_STANDARDS.circulation.walkwayM.comfort,
    conversationAngleDeg: DESIGN_STANDARDS.tvViewing.angleDeg.conversationFloor,
    headroomReferenceM: MIN_HEADROOM,
    rasterCellM: WALKWAY_GRID_CELL_M,
  }),
});

export const SPATIAL_KNOWLEDGE_V1 = Object.freeze({ ...content, hash: hashOf(content) });

export type SpatialRule = keyof typeof definitions;
export type SpatialState = 'satisfied' | 'violated' | 'unmeasurable' | 'not_applicable' | 'observed';
export type SpatialEvidenceStatus = 'geometry' | 'internal_policy' | 'renoda_provisional' | 'caller_context' | 'missing';
export type SpatialReason = 'missing_geometry' | 'no_region' | 'not_applicable' | 'unverified_operation' | 'profile_unknown' | 'budget' | 'timing_unknown';
export type SpatialMeasure = Readonly<{ value: number; unit: 'm' | 'm²' | 'deg' | 'count' }>;

export interface SpatialFinding {
  readonly ruleId: SpatialRule;
  readonly version: typeof content.version;
  readonly purpose: Purpose;
  readonly tier: Tier;
  readonly status: SpatialState;
  readonly severity: 'advisory' | 'informational';
  readonly evidence: SpatialEvidenceStatus;
  readonly source: string;
  readonly zoneIds: readonly string[];
  readonly itemIds: readonly string[];
  readonly openingIds: readonly string[];
  readonly measurement?: SpatialMeasure;
  readonly limit?: { readonly kind: 'min' | 'max'; readonly value: number };
  readonly reason?: SpatialReason;
  readonly explanation: Labels;
}

const reasons: Record<SpatialReason, Labels> = {
  missing_geometry: { en: 'Required geometry is unavailable.', tr: 'Gereken geometri mevcut değil.' },
  no_region: { en: 'No verified approach region is available.', tr: 'Doğrulanmış bir yaklaşma alanı yok.' },
  not_applicable: { en: 'This check does not apply.', tr: 'Bu kontrol geçerli değil.' },
  unverified_operation: { en: 'Handle reach and operation geometry are unverified.', tr: 'Kola erişim ve açılım geometrisi doğrulanmadı.' },
  profile_unknown: { en: 'The requested vertical clearance cannot be verified here.', tr: 'İstenen düşey boşluk bu alanda doğrulanamıyor.' },
  budget: { en: 'The analysis exceeds the raster budget.', tr: 'Analiz, ızgara işlem sınırını aşıyor.' },
  timing_unknown: { en: 'Simultaneous use has not been established.', tr: 'Eşzamanlı kullanım doğrulanmadı.' },
};
const numbers = { en: new Intl.NumberFormat('en', { maximumFractionDigits: 3 }), tr: new Intl.NumberFormat('tr', { maximumFractionDigits: 3 }) };
const outcomes: Record<SpatialState, Labels> = {
  satisfied: { en: 'satisfied', tr: 'sağlandı' },
  violated: { en: 'violated', tr: 'sağlanmadı' },
  observed: { en: 'measured', tr: 'ölçüldü' },
  unmeasurable: { en: 'unmeasurable', tr: 'ölçülemedi' },
  not_applicable: { en: 'not applicable', tr: 'geçerli değil' },
};

type FindingInput = Pick<SpatialFinding, 'ruleId' | 'status' | 'evidence'> &
  Partial<Pick<SpatialFinding, 'zoneIds' | 'itemIds' | 'openingIds' | 'measurement' | 'limit' | 'reason'>>;
export function spatialFinding(input: FindingInput): SpatialFinding {
  const { purpose, tier, source, labels } = rules[input.ruleId];
  const text = (language: keyof Labels): string => {
    const { measurement, limit, reason, status } = input;
    const unit = measurement?.unit === 'deg' ? '°' : measurement?.unit === 'count' ? '' : ` ${measurement?.unit}`;
    const value = measurement ? ` (${numbers[language].format(measurement.value)}${unit}${limit ? `, ${limit.kind === 'max' ? '≤' : '≥'} ${numbers[language].format(limit.value)}${unit}` : ''})` : '';
    return `${labels[language]} — ${outcomes[status][language]}${value}.${reason ? ` ${reasons[reason][language]}` : ''}`;
  };
  return { version: content.version, purpose, tier, source, severity: input.status === 'violated' ? 'advisory' : 'informational',
    itemIds: [], zoneIds: [], openingIds: [], ...input, explanation: { en: text('en'), tr: text('tr') } };
}
