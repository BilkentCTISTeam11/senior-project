import { type SceneDocument } from '@keyif/scene-schema';

/** AI-06 shared contract (mirrors `docs/tasks/ai/AI-06-editor-panel.md` "Shared contract"). */
export type AiMode = 'FULL_ROOM' | 'PLACE_ONLY' | 'PICK_ONLY';
export type AiLayer =
  | 'FLOOR'
  | 'WALL'
  | 'CEILING'
  | 'DOOR'
  | 'WINDOW'
  | 'LIGHTING'
  | 'APPLIANCE'
  | 'TEXTILE'
  | 'FURNITURE';
export type AiRationaleReason =
  | 'STYLE_MATCH'
  | 'COLOUR_MATCH'
  | 'SIZE_FIT'
  | 'PRICE_FIT'
  | 'MATERIAL'
  | 'COMPLEMENTS'
  | 'OTHER';

/** Which finish a `FINISH` slot drives. Absent on a receipt stored before the server added it. */
export interface AiSlotTarget {
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  /** Set for an accent-wall slot; absent for the default wall. */
  accentWallIndex?: number;
  /** Set for DOOR / WINDOW slots. */
  openingId?: string;
}

export interface AiSlot {
  slotId: string;
  layer: AiLayer;
  category: string;
  status: 'PLACED' | 'PICKED' | 'FINISH' | 'UNPLACED';
  productId: string | null;
  variantId: string | null;
  itemIds: string[];
  /** `null` when the product has no price (shown as "fiyat yok", left out of the totals). */
  unitPrice: number | null;
  rationale: { reason: AiRationaleReason; note: string | null } | null;
  target?: AiSlotTarget;
  /** AI-07 E6d: the user's surface colour wish and whether the chosen product meets it. Absent without a wish or on older receipts. */
  wish?: { colours: string[]; matched: boolean };
}

export interface AiUnplaced {
  slotId: string;
  itemId: string | null;
  category: string;
  reason: string;
  /**
   * `CATEGORY_EMPTY` (nothing in the category at all), `PRICE_WINDOW` (products exist, none in the price window) or `ROOM_TYPE`
   * (products exist, none for this room type). A string: unknown values render without a cause text.
   */
  cause?: string;
  issueCodes: string[];
}

/** AI-07 E6f: an opening's size and left edge along its wall (metres). */
export interface AiOpeningSpan {
  width: number;
  height: number;
  offset: number;
}

/**
 * AI-07 E6f: the nearest-size door/window product for an opening no product fits. Not part of the scene or the totals; joined to
 * the `NO_FIT` unplaced row by `slotId`. The opening changes only when the user approves it after "Uygula" (a room PATCH).
 */
export interface AiOpeningResize {
  slotId: string;
  openingId: string;
  openingKind: 'DOOR' | 'WINDOW';
  productId: string;
  /** Always null: the suggestion is the base product at its base price. */
  variantId: null;
  unitPrice: number;
  from: AiOpeningSpan;
  to: AiOpeningSpan;
}

/**
 * AI-20a/b: a change to an EXISTING item the user may approve in the review (off by default). Never part of `scene` or the band
 * total; `priceDeltaTry` is what it adds to (negative: takes from) the design total. `from` is the item when the proposal was made.
 */
export interface AiSuggestion {
  id: string;
  itemId: string;
  action: 'MOVE' | 'SWAP' | 'REMOVE';
  reason: string;
  note: string | null;
  from: { productId: string; position: { x: number; y: number; z: number }; rotationY: number };
  to?: { position: { x: number; y: number; z: number }; rotationY: number };
  swap?: { productId: string; variantId: null; unitPrice: number };
  priceDeltaTry: number;
}

