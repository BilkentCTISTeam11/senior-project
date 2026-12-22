/**
 * visual-v2 knowledge: an ADDITIVE version next to visual-v1 (which stays unchanged, hash 425268b2). It links the unchanged Design
 * Knowledge v1, spatial-v1 and visual-v1 catalogues by hash, defines the continuous measures, and keeps three things apart:
 *  - measured FACTS (a number about geometry, with an optional standard or internal-policy reference),
 *  - PROVISIONAL heuristics (a Renoda-chosen band or direction; every such constant says 'Renoda provisional'),
 *  - SUBJECTIVE PREFERENCES (a direction that exists only because a person chose it; never part of the neutral comparison).
 * Tolerances are the smallest difference that counts as a difference; anything inside is a tie.
 */
import { DESIGN_KNOWLEDGE_V1 } from '../../design-knowledge/catalog';
import { SPATIAL_KNOWLEDGE_V1 } from '../../functional-zoning/knowledge';
import { hashOf } from '../../graph/hash';
import { VISUAL_KNOWLEDGE_V1 } from '../knowledge';
import type { EvidenceStatus } from '../knowledge';

export type MeasureOrientation = 'lower' | 'higher' | 'observe';
export type MeasureUnit = 'ratio' | 'deg' | 'm' | 'm2' | 'count';
export type MeasureTier = 1 | 2;
type Labels = Readonly<{ en: string; tr: string }>;
type Def = readonly [dimension: string, unit: MeasureUnit, orientation: MeasureOrientation, tier: MeasureTier, evidence: EvidenceStatus, tolerance: number, stage: 1 | 2, applicability: string, labels: Labels];

const defs = {
  'vc2:align.axis': ['alignment', 'deg', 'lower', 1, 'objective', 0.1, 1, 'two or more placed floor items; mean near-miss deviation from the room axes over all floor items (rugs excluded); deliberate angles do not count',
    { en: 'Near-miss angle to the room axes', tr: 'Oda eksenlerine yakın ama hizasız açı' }],
  'vc2:align.centreline': ['alignment', 'ratio', 'lower', 1, 'objective', 0.01, 1, 'a functional group with two or more floor pieces; summed near-miss offsets between pieces to the shared centre-lines (group facing axis and its side axis), over the group size; intentional offsets do not count',
    { en: 'Near-miss offset to shared centre-lines', tr: 'Ortak merkez çizgilerine yakın ama kaymış mesafe' }],
  'vc2:cohesion.gap': ['cohesion', 'ratio', 'lower', 1, 'objective', 0.1, 1, 'a functional group with an anchor and at least one member; mean distance beyond the related-gap reference, over the reference, saturating at 1 per member',
    { en: 'Distance beyond the related-gap reference', tr: 'İlişkili-boşluk referansını aşan mesafe' }],
  'vc2:cohesion.compact': ['cohesion', 'ratio', 'observe', 2, 'provisional-recommendation', 0.02, 1, 'a functional group with two or more pieces; footprint area over convex-hull area (higher = more compact)',
    { en: 'Group compactness', tr: 'Grup sıkılığı' }],
  'vc2:weight.lateral': ['visualWeight', 'ratio', 'observe', 2, 'subjective-preference', 0.03, 1, 'a functional group with two or more pieces; lateral offset of the volume-weighted (else footprint-weighted) centroid over the lateral half-extent',
    { en: 'Lateral visual-weight offset', tr: 'Yanal görsel ağırlık kayması' }],
  'vc2:proportion.context': ['proportion', 'ratio', 'observe', 2, 'objective', 0, 1, 'a functional group with an anchor; group footprint over room area, with each member length over the anchor length as detail; no standard exists, so it is an observation only',
    { en: 'Group scale in the room', tr: 'Grubun odadaki ölçeği' }],
  'vc2:space.occupancy': ['negativeSpace', 'ratio', 'observe', 2, 'objective', 0, 1, 'a room with at least one floor item; footprint over room area (overlaps not subtracted)',
    { en: 'Floor occupancy', tr: 'Zemin doluluğu' }],
  'vc2:space.fragmentation': ['negativeSpace', 'ratio', 'lower', 1, 'provisional-recommendation', 0.02, 2, 'stage 2, shortlisted finalists only; 1 - largest connected free region over all free floor',
    { en: 'Free-floor fragmentation', tr: 'Boş zeminin parçalanması' }],
  'vc2:space.largestFree': ['negativeSpace', 'ratio', 'observe', 2, 'provisional-recommendation', 0.01, 2, 'stage 2; largest connected free region over room area',
    { en: 'Largest free region', tr: 'En büyük boş bölge' }],
  'vc2:space.doorOpenness': ['negativeSpace', 'ratio', 'observe', 2, 'provisional-recommendation', 0.02, 2, 'stage 2; free share of the floor within the door-adjacent radius, mean over the room doors',
    { en: 'Openness next to doors', tr: 'Kapı çevresindeki açıklık' }],
  'vc2:focal.coneBreach': ['focal', 'ratio', 'lower', 1, 'objective', 0.01, 1, 'a seating group and at least one focal (declared or registry); share of seats that face no focal within the viewing-cone reference',
    { en: 'Seats facing no focal', tr: 'Hiçbir odağa bakmayan koltuklar' }],
  'vc2:focal.seatAngle': ['focal', 'deg', 'observe', 2, 'subjective-preference', 1, 1, 'a seating group and at least one focal; mean angle between each seat and its nearest focal',
    { en: 'Seat angle to the nearest focal', tr: 'Koltukların en yakın odağa açısı' }],
  'vc2:focal.conversation': ['focal', 'deg', 'observe', 2, 'subjective-preference', 1, 1, 'a seating group with two or more seats; mean angle between each seat and the centre of the other seats',
    { en: 'Seats facing each other', tr: 'Koltukların birbirine bakışı' }],
  'vc2:focal.ambiguity': ['focal', 'count', 'observe', 2, 'objective', 0, 1, 'a seating group with two or more focals; observation only, no focal is required to dominate',
    { en: 'Several focals', tr: 'Birden çok odak' }],
  'vc2:balance.pair': ['balance', 'ratio', 'lower', 1, 'provisional-recommendation', 0.02, 1, 'a pair implied by the role pattern (bed with two bedside pieces), declared by the caller, or (profile) two like pieces on opposite sides of an anchor; mirror residual over the pair span; asymmetry is never flagged where no symmetry is implied or declared',
    { en: 'Mirror residual of a symmetric pair', tr: 'Simetrik çiftin ayna sapması' }],
  'vc2:rhythm.spacing': ['rhythm', 'ratio', 'observe', 2, 'subjective-preference', 0.03, 1, 'three or more collinear items of one category; coefficient of variation of their spacing',
    { en: 'Spacing variation of repeated items', tr: 'Tekrarlanan öğelerde aralık değişimi' }],
} as const satisfies Record<string, Def>;

