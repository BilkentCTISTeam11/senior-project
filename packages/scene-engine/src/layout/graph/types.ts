import type { AnchorType, PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import type { ProductDims, ProductKind, ValidationResult } from '../../validation';
import type { Range } from '../designStandards';
import type { LayoutQualityReport, QualityContext, QualityRuleId, QualityUnit, QualityViolation } from '../functionalQuality';
import type { GroupType } from '../groups';
import type { LayoutKind, UseZoneSpec } from '../kinds';
import type { LayoutRelation, Prohibition } from '../relations';
import type { LayoutResult } from '../types';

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
 *
 * Phase 3 M0 (design phase3/design.md section 2): section 6.1 amends the Phase 3/4 objective types (`ObjectiveTerm`, `LayoutObjective`,
 * `LayoutComparison`, `PreservationPolicy`) and adds the selection contract; `EdgeResult` gains the optional `head` / `chainKey`. Frozen
 * again after M0: only the orchestrator edits this file.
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
export type CapabilityItem = Pick<PlacedItem, 'productId' | 'config' | 'params' | 'fold' | 'anchor'>;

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
  /**
   * Phase 3 (design phase3 2.1), additive and optional so legacy JSON and existing producers are unchanged: the MEASURED head node id in
   * this scene. For `pick: 'viewer'` templates it is the per-scene viewer chosen by the evaluator; otherwise the edge's `source`. Absent
   * until agent A emits it (consumers fall back to `IntendedEdge.source`).
   */
  head?: string;
  /**
   * Phase 3, additive and optional: the de-duplication key of the subject this result measures. Legacy-mapped templates:
   * `${legacy.ruleId}|${head}|${target}` (the key FQ's else-if chains collapse on inside `evaluateRaw`, so every chain step of one
   * subject shares it); graph-only extras: the `edgeId`. Absent until agent A emits it (consumers fall back to `edgeId`). Summing
   * `EdgeResult`s without grouping by this key double-counts chains (e.g. the 4-step coffeeGap chain).
   */
  chainKey?: string;
}

/** Task-facing alias of `EdgeResult`. */
export type EdgeEvaluation = EdgeResult;

