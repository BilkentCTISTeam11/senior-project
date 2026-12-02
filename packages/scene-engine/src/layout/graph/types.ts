import type { AnchorType, PlacedItem, SceneDocument } from '@keyif/scene-schema';
import type { ProductDims, ProductKind } from '../../validation';
import type { Range } from '../designStandards';
import type { LayoutQualityReport, QualityContext, QualityRuleId, QualityUnit, QualityViolation } from '../functionalQuality';
import type { GroupType } from '../groups';
import type { LayoutKind, UseZoneSpec } from '../kinds';
import type { LayoutRelation } from '../relations';

/**
 * AI-33 Phase 2, milestone M0: the FROZEN type contract of the Spatial Relationship Graph (design phase2/design.md sections 1.2, 1.4, 2.1,
 * 2.2, 3.1-3.4, 5.1, 5.4, 6). Types only, plus two frozen constant tables that are part of the contract (`PROVENANCE_RANK`,
 * `LEGACY_GRAPH_OPTIONS` / `DEFAULT_GRAPH_OPTIONS`). Changing anything here after review needs the orchestrator: agents A (measures,
 * evaluator), B (roles), C (templates, binding, graph) and D (API, bench, exports) all code against it in parallel.
 *
 * Core distinction used throughout:
 *   INTENDED  an edge in the `RelationGraph` says "these two things are meant to stand in this relation" (bound once, from user / LLM /
 *             template / scene-context / engine evidence). It holds NO measured value and is never re-bound per candidate scene.
 *   SATISFIED an `EdgeResult` (alias `EdgeEvaluation`) says how well ONE candidate scene meets an intended edge (tier + measured value).
 *             Evaluation never changes the graph (design 3.4: build once, evaluate many).
 *
 * Phase 2 is shadow only: nothing here may influence placement, and nothing reads the environment.
 */

// ---------------------------------------------------------------------------------------------------------------------------------
// 1.2 Capabilities and the role vocabulary
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * A FUNCTIONAL role a node can play in a layout. The registry (`ROLE_REGISTRY`, graph/roles.ts) gives each slug its intrinsic CANDIDATE
 * roles in preference order; binding (graph/bind.ts) picks one PRIMARY contextual role per node (`RoleAssignment`).
 *
 *   viewerSeat / conversationSeat / readingSeat   a living seat watching a focal / facing other seats / in a reading corner
 *   diningSeat / workSeat                         a seat that belongs to a dining surface / a work surface (desk)
 *   focal                                         what a seating group faces (Phase 2: only TV focals, `RoleEntry.focalKind`)
 *   supportSurface                                a small surface serving a seat or bed (coffee, side, bedside, cart, TV unit)
 *   diningSurface / workSurface / sleepingSurface the anchor surfaces of dining / work / sleeping groups
 *   storage / lighting / floorCovering / decor    self-explanatory; decor never takes part in a floor-tier edge
 *   unknown                                       no living role: either not in the registry (`unclassified`) or listed as out of
 *                                                 scope (`outOfScope`, e.g. appliances, bath, building parts). See `UnknownReason`.
 */
export type Role =
  | 'viewerSeat' | 'diningSeat' | 'workSeat' | 'conversationSeat' | 'readingSeat' | 'focal' | 'supportSurface'
  | 'diningSurface' | 'workSurface' | 'storage' | 'sleepingSurface' | 'lighting' | 'floorCovering' | 'decor' | 'unknown';

/** Sub-class of a seat, from the registry. Narrows `RoleSelector`s (e.g. a coffee-gap template applies to sofa + armchair seats). */
export type SeatClass = 'sofa' | 'armchair' | 'pouf' | 'chair' | 'stool' | 'task';

/** Sub-class of a `supportSurface`, from the registry. `unit` = TV unit. Heuristic support surfaces have no class. */
export type SupportClass = 'coffee' | 'side' | 'bedside' | 'cart' | 'unit';

/**
 * Where a node's candidate roles came from. `registry` = the slug has a `ROLE_REGISTRY` row. `heuristic` = unregistered slug, roles
 * derived from dims/anchor (design 1.3). A template whose FLOOR tier would bind a heuristic node is downgraded to comfort for that edge
 * (diff reason `HEURISTIC_ROLE`), so an unknown item can never create a floor violation.
 */
export type RoleConfidence = 'registry' | 'heuristic';

/** Why a node's role is `unknown`: `unclassified` = slug not in the registry and no heuristic matched; `outOfScope` = listed, no living role. */
export type UnknownReason = 'unclassified' | 'outOfScope';

