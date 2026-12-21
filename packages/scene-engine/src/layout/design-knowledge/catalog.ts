import type { IssueCode, Severity } from '../../validation';
import { DESIGN_STANDARDS } from '../designStandards';
import type { QualityUnit } from '../functionalQuality';
import { fnv1a } from '../graph/hash';
import { OBJECTIVE_CONFIG, validateObjectiveConfig } from '../graph/objective.config';
import { ROLE_REGISTRY, type RegistryEntry } from '../graph/registry';
import { CHAIR_FACING_PREFERRED_DEG, RELATION_TEMPLATES, validateTemplates } from '../graph/templates';
import { resolveBound, resolveNumber, type ResolvedBound } from '../graph/tiers';
import type { ComputedTier, GroupKind, MeasureId, MeasureKind, ObjectiveConfig, ObjectiveFamily, RelationTemplate, Role, RoleSelector, TemplateApplicability } from '../graph/types';
import { PROVENANCE, standardInventory, type DesignKnowledgeSource, type DesignProvenanceId, type StandardValue } from './provenance';

export type { DesignKnowledgeSource, DesignProvenanceId, StandardUnit } from './provenance';

type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

const ROLES = [
  'viewerSeat', 'diningSeat', 'workSeat', 'conversationSeat', 'readingSeat', 'focal', 'supportSurface', 'diningSurface',
  'workSurface', 'storage', 'sleepingSurface', 'lighting', 'floorCovering', 'decor', 'unknown',
] as const satisfies readonly Role[];
// Fail typechecking if the graph adds a role without updating the runtime vocabulary.
const roleVocabulary: Exclude<Role, (typeof ROLES)[number]> extends never ? readonly Role[] : never = ROLES;

const MEASURE_KINDS = {
  viewAngle: 'frontToScreenAngle',
  viewDistance: 'frontToScreenDistance',
  sightLineBlockers: 'bool',
  facesAwayDeg: 'centreAngle',
  coffeeEdgeGap: 'edgeGap',
  coffeeAlong: 'alongAxis',
  coffeeLateral: 'lateral',
  chairFacingDeg: 'sideNormalAngle',
  chairEdgeGap: 'alongAxis',
  chairOverlap: null, // Reserved in the graph type; the evaluator has no such measure.
  chairPullout: 'pullout',
  groupSeparation: 'edgeGap',
  supportState: 'bool',
  bedSideOpen: 'count',
  bedNightstandGap: 'edgeGap',
  seatsPerSide: 'count',
  storageFrontClear: 'edgeGap',
  edgeGap: 'edgeGap',
} as const satisfies Record<MeasureId, MeasureKind | null>;

const MEASURE_UNITS = {
  edgeGap: 'm', frontToScreenDistance: 'm', centreDistance: 'm', frontToScreenAngle: 'deg', centreAngle: 'deg',
  sideNormalAngle: 'deg', alongAxis: 'm', lateral: 'm', pullout: 'm', count: 'count', bool: 'bool',
} as const satisfies Record<MeasureKind, QualityUnit>;

const TIER_CLASSIFICATIONS = {
  floor: 'floor', preferred: 'comfort', aesthetic: 'aesthetic', target: 'target', hard: 'hard', advisory: 'advisory',
} as const;
export type DesignTierName = keyof typeof TIER_CLASSIFICATIONS;
export type DesignTierClassification = (typeof TIER_CLASSIFICATIONS)[DesignTierName];
export type DesignTierCategory = 'functional' | 'ergonomic' | 'aesthetic' | 'user_preference' | 'generation' | 'safety';
type RelationTierName = Exclude<DesignTierName, 'hard' | 'advisory'>;
const GROUP_KINDS = ['seating', 'dining', 'work', 'sleeping', 'reading'] as const satisfies readonly GroupKind[];
const APPLICABILITY_GROUP = {
  primaryGroupOfFocal: 'seating', notPrimaryGroupOfFocal: 'seating', exactlyOneBedInScope: 'sleeping', diningOnly: 'dining',
} as const satisfies Record<TemplateApplicability, GroupKind>;