export type MeasureId = keyof typeof defs;
export interface MeasureDef { readonly dimension: string; readonly unit: MeasureUnit; readonly orientation: MeasureOrientation; readonly tier: MeasureTier;
  readonly evidence: EvidenceStatus; readonly tolerance: number; readonly stage: 1 | 2; readonly applicability: string; readonly labels: Labels }
const measures = Object.freeze(Object.fromEntries(Object.entries(defs).map(([id, [dimension, unit, orientation, tier, evidence, tolerance, stage, applicability, labels]]) =>
  [id, Object.freeze({ dimension, unit, orientation, tier, evidence, tolerance, stage, applicability, labels: Object.freeze(labels) })]))) as Readonly<Record<MeasureId, MeasureDef>>;

const PROVISIONAL = 'Renoda provisional' as const;
const provisional = (value: number, unit: MeasureUnit | 'count', note: string) => Object.freeze({ value, unit, provenance: PROVISIONAL, note });

const content = Object.freeze({
  version: 'visual-v2' as const,
  baseVersion: DESIGN_KNOWLEDGE_V1.id, baseHash: DESIGN_KNOWLEDGE_V1.hash,
  spatialVersion: SPATIAL_KNOWLEDGE_V1.version, spatialHash: SPATIAL_KNOWLEDGE_V1.hash,
  visualV1Version: VISUAL_KNOWLEDGE_V1.version, visualV1Hash: VISUAL_KNOWLEDGE_V1.hash,
  measures,
  /** Existing reference leaves are read through visual-v1 (never retyped). */
  references: Object.freeze({ axisSnapDeg: VISUAL_KNOWLEDGE_V1.references.axisSnapDeg, sharedLineM: VISUAL_KNOWLEDGE_V1.references.sharedLineM,
    relatedGapM: VISUAL_KNOWLEDGE_V1.references.relatedGapM, focalConeDeg: VISUAL_KNOWLEDGE_V1.references.focalConeDeg, orientationDeg: VISUAL_KNOWLEDGE_V1.references.orientationDeg }),
  provisional: Object.freeze({
    alignedEpsDeg: provisional(0.5, 'deg', 'below this deviation an item counts as exactly on an axis'),
    nearMissMaxM: provisional(0.15, 'm', 'a centre-line offset above the shared-line reference and up to this is a near miss; larger offsets read as intentional'),
    minGroupSizeM: provisional(0.5, 'm', 'floor for the group size used to normalise offsets'),
    gridCellM: provisional(0.1, 'm', 'stage-2 free-space raster cell; coarsened automatically above the cell budget'),
    maxCells: provisional(40000, 'count', 'stage-2 raster cell budget'),
    doorProbeM: provisional(0.9, 'm', 'radius of the door-adjacent openness measure'),
    opennessDeadZone: provisional(0.1, 'ratio', 'openness preferences within this distance of 0.5 do not rank'),
    activityGap: provisional(0.1, 'ratio', 'activity priorities closer than this are treated as equal'),
    activityMin: provisional(0.3, 'ratio', 'activity priorities at or below this are not priorities and are ignored'),
    minRepeat: provisional(3, 'count', 'items of one category needed to speak of rhythm'),
  }),
  /** Hierarchy of the comparison, in words: the eligible band comes first and is never widened; tier 1 (neutral, measured) decides by dominance; tier 2 (profile) only breaks ties. */
  ranking: Object.freeze({ order: Object.freeze(['eligible_band', 'verified', 'tier1_dominance', 'tier2_profile_lexicographic', 'return_A_when_unresolved']) }),
});
export const VISUAL_KNOWLEDGE_V2 = Object.freeze({ ...content, hash: hashOf(content) });
export const VISUAL_V2_MEASURE_IDS = Object.freeze(Object.keys(defs) as MeasureId[]);
