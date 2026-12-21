/**
 * AI-33 Phase 3, agent A (design phase3/design.md section 3.1): the objective calibration. Deep-frozen and validated at module init:
 * every RELATION_TEMPLATES id must map to a family, every mapped id must exist, a legacy-mapped template can never be `extra` and a
 * graph-only template retains its explicitly calibrated family. An unknown or unmapped template is a LOUD init failure (module load throws), so
 * a new template can never be silently scored with weight 0 or a stale id silently kept.
 *
 * PROVISIONAL (owner decision O2): every weight, epsilon and margin below is a judgement value to be rated from the shadow bench report.
 * They are aggregation constants, NOT furniture rules: every furniture limit still comes from the templates / DESIGN_STANDARDS through the
 * graph evaluator. Pure data; nothing here reads env.
 */
import { EXCESS_UNIT, WORSE_EPS } from './measures';
import { RELATION_TEMPLATES } from './templates';
import type { QualityUnit } from '../functionalQuality';
import type { ObjectiveConfig, ObjectiveFamily, RelationTemplate, UnresolvedCode } from './types';

/** Every family, in trace order. */
export const OBJECTIVE_FAMILIES: readonly ObjectiveFamily[] = Object.freeze([
  'seating.view', 'seating.coffee', 'dining.seat', 'work.seat', 'zones', 'support', 'bed.access', 'bed.nightstand', 'extra',
] as const);

const UNRESOLVED_CODES: readonly UnresolvedCode[] = [
  'ROLE_AMBIGUOUS', 'CAPACITY_EXCEEDED', 'NO_TARGET', 'PROVENANCE_CONFLICT', 'FOCAL_TIE', 'SHARED_RUG', 'UNPLACEABLE_ROLE',
];
const UNITS: readonly QualityUnit[] = ['m', 'deg', 'count', 'bool'];

/** templateId -> family (design 3.1 table). Keyed by template id, so a new registry template fails `validateObjectiveConfig` loudly. */
const FAMILY_OF: Record<string, ObjectiveFamily> = {
  // seating.view: the primary function of a seating group (facing / distance / sight line to the bound focal; seats facing the group).
  'faces:viewer>focal': 'seating.view',
  'faces:anchor>focal.conv': 'seating.view',
  'faces:seat>focal.comfort': 'seating.view',
  'distanceBand:viewer>focal': 'seating.view',
  'sightLine:viewer>focal': 'seating.view',
  'faces:seat>groupTarget': 'seating.view',
  // seating.coffee: secondary support of a seating group.
  'distanceBand:seat>coffee': 'seating.coffee',
  'inFrontOf:anchor>coffee': 'seating.coffee',
  'distanceBand:seat>coffee.comfort': 'seating.coffee',
  'aligned:anchor>coffee': 'seating.coffee',
  // dining.seat: sitting at the table.
  'faces:diningSeat>table': 'dining.seat',
  'distanceBand:diningSeat>table': 'dining.seat',
  'near:diningSeat>table.overTuck': 'dining.seat',
  'clearance:diningSeat.back': 'dining.seat',
  // work.seat: same function, different group kind.
  'faces:workSeat>desk': 'work.seat',
  'distanceBand:workSeat>desk': 'work.seat',
  'near:workSeat>desk.overTuck': 'work.seat',
  'clearance:workSeat.back': 'work.seat',
  // zones / support / bedroom.
  'separation:group<>group': 'zones',
  'supportedBy:guest>host': 'support',
  'clearance:bed.sides': 'bed.access',
  'beside:bedside>bed': 'bed.nightstand',
  // extra: graph-only SHADOW / GEN templates, not owner-rated (Phase 2 section 17 rule 3): weight 0, traced only.
  'around:seats>table': 'extra',
  'clearance:storage.front': 'extra',
  'againstWall:storage': 'extra',
  'againstWall:bed': 'extra',
  'near:readingSeat>lamp': 'extra',
  'near:moved>reference': 'extra',
  'symmetry:bedside': 'extra',
  'near:member>anchor': 'extra',
  'near:side>seat': 'extra',
  'centeredOn:rug>group': 'extra',
  'centeredOn:pendant>group': 'extra',
  'near:workMember>desk': 'extra',
};

/**
 * Checks a calibration against the template registry (run at module init on `OBJECTIVE_CONFIG`; exported for tests and for a custom
 * `ObjectiveContext.config`). Returns the problems (empty = valid).
 */
