import { entranceOpeningIndex, type SceneDocument } from '@keyif/scene-schema';
import { effectiveRoom } from '../../effectiveRoom';
import { itemDims } from '../../itemDims';
import { validateScene, type PlacementIssue } from '../../validation';
import { evaluateRelationGraph, type GraphMeasurement } from '../graph/evaluate';
import { resolveBound } from '../graph/tiers';
import type { EdgeResult, GraphEvalContext, IntendedEdge, MeasureId, RelationGraph, RoleAssignment } from '../graph/types';
import type { QualityUnit } from '../functionalQuality';
import { appendLayoutVolumeIssues, isUnsafeLayoutIssue } from '../solve';
import { DESIGN_KNOWLEDGE_V1, type DesignKnowledgeSource, type DesignTierCategory, type DesignTierName, type RelationRule, type SafetyRule } from './catalog';
import { describeAssessment } from './explanation';

export type DesignAssessmentStatus = 'not_applicable' | 'satisfied' | 'violated' | 'unmeasurable';
export type DesignAssessmentTier = 'hard' | 'physical_advisory' | Exclude<DesignTierCategory, 'generation' | 'safety'>;
export type AssessmentReason = 'no_binding' | 'role_unresolved' | 'condition_not_met' | 'generation_only' | 'subject_unavailable' | 'dimensions_missing'
  | 'screen_width_unavailable' | 'nonfinite_measurement' | 'no_opening_path';

export interface AssessmentLimit {
  readonly tier: DesignAssessmentTier;
  readonly unit: QualityUnit;
  readonly min?: number;
  readonly max?: number;
  readonly exclusive?: true;
  /** The interval shown by the existing evaluator, before any comparison tolerance. */
  readonly reported?: number | readonly [number, number];
}

export interface DesignMeasurement {
  readonly type: MeasureId | 'unsafeIssueCount' | 'openingIssueCount';
  readonly value: number;
  readonly unit: QualityUnit;
}

type SafetyEvidence = Readonly<Pick<PlacementIssue, 'code' | 'severity' | 'itemIds'>>;

export interface DesignAssessment {
  readonly ruleId: string;
  readonly knowledgeVersion: 'v1';
  readonly family: RelationRule['family'] | 'physicalSafety' | 'openingAccess';
  readonly status: DesignAssessmentStatus;
  readonly tier?: DesignAssessmentTier;
  readonly severity?: 'hard' | 'floor' | 'comfort' | 'aesthetic' | 'advisory';
  readonly reason?: AssessmentReason;
  readonly edgeId?: string;
  readonly groupId?: string;
  readonly itemIds: readonly string[];
  readonly roles: readonly RoleAssignment[];
  readonly sources: readonly DesignKnowledgeSource[];
  readonly measurement?: DesignMeasurement;
  readonly limits: readonly AssessmentLimit[];
  readonly appliedLimit?: AssessmentLimit;
  readonly issueEvidence?: readonly SafetyEvidence[];
  readonly openingIds?: readonly string[];
  readonly testedWalkwayWidthM?: number;
  readonly binding?: { readonly provenance: IntendedEdge['provenance']; readonly uncertain: boolean };
  readonly explanation: { readonly en: string; readonly tr: string };
}

export interface DesignAssessmentReport {
  readonly version: 'v1';
  readonly knowledgeHash: string;
  readonly graphHash: string;
  readonly assessments: readonly DesignAssessment[];
  readonly unresolved: RelationGraph['unresolved'];
  readonly unsupportedItemIds: readonly string[];
  readonly missingDimensionIds: readonly string[];
  readonly byFamily: Readonly<Partial<Record<DesignAssessment['family'], Readonly<Record<DesignAssessmentStatus, number>>>>>;
}

export type AssessmentContext = Pick<GraphEvalContext, 'room' | 'products'>;

/** Future suggestions can cite a real observation. This evidence cannot be used as action authorization. */
export interface DesignSuggestionEvidence {
  readonly kind: 'design_suggestion';
  readonly knowledgeVersion: DesignAssessmentReport['version'];
  readonly knowledgeHash: string;
  readonly graphHash: string;
  readonly ruleId: string;
  readonly itemIds: readonly string[];
  readonly measurement: DesignMeasurement;
  readonly limits: readonly AssessmentLimit[];
  readonly requiresApproval: true;
}

const knowledge = DESIGN_KNOWLEDGE_V1;
const RELATION_TIERS = ['floor', 'preferred', 'aesthetic'] as const;
const UNKNOWN_OBSTACLE_SENSITIVE = new Set<MeasureId>(['sightLineBlockers', 'chairPullout', 'bedSideOpen', 'bedNightstandGap', 'storageFrontClear']);

function sourcesOf(rule: RelationRule | SafetyRule, names: readonly DesignTierName[]) {
  const ids = new Set([rule.provenanceId, ...names.flatMap((name) => {
    const tier = rule.tiers[name];
    return tier ? [tier.provenanceId] : [];
  })]);
  return knowledge.sources.filter((source) => ids.has(source.id));
}