export type DesignThreshold =
  | { readonly kind: 'bound'; readonly unit: QualityUnit; readonly bound: Immutable<ResolvedBound> }
  | { readonly kind: 'computed'; readonly unit: 'm'; readonly computed: ComputedTier }
  | { readonly kind: 'scene-bound'; readonly unit: 'm'; readonly computed: 'coffeeAlong'; readonly min: number; readonly inclusive: false }
  | { readonly kind: 'target'; readonly unit: QualityUnit | 'screenDiagonal'; readonly value: number }
  | { readonly kind: 'validator'; readonly unit: 'bool'; readonly max: 0; readonly issueSeverity: Severity };

export interface DesignTier {
  readonly classification: DesignTierClassification;
  readonly category: DesignTierCategory;
  readonly threshold: DesignThreshold;
  readonly provenanceId: DesignProvenanceId;
  readonly standardPaths: readonly string[];
}

export type DesignTiers = Readonly<Partial<Record<DesignTierName, DesignTier>>>;

export type DesignRuleLimitation = 'catalogue_geometry' | 'heuristic_roles' | 'screen_proxy' | 'approximate_chair_tuck'
  | 'discrete_opening_paths' | 'non_certified_validator' | 'generation_only';

interface RuleDefinition {
  readonly id: string;
  readonly tiers: DesignTiers;
  readonly provenanceId: DesignProvenanceId;
  /** Inputs to measurement or validation, separate from the references used to define a tier. */
  readonly standardPaths: readonly string[];
  readonly limitations: readonly DesignRuleLimitation[];
}

export interface RelationRule extends RuleDefinition {
  readonly kind: 'relation';
  readonly template: Immutable<RelationTemplate>;
  readonly family: ObjectiveFamily;
}

export type SafetyRuleId = 'safety:geometry' | 'safety:opening-access';

interface SafetyRuleDefinition extends RuleDefinition {
  readonly kind: 'safety';
  readonly validator: 'validateScene';
  readonly tiers: DesignTiers & { readonly hard: DesignTier; readonly advisory: DesignTier };
  /** Apply these descriptors to issue codes and retain the severity returned by the validator. */
  readonly issueCodes: readonly IssueCode[];
}

export interface OpeningAccessSafetyRule extends SafetyRuleDefinition {
  readonly id: 'safety:opening-access';
  /** Default validated width. A per-call validator override is reflected in issue details. */
  readonly walkwayWidth: {
    readonly unit: 'm';
    readonly defaultValue: number;
    readonly standardPath: 'circulation.walkwayM.hard';
    readonly option: 'walkwayWidth';
    readonly issueCodes: readonly ['DOOR_CLEARANCE', 'WALKWAY_CLEARANCE'];
    readonly issueDetailKey: 'width';
  };
}

export type SafetyRule = (SafetyRuleDefinition & { readonly id: 'safety:geometry' }) | OpeningAccessSafetyRule;
export type DesignRule = RelationRule | SafetyRule;
export type DesignRuleIndex = Readonly<Partial<Record<string, DesignRule>>>;

export interface StandardCoverage extends StandardValue {
  readonly ruleIds: readonly string[];
}

export interface DesignKnowledgeVersion {
  readonly id: 'v1';
  readonly hash: string;
  readonly sources: readonly DesignKnowledgeSource[];
  readonly standards: typeof DESIGN_STANDARDS;
  readonly roles: readonly Role[];
  readonly roleRegistry: Readonly<Record<string, Immutable<RegistryEntry>>>;
  readonly objective: Immutable<ObjectiveConfig>;
  readonly relationFamilyFallback: 'extra';
  readonly rules: readonly DesignRule[];
  readonly rulesById: DesignRuleIndex;
  readonly standardCoverage: Readonly<Partial<Record<string, StandardCoverage>>>;
  readonly operationalStandards: Readonly<Partial<Record<string, StandardCoverage>>>;
}