export type AiIntentStatus = 'satisfied' | 'reduced' | 'partial' | 'unsupported' | 'infeasible' | 'unresolved' | 'recovery_needed';
/** S1.2.1: why a targeted request needs a follow-up question (nothing moved). */
export const RECOVERY_REASONS = ['MISSING_DESTINATION', 'MISSING_REFERENCE', 'MISSING_QUANTITY', 'CONTRADICTORY', 'AMBIGUOUS_INSTRUCTION', 'PROHIBITED_BY_USER', 'UNVERIFIED_REQUIREMENTS', 'MOVE_UNAVAILABLE'] as const;
export type AiRecoveryReason = (typeof RECOVERY_REASONS)[number];
export interface AiIntentOutcomeItem {
  itemId: string;
  operation: string;
  frame?: 'view' | 'world' | 'reference';
  direction?: string;
  /** Metres. `requestedM` / `preferredM` (the target) and `achievedM` are the same quantity. */
  requestedM?: number;
  preferredM?: number;
  achievedM: number;
  /** FIX-01 Part 5: degrees the item turned (signed, rotationY increase positive); only on a turning request. */
  turnedDeg?: number;
}
export interface AiIntentOutcome {
  status: AiIntentStatus;
  items: AiIntentOutcomeItem[];
  requirements?: {
    id: string; itemId: string; predicate: string;
    source: 'canonical' | 'followup_hint' | 'user_extra' | 'keep' | 'prohibition' | 'legacy_a5' | 'pinned';
    status: 'satisfied' | 'partial' | 'unmet' | 'unsupported' | 'infeasible' | 'unverified';
  }[];
  /** FIX-01 R4: the request already held; nothing moved (only with `satisfied`). */
  unchanged?: true;
  /** S1.2.1: set with `recovery_needed` only. */
  recovery?: { reason: AiRecoveryReason; detail?: string };
}

export interface AiProposal {
  proposalId: string;
  replayed: boolean;
  designId: string;
  baseVersion: number;
  mode: AiMode;
  summary: { roomType: string | null; style: string[]; title: string };
  scene: SceneDocument;
  aiItemIds: string[];
  /** AI-14 F8 (D1): `null` when the request carried no price range (no budget bar, no downgrades). */
  band: {
    min: number;
    max: number;
    proposalTotal: number;
    belowMin: boolean;
    downgrades: { slotId: string; fromProductId: string; toProductId: string; savedTry: number }[];
  } | null;
  /** AI-16 E (S5): what the proposal adds in TRY (finishes priced by area), also without a band; absent on older receipts. */
  addedTotalTry?: number;
  slots: AiSlot[];
  unplaced: AiUnplaced[];
  warnings: { code: string; itemIds: string[] }[];
  /** S1.2: what the layout did for the requested move (absent on older receipts and for requests without a move command). */
  intentOutcome?: AiIntentOutcome;
  /** S2.3: present only on the response to a request with `plan`. */
  plan?: AiPlanReport;
  unlitFixtureItemIds: string[];
  /** AI-07 E6e: wishes the catalogue cannot express. Server-sanitised display text; always rendered as plain text. */
  unmet?: string[];
  /** AI-07 E6f: nearest-size opening suggestions; absent on older receipts. */
  openingResizes?: AiOpeningResize[];
  /** AI-15: up to 4 short designer notes (server-sanitised model text, plain text only); absent when there are none. */
  notes?: AiDesignerNote[];
  /** AI-20a: suggestions about existing items; absent when there are none (and on older receipts). */
  existingSuggestions?: AiSuggestion[];
  allowance: { remaining: number };
}

/** AI-15: the designer-note kinds the panel labels; anything else is dropped by the response guard. */
export const AI_NOTE_KINDS = ['COLOR_LIGHT', 'LAYOUT', 'IDEA'] as const;
export type AiNoteKind = (typeof AI_NOTE_KINDS)[number];
export interface AiDesignerNote {
  kind: AiNoteKind;
  text: string;
}
/** AI-15: the language the designer notes are written in (the UI language). */
export type AiNoteLocale = 'tr' | 'en';

