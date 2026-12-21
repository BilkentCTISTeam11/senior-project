/**
 * AI-33 Phase 2, agent C: the relationship template registry (design 2.1-2.4). Pure serialisable data, never closures: every number is a
 * literal or a `DSPath` into `DESIGN_STANDARDS`, resolved and checked at module init by `validateTemplates()`. The registry is ORDERED;
 * the evaluator iterates it in registry order.
 *
 * Conventions that the frozen contract (./types.ts) leaves open and this registry fixes (the evaluator, graph/evaluate.ts, relies on them):
 *   - `groupKinds: []` means "no group requirement" (the source may be ungrouped: support, storage, user edges).
 *   - A selector with `pick: 'group'` (or a `NonRoleTarget`) ignores its `role`; the role names the nominal end for readers only.
 *   - `pick: 'viewer'` edges are bound with the GROUP ANCHOR as source (one edge per group). The evaluator substitutes the per-scene viewer
 *     (FQ pickViewer) and reports it as the head id, as FQ does.
 *   - `pick: 'member'` on a seating seat selector includes the anchor (FQ `seatsOf` = anchor + armchairs).
 *   - Templates whose `intents` is ['tv'] also apply when the request has no seating intent (FQ: `ctx.seatingIntent ?? 'tv'`).
 *   - `binding: 'explicit'` templates are only instantiated from a user / LLM edge; their selectors are not matched.
 *   - Legacy else-if chains (same ruleId, source and target): the first non-ok template by `legacy.chain` wins; a template carries exactly
 *     one chain position, so a legacy chain that re-tests the same measure at a lower tier (seating.coffeeGap chain 3) is its own template.
 *
 * Computed tiers (cannot be a DS path; resolved by graph/tiers.ts from DS helpers, contract amendment 2026-12-02):
 *   - seating.focalDistance: owner decision D4 made both bands screen-size aware: `floor: { computed: 'tvFloorBand' }` and
 *     `preferred: { computed: 'tvComfortBand' }` = `tvViewingDistance(screenWidth, availableDepth).floor` / `.preferred`.
 *   - dining.chairTucked over-tuck: `preferred: { computed: 'diningTuckBand' }` over the signed front offset (`chairEdgeGap`): the allowed
 *     band starts at `-diningTuckLimitM(chair, table geometry)` (minus the measuring slack `dining.tuck.overTuckToleranceM` for a permitted
 *     tuck, 1e-6 otherwise, as FQ `chairAtTable().overTuckM`); legacy evidence reports `{ measured: offsetM, limit: -tuckLimitM }`.
 *   - dining.chairFacing preferred: acos(`dining.chairFacing.preferredMinCos`) in degrees, a literal computed here at module init.
 *   - seating.coffeeGap chain 2 (coffee between the sofa and the screen): lower bound 0, upper bound = the screen's projection on the sofa
 *     axis (scene-computed); marked `definitional` with `standard: null`.
 */
import { DESIGN_STANDARDS } from '../designStandards';
import type { QualityRuleId } from '../functionalQuality';
import type { DSPath, RelationTemplate, RoleSelector, TemplatePurpose } from './types';

const ALL: readonly TemplatePurpose[] = Object.freeze(['generation', 'scoring', 'enforcement']);
const SHADOW: readonly TemplatePurpose[] = Object.freeze(['generation', 'scoring']);
const GEN: readonly TemplatePurpose[] = Object.freeze(['generation']);

/** acos(preferredMinCos) in degrees, the comfort tier of dining.chairFacing (FQ `preferredCosDeg`, same operation order). */
export const CHAIR_FACING_PREFERRED_DEG = (Math.acos(DESIGN_STANDARDS.dining.chairFacing.preferredMinCos) * 180) / Math.PI;

const sel = (role: RoleSelector['role'], pick: RoleSelector['pick'], extra: Omit<RoleSelector, 'role' | 'pick'> = {}): RoleSelector =>
  ({ role, pick, ...extra });
const VIEWER = sel('viewerSeat', 'viewer');
const ANCHOR_SEAT = sel('viewerSeat', 'anchor');
const SEAT = sel('viewerSeat', 'member');
const FOCAL = sel('focal', 'member');
const COFFEE = sel('supportSurface', 'member', { supportClass: ['coffee'] });
const DINING_SEAT = sel('diningSeat', 'member');
const WORK_SEAT = sel('workSeat', 'member');
const TABLE = sel('diningSurface', 'anchor');
const DESK = sel('workSurface', 'anchor');
const BED = sel('sleepingSurface', 'anchor');
const BEDSIDE = sel('supportSurface', 'member', { supportClass: ['bedside'] });
const GROUP = sel('unknown', 'group');
const ANY = sel('unknown', 'all');

