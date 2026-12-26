import { notifyTrace, tracedAi, type StageTrace, type ProposalTrace } from './proposal-trace';
import { spreadByPrice } from '../price-spread';
import {
  BAR_STOOLS, CURTAIN_CATEGORIES, POPULATION_SETS, DINING_CHAIR, DINING_TABLE, hasImportance, importanceOf, keepWithImportance, LAYOUT_KIND_SLUGS, layoutUnreachableOpenings, LayoutRelationsSchema,
  compareLayoutQuality, createRuleCaches, designRulesMode, evaluateRules, floorArea, qualityGateMode, ruleModes,
  convexPolygonsOverlap, footprintCorners, footprintOf, itemDims, openingHoleOf, orphanRoomTypeOk, placeAccents, placeOrphanCoffee, polygonDistance, previousAnchorsOf, previousSurfaceBindingsOf, roomOpenings, solveLayout, validateScene,
  candidateIdOf, optimizeLayout, type CanonicalDestination, type SpatialDestination, type OptimizationRequest, type OptimizationResult, type CostSummary, type LayoutContext, type LayoutInput, type LayoutQualityReport, type LayoutRequest, type LayoutResult, type ProductDims, type ValidationResult,
  withExternalDims,
} from '@keyif/scene-engine';
import { Logger } from '@nestjs/common';
import { explainFit, explainNoSpace, fitArgument, type FitCode, type FitExplanation } from './fit-argument';
import { SceneDocumentSchema, type AnchorType, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { ProductsService } from '../../catalog/products.service';
import { surfaceSpecProblem } from '../../catalog/surface-spec';
import { openingFits } from '../candidate-fit';
import type { CandidateContext, CandidateResult, CandidateSlot, CompactCandidate } from '../candidate-query.types';
import type { CatalogSnapshot } from '../../rooms/designs.service';
import {
  candidateOf, enforceBudget, minimumTotal, proposalTotal, RELAXED_UNIT_FACTOR, surfaceAreaOf, surfaceUnitWindow, unitBudgets, unitPriceOf, variantIdOf,
  type Pick, type UnitBudget,
} from './budget';
import { codeRelations, curtainedWindowIds, isCodePlaced, type CodeRelation } from './code-placed';
import { breakCrossChunkCycles, CHUNK_MAX_ITEMS, planRelationChunks } from './relation-chunks';
import { compactFirst, compactPlan, type CompactPlan } from './compact';
import { requestedFloorItems, ROOM_OVER_CAPACITY, roomCapacity } from './capacity';
import { composeFinishes } from './compose';
import { densityCapFor, densityDrops } from './density';
import { mixedKitchenPlans } from './mixed-kitchen-zoning';
import { rankOpeningProducts } from './opening-resize';
import { activeDiningCost, clearLivingRugs, isLivingMember, isLivingSeat, mixedPlaceGeometry } from './place-mixed-dining';
import { pinnedPick, type PinnedProduct } from './pinned';
import { assessTargetedIntent, intentSafetyOf, primeIntentSafety, type SafetyRecovery } from './intent-safety';
import { checkFinalProhibitions } from './prohibition-check';
import { finalSaveGate } from './save-gate';
import { authoritativeIntentOf, canonicalRequirementRelations, intentPromptOf, preservesVerifiedRequirements, targetsMoved, verifyAuthoritativeIntent } from './authoritative-intent';
import { canonicalReferenceIds, canonicalVeto, destinationClauseOf, enforceTargetedLock, targetedBriefNote, targetedMoveIds, withDestination, type DestinationHint, type MoveFallback, type TargetedReference } from './targeted-move';
import {
  A5_EXTRA_FIELDS, canonicalExtrasCompatible, executorEligibility, runTargetedExecutor, targetedExecutorMode, type ExecutorTrace, type TargetedExecution,
} from './targeted-executor';
import {
  betweenAnswerCheck, betweenBriefNote, betweenReferenceCheck, numericMovementCheck, quantitiesOfBrief, recoveryOutcomeOf, semanticReportOf, type IntentRecovery, type SemanticReport,
} from './semantic-contract';
import { AiProposalFailedException } from './propose.errors';
import {
  MAX_OPENING_RESIZES, type OpeningResize, type ProposalCore, type ProposeMode, type RationaleReason, type SlotTarget, type UnplacedCause, type UnplacedCode,
} from './propose.types';
import { currentPoseRow, existingAliases, existingItemRow, openingAliases, roomSummary, serverZones } from './room-summary';
import { productFacts, truthfulNote, type NoteFacts } from './note-facts';
import { promptText, safeNote, unmetOf } from './sanitize';
import { retargetSeats } from './seat-retarget';
import { groupsDesignerScore, livingDesignerScore, livingFloorCheck, livingResultWorse } from './living-guard';
import { jointZonePlans, type JointPair } from './joint-zoning';
import { arrangeIntentOf } from './arrange-intent';
import { leastBad, qualityOff, qualityTrace, QualityRun } from './quality-gate';
import { RelationGraphRun, graphEntitiesOf, relationGraphMode } from './relation-graph';
import { CandidatePool, completenessOf, globalLayoutScoreMode, hierarchicalLayoutMode, preservationPolicyOf, type LazyNote, type PoolEntry } from './candidate-pool';
import { ALREADY_GOOD_MARGIN, BEDROOM_INPUT_MARGIN, MAX_SEATING_ATTEMPTS, activeGeneratorRuleIds, committedCandidateFields, planSeatingGroup, resolveIntent, TV_WALL_MOVED_GLARE, MIXED_ZONE_CLEARANCE_M, seatingGeneratorEnabled, relationsContextEnabled, placeMixedDiningEnabled, placeViaGeneratorEnabled, seatingGroupsEnabled, virtualSeatingItems, withCommitted, withVirtual, type SeatingIntent, type SeatingPlan, type SeatingPlanArgs, type SeatingRecord } from './seating-group';
import { forgottenDefaults, lampDefaults } from './lamp-default';
import { guardFloorLamps } from './lamp-guard';
import { mergeScope, parseUserScope } from './scope-guard';
import { backfillCore, backfillGateReason, dropOutOfScopeSlots, dropUnavailableSlots, filterBySizeEnvelope, roomRectFit, selectRugs, type BackfillResult } from './room-core';
import { planSlots, type DroppedSlot, type PlanSlot, type SlotPlan } from './slots';
import { briefMessage, briefParser, briefPrefix, briefStage, OFF_TOPIC, trimBrief, type Brief, type BriefTrimStats } from './stages/brief';
import {
  a5MinUsableShare, a5MinUsableShareTolerant, parseWithSalvage, AUTHORITATIVE_INTENT_LINE, relationsMessage, relationsParserTolerant, relationsPrefixFor, relationsProvider, repairMessage, repairPrefix, repairProvider,
  type RelationAlias, type RelationItemRow, type RelationsParse, type RepairLine, type TolerantSets, usableRelations,
} from './stages/relations';
import {
  selectionMessage, selectionParser, selectionParserTolerant, selectionPrefix, selectionProvider, type Selection, type SelectionSlotInfo,
} from './stages/selection';
import { buildSuggestions, eligibleExisting, type ExistingSuggestion } from './existing-suggestions';
import { existingMaxTokens, existingMessage, existingParser, existingPrefix, existingProvider, existingTypicalInputTokens } from './stages/existing';
import { notesMessage, notesParser, notesPrefix, notesProvider, notesTypicalInputTokens, type DesignerNote, type NoteLocale } from './stages/notes';
import {
  DEFAULT_OPTIONS, EXISTING_CALL_MS, EXISTING_CODE_RESERVE_MS, EXISTING_MIN_MS, NOTES_CALL_MS, NOTES_MIN_MS, realClock, SOLVE_RESERVE_MS, StageRunner, type Clock, type PipelineOptions, type StagePorts,
} from './stage-runner';
import { AI_TOKEN_CAPS } from '../ai.types';
import { CATEGORY_SLUGS, DEFAULT_BUDGET_SHARE, ROOM_TYPE_LABEL_TR } from './vocabulary';
import { catalogRoomType } from '../../catalog/catalog-room-type';
import { mergedProfile } from './style-profiles';
import { PREFERENCE_MIN_HEADROOM_MS, rankCandidates, unionById, wantsLightWall, type StyleRankingInput, type StyleRankingSlotTrace } from './style-ranking';

/** An object left out before the solver; `fit` (AI-29 3b, env `AI_SEATING_GROUPS` only) carries the proven fit reason and its text. */
export type PreUnplaced = { slotId: string; itemId: string | null; category: string; reason: UnplacedCode; issueCodes: string[]; fit?: { code: FitCode } & FitExplanation };

/** What `arrangeAndSolve` returns; `seating` is set only with env `AI_SEATING_GROUPS` (AI-29). */
export interface SolvedArrangement {
  result: LayoutResult; repairSkipped: boolean; relationLog: RelationLog; tvRetargeted: string[]; relations: unknown;
  seating?: SeatingRecord; committedIds?: string[];
  /** AI-31 C1: what the orphan coffee table pass did (set only when the rule was active and the pass had something to say). */
  orphanCoffee?: { moved: boolean; itemId?: string; reason?: string };
}

interface RestRelations {
  aliases: string;
  parsed: RelationsParse;
}

/**
 * AI-33 Phase 3 review fix: a pool lazy solve makes no paid model call. `replay` = the relations answers of the route's eager solves (one is
 * replayed when its aliases match); `note` reports a skipped repair / an uncached relations call (then `LazyPaidCallError` drops the solve).
 */
interface LazySolveOptions { replay: readonly RestRelations[]; note: (reason: LazyNote) => void }
/** Thrown by a lazy solve that would need a paid relations call; the pool's lazy runner catches it (the candidate is dropped). */
export class LazyPaidCallError extends Error {
  constructor() { super('LAZY_PAID_CALL'); this.name = 'LazyPaidCallError'; }
}

/** Seam over the pure solver; inline in v1, a worker thread later (the worst case bounds the event loop near 3 s). */
export interface LayoutRunner { run(input: LayoutInput): Promise<LayoutResult>; optimize?(request: OptimizationRequest): Promise<OptimizationResult> }
export const inlineLayoutRunner: LayoutRunner = { run: async (input) => solveLayout(input), optimize: async request => optimizeLayout(request) };

type EditorRow = Awaited<ReturnType<ProductsService['editorBatch']>>[number];

/** What A5 did with the model's relations, as counts (AI-07 E6b); `a5Items` counts only the items sent to A5. */
export interface RelationStats {
  a5Items: number; dropped: number; trimmed: number; forgotten: number; nullItemDrops: number; bare: number;
  /** 1 when the accepted answer had fewer usable relations than the 50 % floor, i.e. only the small-set rule kept it (AI-07 E10c). */
  belowFloor: number;
  /** AI-17b: one entry per relations chunk; absent when A5 ran as one request (so earlier cells and aggregates read the same). */
  chunks?: RelationChunkStats[];
  /** AI-17b: relations a chunk returned for another chunk's item (discarded, not counted as dropped); absent when unchunked. */
  foreign?: number;
  /** AI-17b: pair closures split because they exceeded the chunk size; absent when unchunked. */
  splitClosures?: number;
  /** AI-17b: dependency edges removed by the cross-chunk cycle breaker (`CONFLICT` trims); absent when unchunked. */
  cycleBreaks?: number;
}

/** AI-17b: one relations chunk as the observer sees it (counts, codes and times only). */
export interface RelationChunkStats {
  items: number; others: number; outcome: 'ok' | 'retried' | 'failed'; ms: number; maxTokens: number; retryReason?: string; failReason?: string;
}

export interface PipelinePorts extends StagePorts {
  candidates: { candidatesFor(slot: CandidateSlot, ctx: CandidateContext): Promise<CandidateResult> };
  catalog: {
    catalogForProductIds(ids: Iterable<string>): Promise<CatalogSnapshot>;
    evaluate(roomId: string, scene: SceneDocument, stored: SceneDocument): Promise<{ validation: ValidationResult; cost: CostSummary; dims: Map<string, ProductDims> }>;
  };
  products: { editorBatch(ids: string[]): Promise<EditorRow[]> };
  layout: LayoutRunner;
  /** Optional observer (the AI-07 eval harness); never part of the response, a no-op in production. */
  observe?: {
    relations?(stats: RelationStats): void; candidates?(stats: CandidatePhaseStats): void; brief?(stats: BriefTrimStats): void;
    layout?(capture: LayoutCapture): void;
    stage?(capture: StageTrace): void;
    proposal?(capture: ProposalTrace): void;
    /** AI-07 E9e (review finding 4): the density check of a proposal (estimate before and after, cap, instances dropped). */
    density?(stats: DensityStats): void;
    /** AI-07 E10e-c: the tight-room decision of a FULL_ROOM proposal and what A3 offered to its compact-eligible slots. */
    compact?(stats: CompactStats): void;
  };
}

/**
 * AI-07 E10e-c: the tight-room decision of a FULL_ROOM proposal (`applied`: compact-first A3 was used) and, per compact-eligible
 * slot of a tight room, the OBJECT candidates A3 offered in order (catalogue ids, dims and prices only). Eval observer only.
 */
export interface CompactStats {
  tight: boolean; applied: boolean; usableFloorM2: number; floorItems: number; plannedFloorItems: number;
  slots: { slotId: string; category: string; offered: { id: string; dimsM: [number, number, number]; price: number; anchorType: AnchorType; allowedAnchors: AnchorType[] }[] }[];
}

/**
 * AI-07 E9a: the solve whose result the proposal uses (`best`), as the eval harness captures it for an offline replay: the exact
 * solver input, its result and the wall time of that one `layout.run`. Reported once per proposal, never per solve attempt; the
 * pipeline itself never writes it anywhere.
 */
export interface LayoutCapture {
  input: LayoutInput; result: LayoutResult; solveMs: number;
  /** AI-19 F: the proposal's operation id (the dev/phone capture stores only its hash). */
  operationId?: string;
}

/** AI-07 E9e: counts only (no ids, no user text), so a live run can report its `ROOM_FULL` rate. */
export interface DensityStats { before: number; after: number; cap: number; dropped: number }

/**
 * AI-07 E6d: the candidate phase as the eval harness sees it: its wall time, and per finished slot the number of
 * `candidatesFor` calls and their wall time (`ms`). `unfinished` counts slots the phase deadline cut off (they become `NO_MATCH`).
 */
export interface CandidatePhaseStats { phaseMs: number; slots: { slotId: string; queries: number; ms: number }[]; unfinished: number }

export interface PipelineInput {
  /** AI-24: ephemeral re-encoded photos; read only by A1, never spread into output or observers. */
  images?: readonly import('./brief-images').BriefImageBlock[];
  roomId: string;
  userId: string;
  designId: string;
  baseVersion: number;
  operationId: string;
  lease: import('../ai-lease.service').AiLease;
  /** Request start (`Clock.now()`), the origin of the wall-time deadline. */
  startedAt: number;
  mode: ProposeMode;
  /** The normalised brief (untrusted user text). */
  brief: string;
  /** AI-14 F8 (owner decision D1): null = no budget (no unit budgets, no downgrade, no BUDGET_TOO_LOW, `band: null`). */
  priceBand: { min: number; max: number } | null;
  allowMoveManual: boolean;
  pinned: readonly PinnedProduct[];
  room: RoomDocument;
  /**
   * AI-31: the room's context (home function, door targets, serving sources). Resolved by the service only when `AI_DESIGN_RULES` is
   * not `off`; absent means no context. The brief's room type fills `roomType` when it is undefined (`layoutContextOf`).
   */
  roomContext?: LayoutContext;
  /** What the editor shows now (the proposal is computed from it). */
  working: SceneDocument;
  /** The saved scene: the compatibility baseline for validation. */
  stored: SceneDocument;
  /** Items the design may still receive, null = unlimited. */
  maxNewItems: number | null;
  /** The cached style vocabulary. */
  /** Catalogue style tags beyond the curated vocabulary (each used by several vendors); untrusted data. */
  styles: readonly string[];
  /** The save rules repeated on the finished scene (`assertProductRules` + the `design.place` quota); throws on a violation. */
  finalChecks?: (scene: SceneDocument) => Promise<void>;
  /** AI-15: the language of the designer notes (default `tr`). */
  locale?: NoteLocale;
  /** AI-15: catalogue category slugs with at least one live product (an IDEA note may name one); none = no IDEA categories. */
  catalogueCategories?: readonly string[];
  /** AI-20a: ask for existing-item suggestions (default true; PLACE_ONLY never gets any). */
  existingSuggestions?: boolean;
  /** AI-29: seating intent of a rearrange; only read with env `AI_SEATING_GROUPS` (absent = auto). */
  seatingIntent?: SeatingIntent;
  /** AI-29 targeted move: with PLACE_ONLY + allowMoveManual only these items (and the ones resting on them) may move; all others are fixed. */
  moveItemIds?: readonly string[];
  /** AI-29 targeted move: the fixed reference item, resolved by the server and named in the A5 note. */
  arrangeVariant?: 'different';
  moveReferenceItemId?: string;
  /** S1.2.1: the two fixed references of a between request (`moveReferenceItemId` is then the first of them). */
  moveReferenceItemIds?: readonly string[];
  /**
   * S1.3: the STRUCTURED destination of a follow-up ("a bit more"), derived by the chat tool from the last applied operation. It becomes an
   * explicit destination clause for the targets (positive authorisation from structured model intent, never from a phrase).
   */
  destinationHint?: DestinationHint;
  /**
   * S1.4 (W1 contract, frozen): the CANONICAL destination of the targeted move, 1-2 engine clauses with real scene item ids
   * (`referenceId` / `otherReferenceId` = FIXED items, validated by the service). The only representation: the service maps a legacy
   * `destinationHint` onto it and no longer sets `destinationHint`. Present = positive authorisation for the targets (regex analysers
   * may only veto it, see `assessTargetedIntent({ canonicalDestination })` and `canonicalVeto`).
   */
  canonicalDestination?: import('@keyif/scene-engine').CanonicalDestination[];
  canonicalSource?: 'followup_hint';
  /** S1.4: the user's own last chat message, verbatim (at most 2000 characters); NOT the model's note. What the veto analysers read. */
  userRequest?: string;
  /** S1.4: short phrases of spatial constraints the model could not express as a clause (set with `canonicalDestination`); the pipeline must not skip A5 for them. */
  extraConstraints?: readonly string[];
  /** S1.3: objects the user explicitly forbade moving ("don't move the chair", `keepTargets`). Locked anyway; the brief's noMove statements are about them. */
  keepItemIds?: readonly string[];
  /**
   * S1.2: the camera's floor-projected look direction at request time (radians; forward = (sin t, cos t), the angle convention of
   * `PlacedItem.rotationY`). Only for a view-relative targeted move ("a bit to the left"); without it that clause is unsupported.
   */
  viewHeadingRad?: number;
  /** RD-3 (env `AI_STYLE_RANKING` shadow | on, FULL_ROOM only, set by the service): absent = today's spread cut, byte for byte. */
  styleRanking?: StyleRankingInput;
  /** RD-4 (env `AI_ROOM_COMPLETENESS=on`, FULL_ROOM only, set by the service): plan a complete room (prompt variant, core backfill, rug fit filter). Absent = today's behaviour byte for byte. */
  roomCompleteness?: boolean;
  /** CV2-21: `CURTAIN_LAYERS_ENABLED`. Off (the default) a layered rail counts as full: the AI never adds a curtain to one. */
  curtainLayersEnabled?: boolean;
}

const CANDIDATE_LIMIT = 8;
/** The relaxed query reads this many rows (the service maximum) so the nearest-to-budget ones can be chosen before the limit. */
const RELAXED_POOL = 20;
const CANDIDATE_CONCURRENCY = 4;
/** AI-07 E6f: options tried per opening when the nearest suggestion changed since the candidate list. */
const RESIZE_TRIES = 3;
const REPAIRABLE = new Set(['NO_FIT', 'BLOCKED', 'WALKWAY_BLOCKED', 'SEARCH_LIMIT', 'NO_SUPPORT', 'NO_WINDOW', 'INVALID_RELATION']);
const NOT_REPAIRABLE_ERRORS = new Set(['FIXED_ITEM', 'ANCHOR_NOT_ALLOWED', 'UNKNOWN_PRODUCT']);
const isRepairableReason = (reason: string): boolean => REPAIRABLE.has(reason) || reason.startsWith('DEPENDENCY_');
/** AI-07 E10e-w (review F9): content-free production log of the opening rule. */
/** GENEL-29: a note about the whole design is checked against nothing by name, so it may state no price and no size; advice about a distance stays. */
const DESIGN_FACTS: NoteFacts = { prices: [], areas: [], size: null };

const pipelineLogger = new Logger('ProposalPipeline');
/**
 * Approximate "the brief mentions a door or window" flag for that log only (monitoring; never a decision input). Letter-bounded
 * (JS `\b` is ASCII-only): Turkish suffixes are allowed on kapı/pencere, but not `kapit…` (kapitone), `indoor` or `windowsill`.
 */
const OPENING_WORDS = /(?<!\p{L})(?:kap[ıi](?!t)\p{L}*|pencere\p{L}*|doors?(?!\p{L})|windows?(?!\p{L}))/iu;
export const mentionsOpening = (text: string): boolean => OPENING_WORDS.test(text);

/** AI-06 S1: `{ target }` for a surface or opening slot (absent keys are omitted), `{}` for an object slot. */
function targetOf(slot: PlanSlot): { target?: SlotTarget } {
  const target: SlotTarget = {
    ...(slot.surfaceTarget !== undefined ? { surfaceTarget: slot.surfaceTarget } : {}),
    ...(slot.accentWallIndex !== undefined ? { accentWallIndex: slot.accentWallIndex } : {}),
    ...(slot.openingId !== undefined ? { openingId: slot.openingId } : {}),
  };
  return Object.keys(target).length > 0 ? { target } : {};
}

/**
 * AI-31: the `LayoutContext` every `LayoutInput` of this run carries. The room type is known to the service only from the home; the
 * brief's (inside the pipeline) fills it when the home has none. Absent `roomContext` (flag `off`) stays absent.
 */
export function layoutContextOf(input: { roomContext?: LayoutContext }, brief: { roomType: Brief['roomType'] } | null): LayoutContext | undefined {
  const context = input.roomContext;
  if (!context || context.roomType || !brief) return context;
  return { ...context, roomType: brief.roomType };
}

/** `{ context }` for a `LayoutInput` spread, or nothing (so a run without context builds byte-identical inputs). */
const contextField = (input: { roomContext?: LayoutContext }, brief: { roomType: Brief['roomType'] } | null): { context?: LayoutContext } => {
  const context = layoutContextOf(input, brief);
  return context ? { context } : {};
};

/**
 * AI-31 C1: when the orphan coffee table pass stays out of a request. A targeted move names the items that may move (the pass is not one of
 * them); the pass belongs to a living room, an open-plan room (type LIVING) or a room of unknown type, never a bedroom or an office.
 */
export function orphanCoffeeSkip(
  input: { mode: PipelineInput['mode']; allowMoveManual: boolean; working: SceneDocument; moveItemIds?: readonly string[] }, roomType: LayoutContext['roomType'],
): 'TARGETED_MOVE' | 'ROOM_TYPE' | null {
  if (input.mode === 'PLACE_ONLY' && input.allowMoveManual && targetedMoveIds(input.working.items, input.moveItemIds)) return 'TARGETED_MOVE';
  return orphanRoomTypeOk(roomType) ? null : 'ROOM_TYPE';
}

/**
 * The strict price window of one slot (AI-07 seam S1, behaviour-neutral for callers). Objects: 0.3x to 1.25x the unit budget.
 * Surfaces: no floor, ceiling from `surfaceUnitWindow`.
 */
export function candidateSlotFor(slot: PlanSlot, budget: UnitBudget, room: RoomDocument, roomType: Brief['roomType'] | undefined): CandidateSlot {
  const window = slot.kind === 'SURFACE'
    ? surfaceUnitWindow(budget.slotBudget, surfaceAreaOf(slot, room))
    : { min: 0.3 * budget.unitBudget, max: 1.25 * budget.unitBudget };
  return windowSlot(slot, window, roomType);
}

/**
 * AI-14 F8 (D1 update): the selection query of a slot. No per-slot share pre-filters a good product: the only ceiling is the whole
 * `available` budget (an object whose unit price alone exceeds it, or a surface that alone would, is left out), or none at all
 * without a budget (`NO_BUDGET_MAX`). There is no floor.
 */
export function openSlotFor(slot: PlanSlot, available: number, room: RoomDocument, roomType: Brief['roomType'] | undefined): CandidateSlot {
  const max = available >= NO_BUDGET_MAX ? NO_BUDGET_MAX
    : slot.kind === 'SURFACE' ? Math.min(NO_BUDGET_MAX, surfaceUnitWindow(available, surfaceAreaOf(slot, room)).max) : available;
  return windowSlot(slot, { min: 0, max }, roomType);
}

function windowSlot(slot: PlanSlot, window: { min: number; max: number }, roomType: Brief['roomType'] | undefined): CandidateSlot {
  return {
    slotId: slot.slotId, category: slot.category, kind: slot.kind, style: [], colour: [], material: [],
    priceMin: Math.max(0, window.min), priceMax: Math.max(0, window.max),
    ...(slot.surfaceTarget ? { surfaceTarget: slot.surfaceTarget } : {}),
    ...(roomType ? { roomType: catalogRoomType(roomType) as Brief['roomType'] } : {}),
  };
}

/**
 * The one relaxed query of an object slot whose strict window was empty: no floor, ceiling `min(available, 4 x unitBudget)`.
 * Null when that is not wider than the strict window (nothing new could be found). Every other filter is kept.
 */
export function relaxedSlotFor(strict: CandidateSlot, budget: UnitBudget, available: number): CandidateSlot | null {
  if (strict.kind !== 'OBJECT') return null;
  const priceMax = Math.max(0, Math.min(available, RELAXED_UNIT_FACTOR * budget.unitBudget));
  if ((strict.priceMin ?? 0) <= 0 && priceMax <= strict.priceMax) return null;
  return { ...strict, priceMin: 0, priceMax };
}

/**
 * AI-07 E5: the one retry of a slot that came back empty with `CATEGORY_EMPTY` while it carried a roomType filter. A category whose
 * `room_types` do not list the brief's room type (a bed in a studio, a tile in a salon) looks empty only because of that filter.
 * The retry drops the roomType; every other filter is kept. An object slot also gets the relaxed price window
 * `[0, min(available, 4 x unitBudget)]`; a surface slot (AI-07 E6d) keeps its strict window. Null for a slot without a roomType.
 */
export function roomTypeRetrySlotFor(strict: CandidateSlot, budget: UnitBudget, available: number): CandidateSlot | null {
  if (!strict.roomType) return null;
  const { roomType: _roomType, ...rest } = strict;
  if (strict.kind !== 'OBJECT') return rest;
  return { ...rest, priceMin: 0, priceMax: Math.max(0, Math.min(available, RELAXED_UNIT_FACTOR * budget.unitBudget)) };
}

/**
 * A slot's candidates and, when empty, the cause the response reports (AI-07 E6d adds `ROOM_TYPE`). AI-07 E6f: an opening slot that
 * ended `NO_FIT` also carries the door/window products of any size (`resizeOptions`); they never fill the slot.
 */
type SlotCandidates = CandidateResult & { cause?: UnplacedCause; resizeOptions?: CompactCandidate[] };

const folded = (tags: readonly string[]): Set<string> => new Set(tags.map((t) => t.normalize('NFKC').toLocaleLowerCase('tr-TR')));
/**
 * AI-07 E6d: true when the product's colour tags include one of the wished colours. The candidate keeps all its colour tags (up to
 * `COLOUR_TAGS_MAX`, review item 6), not only the eight the selection prompt shows.
 */
export function meetsWish(colourTags: readonly string[], wish: readonly string[]): boolean {
  const tags = folded(colourTags);
  return [...folded(wish)].some((w) => tags.has(w));
}

/** AI-14 F8: the price ceiling of "no budget" (finite, as the candidate query requires). */
export const NO_BUDGET_MAX = Number.MAX_SAFE_INTEGER;

/** AI-14 F8: re-exported for the pipeline tests; the pool itself is read price-spread by the candidate service (`pricing: 'SPREAD'`). */
export { spreadByPrice };

interface Instance {
  alias: string;
  requestId: string;
  slotId: string;
  productId: string;
  variantId: string | null;
  assetVersion: number;
  category: string;
  primaryAnchor: AnchorType;
  allowedAnchors: readonly AnchorType[];
  sizeM: [number, number, number];
  /** Set for an existing item that the solver may move (PLACE_ONLY + allowMoveManual). */
  moved?: PlacedItem;
  /** AI-07 E9e: the slot's priority, the 1-based instance number in its slot, and whether the density drop must keep it. */
  priority: number;
  instance: number;
  /** A must-have, pinned or moved instance. */
  keep: boolean;
  /** AI-07 E9g: the user's own choice (a pinned slot or a pinned product); unlike `keep`, a brief must-have is not one. */
  userPinned: boolean;
}

/**
 * AI-07 E9g: the headboard category, and the beds that carry their own: only the adult `yatak` of `LAYOUT_KIND_SLUGS.bed` (review
 * finding 5: `ranza`, `cocuk-karyolasi` and `besik` do not; filtered from the scene-engine list, not a copy).
 */
const HEADBOARD_CATEGORY = 'yatak-basligi';
/** AI-29 3b: solver search failures that get a plain "no safe spot" explanation (flag on). */
const NO_SPACE_REASONS: ReadonlySet<string> = new Set(['NO_FIT', 'BLOCKED', 'WALKWAY_BLOCKED', 'NO_WALL', 'SEARCH_LIMIT']);
const BED_CATEGORIES: ReadonlySet<string> = new Set(LAYOUT_KIND_SLUGS.bed.filter((slug) => slug === 'yatak'));
/** AI-07 E9g (review findings 1, 6): a headboard slot the user did not pin, while the plan or the room has a bed, yields first. */
const yieldsToBed = (slot: PlanSlot, hasBed: boolean): boolean =>
  hasBed && slot.category === HEADBOARD_CATEGORY && slot.pinnedProductId === undefined;

/**
 * AI-19 B (rev 2 items 6-7): what a bar stool stands at. Orchestrator default (owner may override): a counter, a kitchen island, a
 * bar table, or a placed kitchen-cabinet run. Slugs not (yet) in the category tree are harmless.
 */
// B2 kept (not a registry population): stool hosts include slugs outside the category tree and a storage run (mutfak-dolabi); no role predicate.
export const STOOL_HOSTS: ReadonlySet<string> = new Set(['tezgah', 'mutfak-adasi', 'ada', 'bar-masasi', 'mutfak-dolabi']);
/** AI-33 B2: role registry populations diningTable / diningSeatApi (parity in scene-engine graph/roles.parity.test.ts). */
const DINING_TABLE_CATEGORIES: ReadonlySet<string> = POPULATION_SETS.diningTable;
/** Seats of a dining table other than stools. */
const DINING_SEAT_CATEGORIES: ReadonlySet<string> = POPULATION_SETS.diningSeatApi;

/**
 * AI-19 B: the bar-stool instances to leave out as `HOST_MISSING`, pre-solve (after the density and headboard drops): only when no
 * host survived as an instance or stands in the room (`roomCategories`). A `bar-taburesi` always needs a host; a generic `tabure`
 * only when a dining table (instance or room) already has seats of another category (else it stays a generic stool). Never a
 * pinned or moved instance. Pure.
 */
export function stoolsWithoutHost(
  instances: readonly { requestId: string; category: string; userPinned: boolean; moved?: unknown }[],
  roomCategories: ReadonlySet<string>,
): Set<string> {
  const present = new Set([...roomCategories, ...instances.map((i) => i.category)]);
  const has = (set: ReadonlySet<string>) => [...set].some((c) => present.has(c));
  if (has(STOOL_HOSTS)) return new Set();
  const diningSeated = has(DINING_TABLE_CATEGORIES) && has(DINING_SEAT_CATEGORIES);
  return new Set(
    instances
      .filter((i) => !i.userPinned && !i.moved && BAR_STOOLS.has(i.category) && (i.category !== 'tabure' || diningSeated))
      .map((i) => i.requestId),
  );
}

/**
 * AI-07 E10a1 (spec 3.1, 4.2.2): the importance a solver request carries. A moved item keeps `priority: 0, keep: true` on its
 * instance (the density drop never ranks a kept item) but reaches the solver as 5 and essential.
 */
/** The fixed reference item of a targeted move, as the request-local alias A5 reads. */
function targetedReference(input: PipelineInput, instances: readonly Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot): TargetedReference | null {
  const entry = input.moveReferenceItemId ? fixed.find((f) => f.item.id === input.moveReferenceItemId) : undefined;
  if (!entry) return null;
  const category = existingItemRow(entry, catalog.dims).category;
  const moved = instances.filter((i) => i.moved);
  return { alias: entry.alias, category, sameCategory: moved.length > 0 && moved.every((i) => i.category === category) };
}
/**
 * S1.3: the implicit "get near the reference" requirement of a targeted move is OFF on every route. The request carries no structured
 * "next to" signal (only a reference), and a missing movement clause is not permission to move; an item without any clause now asks
 * (MISSING_DESTINATION) before the solver runs, so the requirement could only fire for answers that already carry some other clause.
 */
/** The canonical kinds the A5 / legacy path can carry (the pre-Part-5 vocabulary). */
const LEGACY_CANONICAL_KINDS: ReadonlySet<string> = new Set(['closer', 'farther', 'near', 'distance', 'displacement', 'between']);
/** FIX-01 Part 6 / 7: a clause the legacy (A5) path cannot realise: an executor-only kind, or any clause that names a wall opening instead of an item. */
const legacyCannotRealise = (c: CanonicalDestination): boolean => !LEGACY_CANONICAL_KINDS.has(c.kind) || ('openingId' in c && c.openingId !== undefined);
const withoutImplicitNear = (policy: ReturnType<typeof preservationPolicyOf>): ReturnType<typeof preservationPolicyOf> =>
  policy.targeted ? { ...policy, targeted: { ...policy.targeted, implicitNear: false } } : policy;
const importanceOfInstance = (inst: Instance): { priority: number; essential: boolean } => ({
  priority: inst.moved ? 5 : inst.priority, essential: inst.keep || !!inst.moved,
});

/**
 * AI-07 E10a1 (spec 4.2.3, review finding 5, E10a1 review finding 1): whether a later solve of the repair round (`tieKeepsNext`
 * false) or the neutral round (true) replaces the current best. With importance in its solver input: never when it loses an
 * essential `current` places; when it places more essentials, by the solver's keep rule (`keepWithImportance`: side-on cap,
 * essential drift veto), even at a lower total; otherwise, as without importance, by the placed count (`>` for the repair, `>=`
 * for the neutral round). The E9 no-loss rule is deliberately not applied to the repair round. Pure; exported for tests.
 */
export function keepLayoutSolve(
  next: { solverInput: LayoutInput; result: LayoutResult }, current: { result: LayoutResult }, tieKeepsNext = false,
): boolean {
  const gain = next.result.placed.length - current.result.placed.length;
  const byCount = tieKeepsNext ? gain >= 0 : gain > 0;
  if (!hasImportance(next.solverInput)) return byCount;
  const importance = importanceOf(next.solverInput);
  const essential = (id: string) => importance.get(id)?.essential === true;
  const placed = new Set(next.result.placed.map((i) => i.id));
  if (!current.result.placed.every((i) => !essential(i.id) || placed.has(i.id))) return false;
  const essentials = (r: LayoutResult) => r.placed.filter((i) => essential(i.id)).length;
  if (essentials(next.result) > essentials(current.result)) return keepWithImportance(next.solverInput, current.result, next.result);
  return byCount;
}

/** Request ids whose relation was discarded or trimmed (A5 and repair), for the `RELATION_DROPPED` / `RELATION_TRIMMED` warnings. */
interface RelationLog { dropped: string[]; trimmed: string[] }

/**
 * The tolerant parse, translated and checked against the AI-03 schema. It should always pass after the parser's conflict rules;
 * if it does not, every item an issue points at (`['items', i, ...]`, mapped through the translated item's request id because
 * `translate` skips instances whose anchor is not allowed) is neutralised to `{ item }` and the check runs once more. A remaining
 * failure (for example a zone polygon) throws as before: the stage's one retry. The parser already applies every AI-03
 * refinement (self reference, positional conflict, wall conflict), so neutralisation is a defensive path that should be
 * unreachable; it therefore does not re-run the usability count.
 */
export function conformRelations(
  parsed: RelationsParse,
  build: (rels: readonly RelationAlias[]) => { relations: { items: Record<string, unknown>[] } },
  aliasOfRequest: ReadonlyMap<string, string>,
): RelationsParse {
  const first = build(parsed.relations).relations;
  const check = LayoutRelationsSchema.safeParse(first);
  if (check.success) return parsed;
  const aliases = new Set(check.error.issues.flatMap((issue) => {
    if (issue.path[0] !== 'items' || typeof issue.path[1] !== 'number') return [];
    const alias = aliasOfRequest.get(String(first.items[issue.path[1]]?.item));
    return alias ? [alias] : [];
  }));
  if (aliases.size === 0) throw new Error('relations schema');
  const trimmed = [...parsed.trimmed];
  const relations = parsed.relations.map((r) => {
    if (!aliases.has(r.item)) return r;
    const fields = Object.keys(r).filter((k) => k !== 'item');
    if (fields.length > 0) trimmed.push({ item: r.item, fields, code: 'SHAPE' });
    return { item: r.item };
  });
  if (!LayoutRelationsSchema.safeParse(build(relations).relations).success) throw new Error('relations schema');
  return { ...parsed, relations, trimmed };
}

/**
 * AI-16 A: the response warning when the final layout used the seat-TV pair re-target (the TV moved to face the seat, or the seat
 * floats in front of the TV). Display only (web locale `editor.ai.warnings.TV_RETARGETED`); `itemIds` are the TV and its seat.
 * The repair prompt still shows the model's own relations, not the re-targeted ones (accepted, rev 2 item 9).
 */
export const TV_RETARGETED = 'TV_RETARGETED';

/** The next free `sN` number after the given server-minted slot ids (`s4`, `s4-o2`; pinned `p1` ignored). */
export function nextSlotNumber(ids: Iterable<string>): number {
  let max = 0;
  for (const id of ids) {
    const m = /^s(\d+)(?:-o\d+)?$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

const clamp = (lo: number, value: number, hi: number): number => Math.min(hi, Math.max(lo, Math.ceil(value)));
/**
 * AI-17 (rev 2 item 5): A4 tokens scale with the slot count (up to 30 slots). Up to 18 slots the first attempt is today's 4096
 * (and up to 11 slots the typical input is today's 5600), so small and medium proposals send byte-identical requests.
 */
export const selectionTokens = (slots: number): { firstMaxTokens: number; retryMaxTokens: number; typicalInputTokens: number } => ({
  firstMaxTokens: clamp(4096, 1024 + 170 * slots, 6144),
  retryMaxTokens: AI_TOKEN_CAPS.selection,
  typicalInputTokens: clamp(5600, 1000 + 400 * slots, 13_000),
});

/** RD-4: the blocking issues of a failed hard check as codes with item ids and categories (no prose), for the error trace. */
export function hardCheckIssues(
  blocks: readonly { code: unknown; itemIds: readonly string[] }[], scene: SceneDocument, dims: ReadonlyMap<string, ProductDims>,
  unreachable: readonly string[], unpriced: readonly string[],
) {
  const category = (id: string) => { const it = scene.items.find((i) => i.id === id); return it ? itemDims(it, dims)?.categorySlug ?? 'unknown' : 'unknown'; };
  return {
    issues: blocks.slice(0, 20).map((b) => ({ code: b.code as string, items: b.itemIds.slice(0, 4).map((id) => ({ id, category: category(id) })) })),
    unreachableOpenings: unreachable.slice(0, 10), unpriced: unpriced.slice(0, 10),
  };
}

/** RD-4: width (m) of the widest sofa already in the scene or pinned; undefined when there is none. */
function sofaWidthOf(working: SceneDocument, dims: ReadonlyMap<string, ProductDims>, pinned: readonly PinnedProduct[]): number | undefined {
  const widths = [
    ...working.items.map((i) => dims.get(i.productId)).filter((d) => d && ['kanepe', 'moduler-kanepe'].includes(d.categorySlug ?? '')).map((d) => d!.width),
    ...pinned.filter((p) => ['kanepe', 'moduler-kanepe'].includes(p.categorySlug) && p.candidate.kind === 'OBJECT').map((p) => (p.candidate as { dimsM: number[] }).dimsM[0]!),
  ];
  return widths.length ? Math.max(...widths) : undefined;
}

/** PRO-V1-8: an off-platform item stands in the room with the size it was saved with (no name or price is ever read here). */
const withExternalSizes = (catalog: CatalogSnapshot, scene: { items: SceneDocument['items'] }): CatalogSnapshot => ({ ...catalog, dims: withExternalDims(catalog.dims, scene.items) });

/** The orchestrator: stages and deterministic steps, no entitlement, lease-acquisition, limit or receipt logic (AI-07 reuses it). */
export class ProposalPipeline {
  /** S1.3: what the old compatibility fallback WOULD have suggested for an item without a clause (diagnostic only, never applied; trace `suggestedIntent`). */
  private readonly fallbackRecords = new WeakMap<object, { itemId: string; fallback: MoveFallback }[]>();
  private fallbackNotes(input: PipelineInput) {
    let list = this.fallbackRecords.get(input);
    if (!list) { list = []; this.fallbackRecords.set(input, list); }
    return list;
  }
  /** S1.2.1: the semantic-completeness record of each run (schema-valid vs complete; a recovery keeps the scene and asks the user). */
  private readonly semanticRecords = new WeakMap<object, SemanticReport>();
  /**
   * S1.4 (env `AI_TARGETED_EXECUTOR`): what the targeted executor did for a request. `applied` = its winner is the shipped result (mode `on`,
   * eligible request); shadow only records `trace`. Absent for mode `off` and for a request that is not a targeted move.
   */
  private readonly executorRecords = new WeakMap<object, { exec?: TargetedExecution; applied: boolean; trace: ExecutorTrace }>();
  /** RD-3: the per-slot style-ranking comparison of a run (observer only; set only with `input.styleRanking`). */
  private readonly styleRankingRecords = new WeakMap<object, StyleRankingSlotTrace[]>();
  /** RD-4: what the core backfill did in a run (counts only; observer only). */
  private readonly completenessRecords = new WeakMap<object, { added: BackfillResult['added']; skipped: BackfillResult['skipped']; rugsFiltered: number; droppedUnavailable: number; selectionFilled: number; relationsDefaulted: number; lampsMoved?: number; relationsSalvaged?: number; recoveredFromExhaustion?: boolean; hardCheckDropped?: number }>();
  /** RD-4: every layout solve of a run (flag on only), so a spent call budget can still return the best one. */
  private readonly layoutRecords = new WeakMap<object, LayoutResult[]>();
  /** RD-4: why the last hard check failed: issue codes with item ids and categories (counts and ids only). */
  private readonly hardCheckFailures = new WeakMap<object, unknown>();

  constructor(
    private readonly ports: PipelinePorts,
    private readonly options: PipelineOptions = DEFAULT_OPTIONS,
    private readonly clock: Clock = realClock,
  ) {}

  /**
   * The deadline is enforced twice: each provider call is bound to it (abort signal, SDK timeout, client hard cutoff), and this
   * outer race is the last resort. A proposal that is still running `graceMs` past its deadline is cut off with `WALL_TIME`
   * (the caller releases the lease; the abandoned run can start no further call), and one that only finishes after that is
   * not returned either.
   */
  async run(input: PipelineInput): Promise<ProposalCore> {
    const targeted = input.mode === 'PLACE_ONLY' && input.allowMoveManual ? targetedMoveIds(input.working.items, input.moveItemIds) : null;
    // A whole-room rearrange (no named items) locks nothing; a targeted one locks everything but the named items.
    const fixedIds = input.mode === 'PLACE_ONLY' && input.allowMoveManual ? (targeted ? input.working.items.filter((i) => !targeted.has(i.id)).map((i) => i.id) : []) : input.working.items.map((i) => i.id);
    notifyTrace(this.ports.observe?.proposal, { operationId: input.operationId, phase: 'start', mode: input.mode,
      permissions: { allowMoveManual: input.allowMoveManual, pins: input.pinned.map((p) => p.id), fixedIds, lockedIds: fixedIds }, initialScene: input.working });
    const stagePorts = this.ports.observe?.stage ? { ...this.ports, ai: tracedAi(this.ports.ai, this.ports.observe.stage) } : this.ports;
    const runner = new StageRunner(stagePorts, { userId: input.userId, operationId: input.operationId, lease: input.lease, startedAt: input.startedAt }, this.options, this.clock);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cutoff = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { runner.cancel(); reject(new AiProposalFailedException('WALL_TIME')); }, Math.max(0, runner.timeLeftMs() + runner.graceMs));
    });
    const inner = this.runWithin(input, runner);
    inner.catch(() => undefined);
    try {
      const core = await Promise.race([inner, cutoff]);
      if (runner.timeLeftMs() < -runner.graceMs) throw new AiProposalFailedException('WALL_TIME');
      notifyTrace(this.ports.observe?.proposal, { operationId: input.operationId, phase: 'finish', finalScene: core.scene, unplaced: core.unplaced, hardCheck: { passed: true, saveRulesPassed: true } });
      return core;
    } catch (error) {
      notifyTrace(this.ports.observe?.proposal, { operationId: input.operationId, phase: 'error', failure: error instanceof AiProposalFailedException ? error.reason : 'INTERNAL_ERROR',
        hardCheck: { passed: false, ...(this.hardCheckFailures.has(input) ? { failure: this.hardCheckFailures.get(input) } : {}) },
        ...(this.completenessRecords.get(input) ? { completeness: this.completenessRecords.get(input) } : {}) });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * RD-4 (flag on, FULL_ROOM): runs the final hard check on `scene`; while it fails because of items this proposal placed, those items
   * are removed (listed unplaced as NO_FIT with the blocking issue codes) and the check is repeated, at most three times. The result is
   * used only when the check then passes and the room keeps its main seating piece (a sofa when one was planned, any seating
   * otherwise) or, outside a living room, at least half of the planned items; else the original scene stands and fails as before.
   * Only AI items are ever removed; existing items and finishes are never touched.
   */
  private async dropHardCheckOffenders(
    input: PipelineInput, scene: SceneDocument, placedIds: string[], instanceOf: ReadonlyMap<string, Instance>, preSolveUnplaced: PreUnplaced[], plannedCount: number, living: boolean,
  ): Promise<{ scene: SceneDocument; placedIds: string[] }> {
    const unchanged = { scene, placedIds };
    let current = scene;
    let ids = [...placedIds];
    const added: PreUnplaced[] = [];
    const byRequestId = new Map([...instanceOf.values()].map((i) => [i.requestId, i]));
    for (let round = 0; round < 3; round++) {
      const evaluated = await this.ports.catalog.evaluate(input.roomId, current, input.stored);
      const gate = finalSaveGate({ validation: evaluated.validation, unreachableOpeningIds: layoutUnreachableOpenings({ room: input.room, products: evaluated.dims }, current) });
      if (gate.passed) {
        if (added.length === 0) return unchanged;
        const category = (id: string) => itemDims(current.items.find((i) => i.id === id)!, evaluated.dims)?.categorySlug ?? '';
        const seating = ['kanepe', 'moduler-kanepe', 'berjer', 'koltuk', 'armut-koltuk'];
        const plannedSofa = [...instanceOf.values()].some((i) => ['kanepe', 'moduler-kanepe'].includes(i.category) && !i.moved);
        const hasSofa = current.items.some((i) => ['kanepe', 'moduler-kanepe'].includes(category(i.id)));
        const hasSeat = current.items.some((i) => seating.includes(category(i.id)));
        const livingOk = plannedSofa ? hasSofa : hasSeat;
        if (!(living ? livingOk : ids.length >= Math.ceil(plannedCount / 2))) return unchanged;
        preSolveUnplaced.push(...added);
        const rec = this.completenessRecords.get(input);
        if (rec) rec.hardCheckDropped = added.length;
        return { scene: current, placedIds: ids };
      }
      const mine = new Set(ids);
      const offenders = new Set(gate.blocks.flatMap((b) => b.itemIds).filter((id) => mine.has(id)));
      if (offenders.size === 0) return unchanged;
      for (const id of offenders) {
        const inst = byRequestId.get(id);
        const codes = [...new Set(gate.blocks.filter((b) => b.itemIds.includes(id)).map((b) => b.code as string))].slice(0, 6);
        if (inst) added.push({ slotId: inst.slotId, itemId: id, category: inst.category, reason: 'NO_FIT', issueCodes: codes });
      }
      current = { ...current, items: current.items.filter((i) => !offenders.has(i.id)) };
      ids = ids.filter((id) => !offenders.has(id));
    }
    return unchanged;
  }

  private solveReserveMs(): number { return this.options.solveReserveMs ?? SOLVE_RESERVE_MS; }

  private async runWithin(input: PipelineInput, runner: StageRunner): Promise<ProposalCore> {
    const { room, working, mode } = input;
    const pinnedPicks = input.pinned.map((p, i) => pinnedPick(p, i));
    const pinnedTotal = proposalTotal(input.roomId, room, pinnedPicks).total;
    const targeted = mode === 'PLACE_ONLY' && input.allowMoveManual ? targetedMoveIds(working.items, input.moveItemIds) : null;
    const authoritative = targeted ? authoritativeIntentOf(input, primeIntentSafety(input, input.userRequest ?? input.brief).prohibitions) : undefined;
    const moved = mode === 'PLACE_ONLY' && input.allowMoveManual ? (targeted ? working.items.filter((i) => targeted.has(i.id)) : working.items) : [];
    const movedIds = new Set(moved.map((i) => i.id));

    const baseCatalog = withExternalSizes(await this.ports.catalog.catalogForProductIds(working.items.map((i) => i.productId)), working);
    const existing = existingAliases(working, new Set<string>());
    // AI-07 E10e-b/c (spec 4.6.2, R2-5): one capacity number (frozen `CAPACITY_RULE`) for the brief guide, the warning and the
    // tight-room trigger. Room-only: the existing furniture is subtracted, the brief never enters it.
    // Review F4: PLACE_ONLY has no brief, no warning and no tight trigger, so no capacity.
    const capacity = mode === 'PLACE_ONLY' ? null : roomCapacity(room, working, baseCatalog.dims);

    // ── A1 brief ──────────────────────────────────────────────────────────────────────────────────────────────────
    let brief: Brief | null = null;
    let plan: SlotPlan = { slots: [], dropped: [], share: { ...DEFAULT_BUDGET_SHARE }, omittedOpenings: 0 };
    // RD-4: only a FULL_ROOM run the service marked (env `AI_ROOM_COMPLETENESS=on`).
    const complete = mode === 'FULL_ROOM' && input.roomCompleteness === true;
    const liveCategories = input.catalogueCategories?.length ? new Set(input.catalogueCategories) : null;
    if (mode !== 'PLACE_ONLY') {
      const stage = complete ? briefStage(input.styles, true) : briefStage(input.styles);
      const parsed = await runner.run({
        // AI-07 E8: long slot lists truncated at 2048 in ~7% of hard prompts; AI-18 3.4: 3072 truncated an AI-17 h4 brief (3,318
        // tokens), so the first attempt is 4096. The retry stays at the 'brief' cap.
        feature: 'brief', effort: 'low', firstMaxTokens: 4096, retryMaxTokens: AI_TOKEN_CAPS.brief, typicalInputTokens: 2800 + (input.images?.length ?? 0) * 1600,
        systemPrefix: complete ? briefPrefix({ complete: true }) : briefPrefix(), schema: stage.provider.schema as Record<string, unknown>,
        messages: briefMessage({
          mode, priceBand: input.priceBand, maxNewItems: input.maxNewItems, room: roomSummary(room), brief: input.brief,
          ...(input.images?.length ? { images: input.images } : {}),
          // Review F5 (orchestrator): the guide is a layout signal; PICK_ONLY places nothing, so its block 1 has no capacity.
          ...(mode === 'FULL_ROOM' && capacity ? { capacity: { band: capacity.band, usableFloorM2: capacity.usableFloorM2, floorItems: capacity.floorItems } } : {}),
          ...(complete ? { complete: { unavailableCategories: liveCategories ? CATEGORY_SLUGS.filter((c) => !liveCategories.has(c)) : [] } } : {}),
          existing: existing.map((e) => existingItemRow(e, baseCatalog.dims)),
          pinned: input.pinned.map((p) => ({ category: p.categorySlug, name: promptText(p.candidate.name, 120), priceTry: p.candidate.price })),
          catalogueStyles: stage.extraStyles.map((t) => promptText(t, 40)).filter(Boolean),
        }),
        // AI-12 F4 (m9): an off-topic answer becomes the OFF_TOPIC sentinel before strict validation, so it never costs a retry.
        parse: briefParser(stage.zod),
      });
      if (parsed === OFF_TOPIC) {
        // Content-free rate counter (m11): no brief, summary or model text is logged or returned.
        pipelineLogger.log({ code: 'AI_OFF_TOPIC', mode });
        throw new AiProposalFailedException('OFF_TOPIC');
      }
      // AI-07 E8 (review M4): the list bounds the provider cannot see are cut on the server instead of failing the brief:
      // style/accents silently here, slots in `planSlots` (reported as `TOO_MANY_SLOTS`).
      const cut = trimBrief(parsed);
      brief = cut.brief;
      const pinnedObjects = input.pinned.length;
      // RD-4: the server's safety net behind the prompt: every missing core category of the room type is appended (bounded by
      // maxNewItems, the capacity guide and the slot cap), before `planSlots` merges, caps and quota-trims as usual.
      if (complete) {
        // RD-4: a slot whose category has no live product never reaches candidates or selection, unless the user named it.
        const live = dropUnavailableSlots(brief, input.catalogueCategories);
        brief = live.brief;
        // RD-4 fix: the user's scope (typed `excluded` of the model plus the deterministic text parse) wins over completeness: unnamed slots
        // of excluded categories / kept surfaces are dropped, a narrow request ("sadece bir halı") is never filled up, and the backfill
        // never adds a finish for a kept surface or over an existing finish.
        const scope = mergeScope(parseUserScope(input.brief), brief.excluded);
        const inScope = dropOutOfScopeSlots(brief, scope);
        brief = inScope.brief;
        const finished = new Set<string>();
        if (working.floor.productId || working.floor.colorHex) finished.add('FLOOR');
        if (working.defaultWall.productId || working.defaultWall.colorHex || (working.walls ?? []).length > 0) finished.add('WALL');
        const gateReason = backfillGateReason(scope, working.items.length);
        const filled = gateReason ? { brief, added: [], skipped: { present: 0, noWindow: 0, unavailable: 0, floorFull: 0, itemsFull: 0, slotsFull: 0, [gateReason]: 1 } } : backfillCore(brief, {
          excludedCategories: scope.excludedCategories, keptSurfaces: scope.keptSurfaces, finishedSurfaces: finished,
          room, existingCategories: new Set(existing.map((e) => existingItemRow(e, baseCatalog.dims).category)),
          pinnedCategories: new Set(input.pinned.map((p) => p.categorySlug)),
          maxNewItems: input.maxNewItems === null ? null : Math.max(0, input.maxNewItems - pinnedObjects),
          floorItems: capacity ? capacity.floorItems : null, ...(input.catalogueCategories ? { availableCategories: input.catalogueCategories } : {}),
        });
        brief = filled.brief;
        this.completenessRecords.set(input, { added: filled.added, skipped: filled.skipped, rugsFiltered: 0, droppedUnavailable: live.dropped, selectionFilled: 0, relationsDefaulted: 0 });
      }
      plan = planSlots({
        brief, room, pinnedCategories: new Set(input.pinned.map((p) => p.categorySlug)),
        maxNewItems: input.maxNewItems === null ? null : Math.max(0, input.maxNewItems - pinnedObjects),
        briefText: input.brief,
        // AI-14 review S3 (AI-16 E): a named curtain asks for one curtain per window that is still bare. Same width test as the
        // code placement (`arrangeAndSolve`); `moved` items exist only in PLACE_ONLY, which never plans slots.
        curtainedWindowIds: curtainedWindowIds(room, working, (productId) => {
          const d = baseCatalog.dims.get(productId);
          return d && CURTAIN_CATEGORIES.has(d.categorySlug ?? '') ? d.width : null;
        }, input.curtainLayersEnabled === true),
      });
      try {
        this.ports.observe?.brief?.({ slots: plan.dropped.filter((d) => d.reason === 'TOO_MANY_SLOTS').length, ...cut.trimmed, openings: plan.omittedOpenings });
      } catch { /* an observer never fails a proposal */ }
      // AI-07 E10e-w (review F9): content-free production signal for the silent opening rule. `mentionsOpening` is an approximate
      // lexical flag for monitoring missed requests only; it never decides anything and no text is logged.
      if (plan.omittedOpenings > 0) {
        pipelineLogger.log({ code: 'AI_OPENINGS_OMITTED', count: plan.omittedOpenings, mentionsOpening: mentionsOpening(input.brief) });
      }
    }
    const dropped = new Map<string, DroppedSlot>(plan.dropped.map((d) => [d.slotId, d]));
    const resizeOptions = new Map<string, CompactCandidate[]>();

    // ── A3 candidates ─────────────────────────────────────────────────────────────────────────────────────────────
    const band = input.priceBand;
    // AI-14 F8 (D1): without a budget nothing is capped; the unit budgets only rank opening-size suggestions (never a filter).
    const available = band ? Math.max(0, band.max - pinnedTotal) : NO_BUDGET_MAX;
    const budgets = unitBudgets(plan.slots, plan.share, band ? available : 0);
    // AI-07 E10e-c (spec 4.6.3): compact-first A3 for the floor-object slots of a tight FULL_ROOM proposal; otherwise today's A3.
    // `compactSelection: false` (the eval's "off" arm) decides the same plan but applies nothing.
    const compact: CompactPlan | null = mode === 'FULL_ROOM' && capacity
      ? compactPlan(plan.slots, input.pinned.map((p) => p.categorySlug), capacity)
      : null;
    // AI-07 E10e-b (spec 4.6.2.4, decision 5b): an honest warning, FULL_ROOM only; nothing is removed for it.
    const overCapacity = mode === 'FULL_ROOM' && !!capacity && requestedFloorItems(plan.slots, input.pinned.map((p) => p.categorySlug)) > capacity.floorItems;
    const applied = compact !== null && this.options.compactSelection !== false;
    // RD-3: only a FULL_ROOM run with a style-ranking input and a brief. The trace array is filled by `fetchCandidates`.
    const rankingTrace: StyleRankingSlotTrace[] = [];
    const rank = input.styleRanking && mode === 'FULL_ROOM' && brief
      ? { input: input.styleRanking, styles: brief.style, trace: rankingTrace, ...(complete && wantsLightWall(brief.palette.tone, brief.style) ? { lightWall: true } : {}) } : undefined;
    // RD-4 fix B: rugs that cannot lie inside the room are left out of the pool (never emptying it).
    const rugFit = complete ? roomRectFit(room) : undefined;
    const found = await this.fetchCandidates(plan.slots, budgets, room, brief?.roomType, available, applied ? compact.slotIds : new Set(), rank, rugFit ? { fits: rugFit, sized: brief?.roomType === 'LIVING' ? { sofaWidthM: sofaWidthOf(working, baseCatalog.dims, input.pinned) } : undefined, onFiltered: (n: number) => { const r = this.completenessRecords.get(input); if (r) r.rugsFiltered += n; } } : undefined);
    // Only slots that finished (present in `found`) are recorded.
    if (rank) this.styleRankingRecords.set(input, rankingTrace.filter((t) => found.has(t.slotId)));
    if (compact && this.ports.observe?.compact) {
      const categoryOfSlot = new Map(plan.slots.map((x) => [x.slotId, x.category]));
      try {
        this.ports.observe.compact({
          tight: compact.tight, applied, usableFloorM2: compact.usableFloorM2, floorItems: compact.floorItems, plannedFloorItems: compact.plannedFloorItems,
          slots: [...compact.slotIds].sort().map((slotId) => ({
            slotId, category: categoryOfSlot.get(slotId)!,
            offered: (found.get(slotId)?.candidates ?? []).flatMap((c) => (c.kind === 'OBJECT' ? [{ id: c.id, dimsM: c.dimsM, price: c.price, anchorType: c.anchorType, allowedAnchors: c.allowedAnchors }] : [])),
          })),
        });
      } catch { /* an observer never fails a proposal */ }
    }
    const eligible: { slot: PlanSlot; candidates: CompactCandidate[] }[] = [];
    for (const slot of plan.slots) {
      const result = found.get(slot.slotId);
      if (result?.resizeOptions?.length) resizeOptions.set(slot.slotId, result.resizeOptions);
      if (result && result.candidates.length > 0) eligible.push({ slot, candidates: result.candidates });
      else dropped.set(slot.slotId, { slotId: slot.slotId, category: slot.category, layer: slot.layer, reason: result?.emptyReason ?? 'NO_MATCH', ...(result?.cause ? { cause: result.cause } : {}) });
    }
    if (mode !== 'PLACE_ONLY' && eligible.length === 0 && input.pinned.length === 0) throw new AiProposalFailedException('NO_CANDIDATES');

    // ── A3b feasibility (before the largest call) ─────────────────────────────────────────────────────────────────
    const asPick = (e: { slot: PlanSlot; candidates: CompactCandidate[] }): Pick => ({ slot: e.slot, candidates: e.candidates, candidateIndex: 0, variantIndex: null, pinned: false });
    // AI-07 E9g (review finding 1): with a bed in the plan or the room, a headboard the user did not pin counts as a non-must-have
    // here, so an item that would be skipped as `BED_HAS_HEADBOARD` anyway never makes the band infeasible.
    const roomHasBed = working.items.some((it) => BED_CATEGORIES.has(itemDims(it, baseCatalog.dims)?.categorySlug ?? ''));
    const planHasBed = roomHasBed || pinnedPicks.some((p) => BED_CATEGORIES.has(p.slot.category)) || eligible.some((e) => BED_CATEGORIES.has(e.slot.category));
    const minimum = minimumTotal(input.roomId, room, pinnedPicks, eligible.filter((e) => e.slot.mustHave && !yieldsToBed(e.slot, planHasBed)).map(asPick));
    if (band && minimum > band.max + 1e-9) throw new AiProposalFailedException('BUDGET_TOO_LOW', { minimumTotal: minimum });

    // ── A4 selection ──────────────────────────────────────────────────────────────────────────────────────────────
    const rationale = new Map<string, { reason: RationaleReason; note: string | null }>();
    let picks: Pick[] = [...pinnedPicks];
    let downgrades: NonNullable<ProposalCore['band']>['downgrades'] = [];
    if (eligible.length > 0) {
      const selection = await this.select(runner, brief!, eligible, complete);
      if ('filled' in selection && selection.filled.length > 0) { const r = this.completenessRecords.get(input); if (r) r.selectionFilled += selection.filled.length; }
      const chosen: Pick[] = [];
      for (const e of eligible) {
        const pick = selection.picks.find((p) => p.slotId === e.slot.slotId)!;
        if (pick.choice === 'none') { dropped.set(e.slot.slotId, { slotId: e.slot.slotId, category: e.slot.category, layer: e.slot.layer, reason: 'NOT_SELECTED' }); continue; }
        const candidateIndex = Number(pick.choice.slice(1)) - 1;
        const variantIndex = pick.variant === 'base' ? null : Number(pick.variant.slice(1)) - 1;
        chosen.push({ slot: e.slot, candidates: e.candidates, candidateIndex, variantIndex, pinned: false });
        rationale.set(e.slot.slotId, { reason: pick.reason, note: safeNote(pick.note, 80) });
      }
      const fresh = await this.revalidate(chosen, room);
      for (const stale of fresh.stale) {
        dropped.set(stale.slot.slotId, { slotId: stale.slot.slotId, category: stale.slot.category, layer: stale.slot.layer, reason: 'STALE_PRODUCT' });
        rationale.delete(stale.slot.slotId);
      }
      // AI-07 E9g (review finding 1): over the band, a yielding headboard is shed before any downgrade or `OVER_BUDGET` drop, so
      // it never costs the bed a downgrade or another item its place. It leaves as `BED_HAS_HEADBOARD`, the reason it would get
      // after the density drop anyway. Accepted residual: a bed `enforceBudget` then drops itself does not bring it back.
      let affordable = fresh.ok;
      const hasBed = roomHasBed || [...pinnedPicks, ...fresh.ok].some((p) => BED_CATEGORIES.has(p.slot.category));
      if (band && proposalTotal(input.roomId, room, [...pinnedPicks, ...fresh.ok]).total > band.max + 1e-9) {
        for (const p of fresh.ok.filter((x) => yieldsToBed(x.slot, hasBed))) {
          dropped.set(p.slot.slotId, { slotId: p.slot.slotId, category: p.slot.category, layer: p.slot.layer, reason: 'BED_HAS_HEADBOARD' });
          rationale.delete(p.slot.slotId);
        }
        affordable = fresh.ok.filter((x) => !yieldsToBed(x.slot, hasBed));
      }
      // AI-14 F8 (D1 update): the selection picks what an interior architect finds ideal; only a total over the budget runs the
      // deterministic downgrade (least important slots first). No budget, no downgrade.
      const settled = enforceBudget(input.roomId, room, [...pinnedPicks, ...affordable], band ? band.max : Number.POSITIVE_INFINITY);
      if (!settled.ok) throw new AiProposalFailedException('BUDGET_TOO_LOW', { minimumTotal: settled.minimumTotal });
      for (const d of settled.dropped) {
        const slot = affordable.find((p) => p.slot.slotId === d.slotId)!.slot;
        dropped.set(slot.slotId, { slotId: slot.slotId, category: slot.category, layer: slot.layer, reason: 'OVER_BUDGET' });
        rationale.delete(slot.slotId);
      }
      // AI-16 E (AI-14 review B1): each trimmed instance (an unprotected named curtain) is its own honest `OVER_BUDGET` row, with a
      // fresh server id after every planned and dropped one (minted like the F10a extras in `planSlots`).
      let nextId = nextSlotNumber([...plan.slots.map((x) => x.slotId), ...dropped.keys()]);
      for (const t of settled.trimmed) {
        const slot = affordable.find((p) => p.slot.slotId === t.slotId)!.slot;
        const slotId = `s${nextId++}`;
        dropped.set(slotId, { slotId, category: slot.category, layer: slot.layer, reason: 'OVER_BUDGET' });
      }
      picks = settled.picks;
      downgrades = settled.downgrades;
    }

    const surfaceAndOpening = picks.filter((p) => p.slot.kind === 'SURFACE' || p.slot.openingId !== undefined);
    const objectPicks = picks.filter((p) => p.slot.kind === 'OBJECT' && p.slot.openingId === undefined);
    const briefFinish = brief ? { baseboard: brief.baseboard, lighting: brief.lighting, tone: brief.palette.tone } : null;
    let scene: SceneDocument;
    let placedIds: string[] = [];
    let result: LayoutResult | null = null;
    const instanceOf = new Map<string, Instance>();
    const preSolveUnplaced: PreUnplaced[] = [];
    let repairSkipped = false;
    let relationLog: RelationLog = { dropped: [], trimmed: [] };
    let tvRetargeted: string[] = [];
    let keptRelations: unknown = null;
    // AI-32 Phase 1: the functional quality gate of this proposal (off unless AI_DESIGN_RULES is set; see quality-gate.ts).
    let quality: QualityRun | undefined;
    // AI-33 Phase 2: the relation graph shadow (AI_RELATION_GRAPH=shadow and a proposal observer only; see relation-graph.ts).
    let graphRun: RelationGraphRun | undefined;

    if (mode === 'PICK_ONLY') {
      if (picks.length === 0) throw new AiProposalFailedException('NOTHING_PLACED');
      scene = composeFinishes({ scene: working, picks: surfaceAndOpening, brief: briefFinish, fixtures: baseCatalog.fixtures });
    } else {
      // ── A5 relations + A6 solve ─────────────────────────────────────────────────────────────────────────────────
      const catalog = withExternalSizes(await this.ports.catalog.catalogForProductIds([...working.items.map((i) => i.productId), ...objectPicks.map((p) => candidateOf(p).id)]), working);
      const nonce = input.operationId.replace(/^prop-/, '').replace(/-/g, '').slice(0, 10);
      const instances = this.buildInstances(objectPicks, moved, catalog, nonce);
      for (const inst of instances) instanceOf.set(inst.alias, inst);
      // Shadow mode only feeds observers: with no proposal observer it would be pure cost, so it behaves like off (review 2026-12-01).
      const gateMode = qualityGateMode();
      const intent = arrangeIntentOf(input, instances);
      const seatingIntent = input.seatingIntent === 'tv' || input.seatingIntent === 'conversation' ? input.seatingIntent : undefined;
      quality = new QualityRun(intent, room, catalog.dims, seatingIntent, gateMode === 'shadow' && !this.ports.observe?.proposal ? 'off' : gateMode);
      if (this.ports.observe?.proposal && relationGraphMode() === 'shadow') graphRun = new RelationGraphRun(intent, room, catalog.dims, graphEntitiesOf(working, instances), seatingIntent);
      // AI-33 Phase 3 (P2): the global layout score's candidate pool. Off (default) constructs nothing, so every `quality.pool?.add` is a no-op;
      // shadow needs an observer (it only traces); experimental replaces the legacy winner with the selector's winner (dev / bench only).
      // S1.4: a request that carries a canonical destination reads its prohibitions from the user's own words (`userRequest`), not the model's note.
      if (authoritative) {
        const safety = primeIntentSafety(input, authoritative.originalRequest);
        if (authoritative.requirements.some(r => 'itemId' in r && targeted?.has(r.itemId))) {
          safety.recovery ??= { reason: 'CONTRADICTORY', detail: 'the same item is required to move and stay fixed' };
        }
      }
      const hierarchy = hierarchicalLayoutMode();
      const global = globalLayoutScoreMode();
      const scoreMode = hierarchy === 'experimental' || global === 'experimental' ? 'experimental' : hierarchy === 'shadow' || global === 'shadow' ? 'shadow' : 'off';
      if (scoreMode === 'experimental' || (scoreMode === 'shadow' && this.ports.observe?.proposal)) {
        quality.pool = new CandidatePool(intent, room, catalog.dims, graphEntitiesOf(working, instances), completenessOf(instances), withoutImplicitNear(preservationPolicyOf(intent, input)), scoreMode, seatingIntent, hierarchy, hierarchy === 'off' ? [] : instances.map(i => i.moved ?? ({
          id:i.requestId, productId:i.productId, variantId:i.variantId, assetVersion:i.assetVersion, anchor:i.primaryAnchor, origin:'AI', position:{x:0,y:0,z:0}, rotationY:0,
        })));
      }
      if (input.viewHeadingRad !== undefined) quality.pool?.setViewHeading(input.viewHeadingRad);
      if (authoritative) quality.pool?.setTargetRequirements(canonicalRequirementRelations(authoritative));
      if (instances.length > 0) {
        let solved: SolvedArrangement;
        try {
          solved = await this.arrangeAndSolve(runner, input, instances, existing.filter((e) => !movedIds.has(e.item.id)), catalog, brief, preSolveUnplaced, quality);
        } catch (error) {
          // RD-4: a spent call budget never throws away a layout that was already solved: the best one (most placed) is the answer, and
          // the hard check below still decides whether it may ship.
          const best = complete && error instanceof AiProposalFailedException && error.reason === 'RETRIES_EXHAUSTED'
            ? (this.layoutRecords.get(input) ?? []).filter((r) => r.status !== 'BASELINE_BLOCKED').sort((a, b) => b.placed.length - a.placed.length)[0]
            : undefined;
          if (!best || best.placed.length === 0) throw error;
          const known = new Set([...working.items.map((i) => i.id), ...best.placed.map((i) => i.id)]);
          solved = {
            result: best, repairSkipped: true, relationLog: { dropped: [], trimmed: [] }, tvRetargeted: [], relations: { items: [] },
            committedIds: best.scene.items.filter((i) => !known.has(i.id)).map((i) => i.id),
          };
          const rec = this.completenessRecords.get(input);
          if (rec) rec.recoveredFromExhaustion = true;
        }
        // The orphan coffee outcome rides on the seating trace; a run without a seating record gets a minimal one so the outcome is never lost.
        const routeTrace = solved.seating ? (solved.orphanCoffee ? { ...solved.seating, orphanCoffee: solved.orphanCoffee } : solved.seating) : solved.orphanCoffee ? { flag: true, orphanCoffee: solved.orphanCoffee } : undefined;
        // AI-32: the gate's verdict at every route decision (shadow and active) rides on the seating record.
        const seatingTrace = routeTrace && quality.entries.length ? { ...routeTrace, qualityShadow: quality.entries } : routeTrace;
        if (seatingTrace) notifyTrace(this.ports.observe?.proposal, { operationId: input.operationId, phase: 'seating', seating: seatingTrace });
        result = solved.result;
        repairSkipped = solved.repairSkipped;
        relationLog = solved.relationLog;
        tvRetargeted = solved.tvRetargeted;
        keptRelations = solved.relations;
        if (result.status === 'BASELINE_BLOCKED') throw new AiProposalFailedException('BASELINE_BLOCKED');
        placedIds = [...result.placed.map((i) => i.id), ...(solved.committedIds ?? [])];
        scene = composeFinishes({ scene: result.scene, picks: surfaceAndOpening, brief: briefFinish, fixtures: catalog.fixtures });
        // RD-4: a standing lamp that ended in the middle of the floor (far from seating and walls) is moved beside the seating or into a corner.
        if (complete) {
          // Only lamps this run created (ids absent from the starting scene) are ever moved.
          const startIds = new Set(working.items.map((i) => i.id));
          const guarded = guardFloorLamps(scene, room, catalog.dims, new Set(scene.items.filter((i) => !startIds.has(i.id)).map((i) => i.id)));
          scene = guarded.scene;
          const rec = this.completenessRecords.get(input);
          if (rec) rec.lampsMoved = guarded.moved;
        }
        // RD-4: a hard-check failure caused by AI items only costs those items (reported unplaced), when the room keeps its main seating.
        if (complete) {
          const kept = await this.dropHardCheckOffenders(input, scene, placedIds, instanceOf, preSolveUnplaced, instances.length, brief?.roomType === 'LIVING');
          scene = kept.scene;
          placedIds = kept.placedIds;
        }
      } else {
        scene = composeFinishes({ scene: working, picks: surfaceAndOpening, brief: briefFinish, fixtures: baseCatalog.fixtures });
      }
      // Owner decision (AI-07): finishes alone are a proposal; the unplaced objects are listed with their reason and cause.
      // AI-29 3b: with fit claims the answer is the explanation, not an error.
      if (!targeted && placedIds.length === 0 && surfaceAndOpening.length === 0 && !preSolveUnplaced.some((u) => u.fit)) throw new AiProposalFailedException('NOTHING_PLACED');
    }

    // ── final validation (code) ───────────────────────────────────────────────────────────────────────────────────
    // AI-29 targeted move, final invariant: only the named items (and what rests on them) may differ from the input. Whatever else
    // changed or vanished is put back before validation (content-free log: counts only), so a bug elsewhere cannot move the user's items.
    if (targeted) {
      const lock = enforceTargetedLock(working, scene, targeted);
      if (lock.restored.length) {
        pipelineLogger.warn({ code: 'AI_TARGETED_LOCK_RESTORED', restored: lock.restored.length });
        scene = lock.scene;
      }
    }
    // S1.2.1: a recovery-needed request returns the scene exactly as it came in (an empty targeted set locks every existing item).
    // W1 integration point: intent-safety.ts hands over a prohibition / contradiction / ambiguity decision (`intentSafetyOf(input).recovery`, set by
    // the relations stage); it takes precedence over this module's own findings in `recoveryOutcomeOf`.
    const safetyState = targeted ? intentSafetyOf(input) : undefined;
    let safetyRecovery: IntentRecovery | undefined = safetyState?.recovery;
    // Flag-independent guarantee: the objective enforces the prohibitions only in the experimental selector pool, so the FINAL scene of every
    // route (legacy included) is measured here. A breach never ships: the start poses return, as PROHIBITED_BY_USER, or, for a "leave it where
    // it is" request (`keep`), silently as a satisfied no-op.
    const keptStill = Boolean(authoritative && safetyState?.keepOnly && !safetyRecovery
      && !authoritative.requirements.some(r => 'clause' in r || 'text' in r));
    let unverifiedProhibition: IntentRecovery | undefined;
    if (targeted && authoritative && safetyState && !safetyRecovery && !keptStill && safetyState.prohibitions.length) {
      const checks = checkFinalProhibitions({
        baseline: working, final: scene, targetIds: targeted, prohibitions: safetyState.prohibitions, products: baseCatalog.dims, floorPolygon: room.floorPolygon,
        referenceIds: authoritative.references, openingIds: authoritative.openings, room, ...(input.viewHeadingRad !== undefined ? { heading: input.viewHeadingRad } : {}),
      });
      const breach = checks.find(check => check.status === 'unmet')?.label;
      if (breach) {
        pipelineLogger.warn({ code: 'AI_PROHIBITION_BREACH_RESTORED', breach: breach.split(':')[0] });
        safetyRecovery = { reason: 'PROHIBITED_BY_USER', detail: `final scene breached ${breach}` };
      } else if (checks.some(check => check.status === 'unverified')) {
        unverifiedProhibition = { reason: 'UNVERIFIED_REQUIREMENTS', detail: 'a prohibition could not be measured for the proposed move' };
      }
    }
    const unresolvedExtras = authoritative?.requirements.filter(r => r.source === 'user_extra') ?? [];
    const semanticRecovery: IntentRecovery | undefined = unresolvedExtras.length
      ? { reason: 'UNVERIFIED_REQUIREMENTS', detail: unresolvedExtras.map(r => r.id).join(', ') }
      : unverifiedProhibition ?? this.semanticRecords.get(input)?.recovery;
    const recovery = targeted ? recoveryOutcomeOf([...targeted], semanticRecovery, safetyRecovery) : undefined;
    const finalIntent = authoritative && keptStill && !recovery ? {
      ...authoritative,
      requirements: [...authoritative.requirements, ...authoritative.targets.map((itemId, index) => ({
        id: `hold:${index + 1}`, source: 'keep' as const, itemId,
      }))],
    } : authoritative;
    const legacyIntent = authoritative && !input.canonicalDestination?.length ? LayoutRelationsSchema.safeParse(keptRelations) : undefined;
    const parseScene = (candidate: SceneDocument) => {
      const parsed = SceneDocumentSchema.safeParse(candidate);
      if (!parsed.success) throw new AiProposalFailedException('SAVE_RULES', { stage: 'SCHEMA' });
      return parsed.data;
    };
    const verify = (candidate: SceneDocument) => finalIntent && verifyAuthoritativeIntent({
      intent: finalIntent, baseline: working, scene: candidate, room, products: baseCatalog.dims,
      legacy: legacyIntent?.success ? legacyIntent.data : undefined, viewHeadingRad: input.viewHeadingRad, holdOnly: keptStill && !recovery,
    });
    let reverted = Boolean(recovery || keptStill);
    scene = parseScene(reverted ? working : scene);
    let verified = verify(scene);
    if (!reverted && (verified?.status === 'unsupported' || verified?.status === 'infeasible' || verified?.status === 'unresolved')) {
      scene = parseScene(working);
      verified = verify(scene);
      reverted = true;
    }
    if (reverted) placedIds = [];
    const missingAdds: string[] = [];
    if (verified) {
      const byId = new Map(scene.items.map(i => [i.id, i]));
      const additions = [...instanceOf.values()].filter(i => i.userPinned && !i.moved).map(i => {
        const present = byId.get(i.requestId)?.productId === i.productId;
        if (!present) missingAdds.push(i.requestId);
        return { id: `addition:${i.slotId}:${i.instance}`, itemId: i.requestId, source: 'pinned' as const,
          predicate: 'placed', status: present ? 'satisfied' as const : 'unmet' as const };
      });
      const incomplete = missingAdds.length > 0 && (verified.status === 'satisfied' || verified.status === 'reduced');
      const status = incomplete ? (reverted ? 'unresolved' : 'partial') : verified.status;
      verified = { ...verified, status, requirements: [...verified.requirements, ...additions].slice(0, 64) };
    }
    const placedBySlot = new Map<string, string[]>();
    for (const inst of instanceOf.values()) {
      if (inst.moved || !placedIds.includes(inst.requestId)) continue;
      placedBySlot.set(inst.slotId, [...(placedBySlot.get(inst.slotId) ?? []), inst.requestId]);
    }
    const finalPicks = reverted ? [] : picks
      .map((p) => (mode === 'PICK_ONLY' || p.slot.kind !== 'OBJECT' || p.slot.openingId ? p : { ...p, instances: placedBySlot.get(p.slot.slotId)?.length ?? 0 }))
      .filter((p) => (p.instances ?? 1) > 0 || p.slot.kind !== 'OBJECT');
    const added = proposalTotal(input.roomId, room, mode === 'PICK_ONLY' ? picks : finalPicks);
    if (band && added.total > band.max + 1e-9) throw new AiProposalFailedException('SAVE_RULES', { stage: 'BAND' });
    const evaluated = await this.ports.catalog.evaluate(input.roomId, scene, input.stored);
    const unreachable = layoutUnreachableOpenings({ room, products: evaluated.dims }, scene);
    const saveGate = finalSaveGate({ validation: evaluated.validation, unreachableOpeningIds: unreachable });
    const blocks = saveGate.blocks;
    const mine = new Set([...placedIds, ...surfaceAndOpening.map((p) => (p.slot.openingId ? `opening:${p.slot.openingId}` : `surface:${p.slot.surfaceTarget}`))]);
    const unpricedMine = evaluated.cost.unpriced.filter((id) => mine.has(id) || [...mine].some((m) => id.startsWith(m)));
    // AI-31: design rules on the final layout, for an observer only (dev/test/bench); `off` or no observer computes nothing. The
    // results never reach the response, a score or a candidate order, and `evaluateRules` cannot throw.
    const baseContext = layoutContextOf(input, brief);
    // AI-31 C5: `seating.allSeatsView` is n/a for an explicit conversation intent (the final scene does not carry it); the key is added only then.
    const roomContext = baseContext && input.seatingIntent === 'conversation' ? { ...baseContext, seatingIntent: 'conversation' as const } : baseContext;
    const rules = this.ports.observe?.proposal && designRulesMode() !== 'off'
      ? evaluateRules({ input: { room, scene, products: evaluated.dims, fixtures: new Map(), requests: [], relations: keptRelations ?? { items: [] }, ...(roomContext ? { context: roomContext } : {}) }, items: scene.items, caches: createRuleCaches() }, ruleModes())
      : undefined;
    // AI-32 Phase 1: the single final report point of the functional quality gate (every route; shadow and active). Off computes nothing.
    const finalQuality = quality?.evaluate(scene, { relations: keptRelations, geometric: { validation: evaluated.validation, unreachableOpeningIds: unreachable } });
    // AI-33 Phase 2: the graph shadow of the final layout (observer only; never throws, never reaches the response).
    const graphTrace = graphRun?.finish(scene, keptRelations, finalQuality, { validation: evaluated.validation, unreachableOpeningIds: unreachable });
    // AI-33 Phase 3 (P12): experimental only, the final scene's absolute floor report drives LAYOUT_QUALITY_FLOOR (unless the active gate
    // already reports); the score trace rides on 'hard-check' for an observer. Off / no pool: both undefined, nothing changes.
    const scoreFloor = quality?.pool?.mode === 'experimental' ? quality.pool.finalFloorReport(scene, { validation: evaluated.validation, unreachableOpeningIds: unreachable }) : undefined;
    quality?.pool?.recordFinalScene(scene);
    const scoreTrace = this.ports.observe?.proposal ? quality?.pool?.trace() : undefined;
    const executorRun = this.executorRecords.get(input);
    const executorTrace = (run: NonNullable<typeof executorRun>) => {
      if (run.applied && run.exec && run.trace.outcome === undefined) {
        run.trace.outcome = blocks.length || unreachable.length ? 'unsafe' : recovery?.outcome.status ?? verified?.status;
      }
      return run.trace;
    };
    notifyTrace(this.ports.observe?.proposal, { operationId: input.operationId, phase: 'hard-check', finalScene: scene,
      hardCheck: { passed: saveGate.passed && unpricedMine.length === 0,
        validation: evaluated.validation, unreachableOpeningIds: unreachable, unpricedItemIds: unpricedMine },
      ...(rules ? { rules } : {}), ...(quality && finalQuality ? { quality: qualityTrace(finalQuality, quality.mode, quality.intent) } : {}),
      ...(graphTrace ? { graph: graphTrace } : {}), ...(scoreTrace ? { layoutScore: scoreTrace } : {}),
      ...(this.semanticRecords.get(input) ? { semantic: this.semanticRecords.get(input) } : {}),
      ...(executorRun ? { targetedExecutor: executorTrace(executorRun) } : {}),
      ...(this.completenessRecords.get(input) ? { completeness: this.completenessRecords.get(input) } : {}),
      ...(this.styleRankingRecords.get(input) ? { styleRanking: { mode: input.styleRanking!.mode, slots: this.styleRankingRecords.get(input)! } } : {}),
      ...(this.fallbackNotes(input).length ? { suggestedIntent: this.fallbackNotes(input).map(n => ({ itemId: n.itemId, kind: n.fallback.kind, amount: n.fallback.amount,
        ...(n.fallback.kind === 'displacement' ? { direction: n.fallback.direction } : {}) })) } : {}) });
    if (!saveGate.passed || unpricedMine.length > 0) {
      this.hardCheckFailures.set(input, hardCheckIssues(saveGate.blocks, scene, evaluated.dims, unreachable, unpricedMine));
      throw new AiProposalFailedException('SAVE_RULES', { stage: 'VALIDATION', issueCodes: saveGate.blockCodes.slice(0, 10), unreachable: unreachable.length });
    }
    try {
      await input.finalChecks?.(scene);
    } catch (error) {
      if (error instanceof AiProposalFailedException) throw error;
      throw new AiProposalFailedException('SAVE_RULES', { stage: 'SAVE_RULES' });
    }

    // AI-07 E6f: suggestions only; nothing here touches the room, the scene or the totals.
    const openingResizes = await this.suggestResizes(plan.slots, dropped, resizeOptions, budgets, room, added.total, band ? band.max : Number.POSITIVE_INFINITY);

    const core = this.respond({
      input, brief, scene, picks, finalPicks, rationale, dropped, plan, downgrades, placedIds, placedBySlot, result, instanceOf,
      preSolveUnplaced, repairSkipped, relationLog, evaluated, addedTotal: added.total, openingResizes, overCapacity, tvRetargeted,
      ...(quality?.enforce && finalQuality ? { qualityFloor: finalQuality } : scoreFloor && !scoreFloor.functional.ok ? { qualityFloor: scoreFloor } : {}),
    });
    if (missingAdds.length) core.warnings.push({ code: 'LAYOUT_REQUIRED_MISSING', itemIds: missingAdds.slice(0, 20) });
    // S1.4: an applied executor result carries its own S1.2 report (same logic as the pool's `finalSearchReport`, which only runs in experimental).
    const searchReport = reverted ? undefined : executorRun?.applied && executorRun.exec
      ? executorRun.exec.report(scene, { validation: evaluated.validation, unreachableOpeningIds: unreachable })
      : quality?.pool?.finalSearchReport(scene, { validation: evaluated.validation, unreachableOpeningIds: unreachable });
    // S1.2: the measured outcome of a targeted movement request (additive; absent otherwise and on older receipts).
    if (verified) {
      core.intentOutcome = verified;
      // FIX-01 R4: an already-true request is "satisfied" with zero movement; say so, so the web does not read it as a failed move.
      if (!reverted && verified.status === 'satisfied' && authoritative!.targets.length > 0 && scene.items.length === working.items.length
        && scene.items.every((item) => working.items.some((before) => before.id === item.id)) && !targetsMoved(working, scene, working.items.map((item) => item.id))) core.intentOutcome = { ...verified, unchanged: true };
      const items = authoritative!.targets.slice(0, 20);
      const outcomeCode = {
        satisfied: undefined, reduced: 'LAYOUT_INTENT_REDUCED', partial: 'LAYOUT_INTENT_PARTIAL',
        unsupported: 'LAYOUT_INTENT_UNSUPPORTED', infeasible: 'LAYOUT_INTENT_INFEASIBLE', unresolved: 'LAYOUT_INTENT_UNRESOLVED',
      }[verified.status];
      if (outcomeCode) core.warnings.push({ code: outcomeCode, itemIds: items });
      if (outcomeCode && verified.status !== 'reduced' && verified.status !== 'unresolved') {
        core.warnings.push({ code: 'LAYOUT_INTENT_UNRESOLVED', itemIds: items });
      }
    } else if (searchReport?.intentOutcome) core.intentOutcome = searchReport.intentOutcome;
    // S1.2.1: a recovery replaces the measured outcome and every engine intent warning (nothing moved; the user is asked instead).
    if (recovery) {
      core.intentOutcome = { ...recovery.outcome, ...(verified ? { requirements: verified.requirements } : {}) };
      core.warnings = core.warnings.filter((w) => !w.code.startsWith('LAYOUT_INTENT_'));
      core.warnings.push(recovery.warning);
    }
    for (const warning of recovery || keptStill ? [] : searchReport?.warnings ?? []) {
      if (verified && warning.code.startsWith('LAYOUT_INTENT_')) continue;
      const existing = core.warnings.find(w => w.code === warning.code);
      if (existing) existing.itemIds = [...new Set([...existing.itemIds, ...warning.itemIds])].slice(0, 20);
      else core.warnings.push(warning);
    }
    // ── AI-15 designer notes and AI-20a existing-item suggestions (optional, in parallel, after the finished proposal) ─────
    const [notes, existingSuggestions] = await Promise.all([
      // FIX-01 R5: a targeted move from a chat card (PLACE_ONLY with named items; a plan runs through its own executor and never reaches here) needs no designer notes: the card text already says what moves.
      this.options.notes === false || input.mode === 'PLACE_ONLY' && Boolean(targeted?.size)
        ? Promise.resolve([] as DesignerNote[]) : this.designerNotes(runner, input, brief, core, evaluated.dims, picks),
      // Code review 1 (belt and braces): the optional stage never holds the finished proposal past half the grace.
      new Promise<ExistingSuggestion[]>((resolve) => {
        const timer = setTimeout(() => resolve([]), Math.max(0, runner.timeLeftMs() + runner.graceMs / 2));
        this.existingSuggestions(runner, input, brief, core, evaluated, keptRelations, added.total)
          .then(resolve, () => resolve([])).finally(() => clearTimeout(timer));
      }),
    ]);
    return {
      ...core,
      ...(notes.length > 0 ? { notes } : {}),
      ...(existingSuggestions.length > 0 ? { existingSuggestions } : {}),
    };
  }

  /**
   * AI-20a: one best-effort call that may suggest moving, swapping or removing EXISTING items, then code that keeps only the
   * suggestions safe in any subset (`existing-suggestions.ts`). Never changes the proposal; anything going wrong means none.
   */
  private async existingSuggestions(
    runner: StageRunner, input: PipelineInput, brief: Brief | null, core: ProposalCore,
    evaluated: { cost: CostSummary; dims: Map<string, ProductDims> }, relations: unknown, addedTotal: number,
  ): Promise<ExistingSuggestion[]> {
    if (this.options.existingSuggestions === false || input.existingSuggestions === false || input.mode === 'PLACE_ONLY') return [];
    try {
      const existing = existingAliases(input.working, new Set<string>());
      const scene = core.scene;
      const inScene = new Set(scene.items.map((i) => i.id));
      const present = existing.filter((e) => inScene.has(e.item.id)).map((e) => ({ alias: e.alias, item: scene.items.find((i) => i.id === e.item.id)! }));
      const newItemIds = new Set(core.aiItemIds);
      const eligible = eligibleExisting({ mode: input.mode, existing: present, scene, newItemIds, relations, dims: evaluated.dims });
      if (eligible.size === 0) return [];
      const rows = present.filter((e) => eligible.has(e.alias)).map((e) => ({ ...existingItemRow(e, evaluated.dims), actions: eligible.get(e.alias)! }));
      const newItems = scene.items.filter((i) => newItemIds.has(i.id)).map((i) => {
        const d = itemDims(i, evaluated.dims);
        const r2 = (n: number) => Math.round(n * 100) / 100;
        return {
          category: d?.categorySlug ?? 'unknown', ...(i.wallIndex !== undefined ? { wall: i.wallIndex } : {}),
          centreM: [r2(i.position.x), r2(i.position.z)], ...(d ? { sizeM: [r2(d.width), r2(d.depth), r2(d.height)] } : {}),
        };
      });
      const bandMax = input.priceBand ? input.priceBand.max : null;
      const zones = new Set(serverZones(input.room).map((z) => z.id));
      const parsed = await runner.runBestEffort({
        feature: 'existing', effort: 'low', firstMaxTokens: existingMaxTokens(rows.length), typicalInputTokens: existingTypicalInputTokens(rows.length + newItems.length),
        systemPrefix: existingPrefix, schema: existingProvider.schema as Record<string, unknown>,
        messages: existingMessage({
          mode: input.mode, locale: input.locale ?? 'tr', room: input.room, existing: rows, newItems,
          brief: brief ? { roomType: brief.roomType, style: brief.style, palette: brief.palette } : null,
          budgetLeftTry: bandMax === null ? null : bandMax - addedTotal,
        }),
        parse: existingParser(eligible, input.room.floorPolygon.length, zones),
      }, {
        minMs: (this.options.existingMinMs ?? EXISTING_MIN_MS) + EXISTING_CODE_RESERVE_MS,
        capMs: Math.max(0, Math.min(this.options.existingCallMs ?? EXISTING_CALL_MS, runner.timeLeftMs() - EXISTING_CODE_RESERVE_MS)),
      });
      if (!parsed || parsed.intents.length === 0) {
        // AI-20c: the empty outcomes are counted too (eligible rows, parse drops), so live runs show why nothing was offered.
        pipelineLogger.log({ code: 'AI_EXISTING_SUGGESTIONS', mode: input.mode, eligible: rows.length, offered: 0, kept: 0, answered: parsed !== null, parseDropped: parsed?.dropped ?? 0 });
        return [];
      }
      const snapshot = await this.ports.catalog.catalogForProductIds(scene.items.map((i) => i.productId));
      const { suggestions, stats } = await buildSuggestions({
        mode: input.mode, room: input.room, scene, dims: evaluated.dims, fixtures: snapshot.fixtures, existing: present, eligible,
        costLines: new Map(evaluated.cost.lines.map((l) => [l.itemId, l.unitPrice])), addedTotal, bandMax,
        style: brief?.style ?? [], ...(brief?.roomType ? { roomType: brief.roomType } : {}), ...contextField(input, brief), timeLeftMs: () => runner.timeLeftMs(),
      }, parsed.intents.map((intent) => ({ ...intent, note: truthfulNote(intent.note, DESIGN_FACTS) })), {
        solve: (layoutInput) => this.ports.layout.run(layoutInput),
        candidatesFor: (slot, ctx) => this.ports.candidates.candidatesFor(slot, ctx),
        dimsFor: async (ids) => { const s = await this.ports.catalog.catalogForProductIds(ids); return { dims: s.dims, fixtures: s.fixtures }; },
      });
      // Code review 5: content-free counts only (no ids, no text), so live runs show what the code dropped and why.
      pipelineLogger.log({ code: 'AI_EXISTING_SUGGESTIONS', mode: input.mode, eligible: rows.length, offered: stats.offered, kept: stats.kept, dropped: stats.dropped, parseDropped: parsed.dropped });
      return suggestions;
    } catch (error) {
      pipelineLogger.warn({ code: 'AI_EXISTING_SUGGESTIONS_FAILED', error: error instanceof Error ? error.name : 'unknown' });
      return [];
    }
  }

  /**
   * AI-15: one best-effort Haiku call over the finished proposal (parsed brief fields, plan-view room, placed categories by wall and
   * area, unplaced reasons, catalogue categories; never the user's text). Own time floor and cap, no retry, outside `maxCalls`;
   * anything going wrong means no notes.
   */
  private async designerNotes(
    runner: StageRunner, input: PipelineInput, brief: Brief | null, core: ProposalCore, dims: ReadonlyMap<string, ProductDims>, picks: readonly Pick[],
  ): Promise<DesignerNote[]> {
    try {
      const colours = (target: 'FLOOR' | 'WALL') => picks.filter((p) => p.slot.kind === 'SURFACE' && p.slot.surfaceTarget === target)
        .flatMap((p) => candidateOf(p).colour).map((t) => promptText(t, 40)).filter(Boolean).slice(0, 6);
      const notes = await runner.runBestEffort({
        feature: 'notes', effort: 'low', firstMaxTokens: AI_TOKEN_CAPS.notes, typicalInputTokens: notesTypicalInputTokens(core.scene.items.length),
        systemPrefix: notesPrefix, schema: notesProvider.schema as Record<string, unknown>,
        messages: notesMessage({
          mode: input.mode, locale: input.locale ?? 'tr', room: input.room, core, dims,
          brief: brief ? { roomType: brief.roomType, style: brief.style, palette: brief.palette } : null,
          finishColours: { floor: colours('FLOOR'), wall: colours('WALL') },
          catalogueCategories: input.catalogueCategories ?? [],
        }),
        parse: notesParser(input.mode),
      }, { minMs: this.options.notesMinMs ?? NOTES_MIN_MS, capMs: this.options.notesCallMs ?? NOTES_CALL_MS });
      return (notes ?? []).flatMap((note) => { const text = truthfulNote(note.text, DESIGN_FACTS); return text === null ? [] : [{ ...note, text }]; });
    } catch {
      return [];
    }
  }

  // ── A3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One strict `candidatesFor` per slot, at most 4 in flight, the whole phase bounded: slots not finished in time are `NO_MATCH`.
   * An object slot whose strict window is empty (and whose category is not empty) gets exactly one relaxed query, inside the
   * same deadline; `candidatesFor` itself never relaxes anything. A slot that is empty as `CATEGORY_EMPTY` while it carries a
   * roomType filter gets exactly one retry without the roomType (AI-07 E5; surfaces too since E6d), so a category hidden by
   * `room_types` is still found.
   *
   * AI-07 E6d: a surface slot with a colour wish runs, in this order, and takes the first non-empty result: strict + colour;
   * without roomType + colour (only when the first was hidden by the roomType); strict without colour; without roomType and
   * without colour (only when the third was hidden). At most 4 queries. The cause of an empty slot comes from the last
   * colour-free query only (a colour query says nothing about the category): hidden by the roomType and still empty is
   * `ROOM_TYPE` (or the retry's `PRICE_WINDOW`), otherwise that query's own `emptyCause`.
   */
  private async fetchCandidates(
    slots: readonly PlanSlot[], budgets: ReadonlyMap<string, UnitBudget>, room: RoomDocument, roomType: Brief['roomType'] | undefined, available: number,
    compactSlots: ReadonlySet<string> = new Set(),
    rank?: { input: StyleRankingInput; styles: readonly string[]; trace: StyleRankingSlotTrace[]; lightWall?: boolean },
    rugFit?: { fits: (w: number, d: number) => boolean; onFiltered: (n: number) => void; sized?: { sofaWidthM?: number } },
  ): Promise<Map<string, SlotCandidates>> {
    const out = new Map<string, SlotCandidates>();
    const timing: CandidatePhaseStats['slots'] = [];
    const queue = [...slots];
    const phaseStart = this.clock.now();
    const deadline = phaseStart + this.options.candidatePhaseMs;
    const inTime = () => this.clock.now() < deadline;
    const work = async () => {
      for (;;) {
        const slot = queue.shift();
        if (!slot || !inTime()) return;
        const slotStart = this.clock.now();
        let queries = 0;
        const query = (s: CandidateSlot, c: CandidateContext) => { queries += 1; return this.ports.candidates.candidatesFor(s, c); };
        const finish = (result: SlotCandidates) => {
          out.set(slot.slotId, result);
          timing.push({ slotId: slot.slotId, queries, ms: this.clock.now() - slotStart });
        };
        // AI-14 F8 (D1 update): one open window per slot (ceiling = the whole budget, or none), read as the relaxed pool and spread
        // over its price order (`spreadByPrice`): no per-slot share pre-filters a good product. `budget` here is that ceiling, so
        // the relaxed and roomType retries below can never reach wider than the whole budget.
        const candidateSlot = openSlotFor(slot, available, room, roomType);
        const budget: UnitBudget = { slotBudget: candidateSlot.priceMax, unitBudget: candidateSlot.priceMax };
        // AI-07 E10e-c (spec 4.6.3.3-4): a compact slot keeps `compactFirst` of the pool ("today's order" is the spread).
        const compact = compactSlots.has(slot.slotId);
        // AI-14 follow-up 4: the pool is read across the whole price range of the window, not cheapest-first.
        const ctx: CandidateContext = { room, limit: RELAXED_POOL, pricing: 'SPREAD', ...(slot.openingId ? { openingId: slot.openingId, openingKind: slot.openingKind } : {}) };
        const ranked = (pool: readonly CompactCandidate[], today: readonly CompactCandidate[]): CompactCandidate[] =>
          (compact ? compactFirst(pool, today, CANDIDATE_LIMIT) : today.slice(0, CANDIDATE_LIMIT));
        const spread = (pool: readonly CompactCandidate[]) => ranked(pool, spreadByPrice(pool, CANDIDATE_LIMIT));
        /**
         * RD-3 (`AI_STYLE_RANKING`): the cut from the pool to `CANDIDATE_LIMIT`. Without a ranking input (flag off), for a compact-first
         * slot and for a pool no larger than the limit it is exactly `spread`. Otherwise (one extra preference query when `preference`:
         * same category / fit / price window with the brief's style, or, for a surface, the style profile's colours) the preference
         * rows are unioned with the pool, scored (`style-ranking.ts`) and the best `CANDIDATE_LIMIT` kept. `shadow` records that pick
         * and still returns the plain spread. A failed preference query only means a smaller pool.
         */
        const pick = async (pool: readonly CompactCandidate[], preference: boolean): Promise<CompactCandidate[]> => {
          const plain = spread(pool);
          if (!rank || compact || pool.length === 0) return plain;
          const styles = rank.styles;
          let extra: CompactCandidate[] = [];
          let queried = false;
          // shadow never queries (it must not change anything the response can depend on); `on` queries only with deadline headroom.
          if (preference && rank.input.mode === 'on' && deadline - this.clock.now() >= PREFERENCE_MIN_HEADROOM_MS) {
            const wantSlot: CandidateSlot | null = candidateSlot.kind === 'OBJECT'
              ? (styles.length > 0 ? { ...candidateSlot, style: styles.slice(0, 8) } : null)
              : (!slot.wishColours?.length ? (() => { const colours = mergedProfile(styles).colours.slice(0, 8); return colours.length > 0 ? { ...candidateSlot, colour: colours } : null; })() : null);
            if (wantSlot) {
              queried = true;
              try { extra = (await query(wantSlot, { ...ctx, diagnostics: 'NONE' })).candidates; } catch { extra = []; }
            }
          }
          const union = unionById(pool, extra);
          const result = rankCandidates(union, CANDIDATE_LIMIT, { styles, unitBudget: budgets.get(slot.slotId)?.unitBudget ?? 0, ranking: rank.input, slotId: slot.slotId,
            // RD-4: a wall paint of a light palette prefers light, low-chroma colours; a user colour wish keeps its own ranking.
            ...(rank.lightWall && slot.kind === 'SURFACE' && slot.surfaceTarget === 'WALL' && !slot.wishColours?.length ? { lightWall: true } : {}) });
          const kept = new Set(plain.map((c) => c.id));
          rank.trace.push({
            slotId: slot.slotId, mode: rank.input.mode, poolSize: union.length, preferenceQuery: queried,
            picked: result.picked.map((c) => c.id), spread: plain.map((c) => c.id), changed: result.picked.filter((c) => !kept.has(c.id)).length,
          });
          return rank.input.mode === 'on' ? result.picked : plain;
        };
        /** The roomType retry: objects read the pool and keep the price spread. */
        const withoutRoomType = async (strict: CandidateSlot, retryCtx: CandidateContext = ctx): Promise<CandidateResult | null> => {
          const retry = roomTypeRetrySlotFor(strict, budget, available);
          if (!retry) return null;
          if (retry.kind !== 'OBJECT') return query(retry, retryCtx);
          const wide = await query(retry, { ...retryCtx, limit: RELAXED_POOL });
          return { ...wide, candidates: spread(wide.candidates) };
        };

        if (slot.kind === 'SURFACE' && slot.wishColours && slot.wishColours.length > 0) {
          const coloured: CandidateSlot = { ...candidateSlot, colour: [...slot.wishColours] };
          const first = await query(coloured, ctx);
          if (first.candidates.length > 0) { finish({ ...first, candidates: spreadByPrice(first.candidates, CANDIDATE_LIMIT) }); continue; }
          if (first.hiddenByRoomType && inTime()) {
            // Its empty diagnostics are never read (only the colour-free queries give the cause): no count probes.
            const second = await withoutRoomType(coloured, { ...ctx, diagnostics: 'NONE' });
            if (second && second.candidates.length > 0) { finish({ ...second, candidates: spreadByPrice(second.candidates, CANDIDATE_LIMIT) }); continue; }
          }
          // Out of time before any colour-free query: empty, and no cause (a colour query cannot tell an empty category).
          if (!inTime()) {
            const { emptyCause: _cause, hiddenByRoomType: _hidden, ...empty } = first;
            finish(empty);
            continue;
          }
        }

        /** RD-4 fix B: drops rugs that cannot fit the room; a pool where none fits stays as it is. */
        const fitPool = (pool: CompactCandidate[]): CompactCandidate[] => {
          if (!rugFit) return pool;
          const kept = selectRugs(slot.category, filterBySizeEnvelope(slot.category, pool), rugFit.fits, rugFit.sized);
          if (kept.length < pool.length) rugFit.onFiltered(pool.length - kept.length);
          return kept;
        };
        let result: SlotCandidates = await query(candidateSlot, ctx);
        if (rugFit && result.candidates.length > 0) result = { ...result, candidates: fitPool(result.candidates) };
        if (result.candidates.length > 0) result = { ...result, candidates: rank ? await pick(result.candidates, true) : spread(result.candidates) };
        // The open window is already the widest one: `relaxedSlotFor` returns null for it (kept for a narrower future window).
        if (result.candidates.length === 0 && result.emptyCause !== 'CATEGORY_EMPTY' && inTime()) {
          const relaxed = relaxedSlotFor(candidateSlot, budget, available);
          if (relaxed) {
            const wide = await query(relaxed, { ...ctx, limit: RELAXED_POOL });
            if (rugFit && wide.candidates.length > 0) wide.candidates = fitPool(wide.candidates);
            result = { ...wide, candidates: !rank ? spread(wide.candidates) : wide.candidates.length > 0 ? await pick(wide.candidates, false) : [] };
          }
        }
        if (result.candidates.length === 0) {
          result = { ...result, ...(result.emptyCause ? { cause: result.emptyCause } : {}) };
          // A category that is empty only because of the roomType filter (the service says so): one retry without it. A truly empty category costs nothing.
          if (result.hiddenByRoomType) result = this.afterRoomTypeRetry(result, inTime() ? await withoutRoomType(candidateSlot) : null);
        }
        // AI-07 E6f: an outer-wall opening that no product fits gets one query of any size, relaxed window, for the suggestion only.
        if (result.candidates.length === 0 && result.emptyReason === 'NO_FIT' && slot.openingId && inTime()
          && room.openings.some((o) => o.id === slot.openingId)) {
          const { roomType: _roomType, ...withoutType } = candidateSlot;
          const base = result.hiddenByRoomType ? withoutType : candidateSlot;
          const priceMax = Math.max(0, Math.min(available, RELAXED_UNIT_FACTOR * budget.unitBudget));
          const anySize = await query({ ...base, priceMin: 0, priceMax }, { ...ctx, openingFit: 'ANY_SIZE', limit: RELAXED_POOL });
          if (anySize.candidates.length > 0) result = { ...result, resizeOptions: anySize.candidates };
        }
        finish(result);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.options.candidatePhaseMs); });
    const pool = Promise.all(Array.from({ length: Math.min(CANDIDATE_CONCURRENCY, queue.length) }, work));
    try { await Promise.race([pool, timeout]); } finally { clearTimeout(timer); queue.length = 0; }
    // Late results of a call that outlived the phase must not leak into the proposal.
    pool.catch(() => undefined);
    const done = new Map(out);
    try {
      this.ports.observe?.candidates?.({
        phaseMs: this.clock.now() - phaseStart, slots: timing.filter((t) => done.has(t.slotId)).map((t) => ({ ...t })), unfinished: slots.length - done.size,
      });
    } catch { /* an observer never fails a proposal */ }
    return done;
  }

  /**
   * The outcome of a slot hidden by the roomType filter (AI-07 E5/E6d review item 4). The retry found products: they are the
   * result. It found nothing at all (or never ran: the phase deadline): `ROOM_TYPE`. Otherwise the retry's own reason stands,
   * so a price miss is `PRICE_WINDOW` and products without a usable asset or fit are `NO_USABLE_ASSET` / `NO_FIT` (no cause).
   */
  private afterRoomTypeRetry(hidden: SlotCandidates, retry: CandidateResult | null): SlotCandidates {
    if (retry && retry.candidates.length > 0) return retry;
    const nothing = !retry || ((retry.emptyReason ?? 'NO_MATCH') === 'NO_MATCH' && retry.emptyCause !== 'PRICE_WINDOW');
    if (nothing) return { ...hidden, cause: 'ROOM_TYPE' };
    const { cause: _cause, ...rest } = hidden;
    return { ...rest, emptyReason: retry.emptyReason, ...(retry.emptyCause ? { cause: retry.emptyCause } : {}) };
  }

  /**
   * AI-07 E6f: the nearest-size product per opening slot that ended `NO_FIT` (one per opening, at most `MAX_OPENING_RESIZES`).
   * Band (orchestrator default 5), jointly: the proposal total plus every suggestion offered so far (slot order) stays within the
   * band, and the band filter runs before ranking, so an in-band option is offered when the nearest one is not. Each offer must
   * be unchanged since the candidate list (available, TRY, no bundle, same opening type, asset version, price and frame size);
   * when the best one is stale the next one is tried (at most `RESIZE_TRIES` per opening). Variant-free.
   */
  private async suggestResizes(
    slots: readonly PlanSlot[], dropped: ReadonlyMap<string, DroppedSlot>, options: ReadonlyMap<string, CompactCandidate[]>,
    budgets: ReadonlyMap<string, UnitBudget>, room: RoomDocument, addedTotal: number, bandMax: number,
  ): Promise<OpeningResize[]> {
    const headroom = bandMax - addedTotal;
    const wanted: { slot: PlanSlot; ranked: ReturnType<typeof rankOpeningProducts> }[] = [];
    const openings = new Set<string>();
    for (const slot of slots) {
      if (!slot.openingId || !slot.openingKind || dropped.get(slot.slotId)?.reason !== 'NO_FIT' || openings.has(slot.openingId)) continue;
      const opening = room.openings.find((o) => o.id === slot.openingId);
      const found = options.get(slot.slotId);
      if (!opening || !found?.length) continue;
      const ranked = rankOpeningProducts(found, opening, room, budgets.get(slot.slotId)?.unitBudget ?? 0, headroom).slice(0, RESIZE_TRIES);
      if (ranked.length === 0) continue;
      openings.add(slot.openingId);
      wanted.push({ slot, ranked });
    }
    if (wanted.length === 0) return [];
    const ids = [...new Set(wanted.flatMap((w) => w.ranked.map((r) => r.candidate.id)))];
    const rows = new Map((await this.ports.products.editorBatch(ids)).map((r) => [r.id, r]));
    const same = (a: number, b: number) => Math.abs(a - b) < 0.0015;
    const out: OpeningResize[] = [];
    let left = headroom;
    for (const { slot, ranked } of wanted) {
      if (out.length >= MAX_OPENING_RESIZES) break;
      const pick = ranked.find(({ candidate: c }) => {
        const row = rows.get(c.id);
        return c.price <= left + 1e-9 && !!row && row.available && row.kind === 'OBJECT' && row.currency === 'TRY' && !row.isBundle
          && Math.abs(row.price - c.price) < 0.005 && row.opening?.openingType === slot.openingKind && row.currentValidatedAsset?.version === c.assetVersion
          && same(row.width, c.opening.frameSizeM[0]) && same(row.height, c.opening.frameSizeM[1]);
      });
      if (!pick) continue;
      left -= pick.candidate.price;
      out.push({
        slotId: slot.slotId, openingId: slot.openingId!, openingKind: slot.openingKind!, productId: pick.candidate.id, variantId: null,
        unitPrice: pick.candidate.price, from: { ...pick.from }, to: { ...pick.to },
      });
    }
    return out;
  }

  // ── A4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async select(
    runner: StageRunner, brief: Brief, eligible: { slot: PlanSlot; candidates: CompactCandidate[] }[], tolerant = false,
  ): Promise<Selection | (Selection & { filled: string[] })> {
    const slots: SelectionSlotInfo[] = eligible.map((e) => ({
      slotId: e.slot.slotId, layer: e.slot.layer, category: e.slot.category, count: e.slot.count, candidates: e.candidates,
      ...(e.slot.wishColours ? { wishColours: e.slot.wishColours } : {}),
    }));
    const aliases = new Map(eligible.map((e) => [e.slot.slotId, e.candidates.map((c) => c.variants.length)]));
    return runner.run({
      feature: 'selection', effort: 'low', ...selectionTokens(slots.length),
      systemPrefix: selectionPrefix, schema: selectionProvider.schema as Record<string, unknown>,
      messages: selectionMessage({ style: brief.style, palette: brief.palette, slots, ...(brief.materials?.length ? { materials: brief.materials } : {}) }),
      parse: tolerant ? selectionParserTolerant(aliases) : selectionParser(aliases),
    });
  }

  /** Re-reads what will be written: the product must still be usable and unchanged since the candidate list was built. */
  private async revalidate(chosen: readonly Pick[], room: RoomDocument): Promise<{ ok: Pick[]; stale: Pick[] }> {
    if (chosen.length === 0) return { ok: [], stale: [] };
    const rows = new Map((await this.ports.products.editorBatch([...new Set(chosen.map((p) => candidateOf(p).id))])).map((r) => [r.id, r]));
    const openings = new Map(roomOpenings(room).map((o) => [o.id, o]));
    const ok: Pick[] = [];
    const stale: Pick[] = [];
    for (const pick of chosen) {
      const c = candidateOf(pick);
      const row = rows.get(c.id);
      let good = !!row && row.available && row.kind === c.kind && row.currency === 'TRY' && !row.isBundle && Math.abs(row.price - c.price) < 0.005;
      if (good && row) {
        const variantId = variantIdOf(pick);
        if (variantId) {
          const v = row.variants.find((x) => x.id === variantId);
          good = !!v && v.available && Math.abs(Math.round((row.price + v.priceDelta) * 100) / 100 - unitPriceOf(pick)) < 0.005;
        }
        if (good && c.kind === 'OBJECT') {
          good = row.currentValidatedAsset?.version === c.assetVersion;
          const opening = pick.slot.openingId ? openings.get(pick.slot.openingId) : undefined;
          if (good && pick.slot.openingId) {
            good = !!opening && row.opening?.openingType === pick.slot.openingKind && openingFits(openingHoleOf(row.opening, row), opening);
          }
        }
        if (good && c.kind === 'SURFACE') {
          good = !!row.surface && !!pick.slot.surfaceTarget && row.surface.targets.includes(pick.slot.surfaceTarget) && surfaceSpecProblem(row.surface, true) === null;
        }
      }
      (good ? ok : stale).push(pick);
    }
    return { ok, stale };
  }

  // ── A5 / A6 ───────────────────────────────────────────────────────────────────────────────────────────────────────

  private buildInstances(objectPicks: readonly Pick[], moved: readonly PlacedItem[], catalog: CatalogSnapshot, nonce: string): Instance[] {
    const out: Instance[] = [];
    let n = 0;
    for (const pick of objectPicks) {
      const c = candidateOf(pick);
      if (c.kind !== 'OBJECT') continue;
      for (let i = 1; i <= pick.slot.count; i++) {
        n += 1;
        out.push({
          alias: `a${n}`, requestId: `ai-${nonce}-${pick.slot.slotId}${pick.slot.count > 1 ? `-${i}` : ''}`, slotId: pick.slot.slotId,
          productId: c.id, variantId: variantIdOf(pick), assetVersion: c.assetVersion, category: pick.slot.category,
          primaryAnchor: c.anchorType, allowedAnchors: c.allowedAnchors, sizeM: c.dimsM,
          priority: pick.slot.priority, instance: i, keep: pick.slot.mustHave || pick.pinned || pick.slot.pinnedProductId !== undefined,
          userPinned: pick.pinned || pick.slot.pinnedProductId !== undefined,
        });
      }
    }
    for (const item of moved) {
      const d = itemDims(item, catalog.dims);
      n += 1;
      out.push({
        alias: `a${n}`, requestId: item.id, slotId: 'moved', productId: item.productId, variantId: item.variantId, assetVersion: item.assetVersion,
        category: d?.categorySlug ?? 'unknown', primaryAnchor: item.anchor, allowedAnchors: d?.allowedAnchors ?? [item.anchor],
        sizeM: d ? [d.width, d.depth, d.height] : [0.5, 0.5, 0.5], moved: item, priority: 0, instance: 1, keep: true, userPinned: false,
      });
    }
    return out;
  }

  /**
   * AI-29 step 3b (env `AI_SEATING_GROUPS` only): the fit argument over the floor objects of this request. An object it proves cannot
   * fit (`ROOM_TOO_SMALL`, `WOULD_BLOCK_DOOR`, `NO_CLEAR_WALL`) is listed unplaced with `reason: NO_FIT`, its fit reason and the
   * Turkish/English text, and leaves the request and (when it was a moved item) the working scene, so its old pose is no obstacle and
   * no baseline BLOCK. Everything else is untouched. Importance decides who claims the floor first (bed before lamp).
   */
  private screenFit(
    input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot, pre: PreUnplaced[],
  ): { input: PipelineInput; instances: Instance[]; removed: number } {
    const skip = new Set(['hali', 'perde']);
    const floorOnly = (i: Instance) => !isCodePlaced(i.category) && !skip.has(i.category)
      && (i.moved ? i.moved.anchor === 'FLOOR' : i.allowedAnchors.length === 1 && i.allowedAnchors[0] === 'FLOOR');
    const eligible = instances.filter(floorOnly);
    if (eligible.length === 0) return { input, instances, removed: 0 };
    const polygon = input.room.floorPolygon;
    const obstacles = fixed.flatMap((f) => {
      const d = itemDims(f.item, catalog.dims);
      return d && f.item.anchor === 'FLOOR' && !skip.has(d.categorySlug ?? '') ? [footprintCorners(footprintOf(f.item, d, polygon))] : [];
    });
    const result = fitArgument({
      polygon, openings: input.room.openings, obstacles,
      items: eligible.map((i) => ({ id: i.requestId, category: i.category, width: i.sizeM[0], depth: i.sizeM[1] })),
    });
    const unfit = new Map(result.verdicts.filter((v) => !v.fits).map((v) => [v.id, v] as const));
    if (unfit.size === 0) return { input, instances, removed: 0 };
    for (const inst of instances.filter((i) => unfit.has(i.requestId))) {
      const verdict = unfit.get(inst.requestId)!;
      pre.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'NO_FIT', issueCodes: [verdict.code!], fit: { ...explainFit(inst.category, verdict), code: verdict.code! } });
    }
    return {
      input: { ...input, working: { ...input.working, items: input.working.items.filter((i) => !unfit.has(i.id)) } },
      instances: instances.filter((i) => !unfit.has(i.requestId)),
      removed: unfit.size,
    };
  }

  /**
   * AI-29 1c: with env `AI_SEATING_GROUPS` a rearrange of a seating group first asks the pure generator for the best feasible group and
   * commits it (with the TV unit and TV) as fixed poses; the solver then places only the remaining items. Any fallback (no feasible
   * candidate, a generator reason code, a failed or lossy rest-solve) runs `arrangeAndSolveCore` exactly as today. Flag off: one call.
   */
  private async arrangeAndSolve(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], quality: QualityRun,
  ): Promise<SolvedArrangement> {
    // AI-33 Phase 3 (P3): the unified selection point. The legacy winner of every route (and the input baseline) joins the candidates the
    // routes offered; shadow only ranks and traces, experimental ships the selector's winner with that candidate's own pre-solve list.
    // The post-passes below run on whichever winner, unchanged. No pool (off): exactly the legacy result.
    // S1.4 (env AI_TARGETED_EXECUTOR): `on` + a fully specified canonical request = the executor's winner is the answer (no A5, no solver, no
    // pool, no post-pass); `shadow` runs the legacy path unchanged and only records a comparison. `off` (default) reaches none of this.
    const executorMode = input.mode === 'PLACE_ONLY' && input.allowMoveManual && targetedMoveIds(input.working.items, input.moveItemIds) ? targetedExecutorMode() : 'off';
    if (executorMode === 'on') {
      const direct = this.targetedExecutorOn(input, instances, catalog, () => runner.timeLeftMs());
      if (direct) return direct;
    }
    const preMark = preSolveUnplaced.length;
    let solved = await this.arrangeAndSolveGroups(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, quality);
    if (quality.pool) solved = await this.globalScoreDecide(quality.pool, solved, preSolveUnplaced, preMark, runner);
    if (executorMode === 'shadow') this.targetedExecutorShadow(input, instances, catalog, solved, () => runner.timeLeftMs());
    if (!seatingGroupsEnabled() || solved.seating?.globalScore?.winner.startsWith('hierarchical:')) return solved;
    const polished = this.accentPass(input, instances, catalog, this.orphanCoffeePass(input, instances, catalog, solved, brief));
    if (polished.result.scene === solved.result.scene || input.mode !== 'PLACE_ONLY' || !input.allowMoveManual || !input.moveItemIds?.length) return polished;
    const legacy = LayoutRelationsSchema.safeParse(solved.relations);
    const context = {
      intent: authoritativeIntentOf(input, intentSafetyOf(input).prohibitions), baseline: input.working, room: input.room, products: catalog.dims,
      legacy: legacy.success ? legacy.data : undefined, viewHeadingRad: input.viewHeadingRad,
    };
    const before = verifyAuthoritativeIntent({ ...context, scene: solved.result.scene });
    const after = verifyAuthoritativeIntent({ ...context, scene: polished.result.scene });
    return preservesVerifiedRequirements(before, after) ? polished : solved;
  }

  /**
   * S1.4: runs the targeted executor for a request (eligibility, veto, candidates, selection). `key` is the object the preservation policy's
   * safety state hangs on: the request itself when the result is applied (a veto becomes the request's recovery), a copy in shadow mode (the
   * legacy path's own state is never touched). Returns undefined when the request is not fully specified (the trace says why).
   */
  private executeTargeted(input: PipelineInput, instances: Instance[], catalog: CatalogSnapshot, key: PipelineInput,
    trace: ExecutorTrace, timeLeftMs: () => number): TargetedExecution | undefined {
    const eligibility = executorEligibility({
      canonicalDestination: input.canonicalDestination, extraConstraints: input.extraConstraints, moveItemIds: input.moveItemIds, working: input.working,
      requestedAdditions: input.pinned.length > 0, openings: input.room.openings, floorPolygon: input.room.floorPolygon,
    });
    trace.eligible = eligibility.eligible;
    if (!eligibility.eligible) {
      if (eligibility.reason) trace.ineligible = eligibility.reason;
      return undefined;
    }
    // The veto reads the user's own words (`userRequest`), else the brief; it can only STOP a move, never create one.
    const text = input.userRequest ?? input.brief;
    primeIntentSafety(key, text);
    const intent = arrangeIntentOf(input, instances);
    const policy = withoutImplicitNear(preservationPolicyOf(intent, key));
    const veto = canonicalVeto({ userRequest: text, destination: eligibility.clauses, keepItemIds: input.keepItemIds });
    if (veto && policy.targeted?.safety) policy.targeted.safety.recovery ??= veto;
    const seatingIntent = input.seatingIntent === 'tv' || input.seatingIntent === 'conversation' ? input.seatingIntent : undefined;
    return runTargetedExecutor({
      room: input.room, products: catalog.dims, baseline: input.working, intent, policy, entities: graphEntitiesOf(input.working, instances),
      completeness: completenessOf(instances), targets: eligibility.targets, clauses: eligibility.clauses,
      timeLeftMs,
      ...(input.viewHeadingRad !== undefined ? { viewHeadingRad: input.viewHeadingRad } : {}), ...(seatingIntent ? { seatingIntent } : {}),
      ...(policy.targeted?.safety?.recovery ? { maxCandidates: 2 } : {}),
    });
  }

  /** S1.4 mode `on`: the executor's winner as this request's solved arrangement; undefined = not eligible or failed, run the legacy path. */
  private targetedExecutorOn(input: PipelineInput, instances: Instance[], catalog: CatalogSnapshot, timeLeftMs: () => number): SolvedArrangement | undefined {
    const trace: ExecutorTrace = { mode: 'on', eligible: false };
    this.executorRecords.set(input, { applied: false, trace });
    try {
      const exec = this.executeTargeted(input, instances, catalog, input, trace, timeLeftMs);
      if (!exec) return undefined;
      this.executorRecords.set(input, { exec, applied: true, trace });
      Object.assign(trace, { winnerId: exec.winnerId, baselineId: exec.baselineId, heldStill: exec.winnerId === exec.baselineId,
        candidates: exec.candidates, refined: exec.refined, ms: exec.ms, adaptive: exec.adaptive });
      // The executor decided completeness itself (a canonical clause is complete by construction); a recovery comes from the veto.
      this.semanticRecords.set(input, semanticReportOf(undefined, []));
      try {
        const requests = instances.filter((i) => i.moved).map((i) => ({
          itemId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.moved!.anchor, ...importanceOfInstance(i),
        }));
        this.ports.observe?.layout?.({
          input: { room: input.room, scene: input.working, products: catalog.dims, fixtures: catalog.fixtures, requests, relations: exec.relations, allowMoveManual: true, deviceTier: 'touch', dropMovedGhosts: true },
          result: exec.result, solveMs: exec.ms, operationId: input.operationId,
        });
      } catch { /* an observer never fails a proposal */ }
      return { result: exec.result, repairSkipped: false, relationLog: { dropped: [], trimmed: [] }, tvRetargeted: [], relations: exec.relations };
    } catch (error) {
      trace.failed = error instanceof Error ? error.constructor.name : 'ERROR';
      pipelineLogger.warn({ code: 'AI_TARGETED_EXECUTOR_FAILED', error: trace.failed });
      this.executorRecords.set(input, { applied: false, trace });
      return undefined;
    }
  }

  /** S1.4 mode `shadow`: the executor on the side of the legacy solve; records a comparison, changes nothing (no state of the request is touched). */
  private targetedExecutorShadow(input: PipelineInput, instances: Instance[], catalog: CatalogSnapshot, legacy: SolvedArrangement, timeLeftMs: () => number): void {
    const trace: ExecutorTrace = { mode: 'shadow', eligible: false };
    this.executorRecords.set(input, { applied: false, trace });
    try {
      const exec = this.executeTargeted(input, instances, catalog, { ...input }, trace, timeLeftMs);
      if (!exec) return;
      let outcome = 'satisfied';
      try {
        outcome = exec.report(exec.result.scene, { validation: exec.result.validation, unreachableOpeningIds: exec.result.unreachableOpeningIds }).intentOutcome?.status ?? 'satisfied';
      } catch { outcome = 'unsafe'; }
      Object.assign(trace, {
        winnerId: exec.winnerId, baselineId: exec.baselineId, legacyId: candidateIdOf(legacy.result.scene), heldStill: exec.winnerId === exec.baselineId,
        outcome, candidates: exec.candidates, refined: exec.refined, ms: exec.ms, adaptive: exec.adaptive,
      });
    } catch (error) {
      trace.failed = error instanceof Error ? error.constructor.name : 'ERROR';
    }
  }

  /**
   * AI-33 Phase 3 (P3, P13): asks the pool to decide between the legacy winner and every collected candidate. Shadow never assigns. In
   * experimental a changed winner replaces the legacy result and its pre-solve unplaced list (so unplaced reasons stay honest), and its seating
   * record carries `GLOBAL_SCORE:<origin>` and `globalScore`. `decide` never throws; a failure keeps the legacy winner.
   */
  private async globalScoreDecide(pool: CandidatePool, legacy: SolvedArrangement, preSolveUnplaced: PreUnplaced[], preMark: number, runner: StageRunner): Promise<SolvedArrangement> {
    const d = await pool.decide(legacy, preSolveUnplaced.slice(preMark), runner, this.solveReserveMs(), hierarchicalLayoutMode() === 'off' ? undefined : this.ports.layout.optimize?.bind(this.ports.layout));
    if (pool.mode !== 'experimental' || !d.changed) return legacy;
    preSolveUnplaced.length = preMark;
    preSolveUnplaced.push(...d.pre);
    const payload = d.result?.winner.payload as PoolEntry | undefined;
    const winner = payload?.origin ?? d.result?.winner.origins[0] ?? 'unknown';
    const note = `GLOBAL_SCORE:${winner}`;
    const seating: SeatingRecord = d.selected.seating ?? { flag: true, requested: legacy.seating?.requested ?? 'auto', intent: legacy.seating?.intent ?? 'tv', outcome: 'FALLBACK', reasons: [] };
    const notes = seating.notes?.includes(note) ? seating.notes : [...(seating.notes ?? []), note];
    return { ...d.selected, seating: { ...seating, notes, globalScore: { mode: pool.mode, winner, legacy: d.legacy?.origin ?? 'legacy', ...(d.legacy ? { legacyId: d.legacy.id } : {}) } } };
  }

  /**
   * AI-31 C1 (flag on and rule `seating.orphanCoffee` active only; in shadow the rule just reports): a coffee table in a room with a TV
   * but no seat goes onto the TV axis, between the screen and the dining group. A pure post-pass over the final scene (`placeOrphanCoffee`),
   * on every return path of the group logic (commit, ALREADY_GOOD, fallbacks, FULL_ROOM); the scene is unchanged when no spot is found.
   */
  private orphanCoffeePass(input: PipelineInput, instances: Instance[], catalog: CatalogSnapshot, solved: SolvedArrangement, brief: Brief | null): SolvedArrangement {
    if (ruleModes()['seating.orphanCoffee'] !== 'active') return solved;
    const r = solved.result;
    if (r.status !== 'COMPLETE' && r.status !== 'PARTIAL') return solved;
    const roomType = layoutContextOf(input, brief)?.roomType;
    if (orphanCoffeeSkip(input, roomType)) return solved;
    // Only what this request placed or moved may move; an existing item the request left fixed never does, whatever its origin.
    const ids = [...new Set([...r.placed.map((p) => p.id), ...instances.filter((i) => i.moved).map((i) => i.requestId)])];
    const out = placeOrphanCoffee({
      room: input.room, scene: r.scene, products: catalog.dims, fixtures: catalog.fixtures, ids,
      allowMoveManual: input.mode === 'PLACE_ONLY' && input.allowMoveManual, ...(roomType ? { roomType } : {}),
    });
    if (!('item' in out)) return out.reason === 'ORPHAN_COFFEE_NOT_APPLICABLE' ? solved : { ...solved, orphanCoffee: { moved: false, reason: out.reason } };
    const placed = out.item;
    const scene: SceneDocument = { ...r.scene, items: r.scene.items.map((i) => (i.id === placed.id ? placed : i)) };
    // The solver's validation and walkway result described the scene before the move; accentPass takes its baseline from them, so refresh both.
    const validation = validateScene(input.room, scene, catalog.dims, {
      previousAnchors: previousAnchorsOf(input.working), previousSurfaceBindings: previousSurfaceBindingsOf(input.working), walkwayWidth: 0.6,
    });
    const result: LayoutResult = {
      ...r, scene, placed: r.placed.map((p) => (p.id === placed.id ? placed : p)), validation,
      unreachableOpeningIds: layoutUnreachableOpenings({ room: input.room, products: catalog.dims }, scene),
    };
    return { ...solved, result, orphanCoffee: { moved: true, itemId: placed.id } };
  }

  /**
   * AI-29 step 5 (flag on only): floor lamp corner rule and minimal movement of lamps and ceiling spots that belong to no committed
   * group. A pure post-pass over the solved scene (`placeAccents`); no solver, relations or model call is involved.
   */
  private accentPass(input: PipelineInput, instances: Instance[], catalog: CatalogSnapshot, solved: SolvedArrangement): SolvedArrangement {
    const r = solved.result;
    if (r.status !== 'COMPLETE' && r.status !== 'PARTIAL') return solved;
    const movedIds = new Set(instances.filter((i) => i.moved).map((i) => i.requestId));
    const out = placeAccents({
      room: input.room, scene: r.scene, input: movedIds.size ? input.working : null, products: catalog.dims, fixtures: catalog.fixtures,
      placedIds: new Set(r.placed.map((p) => p.id)), movedIds, groupIds: new Set(solved.committedIds ?? []),
      baselineIssues: new Set(r.validation.issues.map((i) => JSON.stringify([i.code, [...i.itemIds].sort(), i.details?.kind]))),
    });
    const traced = out.trace.lamps.length || out.trace.spots.restored.length || out.trace.spots.kept.length;
    const seating = solved.seating && traced ? { ...solved.seating, accents: out.trace } : solved.seating;
    if (!out.changed.length) return seating === solved.seating ? solved : { ...solved, seating };
    const byId = new Map(out.scene.items.map((i) => [i.id, i]));
    const result: LayoutResult = { ...r, scene: out.scene, placed: r.placed.map((p) => byId.get(p.id) ?? p),
      ...(out.litFixtureItemIds ? { litFixtureItemIds: out.litFixtureItemIds, unlitFixtureItemIds: out.unlitFixtureItemIds! } : {}) };
    return { ...solved, result, seating };
  }

  private async arrangeAndSolveGroups(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], quality: QualityRun,
  ): Promise<SolvedArrangement> {
    if (seatingGroupsEnabled()) {
      // AI-29 step 3b: objects the cheap geometric argument proves cannot fit leave here with their reason; the rest is placed as before.
      const screened = this.screenFit(input, instances, fixed, catalog, preSolveUnplaced);
      input = screened.input;
      instances = screened.instances;
      if (instances.length === 0 && screened.removed > 0) return this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, { ghostFixOnly: true });
    }
    const plain = () => this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced);
    // AI-29 targeted move: the user named the items to move. The generator would re-plan the whole group (and move items the user did
    // not name), so it never runs; the named items are solved against the fixed rest (their own old poses are no obstacle).
    if (input.mode === 'PLACE_ONLY' && input.allowMoveManual && targetedMoveIds(input.working.items, input.moveItemIds)) {
      return this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, { ghostFixOnly: true });
    }
    if (!seatingGroupsEnabled()) return plain();
    if (input.mode === 'FULL_ROOM') return this.arrangeFullRoom(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, quality);
    if (input.mode === 'PLACE_ONLY' && !input.allowMoveManual && placeMixedDiningEnabled() && seatingGeneratorEnabled() && designRulesMode() === 'active') {
      const categories = instances.map((i) => i.category);
      const existing = input.working.items.map((i) => catalog.dims.get(i.productId)?.categorySlug ?? '');
      const all = [...categories, ...existing];
      if (all.includes(DINING_TABLE) && all.filter((c) => c === DINING_CHAIR).length >= 2 && all.some(isLivingSeat)
        && (categories.includes(DINING_TABLE) || categories.some(isLivingSeat))) {
        return this.arrangeMixedPlace(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, quality);
      }
    }
    // Products the user chose and the design's own items stay where they are (a chat "place" card): the new ones are a from-scratch group
    // next to fixed items, exactly what the FULL_ROOM path plans, so they get the same group generator and design rules instead of the
    // bare solver (owner 2026-11-25: a table and sofa placed from one card stood hard against each other). Experimental, behind
    // AI_PLACE_VIA_GENERATOR: it lost an item in three owner-rated bench scenes (b-wide, b-irregular, b-balcony) and is not yet safe.
    if (placeViaGeneratorEnabled() && input.mode === 'PLACE_ONLY' && !input.allowMoveManual && instances.length > 0) return this.arrangeFullRoom(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, quality);
    if (input.mode !== 'PLACE_ONLY' || !input.allowMoveManual) return plain();
    const movedInstances = instances.filter((i) => i.moved);
    const planArgs: Omit<SeatingPlanArgs, 'requests'> = {
      room: input.room, working: input.working, products: catalog.dims, fixtures: catalog.fixtures,
      requested: input.seatingIntent ?? 'auto', rearrangeOnly: instances.every((i) => i.moved), generator: seatingGeneratorEnabled(),
      ...contextField(input, brief),
    };
    const planRequests = movedInstances.map((i) => ({ itemId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.moved!.anchor, ...importanceOfInstance(i) }));
    const plan = planSeatingGroup({ ...planArgs, requests: planRequests });
    // AI-31 T7 (owner 2026-11-24, option a): a living + dining request has no single generator; each group gets the keep-input gate on its own.
    if (plan.record.fallbackReason === 'MIXED_GROUPS') return this.mixedGroupsGate(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, planArgs, planRequests, plan.record, quality);
    // Arm B (flag on, generator off): the ghost fix alone.
    if (plan.record.outcome === 'GENERATOR_OFF') return { ...(await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, { ghostFixOnly: true })), seating: plan.record };
    // AI-29 step 3a: every other no-group outcome (NO_SEATING for a bedroom or office, a generator reason code, an error) keeps the ghost
    // fix: the OLD poses of the moved items must not act as obstacles for their own new poses (arm B behaviour, not today's plain path).
    if (!plan.committed && plan.bedroom) return this.bedroomGate(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, plan.bedroom, plan.record, quality);
    if (!plan.committed) return { ...(await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, { ghostFixOnly: true })), seating: plan.record };
    // ALREADY_GOOD: today's layout (the input, or what today's solver makes of it) that already scores within the margin of the best
    // generated group is kept. The result is exactly arm A's (flag-off) result; the generator then does not touch the room.
    const todayPre: typeof preSolveUnplaced = [];
    const today = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, todayPre);
    const pool = quality.pool;
    pool?.add({ origin: 'single:today', route: 'single', solved: today, pre: [...todayPre] });
    // D3 follow-up (2026-12-01): today's solver result qualifies only when it loses no moved item, the same test a generated candidate
    // passes below (`lost`). Once the solver's tucked chairs stopped costing `overlap`, a today result that had dropped the sofa scored as
    // good as the best dining candidate and was kept (s31-3, no-item-lost-by-rule.spec.ts).
    const movedLost = (unplaced: readonly { itemId?: string | null }[]) => unplaced.some((u) => instances.some((i) => i.requestId === u.itemId && i.moved));
    const todayKeepsItems = (today.result.status === 'COMPLETE' || today.result.status === 'PARTIAL') && !movedLost(today.result.unplaced) && !movedLost(todayPre);
    const verdict = plan.gate?.([
      { label: 'input', items: input.working.items },
      ...(todayKeepsItems ? [{ label: 'solver', items: today.result.scene.items }] : []),
    ]);
    // AI-29 step 3a (dining; seating since AI-31, owner 2026-11-24): the gate kept the INPUT layout, so its group poses are committed as
    // they are. Only a qualifying `solver` label returns today's result.
    const keepInput = !!verdict?.good && verdict.label === 'input' && !!plan.inputGroup?.length;
    // A kept input whose rest-solve fails falls through to the generated candidates: today's result did not qualify, so it is not shipped.
    const generated = [{ rank: 1, items: plan.committed }, ...(plan.alternatives ?? [])].slice(0, MAX_SEATING_ATTEMPTS);
    const tries = keepInput ? [{ rank: 0, items: plan.inputGroup! }, ...generated] : generated;
    // AI-33 Phase 3 (P5): the rest-solve of one committed candidate (plus the BASELINE_BLOCKED re-solve), with no side effect, so the pool's
    // lazy expansion can solve an untried rank exactly as `commitCandidate` would.
    // Review fix (lazy solves make no paid call): the relations answers of the eager rest-solves (experimental only), replayed by lazy ones.
    const restReplay: RestRelations[] = [];
    const captureRelations = pool?.mode === 'experimental' ? (r: RestRelations) => { restReplay.push(r); } : undefined;
    const solveCommitted = async (items: PlacedItem[], lazy?: LazySolveOptions) => {
      const solveOpts = lazy ? { lazy } : captureRelations ? { captureRelations } : {};
      const committedIds = new Set(items.map((i) => i.id));
      const baseScene = withCommitted(input.working, items);
      const committedRows = baseScene.items.filter((i) => committedIds.has(i.id)).map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
      const pre: typeof preSolveUnplaced = [];
      const rest = instances.filter((i) => !committedIds.has(i.requestId));
      let solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre, { baseScene, intent: plan.record.intent, ...solveOpts });
      if (solved.result.status === 'BASELINE_BLOCKED') {
        // The other moved items still stand at their OLD poses in the base scene and may block the baseline check against the new
        // group: solve again with them absent (pure requests); one that is then not placed is caught below and falls back.
        const away = new Set(rest.filter((i) => i.moved).map((i) => i.requestId));
        pre.length = 0;
        solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre,
          { baseScene: { ...baseScene, items: baseScene.items.filter((i) => !away.has(i.id)) }, intent: plan.record.intent, ...solveOpts });
      }
      const lost = solved.result.status === 'BASELINE_BLOCKED' || solved.result.status === 'INVALID_INPUT'
        || solved.result.unplaced.some((u) => instances.some((i) => i.requestId === u.itemId && i.moved)) || pre.some((u) => instances.some((i) => i.requestId === u.itemId && i.moved));
      return { solved, pre, committedIds, lost };
    };
    // The attempts list exists only once the ALREADY_GOOD check fell through; a lazy entry materialised after that early return has none.
    const trail: { attempts?: { rank: number; reason?: string }[] } = {};
    /** The pool entry of one committed single-group candidate (what `commitCandidate` would return had it committed it). */
    const singleEntry = (rank: number, solved: SolvedArrangement, pre: PreUnplaced[], committedIds: Set<string>, legacyVerdict?: string): PoolEntry => ({
      origin: rank === 0 ? 'single:input:0' : `single:gen:${rank}`, route: 'single', rank, solved, pre: [...pre], committedIds: [...committedIds],
      ...(legacyVerdict ? { legacyVerdict } : {}),
      materialise: () => ({ ...solved, committedIds: [...committedIds], seating: { ...plan.record, ...committedCandidateFields(plan.record, rank, committedIds), committedRank: rank,
        ...(trail.attempts ? { attempts: [...trail.attempts] } : {}), ...(rank === 0 ? { notes: [...(plan.record.notes ?? []), 'INPUT_KEPT'] } : {}) } }),
    });
    // AI-33 Phase 3 (P6, experimental only): every try is also a lazy candidate (the pool skips ranks already solved), solved only while
    // the selection has no acceptable candidate. Registered before the ALREADY_GOOD return, where the generated ranks are otherwise never solved.
    if (pool?.mode === 'experimental') {
      for (const t of tries) {
        pool.addLazy(t.rank === 0 ? 'single:input:0' : `single:gen:${t.rank}`, 'single', t.rank, async (ctx) => {
          const r = await solveCommitted(t.items, { replay: restReplay, note: (reason) => ctx.note(reason) });
          return r.lost ? undefined : singleEntry(t.rank, r.solved, r.pre, r.committedIds, 'lazy');
        });
      }
    }
    // AI-32 (active quality gate): an ALREADY_GOOD today below the functional floor is not shipped; its generated candidates are tried.
    let todayBelowFloor = false;
    // A today result that lost a moved item is never ALREADY_GOOD, whichever label the gate kept (an `input` verdict without an input
    // group would otherwise return it); it falls through to the generated candidates.
    if (verdict?.good && !keepInput && todayKeepsItems) {
      const todayQuality = quality.ofResult(today);
      quality.record('single', 0, todayQuality, quality.fails(todayQuality) ? { action: 'rejected' } : {});
      if (!quality.fails(todayQuality)) {
        preSolveUnplaced.push(...todayPre);
        return { ...today, seating: { ...plan.record, outcome: 'ALREADY_GOOD', reasons: ['ALREADY_GOOD'], fallbackReason: 'ALREADY_GOOD', ...(plan.record.reasons.includes(TV_WALL_MOVED_GLARE) ? { tvWallKept: undefined } : {}),
          gate: { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: plan.record.candidates?.[0]?.score ?? 0 } } };
      }
      todayBelowFloor = true;
    }
    const gateRecord = verdict ? { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: plan.record.candidates?.[0]?.score ?? 0 } : undefined;
    plan.record.gate = gateRecord;
    // AI-29 r7: try the best candidate, then (rank order, same reason codes) up to MAX_SEATING_ATTEMPTS in total when its rest-solve fails.
    const attempts: { rank: number; reason?: string }[] = todayBelowFloor ? [{ rank: 0, reason: 'QUALITY_FLOOR' }] : [];
    trail.attempts = attempts;
    // AI-32: candidates whose rest-solve kept every item but that fail the enforced functional floor (for the least-bad pick).
    const belowFloor: { report: LayoutQualityReport; value: { solved: SolvedArrangement; pre: PreUnplaced[]; rank: number; committedIds: Set<string> } }[] = [];
    const commitCandidate = async (rank: number, items: PlacedItem[], accept?: (report: LayoutQualityReport) => boolean): Promise<SolvedArrangement | undefined> => {
      const { solved, pre, committedIds, lost } = await solveCommitted(items);
      if (!lost) {
        const report = quality.ofResult(solved);
        const rejected = quality.fails(report) && !accept?.(report!);
        quality.record('single', rank, report, rejected ? { action: 'rejected' } : {});
        pool?.add(singleEntry(rank, solved, pre, committedIds, rejected ? 'rejected:QUALITY_FLOOR' : 'committed'));
        if (rejected) {
          attempts.push({ rank, reason: 'QUALITY_FLOOR' });
          belowFloor.push({ report: report!, value: { solved, pre, rank, committedIds } });
          return undefined;
        }
        attempts.push({ rank });
        preSolveUnplaced.push(...pre);
        return { ...solved, committedIds: [...committedIds], seating: { ...plan.record, ...committedCandidateFields(plan.record, rank, committedIds), committedRank: rank, attempts, ...(rank === 0 ? { notes: [...(plan.record.notes ?? []), 'INPUT_KEPT'] } : {}) } };
      }
      attempts.push({ rank, reason: solved.result.status === 'BASELINE_BLOCKED' || solved.result.status === 'INVALID_INPUT' ? `REST_SOLVE_${solved.result.status}` : 'REST_ITEM_UNPLACED' });
      pool?.add(singleEntry(rank, solved, pre, committedIds, 'rejected:REST_ITEM_UNPLACED'));
      return undefined;
    };
    for (const { rank, items } of tries) {
      const committed = await commitCandidate(rank, items);
      if (committed) return committed;
    }
    // AI-32 (active only: nothing is below the floor otherwise): no candidate passed the functional floor. Keep the input group when its result
    // is not worse than today's (compareLayoutQuality), else ship the least bad of today and the evaluated candidates. Never a new candidate.
    if (belowFloor.length || todayBelowFloor) {
      const todayQuality = quality.ofResult(today);
      if (!keepInput && plan.inputGroup?.length) {
        const kept = await commitCandidate(0, plan.inputGroup, (report) => !todayQuality || compareLayoutQuality(report, todayQuality) <= 0);
        if (kept) return kept;
      }
      const best = leastBad<{ solved: SolvedArrangement; pre: PreUnplaced[]; rank: number; committedIds: Set<string> } | null>([
        ...(todayQuality ? [{ report: todayQuality, value: null }] : []), ...belowFloor]);
      if (best?.value) {
        const { solved, pre, rank, committedIds } = best.value;
        quality.record('single', rank, best.report, { action: 'least-bad' });
        attempts.push({ rank });
        preSolveUnplaced.push(...pre);
        return { ...solved, committedIds: [...committedIds], seating: { ...plan.record, ...committedCandidateFields(plan.record, rank, committedIds), committedRank: rank, attempts,
          notes: [...(plan.record.notes ?? []), ...(rank === 0 ? ['INPUT_KEPT'] : []), 'QUALITY_FLOOR_LEAST_BAD'] } };
      }
    }
    const reason = attempts[0]!.reason!;
    preSolveUnplaced.push(...todayPre);
    return { ...today, seating: { ...plan.record, outcome: 'FALLBACK', fallbackReason: reason, reasons: [reason], tvWallKept: undefined, committedIds: undefined, attempts } };
  }

  /** Keep the ordinary chat placement unless a complete, validated mixed layout improves its dining rules. */
  private async arrangeMixedPlace(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], quality: QualityRun,
  ): Promise<SolvedArrangement> {
    const todayPre: PreUnplaced[] = [];
    const today = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, todayPre);
    const pool = quality.pool;
    pool?.add({ origin: 'place:today', route: 'place', solved: today, pre: [...todayPre] });
    const requested = input.seatingIntent ?? 'auto';
    const categoryOf = (item: PlacedItem) => catalog.dims.get(item.productId)?.categorySlug ?? '';
    const intent = resolveIntent(requested, today.result.scene.items.map(categoryOf));
    const record: SeatingRecord = { flag: true, requested, intent, group: 'mixed', outcome: 'FALLBACK', reasons: [] };
    const fallback = (reason: string, extra: Partial<SeatingRecord> = {}): SolvedArrangement => {
      preSolveUnplaced.push(...todayPre);
      return { ...today, seating: { ...record, ...extra, group: 'mixed', outcome: reason === 'ALREADY_GOOD' ? 'ALREADY_GOOD' : 'FALLBACK',
        reasons: [reason], fallbackReason: reason, committedIds: undefined, tvWallKept: undefined } };
    };
    if (today.result.status !== 'COMPLETE' && today.result.status !== 'PARTIAL') return fallback(`TODAY_${today.result.status}`);
    const baseline: LayoutInput = {
      room: input.room, scene: today.result.scene, products: catalog.dims, fixtures: catalog.fixtures,
      requests: [], relations: today.relations, allowMoveManual: false, deviceTier: 'touch', ...contextField(input, brief),
    };
    const { tables, chairs, seats, gap } = mixedPlaceGeometry(baseline);
    const table = tables[0];
    // Both dining rules report on one table. A card with several tables needs explicit group membership.
    if (!table || tables.length !== 1 || table.anchor !== 'FLOOR' || table.parentItemId || !seats.length) return fallback('NO_SINGLE_MIXED_GROUP');
    const byId = new Map(instances.map((i) => [i.requestId, i]));
    const placed = new Set(today.result.placed.map((i) => i.id));
    const newTable = placed.has(table.id);
    const diningChairs = chairs.filter((chair) => newTable ? placed.has(chair.id) : gap(table, chair) <= 0.3);
    if (diningChairs.length < 2 || (!newTable && !seats.some((seat) => placed.has(seat.id)))) return fallback('NO_SINGLE_MIXED_GROUP');
    const baselineCost = activeDiningCost(baseline);
    if (baselineCost === undefined) return fallback('DINING_COST_UNAVAILABLE');
    if (baselineCost === 0) return fallback('ALREADY_GOOD');

    // With a saved table its poses are immutable. In that direction, try moving only the new living group.
    const livingIds = new Set(today.result.placed.filter((item) => isLivingMember(categoryOf(item))).map((item) => item.id));
    // Seats and their attachments are fixed obstacles when the dining group moves.
    for (const item of today.result.placed) {
      if (item.parentItemId && livingIds.has(item.parentItemId)) livingIds.add(item.id);
    }
    const living = today.result.placed.filter((item) => livingIds.has(item.id));
    const members = newTable ? [table, ...diningChairs] : living;
    const plannerScene = { ...baseline.scene, items: [
      ...input.working.items, ...living, ...(newTable ? members : diningChairs.filter((chair) => placed.has(chair.id))),
    ] };
    const plan = planSeatingGroup({
      room: input.room, working: plannerScene, products: catalog.dims, fixtures: catalog.fixtures,
      requests: members.map((item) => ({
        itemId: item.id, productId: item.productId, variantId: item.variantId, assetVersion: item.assetVersion,
        anchor: item.anchor, ...importanceOfInstance(byId.get(item.id)!),
      })),
      requested, rearrangeOnly: true, allowMoveManual: false, generator: true, mixed: true, ...contextField(input, brief),
      // Living candidates are ranked for seating quality. Check their dining clearance before spending a rest solve.
      ...(!newTable ? { maxCandidates: 16, traceTop: 16 } : {}),
    });
    if (!plan.committed) return fallback(plan.record.fallbackReason ?? 'NO_FEASIBLE_CANDIDATE', plan.record);

    const blockKey = (issue: ValidationResult['issues'][number]) => JSON.stringify([issue.code, [...issue.itemIds].sort(), issue.details?.kind]);
    const blocks = new Set(today.result.validation.issues.filter((issue) => issue.severity === 'BLOCK').map(blockKey));
    const attempts: NonNullable<SeatingRecord['attempts']> = [];
    let restSolves = 0;
    // AI-32: candidates that beat today's dining cost but fail the enforced functional floor (for the least-bad pick).
    const belowFloor: { report: LayoutQualityReport; value: { solved: SolvedArrangement; pre: PreUnplaced[]; rank: number; heldIds: Set<string>; rugShifted: boolean } }[] = [];
    const commitPlace = (solved: SolvedArrangement, pre: PreUnplaced[], rank: number, heldIds: Set<string>, rugShifted: boolean, extraNotes: string[] = []): SolvedArrangement => {
      preSolveUnplaced.push(...pre);
      return { ...solved, committedIds: [...heldIds], seating: { ...plan.record, ...committedCandidateFields(plan.record, rank, heldIds),
        group: 'mixed', committedRank: rank, attempts,
        notes: [...((rank === 1 ? plan.record.notes : undefined) ?? []), ...(rugShifted ? ['LIVING_RUG_SHIFTED'] : []), ...extraNotes] } };
    };
    for (const { rank, items } of [{ rank: 1, items: plan.committed }, ...(plan.alternatives ?? [])]) {
      if (restSolves >= MAX_SEATING_ATTEMPTS) break;
      const candidate = withCommitted(plannerScene, items);
      const candidateTable = items.find((item) => item.id === table.id) ?? table;
      const rugAdjustments = clearLivingRugs({ ...baseline, scene: candidate }, candidateTable, placed);
      if (!rugAdjustments) { attempts.push({ rank, reason: 'GROUP_CLEARANCE' }); continue; }
      const baseScene = withCommitted(candidate, rugAdjustments);
      const held = baseScene.items.filter((i) => placed.has(i.id));
      const heldIds = new Set(held.map((i) => i.id));
      const committedRows = held.map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
      const rest = instances.filter((i) => !heldIds.has(i.requestId));
      const pre: PreUnplaced[] = [];
      let solved: SolvedArrangement;
      try {
        restSolves++;
        solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre, { baseScene, intent });
      } catch {
        pipelineLogger.warn({ code: 'AI_MIXED_PLACE_REST_SOLVE_FAILED' });
        attempts.push({ rank, reason: 'REST_SOLVE_FAILED' });
        break;
      }
      const result = solved.result;
      if (result.status === 'BASELINE_BLOCKED' || result.status === 'INVALID_INPUT') {
        attempts.push({ rank, reason: `REST_SOLVE_${result.status}` });
        continue;
      }
      const finalIds = new Set(result.scene.items.map((i) => i.id));
      const placedNow = new Set([...heldIds, ...result.placed.map((i) => i.id)]);
      if (baseline.scene.items.some((i) => !finalIds.has(i.id)) || [...placed].some((id) => !placedNow.has(id))
        || result.unplaced.some((item) => placed.has(item.itemId)) || pre.some((item) => item.itemId && placed.has(item.itemId))) {
        attempts.push({ rank, reason: 'REST_ITEM_UNPLACED' });
        continue;
      }
      if (result.validation.issues.some((issue) => issue.severity === 'BLOCK' && !blocks.has(blockKey(issue)))
        || result.unreachableOpeningIds.some((id) => !today.result.unreachableOpeningIds.includes(id))) {
        attempts.push({ rank, reason: 'REST_VALIDATION_WORSE' });
        continue;
      }
      // AI-33 Phase 3 (P7): a complete, valid rest-solve is comparable even when the dining-cost or floor checks below reject it.
      pool?.add({ origin: `place:gen:${rank}`, route: 'place', rank, solved, pre: [...pre], committedIds: [...heldIds] });
      const scored = { ...baseline, scene: result.scene, relations: solved.relations };
      const finalGroup = mixedPlaceGeometry(scored);
      if (finalGroup.tables.length !== 1) { attempts.push({ rank, reason: 'NO_SINGLE_MIXED_GROUP' }); continue; }
      if (!finalGroup.hasClearance(finalGroup.tables[0]!)) { attempts.push({ rank, reason: 'GROUP_CLEARANCE' }); continue; }
      const cost = activeDiningCost(scored);
      if (cost === undefined) { attempts.push({ rank, reason: 'DINING_COST_UNAVAILABLE' }); continue; }
      if (cost >= baselineCost) {
        attempts.push({ rank, reason: 'DINING_COST_NOT_LOWER' });
        continue;
      }
      const report = quality.ofResult(solved);
      quality.record('place', rank, report, quality.fails(report) ? { action: 'rejected' } : {});
      if (quality.fails(report)) {
        attempts.push({ rank, reason: 'QUALITY_FLOOR' });
        belowFloor.push({ report: report!, value: { solved, pre, rank, heldIds, rugShifted: rugAdjustments.length > 0 } });
        continue;
      }
      attempts.push({ rank });
      return commitPlace(solved, pre, rank, heldIds, rugAdjustments.length > 0);
    }
    // AI-32 (active only): no candidate passed the functional floor; the least bad of today's placement and those candidates ships.
    if (belowFloor.length) {
      const todayQuality = quality.ofResult(today);
      const best = leastBad<(typeof belowFloor)[number]['value'] | null>([...(todayQuality ? [{ report: todayQuality, value: null }] : []), ...belowFloor]);
      if (best?.value) {
        quality.record('place', best.value.rank, best.report, { action: 'least-bad' });
        attempts.push({ rank: best.value.rank });
        return commitPlace(best.value.solved, best.value.pre, best.value.rank, best.value.heldIds, best.value.rugShifted, ['QUALITY_FLOOR_LEAST_BAD']);
      }
    }
    const rejected = attempts.find((attempt) => attempt.reason !== 'GROUP_CLEARANCE') ?? attempts[0]!;
    return fallback(rejected.reason!, { ...plan.record, attempts });
  }

  /**
   * AI-31 T7 (owner decision 2026-11-24, option a): a rearrange that moves living seating and a dining table together. The moved requests
   * split into the dining set (table, chairs) and the seating set (everything else); each set is planned alone (`mixed`: the seating plan
   * ignores NEEDS_SECOND_ZONE, the dining group is its second zone), the other group's items stay in the scene as fixed obstacles. Today's
   * solver result is computed once and each group's input layout is gated against it.
   * - A group whose keeper is the INPUT is committed at its input poses.
   * - A group whose keeper is today's solver stays with the solver; it is gated again on the rest-solve result it will really ship with.
   * - Any other group with a feasible candidate commits it (rank 1, then its alternatives), like the single-group path.
   * Every gated group approved on today's solver: today's result (ALREADY_GOOD). Otherwise attempt i commits every kept input plus option i
   * of each generated group; a lost rest-solve, a failed re-gate, generated groups that overlap, or a generated lone sofa closer than its
   * `zoneClearanceM` to the dining furniture of that solve (ZONE_CLEARANCE), tries the next one. When that fails for a TV living group (not kept
   * at its input), joint zoning (`jointZoning`, owner decision A 2026-11-30) plans both groups together, the dining group moving to one end of the
   * room; then the never-worse input keep (FALLBACK_INPUT_KEPT). A committed living group (solver-left or generated, not at its input) must
   * also pass the absolute floor (`livingFloorCheck`, LIVING_BELOW_FLOOR), so a bad input never lets a bad result through. Nothing to commit,
   * or every attempt failed: the ghost-fix result with the MIXED_GROUPS record (the old behaviour; after attempts, with the last reason).
   */
  private async mixedGroupsGate(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], args: Omit<SeatingPlanArgs, 'requests'>, requests: LayoutRequest[], record: SeatingRecord,
    quality: QualityRun = qualityOff(),
  ): Promise<SolvedArrangement> {
    type Group = 'dining' | 'seating';
    const isDining = (r: LayoutRequest) => [DINING_TABLE, DINING_CHAIR].includes(catalog.dims.get(r.productId)?.categorySlug ?? '');
    const subs: { group: Group; plan: SeatingPlan }[] = [
      { group: 'dining', plan: planSeatingGroup({ ...args, mixed: true, requests: requests.filter(isDining) }) },
      // Capture 013a8fe84f86bf93: the living group keeps 0.9 m to the (fixed) dining furniture and never watches TV across it.
      { group: 'seating', plan: planSeatingGroup({ ...args, mixed: true, diningZoneClearanceM: MIXED_ZONE_CLEARANCE_M, requests: requests.filter((r) => !isDining(r)) }) },
    ];
    const groups: NonNullable<SeatingRecord['groups']> = {};
    for (const { group, plan } of subs) {
      const reason = plan.record.fallbackReason;
      groups[group] = { outcome: ['NO_SEATING', 'NO_DINING'].includes(reason ?? '') ? 'NOT_APPLICABLE' : 'FALLBACK', reasons: plan.record.reasons, ...(reason ? { fallbackReason: reason } : {}) };
    }
    const ghostFix = async (extra: Partial<SeatingRecord> = {}): Promise<SolvedArrangement> => {
      for (const g of Object.values(groups)) g.outcome = 'FALLBACK';
      // AI-33 Phase 3 (P8): the ghost fix is the legacy winner wherever it is returned; offered under its own origin as well.
      const mark = preSolveUnplaced.length;
      const ghost = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, { ghostFixOnly: true });
      quality.pool?.add({ origin: 'ghost', route: 'ghost', solved: ghost, pre: preSolveUnplaced.slice(mark) });
      return { ...ghost, seating: { ...record, groups, ...extra } };
    };
    const gated = subs.filter((s) => s.plan.committed && s.plan.gate);
    // Never-worse guard (capture 013a8fe84f86bf93): a TV living group whose own plan fell back, or whose committed result scores worse than
    // its input (living-guard.ts), keeps its INPUT poses instead of a free re-solve, when the result with them stays valid.
    const polygon = input.room.floorPolygon as [number, number][];
    const livingIds = new Set(requests.filter((r) => !isDining(r)).map((r) => r.itemId));
    const livingInput = input.working.items.filter((x) => livingIds.has(x.id));
    const inputScore = livingInput.length ? livingDesignerScore(input.working.items, catalog.dims, polygon) : undefined;
    const seatingPlan = subs.find((s) => s.group === 'seating')!.plan;
    const guardable = !!inputScore;
    if (!gated.length && !(guardable && !seatingPlan.committed)) return ghostFix();
    const todayPre: typeof preSolveUnplaced = [];
    const today = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, todayPre);
    quality.pool?.add({ origin: 'mixed:today', route: 'mixed', solved: today, pre: [...todayPre] });
    const kept: { group: Group; plan: SeatingPlan; items: PlacedItem[] }[] = [];
    const generated: { group: Group; plan: SeatingPlan; options: { rank: number; items: PlacedItem[] }[] }[] = [];
    const solverLeft: { group: Group; plan: SeatingPlan }[] = [];
    for (const { group, plan } of gated) {
      const verdict = plan.gate!([
        { label: 'input', items: input.working.items },
        ...(today.result.status === 'COMPLETE' || today.result.status === 'PARTIAL' ? [{ label: 'solver', items: today.result.scene.items }] : []),
      ]);
      const gate = { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: plan.record.candidates?.[0]?.score ?? 0 };
      if (verdict.good && verdict.label === 'input' && plan.inputGroup?.length) {
        groups[group] = { outcome: 'INPUT_KEPT', reasons: [], gate };
        kept.push({ group, plan, items: plan.inputGroup });
      } else if (verdict.good && verdict.label === 'solver') {
        groups[group] = { outcome: 'SOLVER_LEFT', reasons: [], gate };
        solverLeft.push({ group, plan });
      } else {
        groups[group] = { outcome: 'FALLBACK', reasons: [], gate };
        generated.push({ group, plan, options: [{ rank: 1, items: plan.committed! }, ...(plan.alternatives ?? [])].slice(0, MAX_SEATING_ATTEMPTS) });
      }
    }
    const sceneOf = (r: LayoutResult) => (r.status === 'COMPLETE' || r.status === 'PARTIAL' ? r.scene.items : []);
    const livingWorse = (items: PlacedItem[]) => guardable && livingResultWorse(inputScore, livingDesignerScore(items, catalog.dims, polygon));
    // Absolute floor (owner run 0a300935adf86212): a living group the solver or generator placed must pass the designer checks on its own
    // (living-guard.ts `livingFloorCheck`), not only score no worse than a bad input. A living group standing exactly at its input is exempt.
    const atInput = (items: PlacedItem[]) => livingInput.every((a) => {
      const b = items.find((x) => x.id === a.id);
      return !!b && Math.abs(b.position.x - a.position.x) < 1e-6 && Math.abs(b.position.z - a.position.z) < 1e-6 && Math.abs(b.rotationY - a.rotationY) < 1e-6;
    });
    // AI-32 (design D2 section 6): with the quality gate ACTIVE the floor is the functional gate (every group: seating, dining, zones; no
    // `guardable` needed, so armchair-only and TV-less groups are covered); a seating failure keeps LIVING_BELOW_FLOOR, a dining / zone-only
    // one is DINING_BELOW_FLOOR. Otherwise the legacy living floor decides as before and the gate (shadow) is only recorded next to it.
    const floorReason = (items: PlacedItem[], result: LayoutResult | undefined, rank: number): string | undefined => {
      const legacy = guardable && !atInput(items) && livingFloorCheck(items, catalog.dims, polygon, record.intent)?.pass === false;
      const report = quality.ofItems(items, result);
      if (!quality.enforce) {
        quality.record('mixed', rank, report, guardable ? { legacy: legacy ? 'fail' : 'pass' } : {});
        return legacy ? 'LIVING_BELOW_FLOOR' : undefined;
      }
      if (atInput(items) || !report || report.functional.ok) {
        quality.record('mixed', rank, report);
        return undefined;
      }
      quality.record('mixed', rank, report, { action: 'rejected' });
      return report.functional.violations.some((v) => v.severity === 'floor' && v.ruleId.startsWith('seating.')) ? 'LIVING_BELOW_FLOOR' : 'DINING_BELOW_FLOOR';
    };
    const attempts: { rank: number; reason?: string }[] = [];
    // Every gated group approved today's solver layout (the single-group ALREADY_GOOD path): today's result, nothing committed, unless the
    // living group there is worse than its input (then the guard below keeps the input living group).
    const todayApproved = !kept.length && !generated.length && gated.length > 0;
    if (todayApproved) {
      const todayFloor = floorReason(sceneOf(today.result), today.result, 0);
      if (!livingWorse(sceneOf(today.result)) && !todayFloor) {
        preSolveUnplaced.push(...todayPre);
        return { ...today, seating: { ...record, outcome: 'ALREADY_GOOD', reasons: ['ALREADY_GOOD'], fallbackReason: 'ALREADY_GOOD', group: 'mixed', groups } };
      }
      attempts.push({ rank: 0, reason: livingWorse(sceneOf(today.result)) ? 'LIVING_WORSE_THAN_INPUT' : todayFloor! });
    }
    // Footprint of a floor item, 5 cm larger on every side; `rug` marks a rug (it lies under items, so it only meets another group's items).
    const shapeOf = (item: PlacedItem) => {
      const d = catalog.dims.get(item.productId);
      if (!d || item.anchor !== 'FLOOR' || item.parentItemId) return null;
      const f = footprintOf(item, d, polygon);
      return { rug: d.categorySlug === 'hali', corners: footprintCorners({ ...f, width: f.width + 0.1, depth: f.depth + 0.1 }) };
    };
    // Smallest footprint gap between the given seating items and any dining table or chair of a layout (Infinity without one).
    const zoneGap = (items: PlacedItem[], seatIds: Set<string>) => {
      const solid = (x: PlacedItem) => { const d = itemDims(x, catalog.dims); return d && x.anchor === 'FLOOR' && !x.parentItemId ? footprintCorners(footprintOf(x, d, polygon)) : null; };
      const seatsShapes = items.filter((x) => seatIds.has(x.id)).map(solid).filter((x) => !!x);
      const diningShapes = items.filter((x) => [DINING_TABLE, DINING_CHAIR].includes(itemDims(x, catalog.dims)?.categorySlug ?? '')).map(solid).filter((x) => !!x);
      return Math.min(Infinity, ...seatsShapes.flatMap((a) => diningShapes.map((b) => polygonDistance(a, b))));
    };
    const overlapping = (a: PlacedItem[], b: PlacedItem[]) => a.some((x) => { const sx = shapeOf(x); return !!sx && b.some((y) => { const sy = shapeOf(y); return !!sy && convexPolygonsOverlap(sx.corners, sy.corners); }); });
    const blockKey = (issue: ValidationResult['issues'][number]) => JSON.stringify([issue.code, [...issue.itemIds].sort(), issue.details?.kind]);
    let todayBlocks: Set<string> | undefined;
    const newBlock = (issue: ValidationResult['issues'][number]) => {
      todayBlocks ??= new Set(today.result.validation.issues.filter((x) => x.severity === 'BLOCK').map(blockKey));
      return issue.severity === 'BLOCK' && !todayBlocks.has(blockKey(issue));
    };
    type Pick = { group: Group; plan: SeatingPlan; items: PlacedItem[]; rank: number };
    // AI-32 (active only): commits rejected by the functional floor alone, kept for the least-bad pick when nothing else commits.
    const belowFloor: { report: LayoutQualityReport; value: { solved: SolvedArrangement; picks: Pick[]; rank: number; committedIds: Set<string>; pre: PreUnplaced[] } }[] = [];
    /** One commit variant: rank-0 kept groups plus option i of each generated group, in rounds; `guard` is the never-worse living keep. */
    const commit = async (keptGroups: typeof kept, generatedGroups: typeof generated, leftGroups: typeof solverLeft, guard: boolean,
      extraCheck?: (solved: SolvedArrangement) => string | undefined, tag = 'mixed:round'): Promise<{ solved: SolvedArrangement; picks: Pick[]; rank: number; committedIds: Set<string> } | undefined> => {
      if (!keptGroups.length && !generatedGroups.length) return undefined;
      const rounds = Math.max(1, ...generatedGroups.map((g) => g.options.length));
      for (let i = 0; i < rounds; i++) {
        const picks: Pick[] = [
          ...keptGroups.map((k) => ({ group: k.group, plan: k.plan, items: k.items, rank: 0 })),
          ...generatedGroups.map((g) => { const o = g.options[Math.min(i, g.options.length - 1)]!; return { group: g.group, plan: g.plan, items: o.items, rank: o.rank }; }),
        ].sort((x, y) => (x.group < y.group ? -1 : 1));
        const rank = Math.max(...picks.map((x) => x.rank));
        // Two kept inputs are the owner's own layout and never compared; a generated group must clear every other committed group.
        if (picks.some((x, n) => picks.slice(n + 1).some((y) => (x.rank > 0 || y.rank > 0) && overlapping(x.items, y.items)))) { attempts.push({ rank, reason: 'GROUP_OVERLAP' }); continue; }
        const items = picks.flatMap((x) => x.items);
        const committedIds = new Set(items.map((x) => x.id));
        const baseScene = withCommitted(input.working, items);
        const committedRows = baseScene.items.filter((x) => committedIds.has(x.id)).map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
        const pre: typeof preSolveUnplaced = [];
        const rest = instances.filter((x) => !committedIds.has(x.requestId));
        let solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre, { baseScene, intent: record.intent });
        if (solved.result.status === 'BASELINE_BLOCKED') {
          // As for one group: the other moved items still stand at their OLD poses in the base scene; solve again with them absent.
          const away = new Set(rest.filter((x) => x.moved).map((x) => x.requestId));
          pre.length = 0;
          solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre,
            { baseScene: { ...baseScene, items: baseScene.items.filter((x) => !away.has(x.id)) }, intent: record.intent });
        }
        const lost = solved.result.status === 'BASELINE_BLOCKED' || solved.result.status === 'INVALID_INPUT'
          || solved.result.unplaced.some((u) => instances.some((x) => x.requestId === u.itemId && x.moved)) || pre.some((u) => instances.some((x) => x.requestId === u.itemId && x.moved));
        if (lost) {
          attempts.push({ rank, reason: solved.result.status === 'BASELINE_BLOCKED' || solved.result.status === 'INVALID_INPUT' ? `REST_SOLVE_${solved.result.status}` : 'REST_ITEM_UNPLACED' });
          continue;
        }
        // AI-33 Phase 3 (P8): every rest-solve that kept its items is a candidate, whatever the checks below decide (origin per call site).
        quality.pool?.add({ origin: tag === 'mixed:guard' ? tag : `${tag}:${rank}`, route: tag.startsWith('joint:') ? 'joint' : 'mixed', rank, solved, pre: [...pre], committedIds: [...committedIds] });
        // A group left to the solver was approved on today's layout; it ships with THIS solve, so it must still qualify there.
        const scored = sceneOf(solved.result);
        // A committed lone sofa keeps its circulation gap to the dining furniture of THIS solve (its plan only saw the dining input poses).
        const lone = picks.find((x) => x.group === 'seating' && x.rank > 0 && x.plan.zoneClearanceM !== undefined);
        if (lone && zoneGap(scored, new Set(lone.items.map((x) => x.id))) < lone.plan.zoneClearanceM! - 1e-6) {
          attempts.push({ rank, reason: 'ZONE_CLEARANCE' });
          continue;
        }
        if (leftGroups.some((l) => { const v = l.plan.gate!([{ label: 'solver', items: scored }]); return !(v.good && v.label === 'solver'); })) {
          attempts.push({ rank, reason: 'SOLVER_GROUP_REGATE' });
          continue;
        }
        // The kept input living group must leave a valid room: no BLOCK issue and no unreachable opening that today's result does not have.
        if (guard && (solved.result.validation.issues.some(newBlock)
          || solved.result.unreachableOpeningIds.some((id) => !today.result.unreachableOpeningIds.includes(id)))) {
          attempts.push({ rank, reason: 'FALLBACK_INPUT_INVALID' });
          continue;
        }
        // Never worse: a living group the solver or generator placed must not score worse than its input.
        if (!guard && !picks.some((x) => x.group === 'seating' && x.rank === 0) && livingWorse(scored)) {
          attempts.push({ rank, reason: 'LIVING_WORSE_THAN_INPUT' });
          continue;
        }
        const floor = !guard && !picks.some((x) => x.group === 'seating' && x.rank === 0) ? floorReason(scored, solved.result, rank) : undefined;
        if (floor) {
          attempts.push({ rank, reason: floor });
          const report = quality.enforce ? quality.ofResult(solved) : undefined;
          if (report && !extraCheck) belowFloor.push({ report, value: { solved, picks, rank, committedIds, pre } });
          continue;
        }
        const extra = extraCheck?.(solved);
        if (extra) {
          attempts.push({ rank, reason: extra });
          continue;
        }
        attempts.push({ rank });
        preSolveUnplaced.push(...pre);
        return { solved, picks, rank, committedIds };
      }
      return undefined;
    };
    const finish = ({ solved, picks, rank, committedIds }: { solved: SolvedArrangement; picks: Pick[]; rank: number; committedIds: Set<string> }): SolvedArrangement => {
      for (const x of picks) groups[x.group] = { ...groups[x.group]!, outcome: x.rank === 0 ? 'INPUT_KEPT' : 'GENERATED', ...(x.rank ? { rank: x.rank } : {}) };
      const seatingPick = picks.find((x) => x.group === 'seating');
      const seatingFields = seatingPick ? committedCandidateFields(seatingPick.plan.record, seatingPick.rank, seatingPick.items.map((x) => x.id)) : undefined;
      const diningPick = picks.find((x) => x.group === 'dining');
      return { ...solved, committedIds: [...committedIds], seating: {
        flag: true, requested: record.requested, intent: record.intent, outcome: 'COMMITTED', group: 'mixed',
        reasons: seatingFields?.reasons ?? [], ...(seatingFields ? { tvWallKept: seatingFields.tvWallKept } : {}),
        committedIds: [...committedIds].sort(), committedRank: rank, attempts,
        notes: [...picks.map((x) => (x.rank === 0 ? `INPUT_KEPT:${x.group}` : `COMMITTED:${x.group}:rank${x.rank}`)), ...(diningPick?.plan.record.notes ?? [])], groups } };
    };
    const primary = await commit(kept, generated, solverLeft, false);
    if (primary) return finish(primary);
    // Joint zoning (owner decision A, 2026-11-30): the TV living group found no good plan beside the dining group where it stands (no feasible
    // candidate, or every attempt rejected). Plan both groups together, the dining group moving to one end of the room (joint-zoning.ts).
    // (MIXED_GROUPS only arises with a dining table among the moved requests, so the dining set always has its table.)
    const diningRequests = requests.filter(isDining);
    if (guardable && !kept.some((k) => k.group === 'seating') && diningRequests.length > 0 && runner.timeLeftMs() >= this.solveReserveMs()) {
      const joint = await this.jointZoning(input, catalog, args, diningRequests, requests.filter((r) => !isDining(r)), today, quality, (pair, check) =>
        commit([], [{ group: 'dining', plan: pair.dining.plan, options: [{ rank: pair.dining.rank, items: pair.dining.items }] },
          { group: 'seating', plan: pair.seating.plan, options: [{ rank: pair.seating.rank, items: pair.seating.items }] }], [], false, check, `joint:${pair.split}`));
      if (joint) {
        const floorNote = attempts.some((x) => x.reason === 'LIVING_BELOW_FLOOR') ? ['LIVING_BELOW_FLOOR'] : [];
        const out = finish(joint.committed);
        // Why the kept-dining plan lost: the seating plan's own fallback (NO_FEASIBLE_CANDIDATE, ...) or the first rejected attempt's reason.
        const why = seatingPlan.record.fallbackReason ?? attempts.find((x) => x.reason)?.reason ?? 'FALLBACK';
        return { ...out, seating: { ...out.seating!, notes: [...(out.seating!.notes ?? []), ...floorNote, `JOINT_ZONING:${joint.pair.split}`],
          jointZoning: { split: joint.pair.split, score: Math.round(joint.pair.score * 1000) / 1000, keptDiningReason: why, guard: joint.guard } } };
      }
    }
    if (guardable && !kept.some((k) => k.group === 'seating')) {
      const seatingGroup = groups.seating;
      const others = <T extends { group: Group }>(list: T[]) => list.filter((x) => x.group !== 'seating');
      const guarded = await commit([...others(kept), { group: 'seating', plan: seatingPlan, items: livingInput }], others(generated), others(solverLeft), true, undefined, 'mixed:guard');
      if (guarded) {
        const out = finish(guarded);
        // Why the input was kept: the seating plan's own fallback (NO_FEASIBLE_CANDIDATE, ...) or the first rejected attempt's reason.
        const why = seatingGroup?.fallbackReason ?? attempts.find((a) => a.reason)?.reason ?? 'FALLBACK';
        const floorNote = attempts.some((a) => a.reason === 'LIVING_BELOW_FLOOR') ? ['LIVING_BELOW_FLOOR'] : [];
        groups.seating = { ...groups.seating!, outcome: 'INPUT_KEPT', reasons: ['FALLBACK_INPUT_KEPT', ...floorNote], fallbackReason: why };
        return { ...out, seating: { ...out.seating!, notes: [...(out.seating!.notes ?? []), ...floorNote, 'FALLBACK_INPUT_KEPT:seating'], groups } };
      }
    }
    // AI-32 (active only): the least bad of the fallback and the commits rejected by the functional floor alone (never a new candidate).
    const leastBadOf = (fallback: LayoutQualityReport | undefined): SolvedArrangement | undefined => {
      const best = leastBad<(typeof belowFloor)[number]['value'] | null>([...(fallback ? [{ report: fallback, value: null }] : []), ...belowFloor]);
      if (!best?.value) return undefined;
      quality.record('mixed', best.value.rank, best.report, { action: 'least-bad' });
      attempts.push({ rank: best.value.rank });
      preSolveUnplaced.push(...best.value.pre);
      const out = finish(best.value);
      return { ...out, seating: { ...out.seating!, notes: [...(out.seating!.notes ?? []), 'QUALITY_FLOOR_LEAST_BAD'] } };
    };
    if (!attempts.length || (todayApproved && attempts.every((a) => a.reason === 'LIVING_WORSE_THAN_INPUT' || a.reason === 'FALLBACK_INPUT_INVALID'))) {
      // Every gated group stayed with the solver and the guard did not apply or failed: today's result as before.
      const rescued = belowFloor.length ? leastBadOf(quality.ofResult(today)) : undefined;
      if (rescued) return rescued;
      preSolveUnplaced.push(...todayPre);
      return { ...today, seating: { ...record, outcome: 'ALREADY_GOOD', reasons: ['ALREADY_GOOD'], fallbackReason: 'ALREADY_GOOD', group: 'mixed', groups } };
    }
    const reason = attempts[attempts.length - 1]!.reason!;
    if (belowFloor.length) {
      // The ghost-fix fallback is solved with its own unplaced list, so a rescued candidate leaves no trace of it.
      const ghostPre: PreUnplaced[] = [];
      const ghost = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, ghostPre, { ghostFixOnly: true });
      quality.pool?.add({ origin: 'ghost', route: 'ghost', solved: ghost, pre: [...ghostPre] });
      const rescued = leastBadOf(quality.ofResult(ghost));
      if (rescued) return rescued;
      for (const g of Object.values(groups)) g.outcome = 'FALLBACK';
      preSolveUnplaced.push(...ghostPre);
      return { ...ghost, seating: { ...record, groups, attempts, outcome: 'FALLBACK', fallbackReason: reason, reasons: [reason] } };
    }
    return ghostFix({ attempts, outcome: 'FALLBACK', fallbackReason: reason, reasons: [reason] });
  }

  /**
   * Joint zoning (owner decision A, 2026-11-30): the ranked dining + living pairs of `jointZonePlans`, tried best first (at most
   * MAX_SEATING_ATTEMPTS rest-solves) through the mixed gate's own commit (`tryPair`: overlap, rest-solve keeps every item, living guard). A pair
   * also needs a result without any BLOCK issue or new unreachable opening, >= 0.9 m between the living and dining footprints, a clear sofa-to-TV
   * line, and a living + dining designer score (living-guard.ts `groupsDesignerScore`) strictly better than the input's; else the next pair.
   */
  private async jointZoning(
    input: PipelineInput, catalog: CatalogSnapshot, args: Omit<SeatingPlanArgs, 'requests'>, diningRequests: LayoutRequest[], livingRequests: LayoutRequest[],
    today: SolvedArrangement, quality: QualityRun, tryPair: (pair: JointPair, check: (solved: SolvedArrangement) => string | undefined) => Promise<{ solved: SolvedArrangement; picks: { group: 'dining' | 'seating'; plan: SeatingPlan; items: PlacedItem[]; rank: number }[]; rank: number; committedIds: Set<string> } | undefined>,
  ) {
    const polygon = input.room.floorPolygon as [number, number][];
    const inputScore = groupsDesignerScore(input.working.items, catalog.dims, polygon);
    if (!inputScore) return undefined;
    const pairs = jointZonePlans({ ...args, diningRequests, livingRequests, clearanceM: MIXED_ZONE_CLEARANCE_M });
    for (const pair of pairs.slice(0, MAX_SEATING_ATTEMPTS)) {
      let resultScore: number | undefined;
      const check = (solved: SolvedArrangement): string | undefined => {
        const r = solved.result;
        if (r.status !== 'COMPLETE' && r.status !== 'PARTIAL') return 'JOINT_VALIDATION';
        if (r.validation.issues.some((x) => x.severity === 'BLOCK') || r.unreachableOpeningIds.some((id) => !today.result.unreachableOpeningIds.includes(id))) return 'JOINT_VALIDATION';
        const score = groupsDesignerScore(r.scene.items, catalog.dims, polygon);
        if (!score) return 'JOINT_NOT_BETTER';
        if ((score.metrics['dining.zoneGapM'] ?? Infinity) < MIXED_ZONE_CLEARANCE_M - 1e-6) return 'JOINT_ZONE_GAP';
        if ((score.terms.sightLine ?? 0) > 0) return 'JOINT_SIGHT_LINE';
        // AI-32: the functional quality floor (active only; shadow records it). The next pair is tried by the loop below.
        const report = quality.ofResult(solved);
        quality.record('joint', pair.dining.rank, report, quality.fails(report) ? { action: 'rejected' } : {});
        if (quality.fails(report)) return 'JOINT_QUALITY_FLOOR';
        resultScore = score.score;
        return score.score < inputScore.score - 1e-9 ? undefined : 'JOINT_NOT_BETTER';
      };
      const committed = await tryPair(pair, check);
      if (committed) return { committed, pair, guard: { input: Math.round(inputScore.score * 1000) / 1000, result: Math.round(resultScore! * 1000) / 1000 } };
    }
    return undefined;
  }

  /**
   * AI-29 step 3c (rearrange of a bedroom, flag on): today's flag-on result (ghost fix) and the input layout are both scored with the
   * bedroom cost and hard gates. A valid input whose cost is not worse than the result's by more than `BEDROOM_INPUT_MARGIN` is kept:
   * its poses of the bed, nightstands and wardrobe are committed as they are and the ordinary solver places only the rest. Otherwise
   * (or when the rest-solve loses a moved item) today's result is returned unchanged. No generator, no extra model call unless kept.
   */
  private async bedroomGate(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], bedroom: NonNullable<SeatingPlan['bedroom']>, record: SeatingRecord,
    quality: QualityRun = qualityOff(),
  ): Promise<SolvedArrangement> {
    const todayPre: typeof preSolveUnplaced = [];
    const today = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, todayPre, { ghostFixOnly: true });
    // AI-33 Phase 3 (P9): today's flag-on result and (below) the kept-input rest-solve are the bedroom's candidates.
    quality.pool?.add({ origin: 'bedroom:today', route: 'bedroom', solved: today, pre: [...todayPre] });
    const verdict = bedroom.gate([
      { label: 'input', items: input.working.items },
      ...(today.result.status === 'COMPLETE' || today.result.status === 'PARTIAL' ? [{ label: 'solver', items: today.result.scene.items }] : []),
    ]);
    const keepToday = (): SolvedArrangement => {
      preSolveUnplaced.push(...todayPre);
      return { ...today, seating: { ...record, bedroom: { ...verdict, margin: BEDROOM_INPUT_MARGIN, committed: 'solver' } } };
    };
    if (!verdict.good) return keepToday();
    const committedIds = new Set(bedroom.inputGroup.map((i) => i.id));
    const baseScene = withCommitted(input.working, bedroom.inputGroup);
    const committedRows = baseScene.items.filter((i) => committedIds.has(i.id)).map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
    const pre: typeof preSolveUnplaced = [];
    const rest = instances.filter((i) => !committedIds.has(i.requestId));
    const solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre, { baseScene, intent: record.intent });
    const lost = solved.result.status === 'BASELINE_BLOCKED' || solved.result.status === 'INVALID_INPUT'
      || solved.result.unplaced.some((u) => instances.some((i) => i.requestId === u.itemId && i.moved)) || pre.some((u) => instances.some((i) => i.requestId === u.itemId && i.moved));
    if (lost) return keepToday();
    quality.pool?.add({ origin: 'bedroom:input', route: 'bedroom', rank: 0, solved, pre: [...pre], committedIds: [...committedIds] });
    preSolveUnplaced.push(...pre);
    return { ...solved, committedIds: [...committedIds], seating: { ...record, notes: [...(record.notes ?? []), 'INPUT_KEPT'], bedroom: { ...verdict, margin: BEDROOM_INPUT_MARGIN, committed: 'input' } } };
  }

  /**
   * AI-29 step 2: the group logic for a from-scratch design (FULL_ROOM). Today's path runs first (its result is the fallback and the
   * ALREADY_GOOD gate's only candidate). The seating, table, rug, TV unit and TV that today's solver placed become VIRTUAL members of
   * the generator's scene; the best feasible group is committed as fixed poses and the ordinary solver places the rest. Any fallback
   * (generator reason code, lossy or blocked rest-solve) returns today's result with the reason recorded. Only called with the flag on.
   */
  private async arrangeFullRoom(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], quality: QualityRun,
  ): Promise<SolvedArrangement> {
    const requested = input.seatingIntent ?? 'auto';
    const todayPre: typeof preSolveUnplaced = [];
    const today = await this.arrangeAndSolveCore(runner, input, instances, fixed, catalog, brief, todayPre);
    const pool = quality.pool;
    pool?.add({ origin: 'full-room:today', route: 'full-room', solved: today, pre: [...todayPre] });
    const fallback = (reason: string, extra: Partial<SeatingRecord> = {}): SolvedArrangement => {
      preSolveUnplaced.push(...todayPre);
      const intent = resolveIntent(requested, instances.map((i) => i.category));
      return { ...today, seating: { flag: true, requested, intent, outcome: 'FALLBACK', reasons: [reason], fallbackReason: reason, ...extra } };
    };
    if (!seatingGeneratorEnabled()) { preSolveUnplaced.push(...todayPre); return { ...today, seating: { flag: true, requested, intent: resolveIntent(requested, instances.map((i) => i.category)), outcome: 'GENERATOR_OFF', reasons: [] } }; }
    if (today.result.status !== 'COMPLETE' && today.result.status !== 'PARTIAL') return fallback(`TODAY_${today.result.status}`);
    const todayPlaced = new Set(today.result.placed.map((i) => i.id));
    if (input.mode === 'FULL_ROOM' && designRulesMode() === 'active' && runner.timeLeftMs() >= this.solveReserveMs()) {
      const mixed = await this.arrangeMixedKitchen(runner, input, instances, fixed, catalog, brief, preSolveUnplaced, today, todayPre, quality);
      if (mixed) return mixed;
    }
    const members = instances.filter((i) => todayPlaced.has(i.requestId));
    const virtual = virtualSeatingItems(input.room, catalog.dims, members.map((i) => ({
      requestId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, primaryAnchor: i.primaryAnchor })));
    const virtualIds = new Set(virtual.map((v) => v.id));
    const planArgs: SeatingPlanArgs = {
      room: input.room, working: withVirtual(input.working, virtual), products: catalog.dims, fixtures: catalog.fixtures,
      requests: members.filter((i) => virtualIds.has(i.requestId)).map((i) => ({ itemId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.primaryAnchor, ...importanceOfInstance(i) })),
      requested, rearrangeOnly: true, allowMoveManual: false, generator: true,
      ...contextField(input, brief),
    };
    const plan = planSeatingGroup(planArgs);
    if (!plan.committed) { preSolveUnplaced.push(...todayPre); return { ...today, seating: plan.record }; }
    const known = new Set([...input.working.items.map((i) => i.id), ...virtualIds]);
    const verdict = plan.gate?.([{ label: 'solver', items: today.result.scene.items, extra: today.result.scene.items.filter((i) => !known.has(i.id)) }]);
    // D3 follow-up (2026-12-01): a today result that left a seating-group item unplaced (one the virtual group of every request would
    // hold, or a moved item; solver or pre-solve) is never ALREADY_GOOD; a generated group may still make room for it (see the rest-solve
    // below). With the solver's chairs no longer charged `overlap`, s31-3's today result (sofa unplaced) scored as well as the best dining
    // candidate and was kept. An optional item that fits nowhere does not disqualify today: candidates are only held to `todayPlaced`.
    const groupIds = new Set(virtualSeatingItems(input.room, catalog.dims, instances.map((i) => ({
      requestId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, primaryAnchor: i.primaryAnchor }))).map((v) => v.id));
    const groupLost = (unplaced: readonly { itemId?: string | null }[]) => unplaced.some((u) => instances.some((i) => i.requestId === u.itemId && (i.moved || groupIds.has(i.requestId))));
    const todayLostItem = groupLost(today.result.unplaced) || groupLost(todayPre);
    // AI-32 (active quality gate): an ALREADY_GOOD today below the functional floor falls through to the generated candidates.
    let todayBelowFloor = false;
    if (verdict?.good && !todayLostItem) {
      const todayQuality = quality.ofResult(today);
      quality.record('full-room', 0, todayQuality, quality.fails(todayQuality) ? { action: 'rejected' } : {});
      if (!quality.fails(todayQuality)) {
        preSolveUnplaced.push(...todayPre);
        return { ...today, seating: { ...plan.record, outcome: 'ALREADY_GOOD', reasons: ['ALREADY_GOOD'], fallbackReason: 'ALREADY_GOOD', ...(plan.record.reasons.includes(TV_WALL_MOVED_GLARE) ? { tvWallKept: undefined } : {}),
          gate: { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: plan.record.candidates?.[0]?.score ?? 0 } } };
      }
      todayBelowFloor = true;
    }
    plan.record.gate = verdict ? { ...verdict, margin: ALREADY_GOOD_MARGIN, bestScore: plan.record.candidates?.[0]?.score ?? 0 } : undefined;
    const attempts: { rank: number; reason?: string }[] = todayBelowFloor ? [{ rank: 0, reason: 'QUALITY_FLOOR' }] : [];
    // AI-32 (active only): generated candidates that placed every item but fail the functional floor (for the least-bad pick).
    const belowFloor: { report: LayoutQualityReport; value: { solved: SolvedArrangement; committedIds: Set<string>; pre: PreUnplaced[]; rank: number } }[] = [];
    const tries = [{ rank: 1, items: plan.committed }, ...(plan.alternatives ?? [])].slice(0, MAX_SEATING_ATTEMPTS);
    // Review fix (lazy solves make no paid call): the relations answers of the eager rest-solves (experimental only), replayed by lazy ones.
    const restReplay: RestRelations[] = [];
    const captureRelations = pool?.mode === 'experimental' ? (r: RestRelations) => { restReplay.push(r); } : undefined;
    const solveCandidate = async (
      items: PlacedItem[], intent: SeatingRecord['intent'], restRelations?: { cached?: RestRelations }, captureLayout?: (layout: LayoutCapture) => void,
      lazy?: LazySolveOptions,
    ) => {
      const committedIds = new Set(items.map((i) => i.id));
      const baseScene: SceneDocument = { ...input.working, items: [...input.working.items, ...items] };
      const committedRows = items.map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
      const pre: typeof preSolveUnplaced = [];
      const rest = instances.filter((i) => !committedIds.has(i.requestId));
      const solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre,
        { baseScene, intent, restRelations, captureLayout, ...(lazy ? { lazy } : captureRelations ? { captureRelations } : {}) });
      const placedNow = new Set([...solved.result.placed.map((i) => i.id), ...committedIds]);
      const status = solved.result.status;
      const lostItem = [...todayPlaced].some((id) => !placedNow.has(id));
      const failure = status === 'BASELINE_BLOCKED' || status === 'INVALID_INPUT' ? `REST_SOLVE_${status}` : lostItem ? 'REST_ITEM_UNPLACED' : undefined;
      return { solved, committedIds, pre, placedNow, failure };
    };
    const relaxedRules = input.mode === 'FULL_ROOM' ? activeGeneratorRuleIds(plan.record.group) : [];
    const preExcluded = new Set([...preSolveUnplaced, ...todayPre].map((u) => u.itemId));
    /** AI-33 Phase 3 (P10): the pool entry of one generated FULL_ROOM candidate (what the loop below returns had it committed it). */
    const fullRoomEntry = (origin: string, rank: number, c: { solved: SolvedArrangement; committedIds: Set<string>; pre: PreUnplaced[] }, record: SeatingRecord = plan.record): PoolEntry => ({
      origin, route: 'full-room', rank, solved: c.solved, pre: [...c.pre], committedIds: [...c.committedIds],
      materialise: () => ({ ...c.solved, committedIds: [...c.committedIds], seating: { ...record, ...committedCandidateFields(record, rank, c.committedIds), committedRank: rank, attempts: [...attempts] } }),
    });
    // Experimental only: every try is also a lazy candidate (the pool skips ranks already solved).
    if (pool?.mode === 'experimental') {
      for (const t of tries) {
        pool.addLazy(`full-room:gen:${t.rank}`, 'full-room', t.rank, async (ctx) => {
          const c = await solveCandidate(t.items, plan.record.intent, relaxedRules.length ? {} : undefined, undefined, { replay: restReplay, note: (reason) => ctx.note(reason) });
          return c.failure ? undefined : fullRoomEntry(`full-room:gen:${t.rank}`, t.rank, c);
        });
      }
    }
    for (const { rank, items } of tries) {
      const restRelations = relaxedRules.length ? {} : undefined;
      let chosen = await solveCandidate(items, plan.record.intent, restRelations);
      if (chosen.failure) {
        attempts.push({ rank, reason: chosen.failure });
        continue;
      }
      pool?.add(fullRoomEntry(`full-room:gen:${rank}`, rank, chosen));
      const chosenQuality = quality.ofResult(chosen.solved);
      quality.record('full-room', rank, chosenQuality, quality.fails(chosenQuality) ? { action: 'rejected' } : {});
      if (quality.fails(chosenQuality)) {
        attempts.push({ rank, reason: 'QUALITY_FLOOR' });
        belowFloor.push({ report: chosenQuality!, value: { solved: chosen.solved, committedIds: chosen.committedIds, pre: chosen.pre, rank } });
        continue;
      }
      let record = plan.record;
      let committedRank = rank;
      // Solver-unplaced items from today's solve can still fit after changing the generated group.
      const timeForRetry = runner.timeLeftMs() >= Math.max(this.options.repairMinMs, this.solveReserveMs());
      const missing = relaxedRules.length > 0 && timeForRetry && chosen.placedNow.size < instances.length && instances.some((i) =>
        !chosen.placedNow.has(i.requestId) && !preExcluded.has(i.requestId) && !isCodePlaced(i.category));
      const relaxed = missing ? planSeatingGroup({ ...planArgs, relaxDesignRules: true }) : undefined;
      if (relaxed?.committed) {
        let layout: LayoutCapture | undefined;
        const retry = await solveCandidate(relaxed.committed, relaxed.record.intent, restRelations, (capture) => { layout = capture; })
          .catch(() => { pipelineLogger.warn({ code: 'AI_RULE_RELAXATION_REST_SOLVE_FAILED' }); });
        if (retry && !retry.failure) {
          pool?.add(fullRoomEntry(`full-room:relaxed:${rank}`, 1, retry, { ...relaxed.record, relaxedRules, notes: [...(relaxed.record.notes ?? []), 'RULES_RELAXED_FOR_ITEM'] }));
        }
        if (retry && !retry.failure && retry.placedNow.size > chosen.placedNow.size && !quality.fails(quality.ofResult(retry.solved))) {
          chosen = retry;
          committedRank = 1;
          record = { ...relaxed.record, relaxedRules, notes: [...(relaxed.record.notes ?? []), 'RULES_RELAXED_FOR_ITEM'] };
          attempts.push({ rank, reason: 'REST_ITEM_UNPLACED' });
          if (layout) {
            try { this.ports.observe?.layout?.(layout); } catch { /* an observer never fails a proposal */ }
          }
        }
      }
      attempts.push({ rank: committedRank });
      preSolveUnplaced.push(...chosen.pre);
      return { ...chosen.solved, committedIds: [...chosen.committedIds], seating: { ...record, ...committedCandidateFields(record, committedRank, chosen.committedIds), committedRank, attempts } };
    }
    // AI-32 (active only): no candidate passed the functional floor; FULL_ROOM has no input group, so the least bad of today and them ships.
    if (belowFloor.length) {
      const todayQuality = quality.ofResult(today);
      const best = leastBad<(typeof belowFloor)[number]['value'] | null>([...(todayQuality ? [{ report: todayQuality, value: null }] : []), ...belowFloor]);
      if (best?.value) {
        const { solved, committedIds, pre, rank } = best.value;
        quality.record('full-room', rank, best.report, { action: 'least-bad' });
        attempts.push({ rank });
        preSolveUnplaced.push(...pre);
        return { ...solved, committedIds: [...committedIds], seating: { ...plan.record, ...committedCandidateFields(plan.record, rank, committedIds), committedRank: rank, attempts,
          notes: [...(plan.record.notes ?? []), 'QUALITY_FLOOR_LEAST_BAD'] } };
      }
    }
    const reason = attempts[0]!.reason!;
    return fallback(reason, { ...plan.record, outcome: 'FALLBACK', reasons: [reason], fallbackReason: reason, tvWallKept: undefined, committedIds: undefined, attempts });
  }

  private async arrangeMixedKitchen(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[], today: SolvedArrangement, todayPre: PreUnplaced[], quality: QualityRun,
  ): Promise<SolvedArrangement | undefined> {
    const requested = input.seatingIntent ?? 'auto';
    const excluded = new Set(todayPre.map((i) => i.itemId));
    const eligible = instances.filter((i) => !excluded.has(i.requestId));
    const plans = mixedKitchenPlans({
      room: input.room, working: input.working, products: catalog.dims, fixtures: catalog.fixtures,
      requests: eligible.map((i) => ({ itemId: i.requestId, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion,
        anchor: i.primaryAnchor, ...importanceOfInstance(i) })),
      requested, rearrangeOnly: true, allowMoveManual: false, generator: true, ...contextField(input, brief),
    });
    if (!plans?.pairs.length) return;

    const attempts: NonNullable<SeatingRecord['attempts']> = [];
    const fixedIds = new Set(input.working.items.map((i) => i.id));
    const required = new Set([...eligible.map((i) => i.requestId), ...today.result.placed.map((i) => i.id)]);
    for (const pair of plans.pairs.slice(0, MAX_SEATING_ATTEMPTS)) {
      if (runner.timeLeftMs() < Math.max(this.options.repairMinMs, this.solveReserveMs())) return;
      const committedIds = new Set(pair.items.map((i) => i.id));
      const baseScene = withVirtual(input.working, pair.items);
      const committedRows = pair.items.map((item, n) => ({ alias: `e${fixed.length + n + 1}`, item }));
      const rest = instances.filter((i) => !committedIds.has(i.requestId));
      const pre: PreUnplaced[] = [];
      let layout: LayoutCapture | undefined;
      const solved = await this.arrangeAndSolveCore(runner, input, rest, [...fixed, ...committedRows], catalog, brief, pre, {
        baseScene, intent: pair.intent, captureLayout: (capture) => { layout = capture; },
      }).catch(() => { pipelineLogger.warn({ code: 'AI_MIXED_KITCHEN_REST_SOLVE_FAILED' }); });
      const attempt = { rank: pair.rank, firstGroup: pair.firstGroup, score: pair.score };
      if (!solved) {
        attempts.push({ ...attempt, reason: 'REST_SOLVE_FAILED' });
        break;
      }
      const result = solved.result;
      const placed = new Set(result.scene.items.map((i) => i.id));
      if (result.status === 'INVALID_INPUT' || result.status === 'BASELINE_BLOCKED'
        || result.validation.issues.some((i) => i.severity === 'BLOCK') || result.unreachableOpeningIds.length) {
        attempts.push({ ...attempt, reason: 'REST_VALIDATION_FAILED' });
        continue;
      }
      if ([...required].some((id) => !placed.has(id))) {
        attempts.push({ ...attempt, reason: 'REST_ITEM_UNPLACED' });
        continue;
      }
      // AI-33 Phase 3 (P11): a valid rest-solve that placed every required item is a candidate, whatever the zone / floor checks decide.
      quality.pool?.add({ origin: `kitchen:pair:${pair.rank}`, route: 'kitchen', rank: pair.rank, solved, pre: [...pre], committedIds: [...committedIds] });
      if (!plans.allowed(result.scene.items.filter((i) => !fixedIds.has(i.id)))) {
        attempts.push({ ...attempt, reason: 'KITCHEN_WORK_ZONE' });
        continue;
      }
      // AI-32: the functional quality floor (active only); `undefined` after the loop returns to the one-group path as before.
      const report = quality.ofResult(solved);
      quality.record('kitchen', pair.rank, report, quality.fails(report) ? { action: 'rejected' } : {});
      if (quality.fails(report)) {
        attempts.push({ ...attempt, reason: 'QUALITY_FLOOR' });
        continue;
      }
      attempts.push(attempt);
      preSolveUnplaced.push(...pre);
      if (layout) {
        try { this.ports.observe?.layout?.(layout); } catch { /* an observer never fails a proposal */ }
      }
      return { ...solved, committedIds: [...committedIds], seating: {
        flag: true, requested, intent: pair.intent, outcome: 'COMMITTED', group: 'mixed', reasons: [],
        committedIds: [...committedIds].sort(), committedRank: pair.rank, attempts, groups: pair.groups, mixedOrderScores: plans.orderScores,
      } };
    }
  }

  private async arrangeAndSolveCore(
    runner: StageRunner, input: PipelineInput, instances: Instance[], fixed: ReturnType<typeof existingAliases>, catalog: CatalogSnapshot,
    brief: Brief | null, preSolveUnplaced: PreUnplaced[],
    seating?: {
      baseScene?: SceneDocument; intent?: 'tv' | 'conversation'; ghostFixOnly?: boolean;
      restRelations?: { cached?: RestRelations }; captureLayout?: (layout: LayoutCapture) => void;
      /** AI-33 review fix: a pool lazy solve (no paid call: no repair, relations replayed or the solve is dropped). */
      lazy?: LazySolveOptions;
      /** AI-33 review fix (experimental eager rest-solves): receives a fresh relations answer, for lazy replay. Never changes this solve. */
      captureRelations?: (relations: RestRelations) => void;
    },
  ): Promise<SolvedArrangement> {
    const { room } = input;
    const zones = serverZones(room);
    const openings = openingAliases(room);
    // AI-07 E6c: curtains and spots are placed by code (decided by category, moved items too); A5 never sees them.
    const codePlaced = instances.filter((i) => isCodePlaced(i.category));
    const code = codeRelations(
      codePlaced.map((i) => ({ alias: i.alias, category: i.category, width: i.sizeM[0] })), room,
      { ...input.working, items: fixed.map((f) => f.item) }, new Set(zones.map((z) => z.id)),
      (productId) => {
        const d = catalog.dims.get(productId);
        return d && CURTAIN_CATEGORIES.has(d.categorySlug ?? '') ? d.width : null;
      },
      input.curtainLayersEnabled === true,
    );
    // Curtains beyond the windows' capacity are never sent to the solver (review M1): one honest `WINDOW_FULL` each.
    const full = new Set(code.full);
    for (const inst of instances.filter((i) => full.has(i.alias))) {
      preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'WINDOW_FULL', issueCodes: [] });
    }
    instances = instances.filter((i) => !full.has(i.alias));
    // AI-19 B (review 3): hosts only ever leave in the density drop, so a stool hostless now stays hostless: leave it out before the
    // density check, where it would otherwise take floor capacity and push a real item out as `ROOM_FULL`. A second pass after the
    // drop catches stools whose host the drop removed.
    const roomCategories = new Set(input.working.items.map((it) => itemDims(it, catalog.dims)?.categorySlug ?? ''));
    const hostlessEarly = stoolsWithoutHost(instances, roomCategories);
    for (const inst of instances.filter((i) => hostlessEarly.has(i.requestId))) {
      preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'HOST_MISSING', issueCodes: [] });
    }
    instances = instances.filter((i) => !hostlessEarly.has(i.requestId));
    // AI-07 E9e (spec 5 E9e, R10/R11): above the room type's density cap the lowest-ranked instances are dropped here, before A5
    // sees them (no relation can reference them), as honest `ROOM_FULL` (not repairable, no extra warning, priced nowhere).
    // AI-07 E9g (review finding 6): with a bed, a headboard the user neither pinned nor moved ranks lowest and is never kept here,
    // so its footprint cannot push another item out as `ROOM_FULL`.
    const roomHasBed = input.working.items.some((it) => BED_CATEGORIES.has(itemDims(it, catalog.dims)?.categorySlug ?? ''));
    const yields = (i: Instance, hasBed: boolean) => hasBed && i.category === HEADBOARD_CATEGORY && !i.userPinned && !i.moved;
    const plannedBed = roomHasBed || instances.some((i) => BED_CATEGORIES.has(i.category));
    const crowd = densityDrops(
      room, { ...input.working, items: fixed.map((f) => f.item) }, catalog.dims,
      instances.map((i) => yields(i, plannedBed)
        ? { id: i.requestId, productId: i.productId, anchor: i.primaryAnchor, priority: 0, instance: i.instance, keep: false }
        : { id: i.requestId, productId: i.productId, anchor: i.moved ? i.moved.anchor : i.primaryAnchor, priority: i.priority, instance: i.instance, keep: i.keep || !!i.moved }),
      densityCapFor(brief?.roomType),
    );
    try {
      this.ports.observe?.density?.({ before: crowd.before, after: crowd.after, cap: crowd.cap, dropped: crowd.dropped.length });
    } catch { /* an observer never fails a proposal */ }
    // Code relations were computed above for the code-placed instances (curtains, spots). They take no floor and are never group
    // members, so the drop cannot remove one (review finding 9); a future code-placed floor category must filter `code.relations`.
    const roomFull = new Set(crowd.dropped);
    // AI-07 E9g (owner decision 6a, review findings 1, 2, 4): the catalogue beds carry their own headboard and stand flush to the
    // wall, so a separate one only floats. With a bed that survived the density drop (an instance, or any existing item of the
    // whole working scene, not the 40-capped `fixed` list; a moved bed is also an instance), a headboard the user neither pinned
    // nor moved leaves as honest `BED_HAS_HEADBOARD`, like `ROOM_FULL`; also when the drop itself took it (verification 2: the
    // bed is the real reason). Accepted residual: a bed the solver later leaves unplaced does not bring it back.
    const hasBed = roomHasBed || instances.some((i) => !roomFull.has(i.requestId) && BED_CATEGORIES.has(i.category));
    for (const inst of instances.filter((i) => roomFull.has(i.requestId))) {
      const reason: UnplacedCode = yields(inst, hasBed) ? 'BED_HAS_HEADBOARD' : 'ROOM_FULL';
      preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason, issueCodes: [] });
    }
    instances = instances.filter((i) => !roomFull.has(i.requestId));
    const headboards = new Set(instances.filter((i) => yields(i, hasBed)).map((i) => i.requestId));
    for (const inst of instances.filter((i) => headboards.has(i.requestId))) {
      preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'BED_HAS_HEADBOARD', issueCodes: [] });
    }
    instances = instances.filter((i) => !headboards.has(i.requestId));
    // AI-19 B: bar stools without a counter, island or bar table (none survived, none in the room) leave as honest `HOST_MISSING`,
    // like `BED_HAS_HEADBOARD`: never sent to A5 or the solver, priced nowhere.
    const hostless = stoolsWithoutHost(instances, roomCategories);
    for (const inst of instances.filter((i) => hostless.has(i.requestId))) {
      preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'HOST_MISSING', issueCodes: [] });
    }
    instances = instances.filter((i) => !hostless.has(i.requestId));
    const codeIds = new Set(codePlaced.map((i) => i.requestId));
    const a5Instances = instances.filter((i) => !isCodePlaced(i.category));
    const sets: TolerantSets = {
      items: new Set(a5Instances.map((i) => i.alias)),
      refs: new Set([...a5Instances.map((i) => i.alias), ...fixed.map((f) => f.alias)]),
      openings: new Set(openings.map((o) => o.alias)),
      windowAliases: new Set(openings.filter((o) => o.type === 'WINDOW' && o.wallIndex !== null).map((o) => o.alias)),
      zones: new Set(zones.map((z) => z.id)),
      wallCount: room.floorPolygon.length,
      anchors: new Map(a5Instances.map((i) => [i.alias, i.allowedAnchors])),
      curtains: new Set(a5Instances.filter((i) => CURTAIN_CATEGORIES.has(i.category)).map((i) => i.alias)),
    };
    const map = {
      alias: new Map<string, string>([...instances.map((i) => [i.alias, i.requestId] as const), ...fixed.map((f) => [f.alias, f.item.id] as const)]),
      opening: new Map(openings.map((o) => [o.alias, o.id])),
      zone: new Map(zones.map((z) => [z.id, z.polygon])),
    };
    // AI-31 D3 (env AI_RELATIONS_CONTEXT only): a moved item's row also says where it stands now; flag off = the row is unchanged.
    const poseContext = relationsContextEnabled();
    const rows: RelationItemRow[] = a5Instances.map((i) => ({
      alias: i.alias, slot: i.slotId, category: i.category, anchor: i.primaryAnchor, allowedAnchors: i.allowedAnchors, sizeM: i.sizeM.map((v) => Math.round(v * 100) / 100),
      ...(poseContext && i.moved ? { now: currentPoseRow(i.moved, catalog.dims, room) } : {}),
    }));

    // AI-07 E6b: one bad relation costs that relation (or a field of it); only a mostly unusable answer uses the retry budget.
    const aliasOfRequest = new Map(instances.map((i) => [i.requestId, i.alias]));
    const build = (rels: readonly RelationAlias[]) => this.translate(rels, instances, map, code.relations);
    // AI-07 E10c: one or two items accept whatever survives (a5MinUsableShare); a missing item is defaulted to bare by `translate`.
    const a5Parser = relationsParserTolerant(sets, { minUsableShare: (input.roomCompleteness === true && input.mode === 'FULL_ROOM' ? a5MinUsableShareTolerant : a5MinUsableShare)(sets.items.size), max: 64 });
    let usable = 0; // of the last parse the runner accepted (the parser's own count, before `conformRelations`)
    const completeRun = input.roomCompleteness === true && input.mode === 'FULL_ROOM';
    const lenientParser = completeRun ? relationsParserTolerant(sets, { minUsableShare: 0, max: 64 }) : undefined;
    const mainSeat = a5Instances.find((i) => ['kanepe', 'moduler-kanepe'].includes(i.category)) ?? a5Instances.find((i) => ['berjer', 'koltuk', 'armut-koltuk'].includes(i.category));
    const parse = (json: unknown): RelationsParse => {
      // RD-4: an unusable answer is salvaged instead of paid for again when the main seating piece kept a valid relation.
      let raw: RelationsParse;
      if (lenientParser) {
        const out = parseWithSalvage(json, a5Parser, lenientParser, mainSeat?.alias);
        raw = out.parsed;
        if (out.salvaged) { const rec = this.completenessRecords.get(input); if (rec) rec.relationsSalvaged = (rec.relationsSalvaged ?? 0) + 1; }
      } else raw = a5Parser(json);
      usable = usableRelations(raw);
      return conformRelations(raw, build, aliasOfRequest);
    };
    const isTargeted = input.mode === 'PLACE_ONLY' && input.allowMoveManual && !!targetedMoveIds(input.working.items, input.moveItemIds);
    const requestText = input.userRequest ?? input.brief;
    const a5Intent = isTargeted ? authoritativeIntentOf(input, intentSafetyOf(input).prohibitions) : undefined;
    const authoritativePrompt = a5Intent
      ? intentPromptOf(a5Intent, new Map([...map.alias].map(([alias, id]) => [id, alias])))
      : undefined;
    const prefix = relationsPrefixFor(seating?.intent, { currentPose: poseContext && rows.some((r) => r.now) })
      + (authoritativePrompt ? `\n${AUTHORITATIVE_INTENT_LINE}` : '');
    const reference = isTargeted ? targetedReference(input, instances, fixed, catalog) : null;
    // S1.2.1: a between request names two fixed references by their request-local aliases (a single reference keeps the one-line note).
    const betweenRefs = isTargeted ? (input.moveReferenceItemIds ?? []).flatMap((id) => fixed.filter((f) => f.item.id === id).map((f) => f.alias)) : [];
    const movedAliases = instances.filter((i) => i.moved).map((i) => i.alias);
    const targetedBriefOf = () => betweenRefs.length === 2
      ? `${targetedBriefNote(input.brief, movedAliases, null)}\n${betweenBriefNote(movedAliases, betweenRefs[0]!, betweenRefs[1]!)}`
      : targetedBriefNote(input.brief, movedAliases, reference);
    // A between brief with fewer than two resolved references asks the user; the missing one is never invented, and A5 is not paid for.
    // S1.4: a canonical destination is AUTHORITATIVE for its targets on this (A5) path: no regex "missing / contradictory clause" check reads
    // the brief against it (the veto below can still stop it), A5 never overrides, repairs or neutralises it.
    const canonicalClauses = isTargeted && input.canonicalDestination?.length ? [...input.canonicalDestination] : undefined;
    const canonicalByAlias = new Map<string, CanonicalDestination[]>();
    const preRecovery = a5Intent && !canonicalClauses ? betweenReferenceCheck(requestText, a5Intent.references) : undefined;
    // FIX-01 Part 6: facing / beside / against_wall / rotate need the targeted executor. This is the legacy (A5) path, so a request that carries one
    // never pays for A5 (the guard below turns it into a recovery; the scene stays unchanged).
    const unavailableKind = canonicalClauses?.some(legacyCannotRealise) === true;
    const messageBase = () => ({
      style: brief?.style ?? [], room: roomSummary(room, { plan: true, opposite: true }), zones: zones.map((z) => ({ id: z.id, rect: z.polygon })),
      fixed: fixed.map((f) => existingItemRow(f, catalog.dims)),
      brief: isTargeted ? targetedBriefOf() : input.brief,
      ...(authoritativePrompt ? { authoritativeIntent: authoritativePrompt } : {}),
    });
    // AI-17b: above the chunk threshold A5 runs as parallel chunks (each <= 20 items, pairs kept together); otherwise unchanged.
    const chunkPlan = a5Instances.length > (this.options.relationsChunkMaxItems ?? CHUNK_MAX_ITEMS)
      ? planRelationChunks(rows.map((r) => ({ alias: r.alias, slotId: r.slot, category: r.category })), { maxItems: this.options.relationsChunkMaxItems ?? CHUNK_MAX_ITEMS })
      : null;
    let chunkExtras: { chunks?: RelationChunkStats[]; foreign?: number; splitClosures?: number; cycleBreaks?: number } = {};
    let a5: RelationsParse;
    // The speculative solve can reuse A5 when the same requests and fixed items still have the same aliases.
    const restRelations = seating?.restRelations;
    const lazy = seating?.lazy;
    const aliases = restRelations || lazy || seating?.captureRelations ? JSON.stringify([...map.alias]) : undefined;
    // A lazy solve replays an eager solve's answer with the same aliases (the speculative-solve reuse rule above).
    const cached = restRelations?.cached ?? lazy?.replay.find((r) => r.aliases === aliases);
    const replay = cached && cached.aliases === aliases;
    if (replay) {
      a5 = cached.parsed;
    } else if (preRecovery || unavailableKind) {
      a5 = { relations: [], dropped: [], trimmed: [], forgotten: [], nullItemDrops: 0, bare: 0 };
    } else if (a5Instances.length === 0) {
      // With only code-placed items left there is nothing to ask (an `items: []` request could not satisfy `min(1)`; review M2a).
      a5 = { relations: [], dropped: [], trimmed: [], forgotten: [], nullItemDrops: 0, bare: 0 };
    } else if (lazy) {
      // AI-33 review fix: a lazy solve never pays for a relations call; without a replayable answer it is dropped.
      lazy.note('RELATIONS_UNCACHED');
      throw new LazyPaidCallError();
    } else if (!chunkPlan || chunkPlan.chunks.length < 2) {
      a5 = await runner.run({
        feature: 'relations', effort: 'low', firstMaxTokens: 4096, retryMaxTokens: 6144, retryEffort: 'low', typicalInputTokens: 3200 + (poseContext ? 20 * rows.filter((r) => r.now).length : 0),
        // AI-17 (rev 2 item 2): the solve after A5 keeps its own time; A5 never eats it.
        reserveMs: this.solveReserveMs(),
        systemPrefix: prefix, schema: relationsProvider.schema as Record<string, unknown>,
        messages: relationsMessage({ ...messageBase(), items: rows }),
        parse,
      });
    } else {
      const chunked = await this.relationsInChunks(runner, chunkPlan.chunks, { rows, sets, messageBase: messageBase(), build, aliasOfRequest, prefix });
      a5 = chunked.parse;
      usable = chunked.usable;
      chunkExtras = { chunks: chunked.chunks, foreign: chunked.parse.foreign ?? 0, splitClosures: chunkPlan.splitClosures, cycleBreaks: chunked.cycleBreaks };
    }
    if (restRelations && aliases && !replay) restRelations.cached = { aliases, parsed: a5 };
    if (seating?.captureRelations && aliases && !replay) {
      try { seating.captureRelations({ aliases, parsed: a5 }); } catch { /* a capture never fails a solve */ }
    }
    const byItem = new Map<string, RelationAlias>(a5.relations.map((r) => [r.item, r]));
    // RD-4 (env AI_ROOM_COMPLETENESS=on, FULL_ROOM): a standing lamp without an anchor goes beside the main seating piece (else against a wall).
    if (input.mode === 'FULL_ROOM' && input.roomCompleteness === true) {
      const isLamp = (i: Instance) => i.category === 'lambader' || catalog.dims.get(i.productId)?.fixtureType === 'FLOOR_LAMP';
      const defaults = lampDefaults({
        lamps: a5Instances.filter(isLamp).map((i) => i.alias),
        seating: [...a5Instances.map((i) => ({ alias: i.alias, category: i.category })), ...fixed.map((f) => ({ alias: f.alias, category: existingItemRow(f, catalog.dims).category }))],
        relations: byItem, room, zones: new Map(zones.map((z) => [z.id, z.polygon])),
      });
      for (const [alias, relation] of defaults) byItem.set(alias, relation);
      // RD-4: items the answer forgot get deterministic relations (wall furniture and decor against a free wall, a rug under the seating group).
      const category = (i: Instance) => i.category;
      const placeable = [...a5Instances.map((i) => ({ alias: i.alias, category: category(i) })), ...fixed.map((f) => ({ alias: f.alias, category: existingItemRow(f, catalog.dims).category }))];
      const absent = a5Instances.filter((i) => !byItem.has(i.alias) || Object.keys(byItem.get(i.alias)!).length <= 1).map((i) => ({ alias: i.alias, category: i.category }));
      const rest = forgottenDefaults({ items: absent, all: placeable, relations: byItem, room });
      for (const [alias, relation] of rest) byItem.set(alias, relation);
      const rec = this.completenessRecords.get(input);
      if (rec) rec.relationsDefaulted += defaults.size + rest.size;
    }
    // S1.2 / S1.2.1 / S1.3 semantic safety (documented in intent-safety.ts `assessTargetedIntent`): the brief is read by a clause-aware analyser.
    //  - a model clause that does what the brief forbids ("do not move it closer" answered with closer), a self-contradicting brief or an
    //    ambiguous one is NOT obeyed and NOT silently dropped: `intentSafetyOf(input).recovery` is set (the response reports
    //    `recovery_needed`), the relation becomes bare and the objective holds every target still (the scene is preserved);
    //  - S1.3: the analyser never ADDS a clause. A moved item whose A5 answer carries no clause (and no structured destination hint) is a
    //    MISSING_DESTINATION recovery; what the old fallback would have suggested is only traced (`suggestedIntent`).
    const safety = isTargeted ? primeIntentSafety(input, requestText) : undefined;
    // S1.3: a structured follow-up hint is explicit authorisation: it becomes the target's destination clause (replacing the model's positional
    // hints; the user's numbers stay the model's, so a brief with a number and unit keeps the model's clause). With no hint and no model clause the
    // assessment answers MISSING_DESTINATION: nothing is moved on the strength of a phrase.
    const hasQuantity = isTargeted && quantitiesOfBrief(requestText).length > 0;
    const hintClause = isTargeted && !canonicalClauses && input.destinationHint && !hasQuantity
      ? destinationClauseOf(input.destinationHint, (itemId) => fixed.find((f) => f.item.id === itemId)?.alias) : undefined;
    if (safety && !canonicalClauses && input.destinationHint && !hasQuantity && !hintClause) {
      safety.recovery ??= { reason: 'MISSING_REFERENCE', detail: 'the follow-up reference is not a fixed item of the design' };
    }
    if (safety && canonicalClauses) {
      if (canonicalClauses.some(legacyCannotRealise)) {
        // FIX-01 Part 5: facing / beside / against_wall / rotate are realised only by the targeted executor. This is the A5 / legacy path
        // (executor off, request not eligible, or the executor failed): it cannot realise them, so nothing moves and the user is told.
        safety.recovery ??= { reason: 'MOVE_UNAVAILABLE', detail: 'this kind of move is not available on this path' };
      } else if (canonicalClauses.some((c) => c.kind === 'between' && c.referenceId === c.otherReferenceId)) {
        safety.recovery ??= { reason: 'MISSING_REFERENCE', detail: 'between needs two different references' };
      } else if (!canonicalReferenceIds(canonicalClauses).every((id) => fixed.some((f) => f.item.id === id))) {
        safety.recovery ??= { reason: 'MISSING_REFERENCE', detail: 'a destination reference is not a fixed item of the design' };
      } else {
        const veto = canonicalVeto({ userRequest: requestText, destination: canonicalClauses, keepItemIds: input.keepItemIds });
        if (veto) safety.recovery ??= veto as SafetyRecovery;
      }
    }
    if (safety) {
      const dropped: { itemId: string; fields: string[] }[] = [];
      for (const inst of a5Instances) {
        if (!input.moveItemIds?.includes(inst.requestId)) continue;
        const own = byItem.get(inst.alias) ?? { item: inst.alias };
        if (canonicalClauses) {
          if (safety.recovery) { byItem.set(inst.alias, { item: inst.alias }); continue; }
          // The canonical clause replaces A5's destination. A5's positional extras (zone, beside, ...) stay only when they do not make the
          // canonical request less satisfiable than it is alone (`evaluateDestination` over the executor's own candidate set); else they are dropped.
          const { item: _item, destination: _destination, ...extras } = own as RelationAlias & Record<string, unknown>;
          const extraFields = Object.keys(extras).filter((k) => (A5_EXTRA_FIELDS as readonly string[]).includes(k));
          let kept: Record<string, unknown> = extras;
          if (extraFields.length) {
            const built = this.translate([{ item: inst.alias, ...extras } as RelationAlias], [inst], map);
            const { item: _builtItem, ...ids } = (built.relations.items[0] ?? { item: inst.requestId }) as Record<string, unknown>;
            const compatible = canonicalExtrasCompatible({
              room, products: catalog.dims, baseline: input.working, itemId: inst.requestId, clauses: canonicalClauses, extras: ids as never,
              zones: built.relations.zones as { id: string; polygon: [number, number][] }[], ...(input.viewHeadingRad !== undefined ? { viewHeadingRad: input.viewHeadingRad } : {}),
            });
            if (!compatible) {
              kept = Object.fromEntries(Object.entries(extras).filter(([k]) => !(A5_EXTRA_FIELDS as readonly string[]).includes(k)));
              dropped.push({ itemId: inst.requestId, fields: extraFields });
            }
          }
          byItem.set(inst.alias, { item: inst.alias, ...kept, destination: canonicalClauses } as RelationAlias);
          canonicalByAlias.set(inst.alias, canonicalClauses);
          continue;
        }
        const modelRelation = hintClause ? withDestination(own, hintClause) : own;
        const assessed = assessTargetedIntent({ brief: requestText, modelRelation, reference, scopedKeep: !!input.keepItemIds?.length, requireClause: !preRecovery });
        if (assessed.recovery) {
          safety.recovery ??= assessed.recovery;
          byItem.set(inst.alias, assessed.relation);
        } else if (hintClause) {
          byItem.set(inst.alias, assessed.relation);
        }
        if (assessed.suggested) {
          const notes = this.fallbackNotes(input);
          if (!notes.some((n) => n.itemId === inst.requestId)) notes.push({ itemId: inst.requestId, fallback: assessed.suggested });
        }
      }
      if (dropped.length) {
        const record = this.executorRecords.get(input) ?? { applied: false, trace: { mode: targetedExecutorMode(), eligible: false } as ExecutorTrace };
        record.trace.extrasDropped = dropped;
        this.executorRecords.set(input, record);
      }
    }
    // S1.2.1 semantic completeness (schema-valid is not enough): a numeric movement must carry its distance, a between request must
    // name both resolved references. A gap is a recovery (scene kept, user asked), never a clause the server makes up.
    if (isTargeted) {
      const movedInstances = a5Instances.filter((i) => input.moveItemIds?.includes(i.requestId));
      const clausesOf = movedInstances.map((i) => byItem.get(i.alias)?.destination);
      const missing: string[] = [];
      let own: IntentRecovery | undefined = preRecovery;
      if (!own && !canonicalClauses) own = numericMovementCheck(requestText, clausesOf);
      if (!own && !canonicalClauses && betweenRefs.length === 2) {
        const gaps = clausesOf.map((c) => betweenAnswerCheck(c, [betweenRefs[0]!, betweenRefs[1]!])).filter((g): g is IntentRecovery => !!g);
        if (movedInstances.length > 0 && gaps.length === movedInstances.length) own = gaps[0];
      }
      if (own) missing.push(own.reason);
      this.semanticRecords.set(input, semanticReportOf(own, missing));
      // The moved items' relations are made bare so the solver does not chase an answer that is being discarded; the final lock restores them.
      if (own) for (const inst of movedInstances) byItem.set(inst.alias, { item: inst.alias });
    }
    const logs: RelationsParse[] = [a5];
    try {
      if (!replay) this.ports.observe?.relations?.({
        a5Items: a5Instances.length, dropped: a5.dropped.length, trimmed: new Set(a5.trimmed.map((t) => t.item)).size, forgotten: a5.forgotten.length,
        nullItemDrops: a5.nullItemDrops, bare: a5.bare, belowFloor: a5Instances.length > 0 && usable < Math.ceil(a5Instances.length * 0.5) ? 1 : 0,
        ...chunkExtras,
      });
    } catch { /* an observer never fails a proposal */ }

    // S1.5: a later solve (repair, neutralise) may replace the current best only if every authoritative requirement the current best
    // verifiably satisfies stays satisfied. Use the same initial predicates for both scenes, including legacy translations.
    const keepsAuthoritative = (current: { result: LayoutResult; solverInput: LayoutInput }, next: { result: LayoutResult }): boolean => {
      if (!a5Intent) return true;
      const legacy = canonicalClauses ? undefined : LayoutRelationsSchema.safeParse(current.solverInput.relations);
      const ctx = { intent: a5Intent, baseline: input.working, room, products: catalog.dims,
        viewHeadingRad: input.viewHeadingRad, legacy: legacy?.success ? legacy.data : undefined };
      return preservesVerifiedRequirements(verifyAuthoritativeIntent({ ...ctx, scene: current.result.scene }), verifyAuthoritativeIntent({ ...ctx, scene: next.result.scene }));
    };
    const solve = async (rels: ReadonlyMap<string, RelationAlias>, exclude: ReadonlySet<string> = new Set()) => {
      const built = this.translate([...rels.values()], instances.filter((i) => !exclude.has(i.alias)), map, code.relations);
      for (const bad of built.notAllowed) {
        if (!preSolveUnplaced.some((u) => u.itemId === bad.requestId)) {
          preSolveUnplaced.push({ slotId: bad.slotId, itemId: bad.requestId, category: bad.category, reason: 'ANCHOR_NOT_ALLOWED', issueCodes: [] });
        }
      }
      const solverInput: LayoutInput = {
        room, scene: seating?.baseScene ?? input.working, products: catalog.dims, fixtures: catalog.fixtures, requests: built.requests,
        relations: built.relations, allowMoveManual: input.mode === 'PLACE_ONLY' && input.allowMoveManual, deviceTier: 'touch',
        ...(seating ? { dropMovedGhosts: true } : {}),
        ...contextField(input, brief),
      };
      const timed = async (layoutInput: LayoutInput) => {
        const started = this.clock.now();
        const result = await this.ports.layout.run(layoutInput);
        if (input.roomCompleteness === true && input.mode === 'FULL_ROOM') this.layoutRecords.set(input, [...(this.layoutRecords.get(input) ?? []), result]);
        return { solverInput: layoutInput, result, solveMs: this.clock.now() - started };
      };
      const plain = await timed(solverInput);
      // AI-16 A (rev 2 item 7): the seat-TV pair check on the translated relations of every solve (first, repair-merged, neutral),
      // in code, before the solver; `solveLayout` itself never rewrites a model field. Moved instances are never edited. With a
      // re-target both inputs are solved and the re-targeted one is kept only when every changed pair ends inside the viewing band
      // facing its TV (`viewingOf`) and the model's own does not place more (`keepLayoutSolve`: more placed items, never fewer
      // essentials), so the pair rule can never cost an item or leave a seat turned away. The kept input is what the eval captures.
      // AI-18 EXT (rev 2 item 6): then a wall-less seat the kept solve left outside the band floats in front of its TV (one more
      // solve, kept only when every change is in the band, nothing placed or essential is lost and group cohesion improves);
      // `retargetSeats` holds both rules (shared with the eval seat metrics).
      // Review fix 3: an extra solve is skipped when less than `repairMinMs` is left (the optional repair's own floor), and
      // `solveMs` is the wall time of the kept solve only (as `LayoutCapture` says), not of all. AI-17 (rev 2 item 2): nor with
      // less than one solve reserve left.
      const parsed = LayoutRelationsSchema.safeParse(built.relations);
      const chosen = await retargetSeats(plain, parsed.success ? parsed.data : undefined, {
        solve: timed,
        canSolve: () => runner.timeLeftMs() >= Math.max(this.options.repairMinMs, this.solveReserveMs()),
        keep: (next, current) => keepLayoutSolve(next, current),
        locked: new Set(instances.filter((i) => i.moved).map((i) => i.requestId)),
      });
      return { ...chosen, built };
    };
    // A code relation that still yields a relation error (review M2e) is never neutralised (`{ item }` would hang a curtain on an
    // arbitrary wall without a rail): that item leaves every later solve and stays unplaced with its error, and the rest is
    // solved again right away, before the repair decision, so the model items keep their repair chance (review F3).
    let first = await solve(byItem);
    const broken = new Map<string, { inst: Instance; codes: string[] }>();
    for (const e of first.result.relationErrors) {
      const inst = e.itemId && codeIds.has(e.itemId) ? instances.find((i) => i.requestId === e.itemId) : undefined;
      if (inst) broken.set(inst.alias, { inst, codes: [...(broken.get(inst.alias)?.codes ?? []), e.code] });
    }
    const excluded = new Set(broken.keys());
    if (excluded.size > 0) {
      for (const { inst, codes } of broken.values()) {
        preSolveUnplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'INVALID_RELATION', issueCodes: [...new Set(codes)].slice(0, 6) });
      }
      first = await solve(byItem, excluded);
    }
    let best = first;
    let repairSkipped = false;

    // Code-placed items never ask for a paid repair that cannot help them (review M2b).
    const needsRepair = (r: LayoutResult) =>
      r.unplaced.some((u) => isRepairableReason(u.reason) && !codeIds.has(u.itemId))
      || r.relationErrors.some((e) => !NOT_REPAIRABLE_ERRORS.has(e.code) && !(e.itemId && codeIds.has(e.itemId)));
    if (first.result.status !== 'COMPLETE' && first.result.status !== 'BASELINE_BLOCKED' && needsRepair(first.result)) {
      // AI-17b (rev 2 item 5): the repair keeps the solve reserve too (its own floor plus the reserve must be left).
      const repairSpec = { firstMaxTokens: 2048, typicalInputTokens: 3400, reserveMs: this.solveReserveMs() };
      let patched: RelationsParse | null = null;
      // AI-33 review fix: a pool lazy solve never asks for the paid repair (repairSkipped, noted for the trace).
      if (lazy) lazy.note('REPAIR_DISABLED');
      else if (await runner.canRepair(repairSpec)) {
        const lines = this.repairLines(first.result, a5Instances, byItem);
        // The repair is optional: an empty or fully dropped patch is "no patch", never a failure.
        const repairParser = relationsParserTolerant(sets, { minUsableShare: 0, max: 12 });
        patched = await runner.run({
          feature: 'layout-repair', effort: 'medium', firstMaxTokens: 2048, retryMaxTokens: 3072, typicalInputTokens: 3400, reserveMs: this.solveReserveMs(),
          systemPrefix: repairPrefix + (authoritativePrompt ? `\n${AUTHORITATIVE_INTENT_LINE}` : ''), schema: repairProvider.schema as Record<string, unknown>,
          messages: repairMessage({ lines: lines.failing, related: lines.related, ...(authoritativePrompt ? { authoritativeIntent: authoritativePrompt } : {}) }),
          parse: (json) => conformRelations(repairParser(json), build, aliasOfRequest),
        }, true);
      }
      if (!patched) repairSkipped = true;
      else {
        logs.push(patched);
        const merged = new Map(byItem);
        // A patch entry the parser trimmed down to `{ item }` lost its content: it must not erase the model's first relation.
        const emptied = new Set(patched.trimmed.map((t) => t.item));
        for (const r of patched.relations) {
          if (Object.keys(r).length <= 1 && emptied.has(r.item)) continue;
          const destination = byItem.get(r.item)?.destination;
          // S1.5: a repair patch never touches an item that carries authoritative canonical clauses (neither the clauses nor its positional
          // fields: those passed the extras compatibility check once and must not be re-opened without it). It keeps its first relation.
          if (canonicalByAlias.has(r.item)) continue;
          if (!isTargeted || !input.moveItemIds?.includes(map.alias.get(r.item)!)) {
            merged.set(r.item, destination && !r.destination ? { ...r, destination } : r);
          }
        }
        const check = this.translate([...merged.values()], instances.filter((i) => !excluded.has(i.alias)), map, code.relations);
        if (!LayoutRelationsSchema.safeParse(check.relations).success) repairSkipped = true;
        else {
          const second = await solve(merged, excluded);
          // S1.5: placing more items never justifies regressing a verified authoritative requirement (e.g. a move-plus-add request).
          if (keepLayoutSolve(second, first) && keepsAuthoritative(first, second)) best = second;
        }
      }
    }
    // Still invalid after the repair round: neutralise the offending model relations (pure code) and solve once more.
    if (best.result.status === 'INVALID_INPUT' && best.result.relationErrors.length > 0) {
      const neutral = new Map<string, RelationAlias>(byItem);
      for (const e of best.result.relationErrors) {
        const inst = e.itemId ? a5Instances.find((i) => i.requestId === e.itemId) : undefined;
        if (!inst) continue;
        const canonical = canonicalByAlias.get(inst.alias);
        if (canonical) neutral.set(inst.alias, { item: inst.alias, destination: canonical as SpatialDestination[] });
        else if (!isTargeted || !input.moveItemIds?.includes(inst.requestId)) neutral.set(inst.alias, { item: inst.alias });
      }
      const again = await solve(neutral, excluded);
      if (keepLayoutSolve(again, best, true) && keepsAuthoritative(best, again)) best = again;
    }
    // `best` is final from here on: nothing below may change its input or result in place (the eval corpus captures them).
    try {
      const layout = { input: best.solverInput, result: best.result, solveMs: best.solveMs, operationId: input.operationId };
      if (seating?.captureLayout) seating.captureLayout(layout);
      else this.ports.observe?.layout?.(layout);
    } catch { /* an observer never fails a proposal */ }
    const requestIds = (aliases: Iterable<string | null>) => [...new Set([...aliases].flatMap((a) => (a && map.alias.has(a) ? [map.alias.get(a)!] : [])))];
    return {
      result: best.result, repairSkipped,
      // AI-20a (rule 1): the kept solve's relations, so no suggestion touches an existing item a new item refers to.
      relations: best.solverInput.relations,
      // AI-16 A (rev 2 item 9): the warning follows the final best solve only; the pair ids are the TV and its seat.
      tvRetargeted: [...new Set(best.retargeted.flatMap((c) => [c.tv, c.seat]))],
      // A second object for one item is merged by the parser (no drop); only a field that could not merge is logged, as a trim.
      relationLog: {
        dropped: requestIds(logs.flatMap((l) => l.dropped.map((d) => d.item))),
        trimmed: requestIds(logs.flatMap((l) => l.trimmed.map((t) => t.item))),
      },
    };
  }

  /**
   * AI-17b (spec B3-B5 + rev 2): the relations stage as parallel chunks. Every chunk gets the unchanged prefix and the full request
   * (room, zones, fixed, style, brief) with only its own `items`, plus `part: { rule, others }` naming the other chunks' items, which
   * it may reference but never place; its parser accepts only its own aliases (another chunk's alias as `item` is counted as
   * `foreign`), references every A5 alias and the fixed items, with the usability floor of its own size. A failed chunk leaves its
   * items without a relation (`forgotten`; `translate` places them bare) while the usable share over ALL items still meets
   * `a5MinUsableShare(n)`; otherwise, or when every chunk failed, the proposal fails `RETRIES_EXHAUSTED` as an unusable answer does
   * today. The merged relations pass the cross-chunk cycle breaker before the solve.
   */
  private async relationsInChunks(
    runner: StageRunner, chunks: readonly string[][],
    ctx: {
      rows: readonly RelationItemRow[]; sets: TolerantSets; messageBase: Omit<Parameters<typeof relationsMessage>[0], 'items' | 'part'>;
      build: (rels: readonly RelationAlias[]) => { relations: { items: Record<string, unknown>[] } };
      aliasOfRequest: ReadonlyMap<string, string>;
      prefix: string;
    },
  ): Promise<{ parse: RelationsParse; usable: number; chunks: RelationChunkStats[]; cycleBreaks: number }> {
    const n = ctx.rows.length;
    const usableOf = new Array<number>(chunks.length).fill(0);
    const specs = chunks.map((aliases, ci) => {
      const own = new Set(aliases);
      const items = ctx.rows.filter((r) => own.has(r.alias));
      const others = ctx.rows.filter((r) => !own.has(r.alias)).map((r) => ({ alias: r.alias, category: r.category, anchor: r.anchor, sizeM: r.sizeM }));
      const parser = relationsParserTolerant(
        { ...ctx.sets, items: own, foreign: new Set(others.map((o) => o.alias)) },
        { minUsableShare: a5MinUsableShare(own.size), max: 64 },
      );
      return {
        feature: 'relations' as const, effort: 'low' as const, firstMaxTokens: 4096, retryMaxTokens: 6144, retryEffort: 'low' as const,
        typicalInputTokens: Math.min(5200, Math.max(3200, 2600 + 60 * items.length + 20 * others.length)),
        reserveMs: this.solveReserveMs(),
        systemPrefix: ctx.prefix, schema: relationsProvider.schema as Record<string, unknown>,
        messages: relationsMessage({ ...ctx.messageBase, items, part: { others } }),
        parse: (json: unknown): RelationsParse => {
          const raw = parser(json);
          usableOf[ci] = usableRelations(raw);
          return conformRelations(raw, ctx.build, ctx.aliasOfRequest);
        },
      };
    });
    const group = await runner.runGroup(specs, { reserveMs: this.solveReserveMs() });
    const ok = group.results.map((r, i) => ({ r, i })).filter((x): x is { r: RelationsParse; i: number } => x.r !== null);
    const usable = ok.reduce((sum, x) => sum + usableOf[x.i]!, 0);
    const stats: RelationChunkStats[] = group.calls.map((c, i) => ({
      items: chunks[i]!.length, others: n - chunks[i]!.length, outcome: c.outcome, ms: c.ms, maxTokens: c.maxTokens,
      ...(c.retryReason ? { retryReason: c.retryReason } : {}), ...(c.failReason ? { failReason: c.failReason } : {}),
    }));
    if (ok.length === 0 || usable < Math.ceil(n * a5MinUsableShare(n))) {
      // Review fix 3: the eval sees the chunks of a failed group too (per-chunk times and reasons).
      try {
        this.ports.observe?.relations?.({
          a5Items: n, dropped: ok.reduce((s, x) => s + x.r.dropped.length, 0), trimmed: 0, forgotten: n - ok.reduce((s, x) => s + chunks[x.i]!.length, 0),
          nullItemDrops: 0, bare: 0, belowFloor: 1, chunks: stats, foreign: ok.reduce((s, x) => s + (x.r.foreign ?? 0), 0), splitClosures: 0, cycleBreaks: 0,
        });
      } catch { /* an observer never fails a proposal */ }
      throw new AiProposalFailedException('RETRIES_EXHAUSTED');
    }
    const chunkOf = new Map(chunks.flatMap((aliases, ci) => aliases.map((a) => [a, ci] as const)));
    const broken = breakCrossChunkCycles(ok.flatMap((x) => x.r.relations), chunkOf);
    const failedAliases = group.results.flatMap((r, i) => (r === null ? chunks[i]! : []));
    const parse: RelationsParse = {
      relations: broken.relations,
      dropped: ok.flatMap((x) => x.r.dropped),
      trimmed: [...ok.flatMap((x) => x.r.trimmed), ...broken.trimmed],
      forgotten: [...ok.flatMap((x) => x.r.forgotten), ...failedAliases],
      nullItemDrops: ok.reduce((s, x) => s + x.r.nullItemDrops, 0),
      bare: ok.reduce((s, x) => s + x.r.bare, 0),
      foreign: ok.reduce((s, x) => s + (x.r.foreign ?? 0), 0),
    };
    return { parse, usable, chunks: stats, cycleBreaks: broken.trimmed.length };
  }

  /** Aliases to real ids; the anchor of every request follows from its relation; unusable anchors drop the item. */
  private translate(
    rels: readonly RelationAlias[],
    instances: readonly Instance[],
    map: { alias: Map<string, string>; opening: Map<string, string>; zone: Map<string, [number, number][]> },
    code: ReadonlyMap<string, CodeRelation> = new Map(),
  ) {
    const id = (alias: string) => map.alias.get(alias) ?? alias;
    const byAlias = new Map(rels.map((r) => [r.item, r]));
    const usedZones = new Set<string>();
    const requests: LayoutRequest[] = [];
    const items: Record<string, unknown>[] = [];
    const notAllowed: Instance[] = [];
    for (const inst of instances) {
      const fromCode = code.get(inst.alias);
      if (fromCode) {
        // AI-07 E6c: a server relation in real ids; a curtain hangs on its window (WALL), a spot keeps its own anchor.
        const anchor: AnchorType = fromCode.onWindow ? 'WALL' : inst.moved ? inst.moved.anchor : inst.primaryAnchor;
        if (!inst.allowedAnchors.includes(anchor)) { notAllowed.push(inst); continue; }
        requests.push({ itemId: inst.requestId, productId: inst.productId, variantId: inst.variantId, assetVersion: inst.assetVersion, anchor, ...importanceOfInstance(inst) });
        if (fromCode.zone) usedZones.add(fromCode.zone);
        items.push({ item: inst.requestId, ...fromCode });
        continue;
      }
      const r = byAlias.get(inst.alias);
      const anchor: AnchorType = r?.onSurface ? 'SURFACE' : r?.above ? 'CEILING' : r?.onWindow ? 'WALL' : inst.moved ? inst.moved.anchor : inst.primaryAnchor;
      if (!inst.allowedAnchors.includes(anchor)) { notAllowed.push(inst); continue; }
      requests.push({ itemId: inst.requestId, productId: inst.productId, variantId: inst.variantId, assetVersion: inst.assetVersion, anchor, ...importanceOfInstance(inst) });
      if (!r) { items.push({ item: inst.requestId }); continue; }
      if (r.zone) usedZones.add(r.zone);
      if (r.centeredOn?.type === 'zone') usedZones.add(r.centeredOn.zoneId);
      let centeredOn = r.centeredOn;
      if (centeredOn?.type === 'item') centeredOn = { type: 'item', itemId: id(centeredOn.itemId) };
      if (centeredOn?.type === 'opening') {
        const openingId = map.opening.get(centeredOn.openingId);
        centeredOn = openingId === undefined ? undefined : { type: 'opening', openingId };
      }
      items.push({
        item: inst.requestId,
        ...(r.against ? { against: r.against } : {}),
        ...(centeredOn ? { centeredOn } : {}),
        ...(r.facing ? { facing: id(r.facing) } : {}),
        ...(r.beside ? { beside: { itemId: id(r.beside.itemId), side: r.beside.side, ...(r.beside.gapM !== undefined ? { gapM: r.beside.gapM } : {}) } } : {}),
        ...(r.under ? { under: r.under.map(id) } : {}),
        ...(r.onWindow ? { onWindow: map.opening.get(r.onWindow) ?? r.onWindow } : {}),
        ...(r.above ? { above: id(r.above) } : {}),
        ...(r.onSurface ? { onSurface: id(r.onSurface) } : {}),
        ...(r.zone ? { zone: r.zone } : {}),
        ...(r.destination ? { destination: r.destination.map((d) => ({
          ...d,
          ...(d.referenceId !== undefined ? { referenceId: id(d.referenceId) } : {}),
          ...(d.kind === 'between' ? { otherReferenceId: id(d.otherReferenceId) } : {}),
        })) } : {}),
      });
    }
    const zones = [...usedZones].filter((z) => map.zone.has(z)).map((z) => ({ id: z, polygon: map.zone.get(z)! }));
    return { requests, relations: { zones, items }, notAllowed };
  }

  private repairLines(result: LayoutResult, instances: readonly Instance[], relations: ReadonlyMap<string, RelationAlias>) {
    const byRequest = new Map(instances.map((i) => [i.requestId, i]));
    const aliasOf = (requestId: string) => byRequest.get(requestId)?.alias;
    const failing: RepairLine[] = [];
    const seen = new Set<string>();
    const add = (itemId: string, reason: string, codes: string[]) => {
      const inst = byRequest.get(itemId);
      if (!inst || seen.has(itemId) || failing.length >= 12) return;
      seen.add(itemId);
      const blockers = result.validation.issues.filter((i) => i.itemIds.includes(itemId)).slice(0, 4)
        .map((i) => ({ code: i.code, with: i.itemIds.filter((x) => x !== itemId).map(aliasOf).find((a): a is string => !!a) ?? 'room' }));
      failing.push({ alias: inst.alias, category: inst.category, sizeM: inst.sizeM.map((v) => Math.round(v * 100) / 100), reason, issueCodes: codes.slice(0, 6), blockers, relation: relations.get(inst.alias) ?? { item: inst.alias } });
    };
    for (const u of result.unplaced) if (isRepairableReason(u.reason)) add(u.itemId, u.reason, u.issueCodes);
    for (const e of result.relationErrors) if (e.itemId && !NOT_REPAIRABLE_ERRORS.has(e.code)) add(e.itemId, 'INVALID_RELATION', [e.code]);
    const wanted = new Set(failing.flatMap((f) => {
      const rel = relations.get(f.alias);
      return rel ? [rel.facing, rel.above, rel.onSurface, rel.beside?.itemId, ...(rel.under ?? [])].filter((x): x is string => !!x && x.startsWith('a')) : [];
    }));
    const related = [...wanted].filter((a) => relations.has(a) && !seen.has(byRequest.get(instances.find((i) => i.alias === a)?.requestId ?? '')?.requestId ?? '')).slice(0, 12).map((a) => relations.get(a));
    return { failing, related };
  }

  // ── response ──────────────────────────────────────────────────────────────────────────────────────────────────────

  private respond(s: {
    input: PipelineInput;
    brief: Brief | null;
    scene: SceneDocument;
    picks: Pick[];
    finalPicks: Pick[];
    rationale: ReadonlyMap<string, { reason: RationaleReason; note: string | null }>;
    dropped: ReadonlyMap<string, DroppedSlot>;
    plan: { slots: PlanSlot[] };
    downgrades: NonNullable<ProposalCore['band']>['downgrades'];
    placedIds: string[];
    placedBySlot: ReadonlyMap<string, string[]>;
    result: LayoutResult | null;
    instanceOf: ReadonlyMap<string, Instance>;
    preSolveUnplaced: PreUnplaced[];
    repairSkipped: boolean;
    relationLog: RelationLog;
    evaluated: { validation: ValidationResult; cost: CostSummary };
    addedTotal: number;
    openingResizes: OpeningResize[];
    overCapacity: boolean;
    tvRetargeted: string[];
    /** AI-32: the final functional quality report, passed only when the gate enforces (quality.floor active). */
    qualityFloor?: LayoutQualityReport;
  }): ProposalCore {
    const { input, brief } = s;
    const mode = input.mode;
    const slots: ProposalCore['slots'] = [];
    const unplaced: ProposalCore['unplaced'] = [];
    const pickBySlot = new Map(s.picks.map((p) => [p.slot.slotId, p]));
    const requestSlot = new Map([...s.instanceOf.values()].map((i) => [i.requestId, i]));

    for (const slot of [...input.pinned.map((_, i) => `p${i + 1}`).map((id) => pickBySlot.get(id)!.slot), ...s.plan.slots]) {
      const pick = pickBySlot.get(slot.slotId);
      const gone = s.dropped.get(slot.slotId);
      const base = { slotId: slot.slotId, layer: slot.layer, category: slot.category };
      if (!pick) {
        slots.push({ ...base, status: 'UNPLACED', productId: null, variantId: null, itemIds: [], unitPrice: null, rationale: null });
        unplaced.push({ slotId: slot.slotId, itemId: null, category: slot.category, reason: gone?.reason ?? 'NO_MATCH', ...(gone?.cause ? { cause: gone.cause } : {}), issueCodes: [] });
        continue;
      }
      const c = candidateOf(pick);
      // GENEL-29: checked here, against the product finally chosen: a budget downgrade may have replaced the one the note was written for.
      const why = s.rationale.get(slot.slotId);
      const rationale = why ? { ...why, note: truthfulNote(why.note, productFacts(c, unitPriceOf(pick))) } : null;
      const filled = { ...base, productId: c.id, variantId: variantIdOf(pick), unitPrice: unitPriceOf(pick), rationale };
      // AI-07 E6d: `matched` follows the product actually chosen (after a budget downgrade too), not the query that found it.
      const wish = slot.kind === 'SURFACE' && slot.wishColours?.length ? { wish: { colours: [...slot.wishColours], matched: meetsWish(c.colour, slot.wishColours) } } : {};
      if (slot.kind === 'SURFACE' || slot.openingId) { slots.push({ ...filled, status: 'FINISH', itemIds: [], ...targetOf(slot), ...wish }); continue; }
      if (mode === 'PICK_ONLY') { slots.push({ ...filled, status: 'PICKED', itemIds: [] }); continue; }
      const itemIds = s.placedBySlot.get(slot.slotId) ?? [];
      slots.push({ ...filled, status: itemIds.length > 0 ? 'PLACED' : 'UNPLACED', itemIds });
    }
    for (const dropSlot of s.dropped.values()) {
      if (slots.some((x) => x.slotId === dropSlot.slotId)) continue;
      slots.push({ slotId: dropSlot.slotId, layer: dropSlot.layer, category: dropSlot.category, status: 'UNPLACED', productId: null, variantId: null, itemIds: [], unitPrice: null, rationale: null });
      unplaced.push({ slotId: dropSlot.slotId, itemId: null, category: dropSlot.category, reason: dropSlot.reason, ...(dropSlot.cause ? { cause: dropSlot.cause } : {}), issueCodes: [] });
    }
    const seenItems = new Set<string>();
    for (const u of s.preSolveUnplaced) {
      if (u.itemId) {
        if (seenItems.has(u.itemId)) continue;
        seenItems.add(u.itemId);
      }
      unplaced.push({ slotId: u.slotId, itemId: u.itemId, category: u.category, reason: u.reason, issueCodes: u.issueCodes,
        ...(u.fit ? { fitReason: u.fit.code as FitCode, explanation: { code: u.fit.code, en: u.fit.en, tr: u.fit.tr } } : {}) });
    }
    const flagged = seatingGroupsEnabled();
    for (const u of s.result?.unplaced ?? []) {
      const inst = requestSlot.get(u.itemId);
      if (!inst || seenItems.has(u.itemId)) continue;
      seenItems.add(u.itemId);
      // AI-29 3b: a search failure is not a "does not fit" claim (no impossibility proof); it still gets a plain explanation.
      const text = flagged && NO_SPACE_REASONS.has(u.reason) ? explainNoSpace(inst.category) : null;
      unplaced.push({ slotId: inst.slotId, itemId: u.itemId, category: inst.category, reason: u.reason, issueCodes: u.issueCodes,
        ...(text ? { explanation: { code: text.code, en: text.en, tr: text.tr } } : {}) });
    }
    const placedSet = new Set(s.placedIds);
    // Invariant: every unplaced object instance and every UNPLACED slot must carry an entry in `unplaced[]` with a reason the UI can
    // show, even if a post-solve path (e.g. candidate selection, revert, partial exhaustion recovery) omitted the item from the scene.
    if (mode !== 'PICK_ONLY') {
      for (const inst of s.instanceOf.values()) {
        if (inst.moved || placedSet.has(inst.requestId) || seenItems.has(inst.requestId)) continue;
        seenItems.add(inst.requestId);
        const text = flagged ? explainNoSpace(inst.category) : null;
        unplaced.push({ slotId: inst.slotId, itemId: inst.requestId, category: inst.category, reason: 'NO_FIT', issueCodes: [],
          ...(text ? { explanation: { code: text.code, en: text.en, tr: text.tr } } : {}) });
      }
    }
    const unplacedSlotIds = new Set(unplaced.map((u) => u.slotId));
    for (const slot of slots) {
      if (slot.status !== 'UNPLACED' || unplacedSlotIds.has(slot.slotId)) continue;
      unplacedSlotIds.add(slot.slotId);
      unplaced.push({ slotId: slot.slotId, itemId: null, category: slot.category, reason: 'NO_FIT', issueCodes: [] });
    }
    const warnings: ProposalCore['warnings'] = s.evaluated.validation.issues.filter((i) => i.severity === 'WARNING').slice(0, 20).map((i) => ({ code: i.code, itemIds: [...i.itemIds] }));
    if (s.repairSkipped) warnings.push({ code: 'REPAIR_SKIPPED', itemIds: [] });
    if (s.overCapacity) warnings.push({ code: ROOM_OVER_CAPACITY, itemIds: [] });
    if (s.tvRetargeted.length > 0) warnings.push({ code: TV_RETARGETED, itemIds: s.tvRetargeted.slice(0, 20) });
    // AI-07 E6b diagnostics: request ids whose relation the tolerant parser discarded or trimmed (capped; not a metric source).
    if (s.relationLog.dropped.length > 0) warnings.push({ code: 'RELATION_DROPPED', itemIds: s.relationLog.dropped.slice(0, 20) });
    if (s.relationLog.trimmed.length > 0) warnings.push({ code: 'RELATION_TRIMMED', itemIds: s.relationLog.trimmed.slice(0, 20) });
    // AI-32 (design D2 section 7): an enforced floor violation the routes could not resolve. Rule ids go to the trace, not the code.
    if (s.qualityFloor && !s.qualityFloor.functional.ok) {
      warnings.push({ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [...new Set(s.qualityFloor.functional.violations.filter((v) => v.severity === 'floor').flatMap((v) => v.itemIds))].slice(0, 20) });
    }

    const roomType = brief?.roomType ?? null;
    const style = brief?.style ?? [];
    const fallbackTitle = roomType ? `${ROOM_TYPE_LABEL_TR[roomType]} · ${style[0] ?? 'öneri'}` : 'Yerleşim önerisi';
    const title = brief && truthfulNote(safeNote(brief.summary, 200),
      { ...DESIGN_FACTS, prices: input.priceBand ? [input.priceBand.min, input.priceBand.max] : [], areas: [floorArea(input.room)] });
    return {
      designId: input.designId,
      baseVersion: input.baseVersion,
      mode,
      summary: { roomType, style: [...style], title: title ?? fallbackTitle },
      scene: s.scene,
      aiItemIds: s.scene.items.filter((i) => placedSet.has(i.id)).map((i) => i.id),
      cost: s.evaluated.cost as unknown as ProposalCore['cost'],
      // AI-14 review S5 (AI-16 E): the real added total (per m2/L finishes priced by `summarizeCost`), with or without a band.
      addedTotalTry: s.addedTotal,
      band: input.priceBand ? {
        min: input.priceBand.min, max: input.priceBand.max, proposalTotal: s.addedTotal, withinMax: true,
        belowMin: s.addedTotal < input.priceBand.min, downgrades: s.downgrades,
      } : null,
      slots,
      unplaced,
      warnings,
      unlitFixtureItemIds: s.result?.unlitFixtureItemIds ?? [],
      // AI-07 E6e: display text only (sanitised, at most 5); it never reaches a prompt. PLACE_ONLY has no brief: [].
      unmet: unmetOf(brief, brief?.slots.map((x) => x.category) ?? []),
      // AI-07 E6f: suggestions the user approves in the editor; the room and the scene above are unchanged by them.
      openingResizes: s.openingResizes,
    };
  }
}
