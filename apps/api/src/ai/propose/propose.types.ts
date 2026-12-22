import { SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { PLAN_FAILURES_MAX, PlanFailureSchema } from './plan-failures';
import { ROOM_TYPES } from './vocabulary';

const ATTRIBUTION_STATUSES = ['source_verified', 'model_attributed', 'none'] as const;

export const PROPOSE_MODES = ['FULL_ROOM', 'PLACE_ONLY', 'PICK_ONLY'] as const;
export type ProposeMode = (typeof PROPOSE_MODES)[number];

export const RATIONALE_REASONS = ['STYLE_MATCH', 'COLOUR_MATCH', 'SIZE_FIT', 'PRICE_FIT', 'MATERIAL', 'COMPLEMENTS', 'OTHER'] as const;
export type RationaleReason = (typeof RATIONALE_REASONS)[number];

/** The AI-03 `UnplacedReason` values plus the codes of this pipeline. */
export const UNPLACED_CODES = [
  'INVALID_RELATION', 'UNKNOWN_PRODUCT', 'ANCHOR_NOT_ALLOWED', 'FIXED_ITEM', 'DEPENDENCY_UNPLACED', 'DEPENDENCY_CYCLE', 'NO_SUPPORT',
  'NO_WINDOW', 'NO_WALL', 'NO_FIT', 'BLOCKED', 'WALKWAY_BLOCKED', 'SEARCH_LIMIT', 'BASELINE_BLOCKED',
  'NO_MATCH', 'NO_USABLE_ASSET', 'NOT_SELECTED', 'OVER_BUDGET', 'STALE_PRODUCT', 'QUOTA_ITEMS',
  // AI-07 E6c: a curtain beyond its window's capacity (one per window unless two fit the rail); never sent to the solver.
  'WINDOW_FULL',
  // AI-07 E8: the brief planned more than `MAX_BRIEF_SLOTS` different slots; the lowest-ranked ones are left out of the plan.
  'TOO_MANY_SLOTS',
  // AI-07 E9e: the room's floor is above its density cap before A5; the lowest-ranked non-must-have instances are left out.
  'ROOM_FULL',
  // AI-07 E9g: a headboard the user did not pin, in a proposal with a bed (the catalogue beds carry their own); never sent to A5.
  'BED_HAS_HEADBOARD',
  // AI-14 F10a (owner decision D3): one curtain per window; curtains the brief asked beyond the room's window count are not planned.
  'ONE_CURTAIN_PER_WINDOW',
  // AI-19 B: a bar stool with no counter, island or bar table in the plan or the room (a generic stool only next to a seated dining
  // table); never sent to A5.
  'HOST_MISSING',
] as const;
export type UnplacedCode = (typeof UNPLACED_CODES)[number];

/**
 * Why a `NO_MATCH` slot found nothing: the category has no eligible product at all, the price window excluded the ones it has, or
 * (AI-07 E6d) it has products, but none listed for the brief's room type and the retry without the room type found none either.
 */
export const UNPLACED_CAUSES = ['CATEGORY_EMPTY', 'PRICE_WINDOW', 'ROOM_TYPE'] as const;
export type UnplacedCause = (typeof UNPLACED_CAUSES)[number];

const LAYERS = ['FLOOR', 'WALL', 'CEILING', 'DOOR', 'WINDOW', 'LIGHTING', 'APPLIANCE', 'TEXTILE', 'FURNITURE'] as const;

/** Where a slot's finish goes. Optional on every slot: receipts stored before AI-06 have no `target`. */
const SlotTargetSchema = z.object({
  surfaceTarget: z.enum(['FLOOR', 'WALL', 'CEILING']).optional(),
  /** Set for an accent-wall slot; absent for the default wall. */
  accentWallIndex: z.number().int().min(0).optional(),
  /** Set for DOOR / WINDOW slots. */
  openingId: z.string().min(1).optional(),
}).strict();
export type SlotTarget = z.infer<typeof SlotTargetSchema>;

const CostSummarySchema = z.object({
  currency: z.string(),
  surfaceLines: z.array(z.record(z.string(), z.unknown())),
  lines: z.array(z.record(z.string(), z.unknown())),
  /** CV3-01b / CV3-04: configured modules and kitchen-run quantities; optional, receipts stored before them lack both. */
  configuredLines: z.array(z.record(z.string(), z.unknown())).optional(),
  runLines: z.array(z.record(z.string(), z.unknown())).optional(),
  vendors: z.array(z.record(z.string(), z.unknown())),
  total: z.number(),
  itemCount: z.number(),
  unpriced: z.array(z.string()),
}).strict();

/** AI-15 designer notes: kinds, text bound and the contract's count bound (the pipeline sends at most three). */
export const NOTE_KINDS = ['COLOR_LIGHT', 'LAYOUT', 'IDEA'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_MAX_CHARS = 160;
export const CONTRACT_MAX_NOTES = 4;

/** At most one suggestion per opening slot (`MAX_OPENING_SLOTS`). */
export const MAX_OPENING_RESIZES = 6;
const OpeningSpanSchema = z.object({ width: z.number(), height: z.number(), offset: z.number() }).strict();
const OpeningResizeSchema = z.object({
  slotId: z.string(), openingId: z.string(), openingKind: z.enum(['DOOR', 'WINDOW']),
  productId: z.string(), variantId: z.null(), unitPrice: z.number(),
  from: OpeningSpanSchema, to: OpeningSpanSchema,
}).strict();
export type OpeningResize = z.infer<typeof OpeningResizeSchema>;

/** AI-20a: suggestion actions and reasons (mirrors `stages/existing.ts`, kept here so the contract has no stage import). */
export const EXISTING_ACTIONS = ['MOVE', 'SWAP', 'REMOVE'] as const;
export const EXISTING_REASONS = ['STYLE', 'COLOUR', 'SIZE', 'FLOW', 'FUNCTION', 'DUPLICATE'] as const;
const Vec3Schema = z.object({ x: z.number(), y: z.number(), z: z.number() }).strict();
const ExistingSuggestionSchema = z.object({
  id: z.string().min(1), itemId: z.string().min(1), action: z.enum(EXISTING_ACTIONS), reason: z.enum(EXISTING_REASONS),
  // Code review 2: the server clamps by code points (`designerNoteText`), so the bound counts code points, not UTF-16 units.
  note: z.string().refine((s) => Array.from(s).length <= 120, 'note too long').nullable(),
  from: z.object({ productId: z.string(), position: Vec3Schema, rotationY: z.number() }).strict(),
  to: z.object({ position: Vec3Schema, rotationY: z.number() }).strict().optional(),
  swap: z.object({ productId: z.string(), variantId: z.null(), unitPrice: z.number() }).strict().optional(),
  priceDeltaTry: z.number(),
}).strict();
export type ExistingSuggestionContract = z.infer<typeof ExistingSuggestionSchema>;

/**
 * S2.3: the report of a coordinated multi-action plan (`POST .../ai/propose` with `plan`). Server-made; `applicable` is true only for a
 * `satisfied` / `partial` plan that passed every post-check, and then `scene` of the response is the materialised scene. For every other
 * outcome `scene` is the SAVED scene unchanged and `refusal` names why (a stable code).
 */
export const PlanReportSchema = z.object({
  outcome: z.string().max(40), applicable: z.boolean(), requiresApproval: z.boolean(), baseVersion: z.number().int().min(0),
  /** sha256 of the scene the response carries (the materialised one when applicable, else the saved one). */
  sceneDigest: z.string().max(64),
  actions: z.array(z.object({
    actionId: z.string().max(128), targetId: z.string().max(128), mode: z.enum(['move', 'achieve', 'maintain']), status: z.enum(['satisfied', 'unmet']),
    effect: z.enum(['moved', 'unchanged']), movedM: z.number(),
    effects: z.array(z.object({ requirementId: z.string().max(128), kind: z.enum(['closer', 'farther']), contributionM: z.number(), status: z.enum(['satisfied', 'unmet']) }).strict()).max(16),
    requirements: z.array(z.object({ id: z.string().max(128), itemId: z.string().max(128), source: z.string().max(40), predicate: z.string().max(160), status: z.string().max(40) }).strict()).max(16),
    /** S3.1: whose number / direction this is. Absent on older receipts and on flag-off reports. */
    attribution: z.object({ quantity: z.enum(ATTRIBUTION_STATUSES), direction: z.enum(ATTRIBUTION_STATUSES) }).strict().optional(),
  }).strict()).max(8),
  /** S3.1 / S4.0: parts of the request this card does NOT do (canonical form: propose/residuals.ts). `unsupported` = no tool can do it; `deferred` = an existing tool does it in a separate step (wall colour). Never satisfied, never dropped. */
  residual: z.array(z.object({ text: z.string().max(120), status: z.enum(['unsupported', 'deferred']) }).strict()).max(8).optional(),
  /** S3.1: the failure taxonomy (a closed category list), also for refusals. */
  failures: z.array(PlanFailureSchema).max(PLAN_FAILURES_MAX).optional(),
  /** S3.3: the returned scene came from the bounded replan phase (always approval-gated). */
  replanned: z.literal(true).optional(),
  /** S3.3: the card is a corrected / repaired attempt (parent attempt) and was approval-gated. */
  corrected: z.literal(true).optional(),
  unmetReason: z.string().max(40).optional(),
  refusal: z.object({ code: z.string().max(60), detail: z.string().max(80).optional() }).strict().optional(),
}).strict();
export type PlanReport = z.infer<typeof PlanReportSchema>;

/** The response of `POST /designs/:id/ai/propose`; also re-validates a replayed snapshot. */
export const ProposalResponseSchema = z.object({
  proposalId: z.string(),
  replayed: z.boolean(),
  designId: z.string(),
  baseVersion: z.number().int().min(0),
  mode: z.enum(PROPOSE_MODES),
  summary: z.object({ roomType: z.enum(ROOM_TYPES).nullable(), style: z.array(z.string()), title: z.string() }).strict(),
  scene: SceneDocumentSchema,
  aiItemIds: z.array(z.string()),
  cost: CostSummarySchema,
  band: z.object({
    min: z.number(), max: z.number(), proposalTotal: z.number(), withinMax: z.literal(true), belowMin: z.boolean(),
    downgrades: z.array(z.object({ slotId: z.string(), fromProductId: z.string(), toProductId: z.string(), savedTry: z.number() }).strict()),
  }).strict().nullable(), // AI-14 F8 (D1): null when the request had no price band
  /**
   * AI-16 E (AI-14 review S5): what the proposal adds in TRY (`proposalTotal` of the placed picks; surfaces priced per m2/L), also
   * without a band. Optional: receipts stored before it existed lack it (`accept` then falls back to the slot sum).
   */
  addedTotalTry: z.number().optional(),
  slots: z.array(z.object({
    slotId: z.string(), layer: z.enum(LAYERS), category: z.string(), status: z.enum(['PLACED', 'PICKED', 'FINISH', 'UNPLACED']),
    productId: z.string().nullable(), variantId: z.string().nullable(), itemIds: z.array(z.string()), unitPrice: z.number().nullable(),
    rationale: z.object({ reason: z.enum(RATIONALE_REASONS), note: z.string().nullable() }).strict().nullable(),
    target: SlotTargetSchema.optional(),
    /** AI-07 E6d: the user's surface colour wish and whether the chosen product's colour tags meet it; absent without a wish. */
    wish: z.object({ colours: z.array(z.string()).max(2), matched: z.boolean() }).strict().optional(),
  }).strict()),
  unplaced: z.array(z.object({
    slotId: z.string(), itemId: z.string().nullable(), category: z.string(), reason: z.enum(UNPLACED_CODES), issueCodes: z.array(z.string()),
    /** Present for a `NO_MATCH` slot; absent on receipts stored before it existed. */
    cause: z.enum(UNPLACED_CAUSES).optional(),
    /**
     * AI-29 step 3b (env `AI_SEATING_GROUPS` only): why an object does not fit (`ROOM_TOO_SMALL`, `NO_CLEAR_WALL`, `WOULD_BLOCK_DOOR`),
     * present only when the geometric fit argument proved it; `reason` stays `NO_FIT`. Absent otherwise and on older receipts.
     */
    fitReason: z.enum(['ROOM_TOO_SMALL', 'NO_CLEAR_WALL', 'WOULD_BLOCK_DOOR']).optional(),
    /** AI-29 step 3b: the user-visible explanation in both languages (data only; the web wiring is separate). */
    explanation: z.object({ code: z.string().max(40), en: z.string().max(400), tr: z.string().max(400) }).strict().optional(),
  }).strict()),
  warnings: z.array(z.object({ code: z.string(), itemIds: z.array(z.string()) }).strict()),
  unlitFixtureItemIds: z.array(z.string()),
  /**
   * AI-07 E6e: wishes no catalogue category, colour or style can express. Display text only (sanitised, clamped by `unmetOf`),
   * never fed into a later prompt; optional for receipts stored before it existed.
   */
  unmet: z.array(z.string().max(60)).max(5).optional(),
  /**
   * AI-07 E6f: nearest-size door/window suggestions for opening slots that ended `NO_FIT` (owner decision 2026-10-30). Never part of
   * `scene`, `aiItemIds` or `band.proposalTotal`; the slot stays `NO_FIT` without a cause and the web joins by `slotId`. Variant-free
   * (the base product and price). The room changes only when the user approves it in the editor; optional for older receipts.
   */
  openingResizes: z.array(OpeningResizeSchema).max(MAX_OPENING_RESIZES).optional(),
  /**
   * AI-15: up to three short designer notes about this room and design (model text, sanitised by `designerNoteText`); absent when
   * the notes call was skipped, failed or had nothing to say. The bound leaves room for one later server-made kind.
   */
  notes: z.array(z.object({ kind: z.enum(NOTE_KINDS), text: z.string().min(1).max(NOTE_MAX_CHARS) }).strict()).max(CONTRACT_MAX_NOTES).optional(),
  /**
   * AI-20a: changes to the room's EXISTING items the user may approve one by one in the review (off by default). Never part of
   * `scene`, `aiItemIds`, `slots`, `band` or `addedTotalTry`; `priceDeltaTry` is what each one adds to (or, negative, takes from) the
   * design total, and every subset stays within the band (server rule). No count bound (owner): the token cap and the 40 eligible
   * items bound it. Absent when skipped, off or empty; optional for older receipts.
   */
  existingSuggestions: z.array(ExistingSuggestionSchema).optional(),
  /**
   * S1.2: the measured outcome of a targeted movement request (satisfied, reduced = met with less than 80 % of a vague preferred
   * amount, partial = measurable progress but unmet, unsupported / infeasible / unresolved, recovery_needed = S1.2.1: nothing was
   * moved and the user is asked, see `recovery`). `items` carry metres: `requestedM` an explicit
   * number, `preferredM` the provisional target of a vague amount, `achievedM` what the returned scene did. Optional for older receipts.
   */
  intentOutcome: z.object({
    status: z.enum(['satisfied', 'reduced', 'partial', 'unsupported', 'infeasible', 'unresolved', 'recovery_needed']),
    items: z.array(z.object({
      itemId: z.string(), operation: z.string(), frame: z.enum(['view', 'world', 'reference']).optional(), direction: z.string().optional(),
      requestedM: z.number().optional(), preferredM: z.number().optional(), achievedM: z.number(),
      /** FIX-01 Part 5: degrees a facing / rotate / beside / against_wall target turned (signed, rotationY increase positive). Absent for a move without a turn. */
      turnedDeg: z.number().optional(),
    }).strict()).max(40),
    /** FIX-01 R4: set (true) only with status `satisfied` when the shipped scene equals the baseline for every target: the request already held, nothing moved. Absent otherwise. */
    unchanged: z.literal(true).optional(),
    requirements: z.array(z.object({
      id: z.string(), itemId: z.string(), source: z.enum(['canonical', 'followup_hint', 'user_extra', 'keep', 'prohibition', 'legacy_a5', 'pinned']),
      predicate: z.string(), status: z.enum(['satisfied', 'partial', 'unmet', 'unsupported', 'infeasible', 'unverified']),
    }).strict()).max(64).optional(),
    /**
     * S1.2.1: set with status `recovery_needed` only. The request could not be carried out as asked (a missing destination, reference
     * or quantity, a contradiction, an ambiguity, a prohibition); the scene is returned unchanged and the user is asked. Absent otherwise.
     */
    recovery: z.object({
      reason: z.enum(['MISSING_DESTINATION', 'MISSING_REFERENCE', 'MISSING_QUANTITY', 'CONTRADICTORY', 'AMBIGUOUS_INSTRUCTION', 'PROHIBITED_BY_USER', 'UNVERIFIED_REQUIREMENTS', 'MOVE_UNAVAILABLE']),
      detail: z.string().max(160).optional(),
    }).strict().optional(),
  }).strict().optional(),
  /** S2.3: present only on a response to a request with `plan`; absent on every other response and on older receipts. */
  plan: PlanReportSchema.optional(),
  usage: z.object({
    replayed: z.boolean(), calls: z.number(), inputTokens: z.number(), outputTokens: z.number(), cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(), costMicroUsd: z.string(), durationMs: z.number(),
    stages: z.array(z.object({
      feature: z.string(), outcome: z.string(), inputTokens: z.number().nullable(), outputTokens: z.number().nullable(),
      costMicroUsd: z.string().nullable(),
    }).strict()),
  }).strict(),
  /** S6: `remaining` is the user's credit pool after this proposal (CreditBalance.total), no longer a count of proposals. */
  allowance: z.object({ remaining: z.number() }).strict(),
}).strict();

export type ProposalResponse = z.infer<typeof ProposalResponseSchema>;
/** What the pipeline returns; the service adds identity, usage and allowance. */
export type ProposalCore = Omit<ProposalResponse, 'proposalId' | 'replayed' | 'usage' | 'allowance'>;
/** What is stored in the receipt: everything that is the same on replay. */
export const StoredProposalSchema = ProposalResponseSchema.omit({ proposalId: true, replayed: true, allowance: true });
export type StoredProposal = z.infer<typeof StoredProposalSchema>;
export type { SceneDocument };