/** The four group kinds an item can anchor (`RoleEntry.anchorOf`). A reading group is never anchored by a registry fact, only by binding. */
export type AnchorOfKind = 'seating' | 'dining' | 'work' | 'sleeping';

/**
 * Intrinsic per-node facts, computed ONCE by `capabilitiesOf` (graph/roles.ts) from `itemDims(item, products)` (config / params
 * honoured) and the existing kind tables. Contains only facts actually available in `ProductDims` / `PlacedItem` (design 1.1); never the
 * display `name`. Independent of any other node: context lives in `RoleAssignment` / `GraphGroup`.
 */
export interface Capabilities {
  /** `dims.categorySlug ?? ''`. */
  slug: string;
  /** The slug has a `ROLE_REGISTRY` row (false => roles come from the dims/anchor heuristics). */
  registered: boolean;
  /** Effective footprint and height in metres (via itemDims), and `area = w * d` in m^2. */
  w: number; d: number; h: number; area: number;
  /** The anchor the item is placed with (`PlacedItem.anchor` / instance primary anchor). */
  placedAnchor: AnchorType;
  /** `dims.allowedAnchors ?? [dims.anchorType]`. */
  anchors: readonly AnchorType[];
  /** `dims.anchorType` as catalogued (support.surface reads this, not the placed anchor). */
  catalogueAnchor: AnchorType;
  /** `productKind(dims, placedAnchor)`: the validator's rug | table | chair | solid. */
  validatorKind: ProductKind;
  /** `layoutKinds(dims, placedAnchor)` from kinds.ts (incl. the wallHugging heuristic). */
  layoutKinds: readonly LayoutKind[];
  /** `validatorKind === 'rug'`. */
  flat: boolean;
  /** `dims.carriesItems === true`. */
  carries: boolean;
  /** `(dims.softHostGuests?.length ?? 0) > 0`. */
  softHost: boolean;
  /** `catalogueAnchor === 'SURFACE'`: must stand on a host (support.surface / supportedBy). */
  needsSupport: boolean;
  /** `dims.fixtureType !== undefined && dims.fixtureType !== 'NONE'`. */
  fixture: boolean;
  /** Has a meaningful front (local +Z): registry seat / focal / storage / surface-with-front, or layoutKinds includes wallHugging. */
  hasFront: boolean;
  /** `useZoneSpec(dims, placedAnchor)`, when the item has a use zone. */
  useZone?: UseZoneSpec;
}

/**
 * One `ROLE_REGISTRY` row (keyed by slug). Intrinsic, context-free: `roles` are CANDIDATES in preference order, never the final role.
 */
export interface RoleEntry {
  /** Intrinsic candidate roles, preference order (first = default when context does not decide). */
  roles: readonly Role[];
  seatClass?: SeatClass;
  supportClass?: SupportClass;
  /** Only TV focals exist in the gate today. A `televizyon` standing on a unit resolves to the unit as focal (FQ:149-150). */
  focalKind?: 'tv';
  /** This slug can anchor a group of this kind. */
  anchorOf?: AnchorOfKind;
  /** BAR_STOOLS semantics (kinds.ts:74): joins a table only through an explicit (LLM / user) edge, never by kind. */
  barStool?: true;
  /** Set when `roles` is `['unknown']`. */
  unknown?: UnknownReason;
}

/** Result of `candidateRoles(caps)`: registry roles (confidence `registry`) or the heuristic fallback (confidence `heuristic`). */
export interface CandidateRoles {
  /** Candidate roles in preference order; `['unknown']` when nothing applies (never empty for a node in a built graph). */
  roles: Role[];
  confidence: RoleConfidence;
  /** Present iff `roles` is `['unknown']`. */
  unknown?: UnknownReason;
  /** Registry extras for this slug (absent for heuristic roles, except `supportClass` is always absent there too). */
  entry?: RoleEntry;
}

/** The item fields `capabilitiesOf` reads. `GraphEntity` and `PlacedItem` both satisfy it. */
export type CapabilityItem = Pick<PlacedItem, 'productId' | 'config' | 'params' | 'anchor'>;

// ---------------------------------------------------------------------------------------------------------------------------------
// 3.1 Provenance and evidence (needed by 1.4)
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Who asserted an intended edge or role, highest precedence first:
 *   user         the user's request (targeted `referenceId`, `seatingIntent`); lockedIds are scope only, never an edge
 *   llmRelation  a kept solver relation from the LLM (`facing`, `beside.itemId`, `under[]`, `onSurface`, `centeredOn{type:'item'}`)
 *   template     role compatibility: registry candidates satisfy a template's selectors
 *   sceneContext baseline poses (proximity, view angle, rug coverage); tie-breaker only
 *   engine       legacy defaults (`LEGACY_DEFAULT`, `PARENT`), e.g. "an armchair joins the largest seating group"
 */