const legacy = (ruleId: QualityRuleId, chain?: number) => (chain === undefined ? { ruleId } : { ruleId, chain });

/** The ordered template registry. Legacy-mapped templates first (design 2.3), then graph-only extras (design 2.4). */
export const RELATION_TEMPLATES: readonly RelationTemplate[] = [
  // ---- seating.focalFacing (FQ focal block) -------------------------------------------------------------------------------------------
  {
    id: 'faces:viewer>focal', primitive: 'faces', source: VIEWER, target: FOCAL, groupKinds: ['seating'], intents: ['tv'],
    applicability: 'primaryGroupOfFocal', cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupFocal',
    measure: 'viewAngle', measureKind: 'frontToScreenAngle', unit: 'deg', standard: 'tvViewing.angleDeg',
    tiers: { floor: { max: 'tvViewing.angleDeg.floor' } }, magnitude: 'excessPerUnit', groupForming: true, purposes: ALL,
    legacy: legacy('seating.focalFacing', 1),
  },
  {
    id: 'faces:anchor>focal.conv', primitive: 'faces', source: sel('conversationSeat', 'anchor'), target: FOCAL, groupKinds: ['seating'],
    intents: ['conversation'], applicability: 'primaryGroupOfFocal', cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupFocal',
    measure: 'viewAngle', measureKind: 'frontToScreenAngle', unit: 'deg', standard: 'tvViewing.angleDeg',
    tiers: { floor: { max: 'tvViewing.angleDeg.conversationFloor' } }, magnitude: 'excessPerUnit', groupForming: true, purposes: ALL,
    legacy: legacy('seating.focalFacing', 1),
  },
  {
    // Every seat of the group (anchor included). Primary group: every seat except the per-scene viewer; non-primary group: every seat.
    id: 'faces:seat>focal.comfort', primitive: 'faces', source: SEAT, target: FOCAL, groupKinds: ['seating'], intents: ['tv'],
    cardinality: { perSource: 'one' }, binding: 'groupFocal',
    measure: 'viewAngle', measureKind: 'frontToScreenAngle', unit: 'deg', standard: 'tvViewing.angleDeg',
    tiers: { preferred: { max: 'tvViewing.angleDeg.floor' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('seating.focalFacing', 2),
  },
  // ---- seating.focalDistance / sightLine ---------------------------------------------------------------------------------------------
  {
    id: 'distanceBand:viewer>focal', primitive: 'distanceBand', source: VIEWER, target: FOCAL, groupKinds: ['seating'], intents: ['tv'],
    applicability: 'primaryGroupOfFocal', cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupFocal',
    measure: 'viewDistance', measureKind: 'frontToScreenDistance', unit: 'm', standard: 'tvViewing.distanceInDiagonals',
    // Both bands computed by tvViewingDistance(screen width, available depth) (graph/tiers.ts); target is in SCREEN DIAGONALS.
    tiers: { floor: { computed: 'tvFloorBand' }, preferred: { computed: 'tvComfortBand' }, target: 'tvViewing.distanceInDiagonals.target' },
    magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('seating.focalDistance', 1),
  },
  {
    id: 'sightLine:viewer>focal', primitive: 'sightLine', source: VIEWER, target: FOCAL, groupKinds: ['seating'], intents: ['tv'],
    applicability: 'primaryGroupOfFocal', cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupFocal',
    measure: 'sightLineBlockers', measureKind: 'bool', unit: 'bool', standard: 'tvViewing.sightLineBlockerMinHeightM',
    tiers: { floor: { max: 0 } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('seating.sightLine'),
  },
  // ---- seating.seatFacesAway: every seat vs min(coffee centre, screen front); target = the group (its coffee and / or focal) ----------
  {
    id: 'faces:seat>groupTarget', primitive: 'faces', source: SEAT, target: GROUP, groupKinds: ['seating'],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'facesAwayDeg', measureKind: 'centreAngle', unit: 'deg', standard: 'tvViewing.angleDeg',
    tiers: { floor: { max: 'tvViewing.angleDeg.facesAwayDeg' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('seating.seatFacesAway'),
  },
  // ---- seating.coffeeGap: chain floor gap -> in front (anchor, with focal) -> preferred gap -> lateral (anchor) ---------------------
  {
    id: 'distanceBand:seat>coffee', primitive: 'distanceBand', source: SEAT, target: COFFEE, groupKinds: ['seating'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'coffeeEdgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'coffeeTable.gapM',
    tiers: { floor: { range: 'coffeeTable.gapM.floor' }, target: 'coffeeTable.gapM.target' }, magnitude: 'excessPerUnit',
    groupForming: true, purposes: ALL, legacy: legacy('seating.coffeeGap', 1),
  },
  {
    id: 'inFrontOf:anchor>coffee', primitive: 'inFrontOf', source: ANCHOR_SEAT, target: COFFEE, groupKinds: ['seating'],
    cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupMember',
    measure: 'coffeeAlong', measureKind: 'alongAxis', unit: 'm', standard: null,
    tiers: { floor: { min: 0 }, definitional: true }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('seating.coffeeGap', 2),
  },
  {
    id: 'distanceBand:seat>coffee.comfort', primitive: 'distanceBand', source: SEAT, target: COFFEE, groupKinds: ['seating'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'coffeeEdgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'coffeeTable.gapM',
    tiers: { preferred: { range: 'coffeeTable.gapM.preferred' }, target: 'coffeeTable.gapM.target' }, magnitude: 'excessPerUnit',
    groupForming: false, purposes: ALL, legacy: legacy('seating.coffeeGap', 3),
  },
  {
    id: 'aligned:anchor>coffee', primitive: 'aligned', source: ANCHOR_SEAT, target: COFFEE, groupKinds: ['seating'],
    cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupMember',
    measure: 'coffeeLateral', measureKind: 'lateral', unit: 'm', standard: 'coffeeTable.lateralFreeM',
    tiers: { aesthetic: { max: 'coffeeTable.lateralFreeM' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('seating.coffeeGap', 4),
  },
  // ---- dining.chairFacing / chairTucked / chairPullout (dining twins, then desk twins) ------------------------------------------------
  {
    id: 'faces:diningSeat>table', primitive: 'faces', source: DINING_SEAT, target: TABLE, groupKinds: ['dining'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairFacingDeg', measureKind: 'sideNormalAngle', unit: 'deg', standard: 'dining.chairFacing',
    tiers: { floor: { max: 'dining.chairFacing.floorDeg' }, preferred: { max: CHAIR_FACING_PREFERRED_DEG } }, magnitude: 'excessPerUnit',
    groupForming: true, purposes: ALL, legacy: legacy('dining.chairFacing'),
  },
  {
    // Signed chair front offset from the table edge of its side (`dining.chairFrontOffsetM`, D3); negative = tucked under the top.
    id: 'distanceBand:diningSeat>table', primitive: 'distanceBand', source: DINING_SEAT, target: TABLE, groupKinds: ['dining'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairEdgeGap', measureKind: 'alongAxis', unit: 'm', standard: 'dining.chairFrontOffsetM',
    tiers: { floor: { max: 'dining.chairFrontOffsetM.floorMax' }, preferred: { max: 'dining.chairFrontOffsetM.preferredMax' } },
    magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('dining.chairTucked', 1),
  },
  {
    id: 'near:diningSeat>table.overTuck', primitive: 'near', source: DINING_SEAT, target: TABLE, groupKinds: ['dining'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairEdgeGap', measureKind: 'alongAxis', unit: 'm', standard: 'dining.tuck',
    tiers: { preferred: { computed: 'diningTuckBand' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('dining.chairTucked', 2),
  },
  {
    id: 'clearance:diningSeat.back', primitive: 'clearance', source: DINING_SEAT, target: 'room', groupKinds: ['dining'],
    applicability: 'diningOnly', cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'chairPullout', measureKind: 'pullout', unit: 'm', standard: 'dining.pulloutM',
    tiers: { floor: { min: 'dining.pulloutM.hard' }, preferred: { min: 'dining.pulloutM.preferred' }, target: 'dining.pulloutM.target' },
    magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('dining.chairPullout'),
  },
  {
    id: 'faces:workSeat>desk', primitive: 'faces', source: WORK_SEAT, target: DESK, groupKinds: ['work'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairFacingDeg', measureKind: 'sideNormalAngle', unit: 'deg', standard: 'dining.chairFacing',
    tiers: { floor: { max: 'dining.chairFacing.floorDeg' }, preferred: { max: CHAIR_FACING_PREFERRED_DEG } }, magnitude: 'excessPerUnit',
    groupForming: true, purposes: ALL, legacy: legacy('dining.chairFacing'),
  },
  {
    id: 'distanceBand:workSeat>desk', primitive: 'distanceBand', source: WORK_SEAT, target: DESK, groupKinds: ['work'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairEdgeGap', measureKind: 'alongAxis', unit: 'm', standard: 'dining.chairFrontOffsetM',
    tiers: { floor: { max: 'dining.chairFrontOffsetM.floorMax' }, preferred: { max: 'dining.chairFrontOffsetM.preferredMax' } },
    magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('dining.chairTucked', 1),
  },
  {
    id: 'near:workSeat>desk.overTuck', primitive: 'near', source: WORK_SEAT, target: DESK, groupKinds: ['work'],
    cardinality: { perSource: 'one', perTarget: 'capacity' }, binding: 'groupMember',
    measure: 'chairEdgeGap', measureKind: 'alongAxis', unit: 'm', standard: 'dining.tuck',
    tiers: { preferred: { computed: 'diningTuckBand' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL, legacy: legacy('dining.chairTucked', 2),
  },
  {
    // A bound work chair needs the same swept strip from its seated reference pose as a dining chair.
    // This contributes to the work objective. Phase 1 only reported pull-out for dining chairs.
    id: 'clearance:workSeat.back', primitive: 'clearance', source: WORK_SEAT, target: 'room', groupKinds: ['work'],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'chairPullout', measureKind: 'pullout', unit: 'm', standard: 'dining.pulloutM',
    tiers: { floor: { min: 'dining.pulloutM.hard' }, preferred: { min: 'dining.pulloutM.preferred' }, target: 'dining.pulloutM.target' },
    magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  // ---- zones.separation (cross-group, legacy-typed groups of different kind; source = the lexically smaller group id) ----------------
  {
    id: 'separation:group<>group', primitive: 'separation', source: GROUP, target: 'otherGroup',
    groupKinds: ['seating', 'dining', 'work', 'sleeping'], cardinality: { perSource: 'all' }, binding: 'crossGroup',
    measure: 'groupSeparation', measureKind: 'edgeGap', unit: 'm', standard: 'zones.separationM',
    tiers: { floor: { min: 'zones.separationM.floor' }, preferred: { min: 'zones.separationM.preferred' } }, magnitude: 'excessPerUnit',
    groupForming: false, purposes: ALL, legacy: legacy('zones.separation'),
  },
  // ---- support.surface (guest -> parentItemId host, or 'room' when it has none) -------------------------------------------------------
  {
    id: 'supportedBy:guest>host', primitive: 'supportedBy', source: ANY, target: sel('supportSurface', 'all'), groupKinds: [],
    cardinality: { perSource: 'one' }, binding: 'parent',
    measure: 'supportState', measureKind: 'bool', unit: 'bool', standard: null,
    tiers: { floor: { max: 0 }, definitional: true }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('support.surface'),
  },
  // ---- bed.sideAccess / bed.nightstand (exactly one bed in scope) ---------------------------------------------------------------------
  {
    id: 'clearance:bed.sides', primitive: 'clearance', source: BED, target: 'room', groupKinds: ['sleeping'],
    applicability: 'exactlyOneBedInScope', cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'bedSideOpen', measureKind: 'count', unit: 'count', standard: null,
    tiers: { floor: { min: 1 }, preferred: { min: 2 }, definitional: true }, magnitude: 'excessPerUnit', groupForming: false, purposes: ALL,
    legacy: legacy('bed.sideAccess'),
  },
  {
    // One edge per nightstand; FQ reports the bed's aggregated gap once with the bed id as head (the evaluator emits once per bed).
    id: 'beside:bedside>bed', primitive: 'beside', source: BEDSIDE, target: BED, groupKinds: ['sleeping'],
    applicability: 'exactlyOneBedInScope', cardinality: { perSource: 'one', perTarget: 2 }, binding: 'groupMember',
    measure: 'bedNightstandGap', measureKind: 'edgeGap', unit: 'm', standard: 'bed.nightstandGapM',
    tiers: { preferred: { max: 'bed.nightstandGapM.preferredMax' }, target: 'bed.nightstandGapM.target' }, magnitude: 'excessPerUnit',
    groupForming: true, purposes: ALL, legacy: legacy('bed.nightstand'),
  },

  // ================================ graph-only extras (design 2.4): trace only, never in LayoutQualityReport ==========================
  {
    // Measure: seats beyond floor(side length / seatPitchM) on the fullest side, or long-side imbalance beyond 1 (count, 0 = fine).
    id: 'around:seats>table', primitive: 'around', source: sel('diningSeat', 'group'), target: TABLE, groupKinds: ['dining'],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'seatsPerSide', measureKind: 'count', unit: 'count', standard: 'dining.seatPitchM',
    tiers: { preferred: { max: 0 } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  {
    // Use-zone front strip (kinds.ts USE_ZONE_SLUGS). gardirop's own limit `bed.wardrobeFrontMinM` equals walkwayM.hard (0.6) today.
    id: 'clearance:storage.front', primitive: 'clearance', source: sel('storage', 'all'), target: 'room', groupKinds: [],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'storageFrontClear', measureKind: 'edgeGap', unit: 'm', standard: 'circulation.walkwayM',
    tiers: { preferred: { min: 'circulation.walkwayM.hard' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  {
    id: 'againstWall:storage', primitive: 'againstWall', source: sel('storage', 'all'), target: 'wall', groupKinds: [],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'wall.contactM',
    tiers: { preferred: { max: 'wall.contactM' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  {
    id: 'againstWall:bed', primitive: 'againstWall', source: BED, target: 'wall', groupKinds: ['sleeping'],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'wall.contactM',
    tiers: { preferred: { max: 'wall.contactM' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  {
    id: 'near:readingSeat>lamp', primitive: 'near', source: sel('readingSeat', 'anchor'), target: sel('lighting', 'member'),
    groupKinds: ['reading'], cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'reading.lampReachM',
    tiers: { preferred: { max: 'reading.lampReachM' } }, magnitude: 'excessPerUnit', groupForming: true, purposes: SHADOW,
  },
  {
    id: 'near:moved>reference', primitive: 'near', source: ANY, target: ANY, groupKinds: [],
    cardinality: { perSource: 'one' }, binding: 'explicit',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'targeted.nextToMaxGapM',
    tiers: { preferred: { max: 'targeted.nextToMaxGapM' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  {
    // Measure: |left nightstand gap - right nightstand gap| (m); only with two nightstands.
    id: 'symmetry:bedside', primitive: 'symmetry', source: BED, target: sel('supportSurface', 'group', { supportClass: ['bedside'] }),
    groupKinds: ['sleeping'], cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'bedNightstandGap', measureKind: 'edgeGap', unit: 'm', standard: 'bed.nightstandGapM',
    tiers: { aesthetic: { max: 'bed.nightstandGapM.preferredMax' } }, magnitude: 'excessPerUnit', groupForming: false, purposes: SHADOW,
  },
  // ---- membership templates for members no legacy rule measures (design 4.3: only group-forming edges create membership) -------------
  {
    // An armchair / pouf of a seating group without a coffee table: within the cohesion reach of its anchor.
    id: 'near:member>anchor', primitive: 'near', source: sel('viewerSeat', 'member', { seatClass: ['armchair', 'pouf'] }), target: ANCHOR_SEAT,
    groupKinds: ['seating'], cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'coffeeTable.armchairMetric',
    tiers: { preferred: { max: 'coffeeTable.armchairMetric.reachM' } }, magnitude: 'excessPerUnit', groupForming: true, purposes: SHADOW,
  },
  {
    id: 'near:side>seat', primitive: 'near', source: sel('supportSurface', 'member', { supportClass: ['side'] }), target: ANCHOR_SEAT,
    groupKinds: ['seating', 'reading'], cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: 'wall.seatEndClearM',
    tiers: { preferred: { max: 'wall.seatEndClearM' } }, magnitude: 'excessPerUnit', groupForming: true, purposes: SHADOW,
  },
  {
    // Rug / pendant / work-zone member (lamp, bookcase): membership only, no tier (Phase 3 generation).
    id: 'centeredOn:rug>group', primitive: 'centeredOn', source: sel('floorCovering', 'member'), target: GROUP,
    groupKinds: ['seating', 'dining', 'sleeping'], cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: null, tiers: { definitional: true },
    magnitude: 'excessPerUnit', groupForming: true, purposes: GEN,
  },
  {
    id: 'centeredOn:pendant>group', primitive: 'centeredOn', source: sel('lighting', 'member'), target: GROUP,
    groupKinds: ['seating', 'dining'], cardinality: { perSource: 'one', perTarget: 1 }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: null, tiers: { definitional: true },
    magnitude: 'excessPerUnit', groupForming: true, purposes: GEN,
  },
  {
    id: 'near:workMember>desk', primitive: 'near', source: sel('storage', 'member'), target: DESK, groupKinds: ['work'],
    cardinality: { perSource: 'one' }, binding: 'groupMember',
    measure: 'edgeGap', measureKind: 'edgeGap', unit: 'm', standard: null, tiers: { definitional: true },
    magnitude: 'excessPerUnit', groupForming: true, purposes: GEN,
  },
];

/** Registry index of each template id (evaluation and edge order). */
export const TEMPLATE_INDEX: ReadonlyMap<string, number> = new Map(RELATION_TEMPLATES.map((t, i) => [t.id, i]));

/** The template with `id` (throws on an unknown id: a programming error). */
export function templateById(id: string): RelationTemplate {
  const i = TEMPLATE_INDEX.get(id);
  if (i === undefined) throw new Error(`unknown relation template ${id}`);
  return RELATION_TEMPLATES[i]!;
}

/** A DS value: a number, a Range, or (for `standard`) any DS object. */
export type DSValue = number | readonly [number, number] | object;

/** Resolves a dotted DS path (undefined when it does not exist). */
export function resolveDSPath(path: DSPath): DSValue | undefined {
  let cur: unknown = DESIGN_STANDARDS;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, key)) {
      cur = undefined;
      break;
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur as DSValue | undefined;
}

const isRange = (v: unknown): v is readonly [number, number] =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';

/**
 * Checks every template (run at module init; exported for tests): unique ASCII ids without '@', every DSPath resolves (bound min / max
 * and `target` to a number, `range` to a Range, `standard` to anything), `standard: null` only with definitional tiers, legacy chains
 * unique per (ruleId, source pick, target, groupKinds). Returns the problems (empty = valid).
 */
export function validateTemplates(templates: readonly RelationTemplate[] = RELATION_TEMPLATES): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const num = (t: RelationTemplate, where: string, v: number | DSPath | undefined) => {
    if (v === undefined || typeof v === 'number') return;
    if (typeof resolveDSPath(v) !== 'number') problems.push(`${t.id}: ${where} ${v} is not a DS number`);
  };
  for (const t of templates) {
    if (ids.has(t.id)) problems.push(`${t.id}: duplicate id`);
    ids.add(t.id);
    if (!/^[\x21-\x7e]+$/.test(t.id) || t.id.includes('@')) problems.push(`${t.id}: id must be printable ASCII without '@'`);
    if (t.standard === null ? !t.tiers.definitional : resolveDSPath(t.standard) === undefined)
      problems.push(`${t.id}: standard ${String(t.standard)} does not resolve (null needs definitional tiers)`);
    for (const tier of ['floor', 'preferred', 'aesthetic'] as const) {
      const b = t.tiers[tier];
      if (!b) continue;
      if ('computed' in b) {
        if (tier === 'aesthetic') problems.push(`${t.id}: computed ${tier}`);
        continue;
      }
      if ('range' in b) {
        if (!isRange(resolveDSPath(b.range))) problems.push(`${t.id}: ${tier}.range ${b.range} is not a DS Range`);
        continue;
      }
      num(t, `${tier}.min`, b.min);
      num(t, `${tier}.max`, b.max);
    }
    if (t.tiers.target !== undefined) num(t, 'target', t.tiers.target);
  }
  const chains = new Map<string, string>();
  for (const t of templates) {
    if (!t.legacy) continue;
    const target = typeof t.target === 'string' ? t.target : `${t.target.role}:${t.target.pick ?? ''}`;
    const key = `${t.legacy.ruleId}|${t.groupKinds.join(',')}|${t.intents?.join(',') ?? '*'}|${t.legacy.chain ?? 0}|${t.source.pick ?? ''}|${target}`;
    const had = chains.get(key);
    if (had) problems.push(`${t.id}: legacy chain position already taken by ${had}`);
    chains.set(key, t.id);
  }
  return problems;
}

const PROBLEMS = validateTemplates();
if (PROBLEMS.length) throw new Error(`relation templates invalid: ${PROBLEMS.join('; ')}`);