function limitsOf(rule: RelationRule, measurement: Extract<GraphMeasurement, { kind: 'value' }>) {
  return RELATION_TIERS.flatMap<{ name: (typeof RELATION_TIERS)[number]; limit: AssessmentLimit }>((name) => {
    const spec = rule.template.tiers[name];
    const tier = rule.tiers[name]?.category;
    if (!spec || !tier || tier === 'safety' || tier === 'generation') return [];
    const common = { tier, unit: rule.template.unit };
    if (name === 'floor' && measurement.exclusiveBand) {
      const [min, max] = measurement.exclusiveBand;
      return [{ name, limit: { ...common, min, max, exclusive: true } }];
    }
    return [{ name, limit: { ...common, ...resolveBound(spec, measurement.geo) } }];
  });
}

function described(row: Omit<DesignAssessment, 'explanation'>): DesignAssessment {
  return { ...row, explanation: describeAssessment(row) };
}

/** Read-only advice for the materialized scene. Existing placement, scoring and authorization paths do not call this. */
export function assessDesignKnowledge(graph: RelationGraph, scene: SceneDocument, context: AssessmentContext): DesignAssessmentReport {
  const room = effectiveRoom(context.room, scene);
  const products = context.products;
  const itemIds = new Set(scene.items.map((item) => item.id));
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const groups = new Map(graph.groups.map((group) => [group.id, [...group.anchorIds, ...group.members.map((member) => member.nodeId)]]));
  const missingDimensions = new Set(scene.items.filter((item) => {
    const dims = itemDims(item, products);
    return !dims || [dims.width, dims.depth, dims.height].some((value) => !Number.isFinite(value) || value <= 0);
  }).map((item) => item.id));
  const uncertainIds = new Set(graph.unresolved.flatMap((row) => row.nodeIds));
  const unsupportedItemIds = [...itemIds].filter((id) => !nodes.has(id) || nodes.get(id)?.unknown !== undefined).sort();
  const results = new Map<string, DesignAssessment[]>();

  evaluateRelationGraph(graph, scene, { room, products, mode: 'full', geometric: false, intendedSubjects: true }, (edge, result, measure) => {
    const rule = knowledge.rulesById[edge.templateId];
    if (rule?.kind !== 'relation') return;
    const groupSubjects = [edge.source, edge.target].flatMap((id) => groups.get(id) ?? []);
    const intendedIds = measure.kind === 'value'
      ? [...measure.head, ...measure.tail, edge.source, edge.target, ...groupSubjects]
      : [edge.source, edge.target, ...groupSubjects];
    const affected = [...new Set(intendedIds.filter((id) => nodes.has(id) || itemIds.has(id)))];
    const base = {
      ruleId: rule.id, knowledgeVersion: knowledge.id, family: rule.family, edgeId: edge.id,
      ...(edge.groupId ? { groupId: edge.groupId } : {}),
      itemIds: affected, roles: graph.roles.filter((role) => affected.includes(role.nodeId)),
      sources: sourcesOf(rule, RELATION_TIERS),
      binding: { provenance: edge.provenance, uncertain: affected.some((id) => uncertainIds.has(id) || nodes.get(id)?.confidence === 'heuristic') },
    };
    const row = described({ ...base, ...relationEvidence(rule, result, measure, affected, missingDimensions) });
    const list = results.get(rule.id) ?? [];
    list.push(row);
    results.set(rule.id, list);
  });

  let unreachable: readonly string[] = [];
  const validation = validateScene(room, scene, products, { walkwayWidth: knowledge.standards.circulation.walkwayM.hard },
    (blocked) => { unreachable = blocked; });
  appendLayoutVolumeIssues(scene, products, room.floorPolygon, validation.issues);
  const assessments = knowledge.rules.flatMap((rule): readonly DesignAssessment[] => {
    if (rule.kind === 'safety') return [safetyAssessment(rule, validation.issues, unreachable, room, graph, missingDimensions)];
    const bound = results.get(rule.id);
    if (bound) return bound;
    const generationOnly = !RELATION_TIERS.some((name) => rule.tiers[name]);
    // A real unresolved assignment or absent catalogue may hide a candidate subject. Neither proves applicability.
    const targetRole = typeof rule.template.target === 'string' ? undefined : rule.template.target.role;
    const missingRelevant = [...missingDimensions].some((id) => nodes.get(id)?.candidates
      .some((role) => role === rule.template.source.role || role === targetRole));
    const unresolved = graph.unresolved.some((row) => row.nodeIds.some((id) => nodes.get(id)?.candidates.includes(rule.template.source.role)));
    const mayBeMissing = !generationOnly && rule.template.binding !== 'explicit' && (missingRelevant || unresolved);
    return [described({
      ruleId: rule.id, knowledgeVersion: knowledge.id, family: rule.family,
      status: mayBeMissing ? 'unmeasurable' : 'not_applicable',
      reason: generationOnly ? 'generation_only' : mayBeMissing ? (missingRelevant ? 'dimensions_missing' : 'role_unresolved') : 'no_binding',
      itemIds: [], roles: [], sources: sourcesOf(rule, RELATION_TIERS), limits: [],
    })];
  });
  const byFamily: Partial<Record<DesignAssessment['family'], Record<DesignAssessmentStatus, number>>> = {};
  for (const row of assessments) {
    const counts = byFamily[row.family] ??= { not_applicable: 0, unmeasurable: 0, satisfied: 0, violated: 0 };
    counts[row.status]++;
  }
  return { version: knowledge.id, knowledgeHash: knowledge.hash, graphHash: graph.hash, assessments, unresolved: graph.unresolved,
    missingDimensionIds: [...missingDimensions].sort(), unsupportedItemIds, byFamily };
}