export function validateObjectiveConfig(config: ObjectiveConfig, templates: readonly RelationTemplate[] = RELATION_TEMPLATES): string[] {
  const problems: string[] = [];
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const nonNeg = (where: string, v: unknown) => { if (!finite(v) || (v as number) < 0) problems.push(`${where} must be a finite number >= 0 (got ${String(v)})`); };
  const pos = (where: string, v: unknown) => { if (!finite(v) || (v as number) <= 0) problems.push(`${where} must be a finite number > 0 (got ${String(v)})`); };
  if (config.version !== 1) problems.push(`version must be 1 (got ${String(config.version)})`);
  pos('saturationK', config.saturationK);
  if (!finite(config.aggregationAlpha) || config.aggregationAlpha < 0 || config.aggregationAlpha > 1) problems.push(`aggregationAlpha must be in [0, 1] (got ${config.aggregationAlpha})`);
  for (const k of ['floor', 'comfort', 'aesthetic', 'unplaced'] as const) nonNeg(`tierWeight.${k}`, config.tierWeight?.[k]);
  for (const f of OBJECTIVE_FAMILIES) nonNeg(`familyWeight.${f}`, config.familyWeight?.[f]);
  for (const f of Object.keys(config.familyWeight ?? {})) if (!OBJECTIVE_FAMILIES.includes(f as ObjectiveFamily)) problems.push(`familyWeight.${f}: unknown family`);
  if (config.familyWeight?.extra !== 0) problems.push(`familyWeight.extra must be 0 (graph-only extras are not owner-rated)`);
  const ids = new Set(templates.map((t) => t.id));
  for (const t of templates) {
    const f = config.familyOf?.[t.id];
    if (f === undefined) { problems.push(`template ${t.id} has no objective family (map it in objective.config.ts familyOf)`); continue; }
    if (!OBJECTIVE_FAMILIES.includes(f)) problems.push(`template ${t.id}: unknown family ${String(f)}`);
    if (t.legacy && f === 'extra') problems.push(`template ${t.id} is legacy-mapped (${t.legacy.ruleId}) but mapped to 'extra'`);
    const graphFamily = FAMILY_OF[t.id] ?? 'extra';
    if (!t.legacy && f !== graphFamily) problems.push(`graph-only template ${t.id} must use its calibrated family '${graphFamily}' (got '${f}')`);
  }
  for (const id of Object.keys(config.familyOf ?? {})) if (!ids.has(id)) problems.push(`familyOf maps unknown template ${id}`);
  for (const c of config.demoteUnresolved ?? []) if (!UNRESOLVED_CODES.includes(c)) problems.push(`demoteUnresolved: unknown code ${String(c)}`);
  for (const k of ['floorExcess', 'optionalWeight', 'comfortAbs', 'displacement'] as const) pos(`epsilon.${k}`, config.epsilon?.[k]);
  const tiebreak = (config.epsilon as ObjectiveEpsilonExt | undefined)?.comfortTiebreak;
  if (tiebreak !== undefined) pos('epsilon.comfortTiebreak', tiebreak);
  nonNeg('epsilon.comfortRel', config.epsilon?.comfortRel);
  const p = config.preservation;
  for (const k of ['baselineMarginAbs', 'baselineMarginRel', 'lockedPoseEpsM', 'lockedPoseEpsRad'] as const) nonNeg(`preservation.${k}`, p?.[k]);
  if (p?.goodBaselineComfort !== undefined) {
    nonNeg('preservation.goodBaselineComfort.maxTotal', p.goodBaselineComfort?.maxTotal);
    const fraction = p.goodBaselineComfort?.maxFraction;
    if (!finite(fraction) || fraction < 0 || fraction > 1) problems.push('preservation.goodBaselineComfort.maxFraction must be in [0, 1]');
  }
  for (const k of ['minChangeM', 'minChangeDeg'] as const) pos(`preservation.${k}`, p?.[k]);
  pos('preservation.displacementUnit.m', p?.displacementUnit?.m);
  pos('preservation.displacementUnit.deg', p?.displacementUnit?.deg);
  for (const u of UNITS) {
    const v = config.worseEps?.[u];
    if (typeof v !== 'number' || Number.isNaN(v) || v < 0) problems.push(`worseEps.${u} must be a number >= 0 (Infinity allowed; got ${String(v)})`);
  }
  if (config.noAcceptable !== 'baselineIfNotWorse') problems.push(`noAcceptable must be 'baselineIfNotWorse'`);
  for (const k of ['maxEager', 'maxLazySolves', 'traceCandidates', 'traceTerms'] as const) {
    const v = config.pool?.[k];
    if (!Number.isInteger(v) || (v as number) < 0) problems.push(`pool.${k} must be an integer >= 0 (got ${String(v)})`);
  }
  return problems;
}

/**
 * AI-33 Phase 3 review fix: the L5 comfort TIEBREAK quantum (`comfortQ = round(comfort / comfortTiebreak)` inside the near-tie set),
 * separate from `floorExcess` (which quantises the L4 head). Optional so the frozen `ObjectiveConfig` contract (./types.ts) is unchanged:
 * a custom config without it falls back to `epsilon.floorExcess` (the previous behaviour). Default 0.02 (= the previous value).
 */