export type Provenance = 'user' | 'llmRelation' | 'template' | 'sceneContext' | 'engine';

/** Precedence of `Provenance` (higher wins a slot; design 3.3). Frozen; part of the contract. */
export const PROVENANCE_RANK: Readonly<Record<Provenance, number>> = Object.freeze({
  user: 5, llmRelation: 4, template: 3, sceneContext: 2, engine: 1,
});

/**
 * Why an edge or role was chosen. ASCII codes (capture-safe in traces). `USER_*` = user, `LLM_*` = llmRelation, `ROLE_*` / `CAPACITY` =
 * template, `BASELINE_*` = sceneContext, `PARENT` / `LEGACY_DEFAULT` = engine. `LLM_ZONE` adds score but cannot create an edge alone.
 */
export type EvidenceCode =
  | 'USER_REFERENCE' | 'USER_INTENT_TV' | 'USER_INTENT_CONV'
  | 'LLM_FACING' | 'LLM_BESIDE' | 'LLM_UNDER' | 'LLM_ON_SURFACE' | 'LLM_CENTERED_ITEM' | 'LLM_ZONE'
  | 'ROLE_COMPATIBLE' | 'ROLE_SECONDARY' | 'CAPACITY'
  | 'BASELINE_PROXIMITY' | 'BASELINE_VIEW' | 'BASELINE_COVERAGE'
  | 'PARENT' | 'LEGACY_DEFAULT';

// ---------------------------------------------------------------------------------------------------------------------------------
// 1.4 Contextual role assignment
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The ONE primary contextual role binding chose for a node (e.g. a koltuk in a TV seating group -> viewerSeat; the same koltuk in a reading
 * corner -> readingSeat; a tv-unitesi bound as focal -> focal, otherwise storage). `role` is always one of the node's `candidates`
 * (or `unknown`). Exactly one assignment per graph node.
 */
