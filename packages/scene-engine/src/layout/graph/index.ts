/**
 * AI-33 Phase 2: Spatial Relationship Graph (shadow only). Public surface of layout/graph, re-exported by layout/index.ts (explicit block).
 */
export * from './types';
export type * from './phase3';
export {
  capabilitiesOf, candidateRoles, roleEntryOf, populationOf, isSeatEntry, ROLE_REGISTRY, VALIDATOR_ONLY_SLUGS, POPULATIONS, POPULATION_SETS,
  type LightingClass, type PopulationName, type RegistryEntry,
} from './roles';
export { RELATION_TEMPLATES, TEMPLATE_INDEX, templateById, resolveDSPath, validateTemplates } from './templates';
export { buildRelationGraph, edgeIdOf } from './graph';
export { toLayoutGroups } from './adapter';
export { evaluateRelationGraph } from './evaluate';
export { diffQualityReports, type LegacyDiffContext } from './diff';
export { fnv1a, stableJSON, hashOf } from './hash';
