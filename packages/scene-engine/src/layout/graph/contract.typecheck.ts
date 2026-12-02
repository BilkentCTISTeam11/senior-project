/**
 * Phase 3 owner decision 1 (2026-12-02): compile-time contract checks for graph violations. Never imported; `tsc --noEmit` (the package
 * typecheck) fails if a `@ts-expect-error` below stops erroring, i.e. if a graph-only template id could again be cast into the closed
 * legacy `QualityRuleId` union and stored as a graph extra, or an extra could reach a legacy report / diff key.
 */
import type { QualityRuleId, QualityViolation } from '../functionalQuality';
import type { GraphExtraViolation, GraphViolation } from './types';

const evidence = { measured: 1, limit: 0.6, unit: 'm' as const };
const fields = { templateId: 'near:lamp>reading', provenance: 'template' as const, magnitude: 1, edgeId: 'e:00000000' };

/** The well-formed graph-only extra: identified by `templateId`, no `ruleId`. */
export const okExtra: GraphExtraViolation = { kind: 'graph', severity: 'comfort', itemIds: ['a'], evidence, ...fields };

/** The legacy-mapped violation keeps its real `ruleId`. */
export const okLegacy: GraphViolation = { ruleId: 'seating.coffeeGap', severity: 'comfort', itemIds: ['a'], evidence, ...fields };

// @ts-expect-error the old Phase 2 cast (template id as QualityRuleId) must not type-check as a graph extra
export const castExtra: GraphExtraViolation = { kind: 'graph', ruleId: fields.templateId as QualityRuleId, severity: 'comfort', itemIds: ['a'], evidence, ...fields };

// @ts-expect-error an extra without the `kind: 'graph'` discriminator is not a graph extra
export const untagged: GraphExtraViolation = { severity: 'comfort', itemIds: ['a'], evidence, ...fields };

// @ts-expect-error an extra is not a legacy QualityViolation (no ruleId), so it cannot enter a LayoutQualityReport or a diff key
export const leaked: QualityViolation = okExtra;