export interface RoleAssignment {
  nodeId: string;
  role: Role;
  /** The group the node is a member or anchor of, when any (an item never belongs to two groups). */
  groupId?: string;
  provenance: Provenance;
  confidence: RoleConfidence;
  evidence: readonly EvidenceCode[];
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 2.1 Relationship template schema
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The spatial relation a template expresses (design 2.2). Group-level primitives: `around` (seats around a table, per side),
 * `separation` (group vs other group), `circulation` (reuses the report's geometric part). `centeredOn` and `symmetry` are reserved for
 * Phase 3 generation (symmetry has one graph-only aesthetic extra in Phase 2).
 */
export type Primitive =
  | 'faces' | 'near' | 'distanceBand' | 'inFrontOf' | 'beside' | 'around' | 'aligned' | 'centeredOn'
  | 'supportedBy' | 'againstWall' | 'clearance' | 'sightLine' | 'separation' | 'symmetry' | 'circulation';

/** Primitives whose source or target is a whole group rather than a node. */
export type GroupPrimitive = Extract<Primitive, 'around' | 'separation' | 'circulation'>;

/**
 * HOW a number is taken. Different kinds never share a DESIGN_STANDARDS field (Phase 1 lessons C4/C5): an edge gap and a centre
 * distance are different quantities even when both are "metres between two items".
 *
 *   edgeGap                 shortest distance between the two footprint polygons (`polygonDistance`); 0 when touching/overlapping
 *   frontToScreenDistance   from the seat's front-edge centre to the screen's front plane (TV viewing distance)
 *   centreDistance          between footprint centres; only when a template explicitly says so
 *   frontToScreenAngle      angle between the seat's facing and the direction front-edge centre -> screen front (view angle)
 *   centreAngle             angle between the item's facing and the direction centre -> target point (faces-away test)
 *   sideNormalAngle         angle between a dining chair's facing and the inward normal of the table side it is bound to
 *   alongAxis               projection of a target centre on the source's facing axis, from the source front (coffee in front)
 *   lateral                 offset perpendicular to that axis (coffee centred on the sofa)
 *   pullout                 free depth behind a chair (`chairPulloutM`)
 *   count                   an integer count (open bed sides, seats per table side)
 *   bool                    a yes/no fact (sight line blocked, supported); measured 1 = breach
 */
export type MeasureKind =
  | 'edgeGap' | 'frontToScreenDistance' | 'centreDistance' | 'frontToScreenAngle' | 'centreAngle'
  | 'sideNormalAngle' | 'alongAxis' | 'lateral' | 'pullout' | 'count' | 'bool';

/** Key into the evaluator's `MEASURES` table (graph/measures.ts, extracted from FQ). Each id has exactly one `MeasureKind`. */
export type MeasureId =
  | 'viewAngle' | 'viewDistance' | 'sightLineBlockers' | 'facesAwayDeg' | 'coffeeEdgeGap' | 'coffeeAlong'
  | 'coffeeLateral' | 'chairFacingDeg' | 'chairEdgeGap' | 'chairOverlap' | 'chairPullout' | 'groupSeparation'
  | 'supportState' | 'bedSideOpen' | 'bedNightstandGap' | 'seatsPerSide' | 'storageFrontClear' | 'edgeGap';

/** A dotted path into `DESIGN_STANDARDS` (e.g. `'tvViewing.distanceM.floor'`), resolved and validated at module init by graph/tiers.ts. */
export type DSPath = string;

/**
 * One tier's acceptable band. Numbers are literal limits; strings are `DSPath`s to a number. `{ range }` points at a DS `Range`.
 * A missing `min` / `max` is unbounded on that side.
 */
export type Bound = { min?: number | DSPath; max?: number | DSPath } | { range: DSPath };

/** A tier band that is computed rather than read (see the amendment note below for each value). */
export type ComputedTier = 'tvComfortBand' | 'tvFloorBand' | 'diningTuckBand';
/*
 * Orchestrator contract amendment 2026-12-02 (owner decisions D3/D4 made these bands geometry-dependent):
 *   tvComfortBand  = tvViewingDistance(screenWidthM, availableDepthM).preferred (screen-size aware, clipped to the room)
 *   tvFloorBand    = tvViewingDistance(screenWidthM, availableDepthM).floor (screen-size aware, absolute bounds kept)
 *   diningTuckBand = the allowed signed chair-front offset for this chair/table pair (partial tuck limit from their geometry)
 * The evaluator resolves them from DESIGN_STANDARDS helpers; templates still never carry numbers for them.
 */

/**
 * The tiers of one template, evaluated floor -> preferred -> aesthetic; the FIRST breached tier wins (FQ's else-if chains), EPS 1e-6.
 *
 *   floor      minimum a committed layout must meet. Breach => severity 'floor' (blocks `functional.ok`).
 *   preferred  the comfortable band. Breach => severity 'comfort' (reported, never blocking).
 *   target     the single ideal value inside `preferred` (a DS path). Never classified; Phase 3 generation aims here first
 *              (`CandidateAnchor.tier === 'target'`).
 *   aesthetic  a mild preference. Breach => severity 'aesthetic' (reported only).
 */
export interface TierSpec {
  floor?: Bound | { computed: ComputedTier };
  preferred?: Bound | { computed: ComputedTier };
  target?: DSPath;
  aesthetic?: Bound;
  /** Count / bool tiers that are definitions, not standards (bed.sideAccess 1 / 2), named explicitly; then `standard` is null. */
  definitional?: true;
}

/** Outcome of classifying one measured value against a `TierSpec` (graph/tiers.ts `classify`). `limit` = the missed tier's resolved bound. */
export interface TierOutcome {
  tier: 'ok' | 'floor' | 'comfort' | 'aesthetic';
  limit?: number | Range;
}

/** The two seating intents the user can express; templates may restrict to them. */
export type SeatingIntent = 'tv' | 'conversation';

/**
 * Selects the source or target end of a template by role (plus optional sub-class).
 * `pick`: `anchor` = the group's anchor; `viewer` = the group's chosen viewer seat (FQ pickViewer); `member` = any member with the role;
 * `all` = every node with the role (also ungrouped); `group` = the group itself (group-level primitives).
 */
export interface RoleSelector {
  role: Role;
  seatClass?: readonly SeatClass[];
  supportClass?: readonly SupportClass[];
  pick?: 'anchor' | 'viewer' | 'member' | 'all' | 'group';
}

/** Template target ends that are not a role: the room (clearance), a wall (againstWall), or another group (separation). */
export type NonRoleTarget = 'room' | 'wall' | 'otherGroup';

/** Extra applicability conditions beyond group kind and intent (each maps to a Phase 1 FQ condition). */
export type TemplateApplicability = 'primaryGroupOfFocal' | 'exactlyOneBedInScope' | 'notPrimaryGroupOfFocal' | 'diningOnly';

/**
 * How a template binds: `groupMember` = source and target in the same group; `groupFocal` = seat -> its group's focal; `explicit` = only
 * through a user / LLM edge; `parent` = guest -> `parentItemId` host; `crossGroup` = group -> other group (instantiated after grouping).
 */
export type TemplateBinding = 'groupMember' | 'groupFocal' | 'explicit' | 'parent' | 'crossGroup';

/** What a template is used for: `generation` (Phase 3 candidate anchors), `scoring` (objective terms), `enforcement` (gate violations). */
export type TemplatePurpose = 'generation' | 'scoring' | 'enforcement';

/**
 * Magnitude function reference. `excessPerUnit`: magnitude = excess beyond the missed limit / EXCESS_UNIT[unit] (FQ:84; 0.5 m, 30 deg,
 * 1 count, 1 bool), clipped to [0, inf); `score01 = min(1, magnitude)`. A named reference (not a closure) so templates stay data.
 */
export type MagnitudeFn = 'excessPerUnit';

/**
 * One relationship template: serialisable data, never closures. The registry (graph/templates.ts) is ordered; evaluation iterates it in
 * registry order. Templates with `legacy` reproduce a Phase 1 FQ rule (and report into `LayoutQualityReport`); templates without it are
 * graph-only extras (trace only, design 2.4).
 */
export interface RelationTemplate {
  /** e.g. `'faces:viewerSeat>focal'`; ASCII, no '@' (capture-safe). Unique in the registry. */
  id: string;
  primitive: Primitive;
  source: RoleSelector;
  target: RoleSelector | NonRoleTarget;
  /** Applicability: the source's group kind must be one of these. */
  groupKinds: readonly GroupKind[];
  /** Intent requirement: absent = any intent (including none). */
  intents?: readonly SeatingIntent[];
  applicability?: TemplateApplicability;
  /** `perSource`: one edge per source, or one per matching target. `perTarget`: max sources per target; `'capacity'` = the target's capacity. */
  cardinality: { perSource: 'one' | 'all'; perTarget?: number | 'capacity' };
  binding: TemplateBinding;
  /** Measure reference into the `MEASURES` table, its kind and its unit. */
  measure: MeasureId;
  measureKind: MeasureKind;
  unit: QualityUnit;
  /** Standards path reference (the DS object the tiers come from). Null only when `tiers.definitional`. */
  standard: DSPath | null;
  tiers: TierSpec;
  magnitude: MagnitudeFn;
  /** True => binding this edge makes the source a member of the target's group (design 2.3 / 4.3). */
  groupForming: boolean;
  purposes: readonly TemplatePurpose[];
  /** Legacy mapping. `chain` = order inside one legacy else-if chain for the same (ruleId, source, target): first breach wins. */
  legacy?: { ruleId: QualityRuleId; chain?: number };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 3.1 Graph model
// ---------------------------------------------------------------------------------------------------------------------------------

/** Kind of a functional group. `reading` exists only in the graph (the legacy adapter drops it); `work` maps to legacy `desk`, `sleeping` to `bed`. */
export type GroupKind = 'seating' | 'dining' | 'work' | 'sleeping' | 'reading';

/** Arrange mode, structurally mirroring the API's `ArrangeIntent.mode` (the engine cannot import apps/api). */
export type GraphMode = 'full' | 'place' | 'rearrange' | 'targeted';

/** Structural mirror of the API `ArrangeIntent` plus request facts. `referenceId` => user `near:moved>reference` edges for scoped items. */
export interface GraphIntent {
  mode: GraphMode;
  scopeIds: ReadonlySet<string>;
  lockedIds: ReadonlySet<string>;
  referenceId?: string;
  seatingIntent?: SeatingIntent;
}

/** One input item: a baseline scene item or a new instance (id = requestId, anchor = primaryAnchor). Never carries a product name. */
export interface GraphEntity {
  id: string;
  productId: string;
  anchor: AnchorType;
  parentItemId?: string;
  config?: PlacedItem['config'];
  params?: PlacedItem['params'];
}

/** A node's relation to the request: locked (may not move), moved / new (in scope), targeted (targeted mode, in scope), reference (the target of a targeted move). */
export type NodeScope = 'locked' | 'moved' | 'new' | 'targeted' | 'reference';

/** A pose on the floor plane (metres, radians). */
export interface Pose2 { x: number; z: number; rotationY: number }

/** One item in the graph: intrinsic capabilities, candidate roles and scope. Its chosen role lives in `RelationGraph.roles`. */
export interface GraphNode {
  id: string;
  slug: string;
  caps: Capabilities;
  candidates: readonly Role[];
  confidence: RoleConfidence;
  unknown?: UnknownReason;
  scope: NodeScope;
  /** Only for items present in the baseline scene; the source of sceneContext evidence. */
  baselinePose?: Pose2;
}

/**
 * An INTENDED relation: "source is meant to stand in template T's relation to target". Bound once at build time; carries no measured value.
 * Whether a given scene SATISFIES it is an `EdgeResult`. Superseded edges (lost a slot to a higher-precedence proposal) stay for audit.
 */
export interface IntendedEdge {
  /** `'e:' + fnv1a(templateId|source|target)` (8 hex). Stable across evaluations. */
  id: string;
  templateId: string;
  /** Node id, or group id (`'g:...'`) for group-level primitives. */
  source: string;
  /** Node id, group id (`'g:...'`), `'room'` or `'wall'`. */
  target: string;
  /** The group the edge belongs to (absent for cross-group and ungrouped edges). */
  groupId?: string;
  crossGroup: boolean;
  provenance: Provenance;
  evidence: readonly EvidenceCode[];
  /** `bound` = active and evaluated; `superseded` = lost its slot (design 3.3), never evaluated. */
  status: 'bound' | 'superseded';
  /** The winning edge id when superseded. */
  supersededBy?: string;
}

/** A group member and its contextual role (same as its `RoleAssignment.role`). */
export interface GraphGroupMember { nodeId: string; role: Role }

/**
 * A functional group with a STABLE id: `'g:' + kind + ':' + fnv1a(sorted anchorIds joined by '|')` (8 hex). The id depends only on kind
 * and anchors, so member changes never rename a group; `anchorIds` is kept so a hash collision cannot merge groups.
 */
export interface GraphGroup {
  id: string;
  kind: GroupKind;
  anchorIds: readonly string[];
  /** Non-anchor members, ordered by legacy ROLE_ORDER then id. */
  members: readonly GraphGroupMember[];
  /** Bound focal node (seating groups). For a TV on a unit this is the unit. */
  focalId?: string;
  /** Legacy `detectGroups` type this group maps to (absent for `reading`). */
  legacyType?: GroupType;
}

/** Task-facing alias of `GraphGroup`. */
export type FunctionalGroup = GraphGroup;

/** Codes of binding decisions that were ambiguous or impossible. ASCII, capture-safe. */
export type UnresolvedCode =
  | 'ROLE_AMBIGUOUS' | 'CAPACITY_EXCEEDED' | 'NO_TARGET' | 'PROVENANCE_CONFLICT' | 'FOCAL_TIE' | 'SHARED_RUG' | 'UNPLACEABLE_ROLE';

/**
 * An unresolved assignment, recorded explicitly instead of guessed silently. `candidates` = the targets (node / group ids) considered;
 * `chosen` = the deterministic fallback actually bound, if any (absent => nothing bound).
 */
export interface Unresolved {
  code: UnresolvedCode;
  nodeIds: readonly string[];
  candidates: readonly string[];
  chosen?: string;
}

/**
 * Build-time options. Every intentional difference from Phase 1 has a legacy setting (design 5.4), so parity tests can run with
 * `LEGACY_GRAPH_OPTIONS`. `chairFacing` and `supportStrict` act at evaluation; the three bindings act at build.
 */
export interface GraphOptions {
  /** Dining chair facing: legacy min(centre angle, side-normal angle) vs the bound side's normal. Default 'sideNormal'. */
  chairFacing: 'legacyMin' | 'sideNormal';
  /** support.surface: legacy flags every SURFACE-catalogued item on FLOOR; non-strict allows FLOOR when allowedAnchors has it. Default false. */
  supportStrict: boolean;
  /** Armchairs: legacy joins the largest seating group; 'context' may form reading groups. Default 'context'. */
  armchairBinding: 'legacyLargest' | 'context';
  /** Seats: legacy all to the largest table (desk 1); 'capacity' = capacity-constrained assignment. Default 'capacity'. */
  seatBinding: 'legacyLargest' | 'capacity';
  /** Focals: legacy best view per group (per scene); 'matching' = max-score bipartite matching at build. Default 'matching'. */
  focalBinding: 'legacyBestView' | 'matching';
}

/** Phase 1 behaviour (parity oracle settings). Frozen. */
export const LEGACY_GRAPH_OPTIONS: Readonly<GraphOptions> = Object.freeze({
  chairFacing: 'legacyMin', supportStrict: true, armchairBinding: 'legacyLargest', seatBinding: 'legacyLargest', focalBinding: 'legacyBestView',
});

/** Phase 2 defaults (design 3.4). Frozen. */
export const DEFAULT_GRAPH_OPTIONS: Readonly<GraphOptions> = Object.freeze({
  chairFacing: 'sideNormal', supportStrict: false, armchairBinding: 'context', seatBinding: 'capacity', focalBinding: 'matching',
});

/**
 * The Spatial Relationship Graph: nodes, contextual roles, INTENDED edges, groups and unresolved decisions. Contains no measured value.
 * deepFrozen and JSON-serialisable; `hash = fnv1a32(stableJSON(graph without hash))` (8 hex), equal for equal inputs in any order.
 */
export interface RelationGraph {
  version: 1;
  intent: GraphIntent;
  /** The resolved options the graph was built with (evaluation reads `chairFacing` / `supportStrict` from here unless overridden). */
  options: GraphOptions;
  /**
   * `deferred` only with `focalBinding: 'legacyBestView'` and no baseline: the focal is chosen per evaluated scene (legacy behaviour,
   * the single documented exception to "evaluation never rebinds"). Otherwise `bound`.
   */
  focalBinding: 'bound' | 'deferred';
  nodes: readonly GraphNode[];
  roles: readonly RoleAssignment[];
  edges: readonly IntendedEdge[];
  groups: readonly GraphGroup[];
  unresolved: readonly Unresolved[];
  hash: string;
}

/** Arguments of `buildRelationGraph` (design 3.4). Inputs are sorted by id internally; their order never matters. */
export interface BuildRelationGraphArgs {
  /** Baseline items plus new instances. */
  entities: readonly GraphEntity[];
  products: ReadonlyMap<string, ProductDims>;
  /** `input.working`: poses for sceneContext evidence. */
  baseline: SceneDocument;
  /** Kept solver relations (item ids, not aliases). */
  relations: readonly LayoutRelation[];
  intent: GraphIntent;
  /** Missing keys take `DEFAULT_GRAPH_OPTIONS`. */
  options?: Partial<GraphOptions>;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 3.2 / 5.1 Evaluation (kept separate from intent)
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * How one candidate scene SATISFIES one bound intended edge (one per bound edge). `ok` = every tier met. `floor` / `comfort` /
 * `aesthetic` = the first breached tier. `na` = the template does not apply in this scene (e.g. its applicability condition is false).
 * `unplaced` = a node of the edge is absent from the scene (not a violation).
 * `magnitude` = per the template's `MagnitudeFn` (0 when ok / na / unplaced). `limit` = the missed tier's resolved bound.
 */
export interface EdgeResult {
  edgeId: string;
  tier: 'ok' | 'floor' | 'comfort' | 'aesthetic' | 'na' | 'unplaced';
  measured?: number;
  limit?: number | Range;
  unit: QualityUnit;
  magnitude: number;
  standard: DSPath | null;
}

/** Task-facing alias of `EdgeResult`. */
export type EdgeEvaluation = EdgeResult;

/** Evaluator context: the gate's `QualityContext` without `relations` (the graph already holds them), plus option overrides. */
export interface GraphEvalContext extends Omit<QualityContext, 'relations'> {
  options?: Partial<GraphOptions>;
}

/**
 * Additive graph fields on a violation (design 5.1). Agent A adds the same optional fields to `QualityViolation` in FQ; the legacy FQ
 * never sets them, so legacy report JSON is unchanged. Declared here so the graph does not depend on that edit landing first.
 */
export interface GraphViolationFields {
  templateId?: string;
  groupId?: string;
  provenance?: Provenance;
  /** The template's DS path. */
  standard?: string;
  magnitude?: number;
  edgeId?: string;
}

/** A `QualityViolation` produced by the graph evaluator (legacy-mapped or graph-only extra). */
export type GraphViolation = QualityViolation & GraphViolationFields;

/**
 * Result of `evaluateRelationGraph`. `report` is a full `LayoutQualityReport` from legacy-mapped templates only, with FQ's scope /
 * baseline semantics (`applyScope`), so `compareLayoutQuality` works on it unchanged. `extras` are graph-only template breaches:
 * never counted, never compared, trace only.
 */
export interface GraphEvaluation {
  edges: readonly EdgeResult[];
  report: LayoutQualityReport;
  extras: readonly GraphViolation[];
  /** Candidate-scene items unknown to the graph (ignored). */
  unknownItems: number;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 5.4 Shadow comparison (types; implementation graph/diff.ts, agent A)
// ---------------------------------------------------------------------------------------------------------------------------------

/** Documented intentional differences between legacy and graph reports; first matching classifier wins. */
export type DiffReason =
  | 'ARMCHAIR_REASSIGNED' | 'CHAIR_FACING_SIDE_NORMAL' | 'SUPPORT_FLOOR_ALLOWED' | 'SEAT_REASSIGNED' | 'FOCAL_REASSIGNED' | 'HEURISTIC_ROLE'
  /** Context membership (coffee to nearest anchor, side table / rug / nightstand / work items by proximity) differs from legacy kind tables. */
  | 'MEMBER_REASSIGNED';

/** Legacy vs graph report diff. Keys are `${ruleId}|${itemIds[0]}|${severity}`. Invariant: `unexplained` is empty on every fixture. */
export interface QualityDiff {
  same: number;
  onlyLegacy: string[];
  onlyGraph: string[];
  severityChanged: string[];
  intentional: { reason: DiffReason; key: string }[];
  unexplained: string[];
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 6. Phase 3/4 interfaces (TYPES ONLY; nothing in Phase 2 produces or consumes them)
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Phase 3: a pose proposed for `nodeId` from ONE intended edge, generated toward the template's `target` value first, then anywhere in
 * the `preferred` band. `slack` = how far the pose may drift (along / across the edge axis, rotation) and still stay in that tier.
 */
export interface CandidateAnchor {
  edgeId: string;
  nodeId: string;
  templateId: string;
  pose: Pose2;
  tier: 'target' | 'preferred';
  slack: { alongM: number; lateralM: number; angleDeg: number };
  wallIndex?: number;
}

/** Phase 3: generates candidate anchors from an intended edge (only templates with purpose `generation`). Pure. */
export type CandidateAnchorGenerator = (
  graph: RelationGraph, scene: SceneDocument, edge: IntendedEdge, ctx: GraphEvalContext,
) => readonly CandidateAnchor[];

/** Phase 3: one rigid move of a group about its anchor or centroid (metres, radians). */
export interface GroupTransform { dx: number; dz: number; dRotation: number; pivot: 'anchor' | 'centroid' }

/** Phase 3: moves of a whole group that keep its group-forming edges satisfied. `rigid: false` allows members to re-seat within their tiers. */
export interface GroupMoveSet {
  groupId: string;
  nodeIds: readonly string[];
  rigid: boolean;
  transforms: readonly GroupTransform[];
}

/**
 * Phase 4: one NORMALISED objective term per unsatisfied (or scored) edge. `value01` in [0, 1] (0 = satisfied, 1 = at or beyond one
 * excess unit, i.e. `min(1, magnitude)`); `weight` >= 0. Terms are comparable across templates because of the normalisation.
 */
export interface ObjectiveTerm {
  edgeId: string;
  templateId: string;
  tier: 'floor' | 'comfort' | 'aesthetic';
  value01: number;
  weight: number;
}

/**
 * Phase 4: whole-layout objective. `key` is the lexicographic head (geometric ok first, then fewer / smaller floor breaches, then fewer
 * comfort breaches) kept compatible with `compareLayoutQuality`; `comfortScore` / `aestheticScore` / `total` are weighted sums of
 * `terms` and only break ties after `key`. Lower is better for every number except `geometricOk` (1 = ok).
 */
export interface LayoutObjective {
  key: readonly [geometricOk: 0 | 1, floorCount: number, floorExcess: number, comfortCount: number];
  terms: readonly ObjectiveTerm[];
  comfortScore: number;
  aestheticScore: number;
  total: number;
}

/**
 * Phase 3/4: what a search must keep. `locked` never move. `targeted`: only `ids` may move, judged against `referenceId`.
 * `preserveSatisfiedEdges`: an edge `ok` at baseline may not become worse ("good input stays good").
 * `maxDisplacementM`: per-node displacement cap in metres.
 */
export interface PreservationPolicy {
  locked: ReadonlySet<string>;
  targeted?: { ids: ReadonlySet<string>; referenceId?: string };
  preserveSatisfiedEdges: boolean;
  maxDisplacementM?: Readonly<Record<string, number>>;
}

/** Task-facing alias: the locked set plus targeted preservation. */
export type LockedSet = PreservationPolicy;

/**
 * Phase 4: comparison of two candidate layouts under one graph. `winner` is decided by `LayoutObjective.key` lexicographically, then
 * `total`; `decidedBy` names the first component that differed (`tie` when none). `regressedEdges` = edges `ok` in `a` that are worse
 * in `b` (what `PreservationPolicy.preserveSatisfiedEdges` forbids).
 */
export interface LayoutComparison {
  a: LayoutObjective;
  b: LayoutObjective;
  winner: 'a' | 'b' | 'tie';
  decidedBy: 'geometricOk' | 'floorCount' | 'floorExcess' | 'comfortCount' | 'total' | 'tie';
  regressedEdges: readonly string[];
}