/** Evaluator context: the gate's `QualityContext` without `relations` (the graph already holds them), plus option overrides. */
export interface GraphEvalContext extends Omit<QualityContext, 'relations'> {
  /** Compare the intended graph subjects across poses; Phase 2 parity reports may still use legacy viewer choice. */
  intendedSubjects?: boolean;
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

/**
 * A LEGACY-MAPPED violation produced by the graph evaluator: a template with `legacy` reproduces a Phase 1 FQ rule, so `ruleId` is a real
 * member of the closed `QualityRuleId` union and the violation goes into `GraphEvaluation.report` (same JSON shape as legacy FQ, plus the
 * optional graph fields).
 */
export type GraphViolation = QualityViolation & GraphViolationFields;

/**
 * Phase 3 owner decision 1 (2026-12-02): a GRAPH-ONLY violation (a template without `legacy`: storage front, against wall, lamp reach,
 * user edges...). It has NO legacy `ruleId` (graph template ids are never cast into the closed `QualityRuleId` union); it is identified by
 * `templateId` and tagged `kind: 'graph'`. Never part of a `LayoutQualityReport`; trace / Phase 3 objective only.
 */
export interface GraphExtraViolation extends Omit<QualityViolation, 'ruleId' | keyof GraphViolationFields>, GraphViolationFields {
  kind: 'graph';
  /** The graph-only template's id (`RelationTemplate.id`); the identity of the violation. */
  templateId: string;
  /** Statically forbidden: a graph-only violation has no legacy rule. */
  ruleId?: never;
  edgeId: string;
  magnitude: number;
  provenance: Provenance;
}

/**
 * Every violation the graph evaluator can produce, discriminated: `kind: 'graph'` (graph-only extra, `templateId`) or no `kind` with a
 * legacy `ruleId` (legacy-mapped; the absent `kind` keeps the legacy report JSON unchanged). Narrow with `isGraphExtra` (graph/evaluate.ts).
 */
export type AnyGraphViolation = GraphViolation | GraphExtraViolation;

/**
 * Result of `evaluateRelationGraph`. `report` is a full `LayoutQualityReport` from legacy-mapped templates only, with FQ's scope /
 * baseline semantics (`applyScope`), so `compareLayoutQuality` works on it unchanged. `extras` are graph-only template breaches:
 * never counted, never compared, trace only.
 */
export interface GraphEvaluation {
  edges: readonly EdgeResult[];
  report: LayoutQualityReport;
  extras: readonly GraphExtraViolation[];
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

// ---------------------------------------------------------------------------------------------------------------------------------
// 6.1 Phase 3: Global Layout Objective (design phase3/design.md sections 2-4). FROZEN at Phase 3 M0: only the orchestrator edits these.
//
// Orchestrator resolutions bound into this contract (2026-12-02):
//   O1  `AI_GLOBAL_LAYOUT_SCORE=experimental` is dev / bench only: the env schema rejects it at boot when NODE_ENV=production.
//   O2  Every weight, epsilon and margin in `ObjectiveConfig` is PROVISIONAL until the owner rates the shadow bench report.
//   O3  `PipelineInput.arrangeVariant` defaults to false (unset => not 'different'); how "a different arrangement" is detected is an
//       owner decision, so `requireChange` comes only from targeted mode until then.
//   O4  A net floor improvement that breaks a previously ok edge is ALLOWED and traced (`regressions` is an L4 sub-key after the floor
//       counts, and `LayoutComparison.regressedEdges` lists it); it is not forbidden.
//   O5  No acceptable candidate: keep the baseline when it ties the best head (`NO_ACCEPTABLE_BASELINE`), else the best alternative.
//   O6  The objective's graph is always built with `DEFAULT_GRAPH_OPTIONS` (no override in Phase 3).
//   --  Solver-internal variants (`arrangeAndSolveCore` first / repair / neutral / retarget, solve.ts retry layers) are Phase 4 pool
//       sources; Phase 3 pools only complete route-level solves.
// Pure engine contract: nothing here reads env, observers or the clock.
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Relationship family: the unit of aggregation, so a group with more members never dominates (design 3.4 / 3.5). Every registry template
 * maps to exactly one family through `ObjectiveConfig.familyOf` (checked at module init against `RELATION_TEMPLATES`).
 * `extra` = graph-only SHADOW / GEN templates (not owner-rated): weight 0, traced only, never change a key.
 */
export type ObjectiveFamily =
  | 'seating.view' | 'seating.coffee' | 'dining.seat' | 'work.seat' | 'zones' | 'support'
  | 'bed.access' | 'bed.nightstand' | 'extra';

/**
 * Why a floor term was demoted to comfort (it then never enters L4 and never counts as a regression):
 *   heuristic      an end node has `confidence: 'heuristic'`; the evaluator already demoted it, this only records it.
 *   unresolved     the edge touches a node of an `Unresolved` whose code is in `ObjectiveConfig.demoteUnresolved` (e.g. FOCAL_TIE), or a
 *                  seating.view edge whose focal was bound without BASELINE_VIEW / LLM_* / USER_* evidence while 2+ focal nodes exist.
 *   deferredFocal  the graph has `focalBinding: 'deferred'` and the template's target selector is `focal`: the focal was chosen per
 *                  evaluated scene, so no focal floor may be counted from it (see `PreparedObjective.deferredFocal`).
 */
export type ObjectiveDemotion = 'heuristic' | 'unresolved' | 'deferredFocal';

/**
 * One de-duplicated, scored subject of one candidate: one term per legacy chain key / graph-only extra edge, in scope only (design 3.3).
 * Lower is better. Units: `magnitude` in normalised excess units (`EdgeResult.magnitude` = excess / EXCESS_UNIT, so 0.25 m == 15 deg);
 * `value01` dimensionless in [0, 1].
 */
export interface ObjectiveTerm {
  /** Representative edge of the chain: highest severity then largest magnitude, with legacy chain order as a deterministic tiebreak. */
  edgeId: string;
  templateId: string;
  family: ObjectiveFamily;
  /** Aggregation group: the graph group id; `'x:<a>|<b>'` (sorted ends) for a cross-group edge; `'u'` for an ungrouped edge. */
  groupKey: string;
  /** `EdgeResult.chainKey ?? edgeId`: the de-duplication key this term represents. */
  chainKey: string;
  /** The measured head: `EdgeResult.head ?? IntendedEdge.source`. */
  subjectId: string;
  /** Scene item ids the term concerns (subject first, then the target's node ids; group ends expanded to anchors). Trace / honest report. */
  itemIds: readonly string[];
  /**
   * Tier AFTER demotion (design 3.3). `ok` terms are kept because they enter the cell mean. `unplaced` (a node is absent from the
   * candidate) is NEVER floor: missing items are judged at L3, so dropping an item can never clear a floor.
   */
  tier: 'ok' | 'floor' | 'comfort' | 'aesthetic' | 'unplaced';
  /** Raw `EdgeResult.magnitude` (unsaturated, >= 0, normalised excess units). 0 for ok and unplaced. */
  magnitude: number;
  /** Saturated value: 0 for ok, `s(magnitude) = m / (m + saturationK)` in [0, 1) for floor / comfort / aesthetic, exactly 1 for unplaced. */
  value01: number;
  /** `tierWeight[tier] * familyWeight[family]` (>= 0; 0 for `extra`). */
  weight: number;
  /** Measured value, limit and unit of the representative `EdgeResult` (absent when not measured). Trace / honest report only. */
  measured?: number;
  limit?: number | Range;
  unit: QualityUnit;
  /** Set when a floor breach was demoted to comfort (never a hard failure). */
  demoted?: ObjectiveDemotion;
  /**
   * targeted / place modes only (new-or-worse by exact `edgeId` against the baseline evaluation): `new` = baseline ok/na/unplaced and now
   * not ok; `worse` = higher tier rank, or magnitude above baseline by more than `worseEps[unit]`; `preexisting` = otherwise (scored as ok).
   */
  status?: 'new' | 'worse' | 'preexisting';
}

/**
 * The lexicographic objective key of one candidate (design 3.5). Lower is better everywhere. The HEAD is the 11 integers L1..L4 in this
 * order: `invalid, newHardIssues, restrictionBreaches, requestUnmet, missingRequired, floorCells, floorSubjects, regressions, floorExcessQ,
 * missingOptional, missingOptionalWeightQ`; integers only, so head comparison is exact and transitive. `comfort` (L5) is compared through
 * an anchored near-tie set, never pairwise with an epsilon; `displacement` (L6) only breaks ties inside that set.
 */
export interface ObjectiveKey {
  /** L1 validity: 1 when status is INVALID_INPUT / BASELINE_BLOCKED or a baseline item id is missing from the candidate (lost item). */
  invalid: 0 | 1;
  /** Full-room BLOCKs and unreachable openings; scoped operations may inherit unrelated defects. */
  newHardIssues: number;
  /** L2 restrictions: #lockedMoved + #targetedLeak + #displacementCap (count). A locked item moved by 1 mm is a breach. */
  restrictionBreaches: number;
  /** L3: 1 when `policy.requireChange` and no in-scope item moved >= minChangeM or turned >= minChangeDeg; targeted: any target not moved. */
  requestUnmet: 0 | 1;
  /** L3: required ids absent from the candidate (count). */
  missingRequired: number;
  /** L3: optional ids absent from the candidate (count). */
  missingOptional: number;
  /** L3: round(sum of the missing optional ids' priority / epsilon.optionalWeight) (quantised priority units). */
  missingOptionalWeightQ: number;
  /** L4 floor: (groupKey, family) cells with at least one floor term (count). */
  floorCells: number;
  /** L4: de-duplicated floor terms (count). */
  floorSubjects: number;
  /**
   * L4: edges ok at baseline whose representative term is floor in this candidate (count; only when `preserveSatisfiedEdges` and the
   * baseline is admissible). Sits AFTER the floor counts: a net floor improvement that breaks an ok edge is allowed and traced (O4).
   */
  regressions: number;
  /** L4: round(sum over cells of familyWeight * floorAgg / epsilon.floorExcess) (quantised saturated units). */
  floorExcessQ: number;
  /**
   * S1.2 (targeted mode): sum over the request's vague clauses of |achieved - preferred| movement, quantised to 1 cm. Compared after the
   * floor and completeness levels and before comfort, so floor and safety always dominate and, among otherwise equal candidates, the
   * movement closest to the preferred amount wins over the least movement. Absent = 0.
   */
  intentPreferenceQ?: number;
  /** L5 comfort + aesthetic: sum over cells of familyWeight * agg (saturated units, >= 0; floor terms included). Near-tie set, not lexicographic. */
  comfort: number;
  /** L6 movement: mean over in-scope items present in baseline and candidate of s(dist / unit.m + angleDeg / unit.deg); 0 if none. */
  displacement: number;
}

/** One (groupKey, family) aggregation cell of a candidate (design 3.4). Values are saturated units. */
export interface ObjectiveCell {
  groupKey: string;
  family: ObjectiveFamily;
  /** Scored terms in the cell (ok terms included, extras excluded). */
  n: number;
  /** max_i x_i with x_i = tierWeight[tier_i] * value01_i. */
  max: number;
  /** (1/n) * sum_i x_i. */
  mean: number;
  /** alpha * max + (1 - alpha) * mean. */
  agg: number;
  /** familyWeight of the cell. */
  weight: number;
  /** Same aggregation over y_i = value01_i for floor terms, else 0. */
  floor: number;
}

/**
 * S1.2: what one movement clause achieved, measured against the baseline pose. Metres. `requestedM` is an explicit number the user
 * gave, `preferredM` the provisional preference target of a vague amount; `achievedM` is the footprint-gap progress (closer / farther),
 * the final gap (distance) or the movement along the clause's direction (displacement); 0 when it could not be measured.
 */
export interface IntentMeasure {
  itemId: string;
  operation: 'closer' | 'farther' | 'distance' | 'displacement' | 'facing' | 'beside' | 'against_wall' | 'rotate' | 'in_front_of' | 'corner' | 'opposite' | 'away_from_wall';
  frame?: 'view' | 'world' | 'reference';
  direction?: string;
  requestedM?: number;
  preferredM?: number;
  /** Metres the target's centre moved (for facing / rotate: 0 unless another clause moved it). */
  achievedM: number;
  /** FIX-01 Part 5: degrees the target turned about its own centre, signed (positive = rotationY increased), wrapped to (-180, 180]. Only on a turning kind. */
  turnedDeg?: number;
}
export type IntentStatus = 'satisfied' | 'reduced' | 'partial' | 'unsupported' | 'infeasible' | 'unresolved';
export interface IntentOutcome { status: IntentStatus; items: IntentMeasure[] }

/** Explainable breakdown of one candidate's objective, level by level (trace and honest report; never re-read by selection). */
export interface ObjectiveBreakdown {
  /** L1: the solver status, lost baseline ids, new BLOCK keys and newly unreachable opening ids. */
  validity: { status: 'COMPLETE' | 'PARTIAL' | 'INVALID_INPUT' | 'BASELINE_BLOCKED'; lostIds: string[]; newBlocks: string[]; newUnreachable: string[] };
  /** L2: offending item ids per restriction. */
  restrictions: { lockedMoved: string[]; targetedLeak: string[]; displacementCap: string[]; /** S1.2.1: targets that violate a user prohibition (noMove / notCloser / notFarther / notDirection). */ prohibited?: string[] };
  /** L3: placed / total / missing ids per class; `excluded` = reserved compatibility field, empty. */
  completeness: {
    required: { placed: number; total: number; missing: string[] };
    optional: { placed: number; total: number; missing: string[] };
    excluded: string[];
    requestUnmet?: 'TARGET_NOT_MOVED' | 'NO_CHANGE' | 'REFERENCE_UNSATISFIED' | 'UNSUPPORTED_DESTINATION' | 'INFEASIBLE_DESTINATION';
    targetStatus?: 'satisfied' | 'partial' | 'unsupported' | 'unmet' | 'infeasible';
    unsupportedPredicates?: readonly string[];
    /** S1.2: the measured movement of each destination clause of the targeted items (absent when none). */
    intent?: readonly IntentMeasure[];
  };
  /** L4: `cells` as `groupKey|family`; `regressions` as edge ids; `excess` = unquantised sum behind `floorExcessQ`. */
  floor: { cells: string[]; subjects: number; regressions: string[]; excess: number };
  families: ObjectiveCell[];
  /** L5 total, its aesthetic part, and L6 (unquantised). */
  comfort: number;
  aesthetic: number;
  displacement: number;
  /** Bookkeeping counts of the bound edges this candidate saw. */
  counts: { edges: number; scored: number; na: number; unplaced: number; outOfScope: number; preexisting: number; extras: number; demoted: number };
}

/**
 * Whole-layout objective of one candidate under one graph (design 2.2). Selection reads only `key`; the rest is trace / parity / display.
 *
 * Deferred focal binding (`RelationGraph.focalBinding === 'deferred'`, possible only with `focalBinding: 'legacyBestView'`, never under the
 * `DEFAULT_GRAPH_OPTIONS` Phase 3 uses): the focal is then chosen per evaluated scene, which would let each candidate pick its own most
 * favourable focal. To keep comparisons valid, the demotion is decided per GRAPH, not per scene: every edge whose template's target selector
 * is `focal` is demoted to comfort (`demoted: 'deferredFocal'`) in EVERY candidate, so no focal edge enters L4 (floorCells, floorSubjects,
 * regressions, floorExcessQ) for any candidate; the head is therefore compared on the same subject set for all candidates. Those terms
 * still contribute to L5 comfort (traced, honest), where only the near-tie set uses them.
 */
export interface EvaluationCoverage {
  outcome: 'acceptable' | 'partial' | 'unresolved' | 'infeasible';
  measuredTerms: number;
  unsupportedIds: string[];
  unresolvedAssignments: number;
  provenInfeasible: string[];
  notFound: string[];
}
export interface LayoutObjective {
  coverage: EvaluationCoverage;
  key: ObjectiveKey;
  /** [geometricOk, floorCount, floorExcess, comfortCount] of GraphEvaluation.report: the compareLayoutQuality order (parity / trace only). */
  legacyKey: readonly [geometricOk: 0 | 1, floorCount: number, floorExcess: number, comfortCount: number];
  /** Every de-duplicated term (in scope; extras with weight 0 included). */
  terms: readonly ObjectiveTerm[];
  breakdown: ObjectiveBreakdown;
  /** = key.comfort. */
  comfortScore: number;
  /** The aesthetic part of key.comfort (trace). */
  aestheticScore: number;
  /** = key.comfort (kept for the Phase 2 field name). */
  total: number;
  /** 0..100 integer, derived (design 3.9): bands 0 invalid/restricted, 1-39 request/required unmet, 40-59 floor, 60-100 acceptable. Display only; selection never reads it. */
  presentation: number;
}

/**
 * The level that decided a selection / comparison, in priority order. Head index -> level: invalid, newHardIssues -> 'validity';
 * restrictionBreaches -> 'restrictions'; requestUnmet, missing* -> 'completeness'; floorCells .. floorExcessQ (incl. regressions) ->
 * 'floor'. Then 'comfort' (outside the near-tie set), 'baselineNearTie' (good baseline kept inside its margin), 'displacement' (L6 inside
 * the near-tie set), 'id' (pose-hash id tiebreak), 'tie' (identical pose: same id).
 */
export type ObjectiveLevel = 'validity' | 'restrictions' | 'completeness' | 'floor' | 'intent' | 'comfort' | 'baselineNearTie'
  | 'displacement' | 'id' | 'tie';

/** Rationale codes of a selection (design 5.2). ASCII, capture-safe. */
export type ObjectiveRationale =
  | 'ONLY_CANDIDATE' | 'LEVEL_VALIDITY' | 'LEVEL_RESTRICTIONS' | 'LEVEL_REQUEST' | 'LEVEL_COMPLETENESS' | 'LEVEL_FLOOR' | 'LEVEL_REGRESSION'
  | 'LEVEL_INTENT' | 'LEVEL_COMFORT' | 'NEAR_TIE_BASELINE' | 'NEAR_TIE_DISPLACEMENT' | 'ID_TIEBREAK' | 'NO_ACCEPTABLE_BASELINE' | 'NO_ACCEPTABLE_BEST'
  | 'UNCERTAIN_DEMOTED' | 'LAZY_EXPANDED';

/**
 * Comparison of two candidates under one graph. Defined as `selectLayout([a, b])`, so pairwise and set selection never disagree.
 * `regressedEdges` = edges ok in `a` whose representative term is floor in `b`: allowed when the floor head still improves, and traced (O4).
 */
export interface LayoutComparison {
  a: LayoutObjective;
  b: LayoutObjective;
  winner: 'a' | 'b' | 'tie';
  decidedBy: ObjectiveLevel;
  regressedEdges: readonly string[];
  rationale: readonly ObjectiveRationale[];
}

/**
 * S1.2.1 contract: the semantic safety state of a targeted request. `prohibitions` come from the brief (see `Prohibition`); `recovery`
 * is set by the API when the request cannot be carried out safely (a model clause contradicts a prohibition, the instruction is
 * contradictory or ambiguous): the selector then treats every target as `noMove`, so the scene is preserved. The object is a LIVE
 * holder owned by the API (created with the policy, completed when the relations answer is known); the engine only reads it.
 */
export interface IntentSafety {
  prohibitions: readonly Prohibition[];
  recovery?: { reason: string; detail?: string };
}

/**
 * Phase 3/4: what a selection or search must keep (design 2.3). Built by `preservationPolicyOf(intent, input)` in the API. Phase 2 fields
 * are kept unchanged; the Phase 3 fields follow.
 */
export interface PreservationPolicy {
  /** Never move (= intent.lockedIds). Moving one beyond `lockedPoseEpsM` / `lockedPoseEpsRad` is an L2 breach. */
  locked: ReadonlySet<string>;
  /** targeted mode: only `ids` (and their children) may move, judged against `referenceId`; any other move is an L2 `targetedLeak`. */
  /** `implicitNear: false` (S1.2): the request negated a movement, so the reference adds no implicit proximity requirement. */
  targeted?: { ids: ReadonlySet<string>; referenceId?: string; implicitNear?: boolean; safety?: IntentSafety };
  /** An edge ok at baseline that turns floor counts in L4 `regressions` (= !requireChange). Not a veto (O4). */
  preserveSatisfiedEdges: boolean;
  /** Per-node displacement cap in metres. Reserved: Phase 3 never sets it. */
  maxDisplacementM?: Readonly<Record<string, number>>;
  /**
   * Phase 3. Scope semantics (= `qualityModeOf(intent)`): 'full' (rearrange, FULL_ROOM) scores in-scope edges ABSOLUTELY, with no
   * at-input exemption; 'targeted' / 'place' score only new-or-worse edges (exact edgeId against the baseline evaluation).
   */
  scopeMode: 'full' | 'targeted' | 'place';
  /** Phase 3. Ids the proposal may change (= intent.scopeIds). Terms touching none of them are out of scope and skipped. */
  scope: ReadonlySet<string>;
  /**
   * Phase 3. The input layout as a candidate: 'candidate' (rearrange, full, place: in place mode it lacks the new items and loses at L3),
   * 'fallbackOnly' (targeted: only wins when it is the sole head-set member), 'none' (never offered).
   */
  baseline: 'candidate' | 'fallbackOnly' | 'none';
  /**
   * Phase 3. The request needs a change: `intent.mode === 'targeted' || input.arrangeVariant === 'different'`. No-change candidates (the
   * baseline included) get `requestUnmet = 1`. `arrangeVariant` defaults to false / unset until the owner decides its detection (O3).
   */
  requireChange: boolean;
}

/** Task-facing alias: the locked set plus targeted preservation. */
export type LockedSet = PreservationPolicy;

/**
 * Objective calibration (design 3.1). Deep-frozen and validated at module init (`OBJECTIVE_CONFIG`, graph/objective.config.ts).
 * PROVISIONAL (O2): every weight, epsilon and margin is a judgement value to be rated by the owner from the shadow bench report.
 * These are aggregation constants, not furniture rules: every furniture limit still comes from templates / DS through the evaluator.
 */
export interface ObjectiveConfig {
  version: 1;
  /** s(m) = m / (m + saturationK) (m in excess units). k = 1: one EXCESS_UNIT -> 0.5, 3 units -> 0.75; never reaches 1. */
  saturationK: number;
  /** Cell aggregation agg = alpha * max + (1 - alpha) * mean: one bad chair among eight still counts at least alpha * s. Default 0.5. */
  aggregationAlpha: number;
  /** Per-tier weights (defaults 1, 1, 0.25, 1). */
  tierWeight: { floor: number; comfort: number; aesthetic: number; unplaced: number };
  /** templateId -> family. EVERY registry template must be mapped (init check against RELATION_TEMPLATES; a new template fails loudly). */
  familyOf: Readonly<Record<string, ObjectiveFamily>>;
  /** Per-family aggregation weight (1.0 primary function, 0.5 secondary support, 0 for `extra`). */
  familyWeight: Readonly<Record<ObjectiveFamily, number>>;
  /** Unresolved codes whose nodes are 'uncertain': their floor terms are demoted to comfort (default FOCAL_TIE, ROLE_AMBIGUOUS, PROVENANCE_CONFLICT, CAPACITY_EXCEEDED, SHARED_RUG). */
  demoteUnresolved: readonly UnresolvedCode[];
  epsilon: {
    /** Quantum of floorExcessQ (saturated units; default 0.02). */
    floorExcess: number;
    /** Quantum of missingOptionalWeightQ (priority units; default 0.5). */
    optionalWeight: number;
    /** Near-tie absolute margin over the head set's minimum comfort (default 0.05). */
    comfortAbs: number;
    /** Near-tie margin relative to that minimum (default 0.02). */
    comfortRel: number;
    /** Quantum of the L6 displacement tiebreak (default 0.02). */
    displacement: number;
  };
  preservation: {
    /** Extra near-tie margin for a GOOD baseline only (hysteresis; default 0.15 absolute, 0.05 relative). */
    baselineMarginAbs: number;
    baselineMarginRel: number;
    /** Keep an acceptable, head-tied input when its entire residual comfort cost fits both limits. */
    goodBaselineComfort?: { maxTotal: number; maxFraction: number };
    /** requireChange: a scoped item must move at least minChangeM metres (0.25) or turn at least minChangeDeg degrees (15). */
    minChangeM: number;
    minChangeDeg: number;
    /** Locked-pose tolerance (metres, radians; 1e-4). */
    lockedPoseEpsM: number;
    lockedPoseEpsRad: number;
    /** Displacement normaliser (= EXCESS_UNIT: 0.5 m, 30 deg) so movement and breaches share a scale. */
    displacementUnit: { m: number; deg: number };
  };
  /** Normalised worse-epsilon for new-or-worse and regressions: WORSE_EPS / EXCESS_UNIT (m 0.1, deg 0.1667, count 0, bool Infinity). */
  worseEps: Readonly<Record<QualityUnit, number>>;
  /** No-acceptable rule (design 4.4, O5): keep a valid, request-satisfying baseline that ties the best head; else the best alternative. */
  noAcceptable: 'baselineIfNotWorse';
  /** Pool and trace bounds: eager candidates (16), lazy solves (3), traced candidates (16), traced terms per candidate (8). */
  pool: { maxEager: number; maxLazySolves: number; traceCandidates: number; traceTerms: number };
}

/** Completeness of the request (design 3.2), built once per proposal by the API (`completenessOf(instances)`). Ids are request ids. */
export interface CompletenessSpec {
  /** moved ∪ keep ∪ userPinned: a missing one is an L3 `missingRequired`. */
  required: ReadonlySet<string>;
  /** Every other instance -> priority weight (slot priority, >= 1): a missing one is an L3 `missingOptional`. */
  optional: ReadonlyMap<string, number>;
}

/**
 * One complete candidate scene offered to the selector (design 3.2). `P` is opaque to the engine (API: the pool entry / materialiser).
 * Two candidates with the same pose hash are the same candidate (origins merged, flags OR-ed, first payload by origin rank kept).
 */
export interface CandidateInput<P = unknown> {
  /** `candidateIdOf(scene)` = 'c:' + fnv1a(poseHashOf(scene)). */
  id: string;
  /** Every origin merged into this pose (e.g. 'single:today', 'baseline', 'legacy'), sorted by the API's ORIGIN_RANK. */
  origins: readonly string[];
  /** Furniture scene BEFORE post-passes (orphanCoffee / accents) and finishes. */
  scene: SceneDocument;
  status: LayoutResult['status'];
  /** The hard check of this scene (the solver's validation, or validateScene + layoutUnreachableOpenings for the baseline). */
  geometric: { validation: ValidationResult; unreachableOpeningIds: readonly string[] };
  /**
   * Solver unplaced + this candidate's pre-solve list. `reason` is the UnplacedReason / pre-solve code; `fit` the fit code when the item
   * was proven not to fit (screenFit NO_FIT). Reason codes preserve provenance. Every requested instance remains in its completeness denominator.
   */
  unplaced: readonly { itemId: string | null; reason: string; fit?: string }[];
  isBaseline?: true;
  isLegacyWinner?: true;
  payload: P;
}

/** Per-selection context of the objective (design 3.2). The graph itself is built by the caller with `DEFAULT_GRAPH_OPTIONS` (O6). */
export interface ObjectiveContext {
  /**
   * S1.2: the camera's floor-projected look direction at request time, radians, same angle convention as `PlacedItem.rotationY`: the
   * forward vector is (sin t, cos t) in plan (x, z), and the viewer's right hand is (-cos t, sin t) (facing +z, right is -x). Without it
   * a view-frame destination ('left' / 'right' / 'forward' / 'backward') is unsupported; it is never guessed.
   */
  viewHeadingRad?: number;
  targetRelations?: readonly LayoutRelation[];
  targetZones?: readonly { id: string; polygon: Vec2[] }[];
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  seatingIntent?: SeatingIntent;
  /** intent.baseline: the input layout, evaluated once in `prepareObjective`. */
  baseline: SceneDocument;
  completeness: CompletenessSpec;
  /** Default `OBJECTIVE_CONFIG`. */
  config?: ObjectiveConfig;
}

/**
 * The one-time preparation of a selection (`prepareObjective(graph, policy, ctx, candidates)`, design 3.2): baseline evaluation, the
 * excluded set, the per-graph demotion decisions. Shared by every candidate of one selection so all are judged identically. Agent A may
 * keep further private caches (edge index, touch sets) in a module-level WeakMap keyed by this object; they are not contract.
 */
export interface PreparedObjective {
  readonly graph: RelationGraph;
  readonly policy: PreservationPolicy;
  readonly ctx: ObjectiveContext;
  /** `ctx.config ?? OBJECTIVE_CONFIG`. */
  readonly config: ObjectiveConfig;
  /** Reserved compatibility field. Search outcomes never remove inventory from the denominator. */
  readonly excluded: ReadonlySet<string>;
  /** Baseline `EdgeResult` per edge id (new-or-worse and regressions match on exact edgeId). */
  readonly baseEdges: ReadonlyMap<string, EdgeResult>;
  /** Baseline hard check is clean: no BLOCK issue and no unreachable opening (an invalid baseline never wins and gets no margin). */
  readonly baselineAdmissible: boolean;
  /**
   * `graph.focalBinding === 'deferred'`. Decided once per graph, so it applies to every candidate alike (see `LayoutObjective`).
   * Not an error: a graph built with options other than `DEFAULT_GRAPH_OPTIONS` (e.g. legacy parity tests) is still scored.
   */
  readonly deferredFocal: boolean;
}

/** One item of the winner's honest report (design 4.1): a floor term, a missing required id, or an unmet request. */
export interface SelectionUnresolved {
  kind: 'floor' | 'missingRequired' | 'requestUnmet';
  templateId?: string;
  edgeId?: string;
  itemIds: readonly string[];
  measured?: number;
  limit?: number | Range;
  unit?: QualityUnit;
  /** Normalised excess units. */
  magnitude?: number;
}

/** One ranked candidate of a selection (sorted by id). `inHeadSet`: has the minimal head; `inNearTie`: inside the anchored near-tie set. */
export interface RankedCandidate {
  id: string;
  objective: LayoutObjective;
  inHeadSet: boolean;
  inNearTie: boolean;
}

/**
 * Result of `selectLayout` (design 4.1). Deterministic and order-independent: equal pools in any order give a deep-equal result once `ms`
 * is stripped. `acceptable` = the winner is admissible with requestUnmet = 0, missingRequired = 0 and floorSubjects = 0.
 */
export interface SelectionResult<P = unknown> {
  winner: CandidateInput<P> & { objective: LayoutObjective };
  ranked: readonly RankedCandidate[];
  decidedBy: ObjectiveLevel;
  rationale: readonly ObjectiveRationale[];
  acceptable: boolean;
  /** The winner's unresolved issues: floor terms + missing required ids + request unmet. */
  unresolved: readonly SelectionUnresolved[];
  /** Winner vs the baseline / the legacy winner (absent when that candidate is absent or is the winner itself). */
  vsBaseline?: LayoutComparison;
  vsLegacy?: LayoutComparison;
  /** FQ-shaped report of the winner's floor terms (absolute, no exemption), only when floorSubjects > 0; experimental LAYOUT_QUALITY_FLOOR. */
  floorReport?: LayoutQualityReport;
  graphHash: string;
  /** Milliseconds per phase (non-deterministic; strip before comparing results). */
  ms: { prepare: number; evaluate: number; select: number };
}