/** The review state the panel edits and `mergeAiProposal` consumes. */
export interface AiSelection {
  removedSlots: ReadonlySet<string>;
  removedItems: ReadonlySet<string>;
  skipBaseboard: boolean;
  skipLightPreset: boolean;
  swaps: Readonly<Record<string, { productId: string }>>;
  /** AI-20b: the existing-item suggestions the user approved (ids). Empty by default: nothing ever adds to it but a toggle. */
  acceptedSuggestions: ReadonlySet<string>;
}

export const ALL_SELECTED: AiSelection = {
  removedSlots: new Set(),
  removedItems: new Set(),
  skipBaseboard: false,
  skipLightPreset: false,
  swaps: {},
  acceptedSuggestions: new Set(),
};

/** What the merge needs to know about the request that produced the proposal. */
export interface AiMergeContext {
  /** The request was `PLACE_ONLY` with "benimkileri de düzenle": items of the current scene may move. */
  allowMove?: boolean;
  /** The scene the request carried; only used to find what a target-less (pre-S1) receipt changed. */
  baseline?: SceneDocument;
}

/** Id of the single synthetic "Kaplamalar" row used for FINISH slots without a `target`. */
export const FINISHES_SLOT_ID = '__finishes';

/** AI-24: one-request memory only. Never put these objects in the AI store or resume entries. */
export interface BriefImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

/** S1.3: the destination the chat tool resolved for a targeted move (never computed on the client). */
export interface DestinationHint { kind: string; referenceId?: string; direction?: string; frame?: string; amount?: string; /** A metric displacement ('10 cm'): sent instead of `amount`. */ distanceM?: number }

/**
 * S1.4: one clause of the CANONICAL destination of a targeted move (the engine's destination clause: closer, farther, near, distance,
 * displacement, between; item ids of FIXED items). Resolved by the chat tool; passed through to the body unchanged, never computed here.
 */
export interface CanonicalClause { kind: string; referenceId?: string; /** FIX-01 Part 7: a door / window of the room as the reference (exclusive with referenceId). */ openingId?: string; otherReferenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number; /** FIX-01 Part 6: beside / against_wall / rotate members (resolved by the chat tool). */ side?: 'left' | 'right' | 'both'; /** FIX-01 Part 9: a convex room corner (polygon vertex) for a `corner` clause; omitted = the nearest free one. */ cornerIndex?: number; gapM?: number; wallIndex?: number; deg?: number }

/**
 * S2.3: the coordinated multi-action plan a chat card carries (UNTRUSTED: the server rebuilds every authority, scope and digest from it
 * and the saved scene). Exactly these fields travel; nothing else is ever added to `plan` on the client.
 */
export interface PlanProposalWire {
  designId: string;
  designVersion: number;
  userRequest: string;
  /** The user turn and, for issued cards, the server's persisted assistant message and planning rounds. */
  source?: { conversationId: string; messageId: string } & (
    | { assistantMessageId: string; attemptId: string; parentAttemptId?: string; semanticAssessment?: 'model_attributed' }
    | { assistantMessageId?: never; attemptId?: never; parentAttemptId?: never; semanticAssessment?: never }
  );
  actions: { id: string; targetId: string; mode: 'move' | 'achieve' | 'maintain'; destination: CanonicalClause[]; dependsOn?: string[]; jointWith?: string[] }[];
  unsupported?: string[];
  deferred?: string[];
  keepItemIds?: string[];
}
/** S2.3: the server's report of an executed plan (`plan` of the proposal response); display and the apply policy read it, nothing else. */
export interface AiPlanReport {
  outcome: string; applicable: boolean; requiresApproval: boolean; baseVersion: number; sceneDigest: string;
  actions: {
    actionId: string; targetId: string; mode: 'move' | 'achieve' | 'maintain'; status: 'satisfied' | 'unmet'; effect: 'moved' | 'unchanged'; movedM: number;
    effects: { requirementId: string; kind: 'closer' | 'farther'; contributionM: number; status: 'satisfied' | 'unmet' }[];
    requirements: { id: string; itemId: string; source: string; predicate: string; status: string }[];
    /** S3.1 (additive): where the quantity / direction of this action came from. Absent on older receipts. */
    attribution?: { quantity: PlanAttribution; direction: PlanAttribution };
  }[];
  unmetReason?: string;
  refusal?: { code: string; detail?: string };
  /** S3.1 (additive): parts of the request the plan did not do (never satisfied). Absent on older receipts. */
  residual?: { text: string; status: 'unsupported' | 'deferred' }[];
  /** S3.1 (additive): typed reasons for what did not work. Absent on older receipts. */
  failures?: { category: string; code: string; actionId?: string; requirementId?: string; detail?: string }[];
}
export type PlanAttribution = 'source_verified' | 'model_attributed' | 'none';