export interface DesignKnowledgeInputs {
  readonly templates?: readonly RelationTemplate[];
  readonly roleRegistry?: Readonly<Record<string, RegistryEntry>>;
  readonly objective?: Readonly<ObjectiveConfig>;
  readonly sources?: readonly DesignKnowledgeSource[];
}

const SOURCES = (Object.keys(PROVENANCE) as DesignProvenanceId[]).map((id) => ({ id, ...PROVENANCE[id] }));

const SAFETY_ISSUES = {
  'safety:geometry': [
    'ROOM_BOUNDARY', 'VERTICAL_BOUNDARY', 'STEP_STRADDLE', 'ITEM_OVERLAP', 'CAPTURED_OVERLAP', 'CAPTURED_PAIR_OVERLAP',
    'STRUCTURE_COLLISION', 'JOINERY_ITEM_OVERLAP', 'JOINERY_RUN_OVERLAP', 'WALL_PENETRATION', 'TOO_TALL_FOR_ROOM',
    'CEILING_ITEM_LOW', 'CEILING_ITEM_CLASH',
  ],
  'safety:opening-access': [
    'DOOR_SWING', 'DOOR_CLEARANCE', 'DOOR_SLIDE_CLEARANCE', 'DOOR_POCKET_RUN_ITEM', 'WALKWAY_CLEARANCE',
    'OPENING_FRAME_COLLISION', 'OPENING_ABOVE_CEILING', 'OPENING_SLIDE_NO_SPACE', 'OPENING_POCKET_WALL_THIN',
  ],
} as const satisfies Record<SafetyRuleId, readonly IssueCode[]>;

const TV_FLOOR_PATHS = [
  'tvViewing.distanceInDiagonals.floor', 'tvViewing.distanceInDiagonals.widthPerDiagonal',
  'tvViewing.distanceInDiagonals.defaultDiagonalM', 'tvViewing.distanceInDiagonals.unitWidthPerScreen',
  'tvViewing.distanceClampM.floorMin', 'tvViewing.distanceClampM.floorMax',
] as const;
const COMPUTED = {
  tvFloorBand: { tier: 'floor', measure: 'viewDistance', standard: 'tvViewing.distanceInDiagonals', paths: TV_FLOOR_PATHS },
  tvComfortBand: {
    tier: 'preferred', measure: 'viewDistance', standard: 'tvViewing.distanceInDiagonals',
    paths: [...TV_FLOOR_PATHS, 'tvViewing.distanceInDiagonals.preferred'],
  },
  diningTuckBand: { tier: 'preferred', measure: 'chairEdgeGap', standard: 'dining.tuck', paths: ['dining.tuck'] },
} as const satisfies Record<ComputedTier, {
  tier: RelationTierName; measure: MeasureId; standard: string; paths: readonly string[];
}>;

const MEASUREMENT_PATHS: Partial<Record<MeasureId, readonly string[]>> = {
  sightLineBlockers: ['tvViewing.sightLineBlockerMinHeightM'],
  bedSideOpen: ['bed.sideAccessM.stripWidthM', 'bed.sideAccessM.length'],
  seatsPerSide: ['dining.seatPitchM'],
  chairPullout: ['dining.chairFrontOffsetM.pulledOutTarget'],
};

const MEASUREMENT_LIMITATIONS: Partial<Record<MeasureId, DesignRuleLimitation>> = {
  viewDistance: 'screen_proxy', viewAngle: 'screen_proxy', chairEdgeGap: 'approximate_chair_tuck',
  chairOverlap: 'approximate_chair_tuck', chairPullout: 'approximate_chair_tuck',
};

