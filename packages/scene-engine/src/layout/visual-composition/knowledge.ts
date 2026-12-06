import { DESIGN_KNOWLEDGE_V1 } from '../design-knowledge/catalog';
import { DESIGN_STANDARDS } from '../designStandards';
import { SPATIAL_KNOWLEDGE_V1 } from '../functional-zoning/knowledge';
import { hashOf } from '../graph/hash';
import { QUALITY_LIMITS } from '../quality';

export type VisualDimension = 'alignment' | 'cohesion' | 'visualWeight' | 'proportion' | 'negativeSpace' | 'focal' | 'balance' | 'rhythm' | 'appearance';
export type EvidenceStatus = 'objective' | 'provisional-recommendation' | 'subjective-preference' | 'unavailable';
export type VisualConfidence = 'high' | 'medium' | 'low';
export type VisualUnit = 'm' | 'm2' | 'm3' | 'deg' | 'ratio' | 'count';
type Labels = Readonly<{ en: string; tr: string }>;
type Descriptor = readonly [dimension: VisualDimension, units: readonly VisualUnit[], applicability: string, provenance: string, confidence: VisualConfidence, labels: Labels];

const definitions = {
  'vc:alignment.axes': ['alignment', ['deg', 'count'], 'two or more placed floor items (rugs excluded)', 'reuses DESIGN_STANDARDS.alignment; near-miss lower bound is Renoda provisional', 'high',
    { en: 'Alignment with the room axes', tr: 'Oda eksenleriyle hizalama' }],
  'vc:cohesion.group': ['cohesion', ['ratio', 'm', 'count'], 'a functional group with two or more placed pieces', 'reuses QUALITY_LIMITS.relatedGapM; compactness band is Renoda provisional', 'medium',
    { en: 'Group cohesion', tr: 'Grup bütünlüğü' }],
  'vc:weight.distribution': ['visualWeight', ['m2', 'm3', 'ratio', 'm'], 'a functional group with two or more placed pieces', 'Renoda provisional proxy (footprint area, bounding volume); not mass', 'medium',
    { en: 'Visual-weight distribution about the group axis', tr: 'Grup eksenine göre görsel ağırlık dağılımı' }],
  'vc:proportion.scale': ['proportion', ['ratio'], 'a group with an anchor and at least one other piece', 'objective size ratios; no standard limit', 'high',
    { en: 'Relative scale within the group', tr: 'Grup içindeki göreli ölçek' }],
  'vc:space.negative': ['negativeSpace', ['ratio', 'm2', 'count'], 'a room with at least one placed floor item', 'occupancy band is Renoda provisional', 'medium',
    { en: 'Negative-space distribution', tr: 'Boş alan dağılımı' }],
  'vc:focal.organisation': ['focal', ['deg', 'count'], 'a seating group bound to a registry focal (TV only)', 'reuses DESIGN_STANDARDS.tvViewing.angleDeg.floor', 'medium',
    { en: 'Focal organisation', tr: 'Odak organizasyonu' }],
  'vc:balance.symmetry': ['balance', ['m', 'ratio', 'deg'], 'a flanking pair (bed with two bedside pieces, or two matching pieces on opposite sides of an anchor) or a caller preference', 'tolerances are Renoda provisional except facing (DESIGN_STANDARDS.alignment.orientationDeg)', 'medium',
    { en: 'Symmetric balance where implied', tr: 'Ima edilen yerde simetrik denge' }],
  'vc:rhythm.repetition': ['rhythm', ['ratio', 'count'], 'three or more collinear items of one category', 'spacing variation band is Renoda provisional and applies only with a caller preference', 'medium',
    { en: 'Rhythm of repeated items', tr: 'Tekrarlanan öğelerin ritmi' }],
  'vc:appearance.availability': ['appearance', ['count'], 'always', 'catalogue tags are claims, never observed properties', 'high',
    { en: 'Appearance metadata availability', tr: 'Görünüm üst verisinin mevcudiyeti' }],
} as const satisfies Record<string, Descriptor>;

export type VisualRuleId = keyof typeof definitions;
const PROVISIONAL = 'Renoda provisional' as const;
const provisional = (value: number, unit: VisualUnit, note: string) => Object.freeze({ value, unit, provenance: PROVISIONAL, note });
const reference = (path: string, value: number) => Object.freeze({ path, value });

const rules = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([id, [dimension, units, applicability, provenance, confidence, labels]]) =>
  [id, Object.freeze({ dimension, units: Object.freeze([...units]), applicability, provenance, confidence, labels: Object.freeze(labels) })]))) as Readonly<Record<VisualRuleId, Readonly<{
  dimension: VisualDimension; units: readonly VisualUnit[]; applicability: string; provenance: string; confidence: VisualConfidence; labels: Labels }>>>;

const content = Object.freeze({
  version: 'visual-v1' as const,
  baseVersion: DESIGN_KNOWLEDGE_V1.id,
  baseHash: DESIGN_KNOWLEDGE_V1.hash,
  spatialVersion: SPATIAL_KNOWLEDGE_V1.version,
  spatialHash: SPATIAL_KNOWLEDGE_V1.hash,
  rules,
  /** Existing leaves, referenced by path and read from their source at load (never retyped). */
  references: Object.freeze({
    axisSnapDeg: reference('DESIGN_STANDARDS.alignment.axisSnapDeg', DESIGN_STANDARDS.alignment.axisSnapDeg),
    orientationDeg: reference('DESIGN_STANDARDS.alignment.orientationDeg', DESIGN_STANDARDS.alignment.orientationDeg),
    sharedLineM: reference('DESIGN_STANDARDS.wall.contactM', DESIGN_STANDARDS.wall.contactM),
    relatedGapM: reference('QUALITY_LIMITS.relatedGapM', QUALITY_LIMITS.relatedGapM),
    focalConeDeg: reference('DESIGN_STANDARDS.tvViewing.angleDeg.floor', DESIGN_STANDARDS.tvViewing.angleDeg.floor),
  }),
  provisional: Object.freeze({
    alignedEpsDeg: provisional(0.5, 'deg', 'below this deviation an item counts as exactly on an axis'),
    compactnessMin: provisional(0.3, 'ratio', 'footprint area over hull area of a group'),
    occupancyMax: provisional(0.45, 'ratio', 'floor occupancy above which the room reads as crowded'),
    centredLateralMax: provisional(0.25, 'ratio', 'lateral weight offset over lateral extent; applies only with a caller preference for centred weight'),
    symmetryPositionM: provisional(0.1, 'm', 'mirror position residual of a flanking pair'),
    symmetrySizeRatio: provisional(0.1, 'ratio', 'relative footprint-area difference of a flanking pair'),
    rhythmGapCvMax: provisional(0.25, 'ratio', 'coefficient of variation of centre spacing; applies only with a caller preference for regular rhythm'),
    minRepeat: provisional(3, 'count', 'items of one category needed to speak of rhythm'),
  }),
});

export const VISUAL_KNOWLEDGE_V1 = Object.freeze({ ...content, hash: hashOf(content) });
export const VISUAL_RULE_IDS = Object.freeze(Object.keys(definitions) as VisualRuleId[]);