function relationEvidence(rule: RelationRule, result: Readonly<EdgeResult>, data: GraphMeasurement, affected: readonly string[], missing: ReadonlySet<string>):
Pick<DesignAssessment, 'status' | 'reason' | 'tier' | 'severity' | 'limits' | 'measurement' | 'appliedLimit'> {
  const suppressed = (status: 'unmeasurable' | 'not_applicable', reason: AssessmentReason) => ({ status, reason, limits: [] });
  if (!RELATION_TIERS.some((name) => rule.tiers[name])) return suppressed('not_applicable', 'generation_only');
  if (affected.some((id) => missing.has(id))) return suppressed('unmeasurable', 'dimensions_missing');
  if (data.kind === 'na') return suppressed('not_applicable', 'condition_not_met');
  if (data.kind === 'unplaced') return suppressed('unmeasurable', 'subject_unavailable');
  if (missing.size > 0 && UNKNOWN_OBSTACLE_SENSITIVE.has(rule.template.measure)) return suppressed('unmeasurable', 'dimensions_missing');
  if (!Number.isFinite(data.value)) return suppressed('unmeasurable', 'nonfinite_measurement');
  const measurement: DesignMeasurement = { type: rule.template.measure, value: data.value, unit: result.unit };
  if (data.inferredScreenWidth) return suppressed('unmeasurable', 'screen_width_unavailable');
  const violated = result.tier === 'floor' || result.tier === 'comfort' || result.tier === 'aesthetic';
  const limits = limitsOf(rule, data);
  const breached = data.demotedFloor ? 'floor' : result.tier === 'comfort' ? 'preferred' : result.tier;
  const appliedLimit = violated ? limits.find(({ name }) => name === breached)?.limit : limits.at(-1)?.limit;
  return { status: violated ? 'violated' : 'satisfied', ...(appliedLimit ? { tier: appliedLimit.tier, appliedLimit } : {}),
    ...(violated ? { severity: result.tier } : {}), limits: limits.map(({ limit }) => limit), measurement };
}

function safetyAssessment(rule: SafetyRule, issues: readonly PlacementIssue[], unreachable: readonly string[], room: AssessmentContext['room'],
  graph: RelationGraph, missing: ReadonlySet<string>): DesignAssessment {
  const opening = rule.id === 'safety:opening-access';
  const openingRule = knowledge.rulesById['safety:opening-access'];
  const accessCodes = new Set(openingRule?.kind === 'safety' ? openingRule.issueCodes : []);
  const selected = issues.filter((issue) => issue.code !== 'UNKNOWN_PRODUCT'
    && (opening ? accessCodes.has(issue.code) : !accessCodes.has(issue.code) && isUnsafeLayoutIssue(issue)));
  const routeApplies = room.openings.length > 1 && entranceOpeningIndex(room.openings) >= 0;
  const openingIds = opening ? [...unreachable].sort() : [];
  const count = selected.length;
  const affected = [...new Set(selected.flatMap((issue) => issue.itemIds))].sort();
  const status = count > 0 ? 'violated' : opening && room.openings.length === 0 ? 'not_applicable' : missing.size > 0 ? 'unmeasurable' : 'satisfied';
  const hard = selected.some(isUnsafeLayoutIssue) || openingIds.length > 0;
  const tier = count > 0 && !hard ? 'physical_advisory' : 'hard';
  return described({
    ruleId: rule.id, knowledgeVersion: knowledge.id, family: opening ? 'openingAccess' : 'physicalSafety', status, tier,
    ...(status === 'violated' ? { severity: hard ? 'hard' : 'advisory' } as const : {}),
    ...(status === 'unmeasurable' ? { reason: 'dimensions_missing' } as const : {}),
    ...(status === 'not_applicable' ? { reason: 'no_opening_path' } as const : {}),
    ...(status === 'satisfied' || status === 'violated' ? { measurement: { type: opening ? 'openingIssueCount' : 'unsafeIssueCount', value: count, unit: 'count' } } as const : {}),
    limits: [{ tier, unit: 'count', max: 0 }],
    itemIds: affected, roles: graph.roles.filter((role) => affected.includes(role.nodeId)), openingIds,
    issueEvidence: selected.map(({ code, severity, itemIds }) => ({ code, severity, itemIds: [...itemIds] })),
    ...(opening && (routeApplies || selected.some((issue) => issue.code === 'DOOR_CLEARANCE')) ? { testedWalkwayWidthM: rule.walkwayWidth.defaultValue } : {}),
    sources: sourcesOf(rule, hard ? ['hard'] : ['advisory']),
  });
}