const owns = (object: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(object, key);
const under = (path: string, parent: string): boolean => path === parent || path.startsWith(`${parent}.`);
const fail = (message: string): never => { throw new Error(`Design knowledge v1: ${message}`); };

function checkSources(sources: readonly DesignKnowledgeSource[]): void {
  const seen = new Set<string>();
  for (const { id, kind, locator } of sources) {
    if (seen.has(id)) fail(`Duplicate provenance id ${id}`);
    if (!owns(PROVENANCE, id) || kind !== PROVENANCE[id].kind || locator !== PROVENANCE[id].locator) {
      fail(`Invalid provenance source ${id}`);
    }
    seen.add(id);
  }
  for (const id of Object.keys(PROVENANCE)) if (!seen.has(id)) fail(`Missing provenance source ${id}`);
}

function checkSelector(selector: RoleSelector, entries: readonly RegistryEntry[], id: string): void {
  if (!roleVocabulary.includes(selector.role)) fail(`${id}: unknown role ${selector.role}`);
  if (!entries.some((entry) =>
    entry.roles.includes(selector.role)
      && (!selector.seatClass || (entry.seatClass !== undefined && selector.seatClass.includes(entry.seatClass)))
      && (!selector.supportClass || (entry.supportClass !== undefined && selector.supportClass.includes(entry.supportClass))),
  )) fail(`${id}: role selector ${selector.role} has no matching registry entry`);
}

function references(
  paths: readonly string[],
  inventory: readonly StandardValue[],
  id: string,
): StandardValue[] {
  const matches = new Map<string, StandardValue>();
  for (const path of paths) {
    const leaves = inventory.filter((leaf) => under(leaf.path, path));
    if (!leaves.length) fail(`${id}: unknown standard reference ${path}`);
    for (const leaf of leaves) matches.set(leaf.path, leaf);
  }
  return [...matches.values()];
}

function checkStaticReferences(
  paths: readonly string[],
  template: RelationTemplate,
  inventory: readonly StandardValue[],
  unit: QualityUnit | 'screenDiagonal' | 'ratio',
  id: string,
): void {
  const { standard } = template;
  const leaves = references(paths, inventory, id);
  if (paths.some((path) => standard === null || !under(path, standard))) {
    fail(`${id}: threshold reference is outside declared standard ${standard}`);
  }
  if (leaves.some((leaf) => leaf.unit !== unit)) fail(`${id}: threshold reference must use ${unit}`);
}

function checkBound(bound: ResolvedBound, unit: QualityUnit, id: string): void {
  const { min, max } = bound;
  if (min === undefined && max === undefined) fail(`${id}: empty bound`);
  if ((min !== undefined && !Number.isFinite(min)) || (max !== undefined && !Number.isFinite(max))
    || (min ?? -Infinity) > (max ?? Infinity)) fail(`${id}: invalid threshold ordering or nonfinite threshold`);
  for (const v of [min, max]) {
    if (v === undefined) continue;
    if (unit === 'bool' && v !== 0 && v !== 1) fail(`${id}: boolean threshold must be 0 or 1`);
    if (unit === 'count' && (!Number.isInteger(v) || v < 0)) fail(`${id}: count threshold must be a nonnegative integer`);
  }
}

function checkNesting(outer: ResolvedBound, inner: ResolvedBound, id: string): void {
  if ((inner.min ?? -Infinity) < (outer.min ?? -Infinity) || (inner.max ?? Infinity) > (outer.max ?? Infinity)) {
    fail(`${id}: narrower tier falls outside the preceding tier`);
  }
}

function categoryOf(name: RelationTierName, template: RelationTemplate): DesignTierCategory {
  if (name === 'floor') return 'functional';
  if (name === 'target') return 'generation';
  if (name === 'aesthetic' || template.primitive === 'againstWall' || template.primitive === 'aligned') return 'aesthetic';
  return template.binding === 'explicit' ? 'user_preference' : 'ergonomic';
}

function checkApplicability(template: RelationTemplate): void {
  const { id, applicability, groupKinds, intents } = template;
  if (groupKinds.some((kind) => !GROUP_KINDS.includes(kind)) || new Set(groupKinds).size !== groupKinds.length)
    fail(`${id}: invalid applicable group kinds`);
  if (intents && (!groupKinds.includes('seating') || !intents.length || new Set(intents).size !== intents.length
    || intents.some((intent) => intent !== 'tv' && intent !== 'conversation'))) fail(`${id}: invalid applicable seating intents`);
  if (applicability !== undefined && (!owns(APPLICABILITY_GROUP, applicability) || !groupKinds.includes(APPLICABILITY_GROUP[applicability])))
    fail(`${id}: contradicting applicability and group kinds`);
  if (!template.tiers.floor && !template.tiers.preferred && !template.tiers.aesthetic
    && !template.tiers.target && !template.tiers.definitional) fail(`${id}: missing rule definition`);
}

function compileRelation(
  template: RelationTemplate,
  objective: Readonly<ObjectiveConfig>,
  entries: readonly RegistryEntry[],
  inventory: readonly StandardValue[],
): RelationRule {
  const { id, measure, measureKind, unit, standard } = template;
  if (!id.startsWith(`${template.primitive}:`) || id.length === template.primitive.length + 1 || id.startsWith('safety:')) {
    fail(`${id}: rule id must use its primitive prefix; safety ids are reserved`);
  }
  checkSelector(template.source, entries, id);
  checkApplicability(template);
  if (typeof template.target !== 'string') checkSelector(template.target, entries, id);
  else if (!['room', 'wall', 'otherGroup'].includes(template.target)) fail(`${id}: unknown target ${template.target}`);
  if (!owns(MEASURE_KINDS, measure) || !owns(MEASURE_UNITS, measureKind)
    || MEASURE_KINDS[measure] !== measureKind || MEASURE_UNITS[measureKind] !== unit) {
    fail(`${id}: invalid measure/kind/unit mapping (${measure}/${measureKind}/${unit})`);
  }
  const standardPaths = MEASUREMENT_PATHS[measure] ?? [];
  references(standardPaths, inventory, id);
  if (standard !== null) references([standard], inventory, id);

  const tiers: Partial<Record<DesignTierName, DesignTier>> = {};
  const setTier = (name: RelationTierName, threshold: DesignThreshold, standardPaths: readonly string[]) => {
    const classification = TIER_CLASSIFICATIONS[name];
    const provenanceId = standardPaths.length
      ? 'standards'
      : template.tiers.definitional || unit === 'bool' || measure === 'seatsPerSide' ? 'definitions' : 'templateCalibration';
    tiers[name] = { classification, category: categoryOf(name, template), threshold, standardPaths, provenanceId };
  };

  let preceding: ResolvedBound | undefined;
  for (const name of ['floor', 'preferred', 'aesthetic'] as const) {
    const spec = template.tiers[name];
    if (!spec) continue;
    const label = `${id}.${name}`;
    if ('computed' in spec) {
      const definition = COMPUTED[spec.computed];
      if (!owns(COMPUTED, spec.computed) || definition.tier !== name || definition.measure !== measure
        || definition.standard !== standard || unit !== 'm') fail(`${label}: invalid computed threshold ${spec.computed}`);
      references(definition.paths, inventory, label);
      setTier(name, { kind: 'computed', unit: 'm', computed: spec.computed }, definition.paths);
      continue;
    }

    const paths = 'range' in spec ? [spec.range] : [spec.min, spec.max].filter((v): v is string => typeof v === 'string');
    const bound = resolveBound(spec);
    if (name === 'preferred' && measure === 'chairFacingDeg' && standard === 'dining.chairFacing'
      && !('range' in spec) && spec.min === undefined && spec.max === CHAIR_FACING_PREFERRED_DEG) {
      // The graph converts the source cosine to degrees when it constructs the template.
      paths.push('dining.chairFacing.preferredMinCos');
      checkStaticReferences(paths, template, inventory, 'ratio', label);
    } else {
      checkStaticReferences(paths, template, inventory, unit, label);
    }
    checkBound(bound, unit, label);
    if (preceding) checkNesting(preceding, bound, label);
    preceding = bound;
    if (id === 'inFrontOf:anchor>coffee' && name === 'floor') {
      // The evaluator uses strict bounds up to the focal projection for this template.
      if (bound.min !== 0 || bound.max !== undefined || !template.tiers.definitional) {
        fail(`${label}: invalid coffee-axis reference bound`);
      }
      setTier(name, { kind: 'scene-bound', unit: 'm', computed: 'coffeeAlong', min: bound.min!, inclusive: false }, paths);
    } else {
      setTier(name, { kind: 'bound', unit, bound }, paths);
    }
  }

  const target = template.tiers.target;
  const floor = tiers.floor?.threshold;
  const preferred = tiers.preferred?.threshold;
  if (floor?.kind === 'computed' || (preferred?.kind === 'computed' && preferred.computed === 'tvComfortBand')) {
    if (floor?.kind !== 'computed' || floor.computed !== 'tvFloorBand'
      || preferred?.kind !== 'computed' || preferred.computed !== 'tvComfortBand' || tiers.aesthetic) {
      fail(`${id}: TV bands must use the paired floor and preferred computations`);
    }
  }
  if (preferred?.kind === 'computed' && preferred.computed === 'diningTuckBand'
    && (floor || tiers.aesthetic || target !== undefined)) {
    fail(`${id}: computed tuck is a standalone preferred bound`);
  }
  if (target !== undefined) {
    const targetUnit = measure === 'viewDistance' && standard === 'tvViewing.distanceInDiagonals' ? 'screenDiagonal' : unit;
    const paths = typeof target === 'string' ? [target] : [];
    checkStaticReferences(paths, template, inventory, targetUnit, `${id}.target`);
    const value = resolveNumber(target);
    if (!Number.isFinite(value)) fail(`${id}: target must be finite`);
    const tvBand = DESIGN_STANDARDS.tvViewing.distanceInDiagonals.preferred;
    const inside = targetUnit === 'screenDiagonal' ? { min: tvBand[0], max: tvBand[1], reported: tvBand } : preceding;
    if (inside) checkNesting(inside, { min: value, max: value, reported: value }, `${id}.target`);
    setTier('target', { kind: 'target', unit: targetUnit, value }, paths);
  }

  return {
    kind: 'relation', id, template, tiers, family: objective.familyOf[id]!, standardPaths,
    provenanceId: template.tiers.definitional ? 'definitions' : 'templates',
    limitations: ['catalogue_geometry', 'heuristic_roles', ...(MEASUREMENT_LIMITATIONS[measure] ? [MEASUREMENT_LIMITATIONS[measure]] : []),
      ...(!tiers.floor && !tiers.preferred && !tiers.aesthetic ? ['generation_only' as const] : [])],
  };
}

function safetyRules(): SafetyRule[] {
  const tier = (name: 'hard' | 'advisory', issueSeverity: Severity): DesignTier => ({
    classification: TIER_CLASSIFICATIONS[name],
    category: 'safety',
    threshold: { kind: 'validator', unit: 'bool', max: 0, issueSeverity },
    standardPaths: [],
    provenanceId: name === 'hard' ? 'layoutSafety' : 'physicalValidation',
  });
  const shared = {
    kind: 'safety',
    validator: 'validateScene',
    tiers: { hard: tier('hard', 'BLOCK'), advisory: tier('advisory', 'WARNING') },
    provenanceId: 'physicalValidation',
  } as const;
  return [
    { ...shared, id: 'safety:geometry', issueCodes: SAFETY_ISSUES['safety:geometry'], standardPaths: [],
      limitations: ['catalogue_geometry', 'non_certified_validator'] },
    {
      ...shared, id: 'safety:opening-access', issueCodes: SAFETY_ISSUES['safety:opening-access'],
      limitations: ['catalogue_geometry', 'non_certified_validator', 'discrete_opening_paths'],
      standardPaths: ['circulation.walkwayM.hard'],
      walkwayWidth: {
        unit: 'm', defaultValue: DESIGN_STANDARDS.circulation.walkwayM.hard, standardPath: 'circulation.walkwayM.hard',
        option: 'walkwayWidth', issueCodes: ['DOOR_CLEARANCE', 'WALKWAY_CLEARANCE'], issueDetailKey: 'width',
      },
    },
  ];
}

/** Canonical content encoding retains infinities and array order, and sorts object keys. */
function canonical(value: unknown): string {
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '-0';
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Copy before freezing so catalog construction never freezes legacy or caller-owned objects. */
function immutableCopy<T>(value: T): Immutable<T> {
  if (value === null || typeof value !== 'object') return value as Immutable<T>;
  const copy = Array.isArray(value)
    ? value.map(immutableCopy)
    : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, immutableCopy(child)]));
  return Object.freeze(copy) as Immutable<T>;
}