export interface ObjectiveEpsilonExt { comfortTiebreak?: number }
/** The comfort tiebreak quantum of a config (see ObjectiveEpsilonExt). */
export const comfortTiebreakEpsilonOf = (config: ObjectiveConfig): number =>
  (config.epsilon as ObjectiveEpsilonExt).comfortTiebreak ?? config.epsilon.floorExcess;

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

/** WORSE_EPS / EXCESS_UNIT per unit (m 0.1, deg 1/6, count 0, bool Infinity): EdgeResult magnitudes are already in excess units. */
const normalisedWorseEps = (): Record<QualityUnit, number> =>
  Object.fromEntries(UNITS.map((u) => [u, WORSE_EPS[u] / EXCESS_UNIT[u]])) as Record<QualityUnit, number>;

/**
 * The default objective calibration (design 3.1). PROVISIONAL (O2). Rationale per value:
 *   saturationK 1          s(m) = m / (m + 1) over excess units: one EXCESS_UNIT (0.5 m / 30 deg / 1 count) -> 0.5, 3 units -> 0.75.
 *                          Strictly increasing (a 4 m breach stays worse than 1 m) and bounded (one absurd value cannot dominate a sum).
 *   aggregationAlpha 0.5   agg = 0.5 max + 0.5 mean: one bad chair among eight still counts >= 0.5 s, so adding good chairs cannot hide it.
 *   tierWeight 1/1/0.25/1  floor and comfort count fully, aesthetic a quarter (polish, never a reason to move a working layout); unplaced
 *                          is s = 1 at full weight (missing is decided at L3 anyway).
 *   familyWeight           1.0 primary function (view, dining, work, zones, bed access), 0.5 secondary support (coffee, support, nightstand),
 *                          0 for graph-only extras (not owner-rated).
 *   demoteUnresolved       binding decisions the graph could not make with certainty: their floor terms become comfort (never a hard fail).
 *   epsilon                floorExcess 0.02 / optionalWeight 0.5: quanta that keep the integer head robust to float noise; comfortAbs
 *                          0.05 + comfortRel 0.02: the anchored near-tie band; displacement 0.02: the L6 tiebreak quantum;
 *                          comfortTiebreak 0.02: the L5 comfort tiebreak quantum inside the near-tie set (ObjectiveEpsilonExt).
 *   preservation           baselineMargin 0.15 abs / 0.05 rel: hysteresis for a GOOD baseline only; minChange 0.25 m / 15 deg: what
 *                          counts as "changed" for requireChange; lockedPoseEps 1e-4 m / rad: a 1 mm move of a locked item is a breach;
 *                          displacementUnit = EXCESS_UNIT (0.5 m, 30 deg) so movement and breaches share one scale.
 *   worseEps               WORSE_EPS / EXCESS_UNIT, the gate's own worse-than-baseline epsilons in excess units.
 *   pool                   16 eager, 3 lazy solves, 16 traced candidates, 8 traced terms (the API pool reads these).
 */
export const OBJECTIVE_CONFIG: Readonly<ObjectiveConfig> = deepFreeze<ObjectiveConfig>({
  version: 1,
  saturationK: 1,
  aggregationAlpha: 0.5,
  tierWeight: { floor: 1, comfort: 1, aesthetic: 0.25, unplaced: 1 },
  familyOf: FAMILY_OF,
  familyWeight: {
    'seating.view': 1, 'seating.coffee': 0.5, 'dining.seat': 1, 'work.seat': 1, zones: 1, support: 0.5,
    'bed.access': 1, 'bed.nightstand': 0.5, extra: 0,
  },
  demoteUnresolved: ['FOCAL_TIE', 'ROLE_AMBIGUOUS', 'PROVENANCE_CONFLICT', 'CAPACITY_EXCEEDED', 'SHARED_RUG'],
  epsilon: { floorExcess: 0.02, optionalWeight: 0.5, comfortAbs: 0.05, comfortRel: 0.02, displacement: 0.02, comfortTiebreak: 0.02 } as ObjectiveConfig['epsilon'],
  preservation: {
    baselineMarginAbs: 0.15, baselineMarginRel: 0.05,
    // At most half a primary family point and 15% of this room's measured comfort range.
    goodBaselineComfort: { maxTotal: 0.5, maxFraction: 0.15 },
    minChangeM: 0.25, minChangeDeg: 15,
    lockedPoseEpsM: 1e-4, lockedPoseEpsRad: 1e-4,
    displacementUnit: { m: EXCESS_UNIT.m, deg: EXCESS_UNIT.deg },
  },
  worseEps: normalisedWorseEps(),
  noAcceptable: 'baselineIfNotWorse',
  pool: { maxEager: 16, maxLazySolves: 3, traceCandidates: 16, traceTerms: 8 },
});

const PROBLEMS = validateObjectiveConfig(OBJECTIVE_CONFIG);
if (PROBLEMS.length) throw new Error(`OBJECTIVE_CONFIG invalid: ${PROBLEMS.join('; ')}`);