export interface ProposeBody {
  images?: BriefImage[];
  imageConsent?: true;
  requestKey: string;
  /** RD-3: a short nonce of a re-run of an unchanged FULL_ROOM brief ("başka seçenek"): part of the server hash and ranking seed. Absent on a first run. */
  variation?: string;
  baseVersion: number;
  brief: string;
  /** AI-14 F8 (D1): optional; both bounds or none. */
  priceBand?: { min: number; max: number };
  mode: AiMode;
  allowMoveManual?: true;
  pinnedProductIds?: string[];
  /** AI-29 targeted move: ids of the design's own items that may move (with allowMoveManual); all others stay fixed. */
  moveItemIds?: string[];
  arrangeVariant?: 'different';
  moveReferenceItemId?: string;
  /** S1.2.1: the two fixed items of a between request (sent instead of `moveReferenceItemId`). */
  moveReferenceItemIds?: [string, string];
  /** AI-29: seating intent of a rearrange ('tv' | 'conversation'; absent = auto). */
  seatingIntent?: 'tv' | 'conversation';
  /** S1.3: where the model resolved the destination of a targeted move (a follow-up such as "a little more"); passed through from the chat card as is. */
  destinationHint?: DestinationHint;
  /** S1.4: the canonical destination (1-2 engine clauses, item ids of fixed items) the chat tool resolved; the single representation of where the item goes. Needs moveItemIds. */
  canonicalDestination?: CanonicalClause[];
  /** S1.4: the user's own chat message that asked for the move, verbatim; read only by the server's veto checks. Needs moveItemIds. */
  userRequest?: string;
  /** S1.4: spatial constraints the chat model could not express as a clause; the server must still honour them. Requires a targeted move. */
  extraConstraints?: string[];
  /** S1.3: items the user said must not move ("do not move the chair"); they stay exactly where they are. */
  keepItemIds?: string[];
  /** S1.2: the camera's floor-projected look direction at request time (`PlacedItem.rotationY` convention); chat placement only, omitted when unknown. */
  viewHeadingRad?: number;
  /** AI-15: the UI language for the designer notes; part of the server's request hash (tr hashes like no locale). */
  locale?: AiNoteLocale;
  /** S2.3: a coordinated multi-action plan (exclusive with every targeted-move field). */
  plan?: PlanProposalWire;
  scene: SceneDocument;
}

export interface AlternativesRequest {
  requestKey: string;
  slotId: string;
  exclude?: string[];
  maxUnitPrice?: number;
  limit?: number;
}

export interface AlternativesResponse {
  alternatives: { productId: string; unitPrice: number }[];
  more: boolean;
}

export interface AcceptRequest {
  requestKey: string;
  /** S3.1: the design version right after the save that contains the applied proposal (the server compares it with the design). */
  savedVersion: number;
  /** S3.1: true only when the user explicitly approved a PARTIAL proposal. */
  approvedPartial?: true;
  /** Legacy client counts: no longer sent (the server derives every count from the receipt and the saved scene). */
  applied?: { itemCount: number; totalTry: number; suggestionsOffered?: number; suggestionsAccepted?: number };
}