export function compileDesignKnowledge(
  { templates = RELATION_TEMPLATES, roleRegistry = ROLE_REGISTRY, objective = OBJECTIVE_CONFIG, sources = SOURCES }: DesignKnowledgeInputs = {},
): DesignKnowledgeVersion {
  const problems = [...validateTemplates(templates), ...validateObjectiveConfig(objective, templates)];
  if (problems.length) fail(problems.join('; '));
  checkSources(sources);

  const inventory = standardInventory();
  const registryEntries = Object.values(roleRegistry);
  for (const [slug, entry] of Object.entries(roleRegistry)) {
    if (!slug || !entry.roles.length || (new Set(entry.roles)).size !== entry.roles.length) fail(`Invalid role registry entry ${slug}`);
    for (const role of entry.roles) if (!roleVocabulary.includes(role)) fail(`${slug}: unknown registry role ${role}`);
  }
  const rules = [
    ...templates.map((template) => compileRelation(template, objective, registryEntries, inventory)),
    ...safetyRules(),
  ];
  const ruleIdsOfStandard = new Map<string, Set<string>>();
  for (const rule of rules) {
    const paths = [...rule.standardPaths, ...Object.values(rule.tiers).flatMap((tier) => tier.standardPaths)];
    for (const { path } of references(paths, inventory, rule.id)) {
      if (!ruleIdsOfStandard.has(path)) ruleIdsOfStandard.set(path, new Set());
      ruleIdsOfStandard.get(path)!.add(rule.id);
    }
  }
  const coverage = (id: StandardValue['provenanceId']) => Object.fromEntries(inventory.filter((leaf) => leaf.provenanceId === id)
    .map((leaf) => [leaf.path, { ...leaf, ruleIds: [...(ruleIdsOfStandard.get(leaf.path) ?? [])] }]));
  const content = immutableCopy({
    id: 'v1' as const,
    sources: [...sources].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    standards: DESIGN_STANDARDS,
    roles: roleVocabulary,
    roleRegistry,
    objective,
    relationFamilyFallback: 'extra' as const,
    rules,
    standardCoverage: coverage('standards'),
    operationalStandards: coverage('operations'),
  });
  const rulesById = Object.freeze(Object.setPrototypeOf(
    Object.fromEntries(content.rules.map((rule) => [rule.id, rule])), null,
  ));
  return Object.freeze({ ...content, hash: fnv1a(canonical(content)), rulesById });
}

export const DESIGN_KNOWLEDGE_V1 = compileDesignKnowledge();
