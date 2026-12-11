import { SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { api } from '../../api/client';
import {
  AI_NOTE_KINDS,
  RECOVERY_REASONS,
  type AcceptRequest,
  type AiDesignerNote,
  type AiMode,
  type AiNoteLocale,
  type AiProposal,
  type AiSuggestion,
  type AlternativesRequest,
  type AlternativesResponse,
  type CanonicalClause,
  type DestinationHint,
  type PlanProposalWire,
  type ProposeBody,
} from './ai.types';

export const BRIEF_MAX = 2000;
export const BAND_MAX = 10_000_000;
export const PIN_MAX = 12;
export const PLACE_ONLY_ITEM_MAX = 64;

/** `crypto.randomUUID()` when available, else the editor's own fallback (insecure WebView origins have none). */
export function newRequestKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** RD-3: the nonce of a re-run (the server accepts 1..64 of A-Z a-z 0-9 _ -); a fresh value per call, never reused. */
export function newVariation(): string {
  return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 24);
}

/** Trimmed, whitespace collapsed (the server clamps silently in `normaliseBrief`). */
export const normaliseBrief = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, BRIEF_MAX);

export interface ProposeForm {
  brief: string;
  /** Whole TRY; `null` while the field is empty. */
  max: number | null;
  min: number | null;
  mode: AiMode;
  /** Confirmed "benimkileri de düzenle" (PLACE_ONLY only). */
  moveConsent: boolean;
  /** Internal pins, only filled by "Hepsini yerleştirt" (max 12, no UI to edit them). */
  pins: readonly string[];
  /** Chat targeted move: ids of the user's own items that may move (PLACE_ONLY + moveConsent only); everything else stays fixed. */
  moveItemIds?: readonly string[];
  /** The fixed item the targeted move goes next to (named in the arrangement step); only with moveItemIds. */
  arrangeVariant?: 'different';
  moveReferenceItemId?: string;
  /** S1.2.1: the two fixed items of a between request (the single `moveReferenceItemId` is not sent with it). */
  moveReferenceItemIds?: readonly [string, string];
  /** Chat rearrange card: the seating intent the user asked for ('auto' is never stored); PLACE_ONLY + moveConsent only. */
  seatingIntent?: 'tv' | 'conversation';
  /** S1.3: the destination the chat tool resolved (follow-ups); passed through to the body unchanged, with `moveItemIds`. */
  destinationHint?: DestinationHint;
  /** S1.4: the canonical destination the chat tool resolved; passed through to the body unchanged, with `moveItemIds`. */
  canonicalDestination?: readonly CanonicalClause[];
  /** S1.4: the user's own chat message (verbatim); passed through with `moveItemIds`. */
  userRequest?: string;
  /** S1.4: explicit placement requirements the model could not express as clauses. */
  extraConstraints?: readonly string[];
  /** S1.3: items the user said not to move; passed through with `moveItemIds`. */
  keepItemIds?: readonly string[];
  /** S2.3: the coordinated plan of a chat card (untrusted proposal); exclusive with every targeted-move field above. PLACE_ONLY + moveConsent only. */
  planProposal?: PlanProposalWire;
  /** S1.2 chat placement: the camera's floor-projected look direction when the request is made (`PlacedItem.rotationY` convention); absent = no usable view direction. PLACE_ONLY only. */
  viewHeadingRad?: number;
}

export const EMPTY_FORM: ProposeForm = {
  brief: '',
  max: null,
  min: null,
  mode: 'FULL_ROOM',
  moveConsent: false,
  pins: [],
};

export type FormProblem = 'BRIEF' | 'BAND_MAX' | 'BAND_ORDER';

/** What is wrong with the form, if anything (the panel shows a message for each). */
export function formProblems(form: ProposeForm): FormProblem[] {
  const problems: FormProblem[] = [];
  if (normaliseBrief(form.brief).length < 1) problems.push('BRIEF');
  const max = form.max;
  // AI-14 F8 (D1): the price range is optional. An empty range is valid; a lower bound alone needs an upper bound.
  if (max === null) {
    if (form.min !== null) problems.push('BAND_MAX');
  } else if (!Number.isInteger(max) || max <= 0 || max > BAND_MAX) problems.push('BAND_MAX');
  else if (form.min !== null && (!Number.isInteger(form.min) || form.min < 0 || form.min > max)) problems.push('BAND_ORDER');
  return problems;
}

export type Blocker = FormProblem | 'DRAFTS' | 'CONSENT' | 'NO_ITEMS' | 'TOO_MANY';

/** Why "Öner" is disabled right now (empty = enabled). */
export function submitBlockers(form: ProposeForm, ctx: { itemCount: number; hasDrafts: boolean }): Blocker[] {
  const blockers: Blocker[] = [...formProblems(form)];
  if (ctx.hasDrafts) blockers.push('DRAFTS');
  // "Hepsini yerleştirt" pins the picked products, so it needs no consent and no existing item.
  if (form.mode === 'PLACE_ONLY' && form.pins.length === 0) {
    if (ctx.itemCount === 0) blockers.push('NO_ITEMS');
    else if (ctx.itemCount > PLACE_ONLY_ITEM_MAX) blockers.push('TOO_MANY');
    if (!form.moveConsent) blockers.push('CONSENT');
  }
  return blockers;
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

/**
 * The request body for the current editor state (pure). `scene` is ALWAYS the editor's scene, saved or not: the editor
 * repairs detached wall items on load, so what the user sees can differ from the stored scene, and the server hash and
 * the solver baseline must be built from what the user sees. The result is deep-frozen so a retry is the same object.
 */
/**
 * S2.3: the wire form of a card's plan: ONLY the proposal fields, copied one by one. A card (or anything it was built from) can never add a
 * validation, authority, scope, binding or digest field: they are not copied, and the server refuses them anyway.
 */
export function planWire(plan: PlanProposalWire): PlanProposalWire {
  const turn = plan.source && { conversationId: plan.source.conversationId, messageId: plan.source.messageId };
  const source: PlanProposalWire['source'] = turn && plan.source?.assistantMessageId !== undefined
    ? { ...turn, assistantMessageId: plan.source.assistantMessageId, attemptId: plan.source.attemptId,
      ...(plan.source.parentAttemptId !== undefined ? { parentAttemptId: plan.source.parentAttemptId } : {}),
      ...(plan.source.semanticAssessment ? { semanticAssessment: plan.source.semanticAssessment } : {}) }
    : turn;
  return {
    designId: plan.designId,
    designVersion: plan.designVersion,
    userRequest: plan.userRequest,
    ...(source ? { source } : {}),
    actions: plan.actions.map((action) => ({
      id: action.id, targetId: action.targetId, mode: action.mode,
      destination: action.destination.map((clause) => ({
        kind: clause.kind,
        ...(clause.referenceId !== undefined ? { referenceId: clause.referenceId } : {}),
        ...(clause.otherReferenceId !== undefined ? { otherReferenceId: clause.otherReferenceId } : {}),
        ...(clause.direction !== undefined ? { direction: clause.direction } : {}),
        ...(clause.frame !== undefined ? { frame: clause.frame } : {}),
        ...(clause.amount !== undefined ? { amount: clause.amount } : {}),
        ...(clause.distanceM !== undefined ? { distanceM: clause.distanceM } : {}),
      })),
      ...(action.dependsOn !== undefined ? { dependsOn: [...action.dependsOn] } : {}),
      ...(action.jointWith !== undefined ? { jointWith: [...action.jointWith] } : {}),
    })),
    ...(plan.unsupported?.length ? { unsupported: [...plan.unsupported] } : {}),
    ...(plan.deferred?.length ? { deferred: [...plan.deferred] } : {}),
    ...(plan.keepItemIds?.length ? { keepItemIds: [...plan.keepItemIds] } : {}),
  };
}

export function buildProposeBody(input: {
  requestKey: string;
  baseVersion: number;
  scene: SceneDocument;
  form: ProposeForm;
  /** AI-15: the UI language, so the designer notes come in it (absent: the server's default, Turkish). */
  locale?: AiNoteLocale;
}): ProposeBody {
  const planned = input.form.mode === 'PLACE_ONLY' && input.form.moveConsent && input.form.planProposal !== undefined;
  // A plan is exclusive with every targeted-move field and with pins (the server answers PLAN_EXCLUSIVE): none of them is sent with it.
  const form: ProposeForm = planned
    ? { ...input.form, pins: [], moveItemIds: undefined, arrangeVariant: undefined, moveReferenceItemId: undefined, moveReferenceItemIds: undefined, seatingIntent: undefined,
        destinationHint: undefined, canonicalDestination: undefined, userRequest: undefined, extraConstraints: undefined, keepItemIds: undefined }
    : input.form;
  const pins = form.pins.slice(0, PIN_MAX);
  const body: ProposeBody = {
    requestKey: input.requestKey,
    baseVersion: input.baseVersion,
    brief: normaliseBrief(form.brief),
    // AI-14 F8 (D1): no range = no `priceBand` (the AI then picks by fit, not price).
    ...(form.max !== null ? { priceBand: { min: form.min ?? 0, max: form.max } } : {}),
    mode: form.mode,
    // Never sent with another mode: the server answers 400 ALLOW_MOVE_ONLY_PLACE_ONLY.
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent ? { allowMoveManual: true as const } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length ? { moveItemIds: [...form.moveItemIds], ...(form.moveReferenceItemIds ? { moveReferenceItemIds: [...form.moveReferenceItemIds] as [string, string] } : form.moveReferenceItemId ? { moveReferenceItemId: form.moveReferenceItemId } : {}) } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.arrangeVariant ? { arrangeVariant: form.arrangeVariant } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.seatingIntent ? { seatingIntent: form.seatingIntent } : {}),
    // S1.3: part of the body (so of the server hash), passed through exactly like moveItemIds: the same card gives the same body and the same key.
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length && form.destinationHint ? { destinationHint: { ...form.destinationHint } } : {}),
    // S1.4: the canonical destination, the user's own message and the extra constraints: part of the body (so of the server hash), passed through exactly like the hint.
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length && form.canonicalDestination?.length ? { canonicalDestination: form.canonicalDestination.map((clause) => ({ ...clause })) } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length && form.userRequest ? { userRequest: form.userRequest } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length && form.extraConstraints?.length ? { extraConstraints: [...form.extraConstraints] } : {}),
    ...(form.mode === 'PLACE_ONLY' && form.moveConsent && form.moveItemIds?.length && form.keepItemIds?.length ? { keepItemIds: [...form.keepItemIds] } : {}),
    // S1.2: part of the body (so of the server hash): the same view gives the same body and the same key; absent when unknown (never guessed).
    ...(form.mode === 'PLACE_ONLY' && form.viewHeadingRad !== undefined && Number.isFinite(form.viewHeadingRad) ? { viewHeadingRad: form.viewHeadingRad } : {}),
    ...(pins.length > 0 ? { pinnedProductIds: pins } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
    ...(planned && input.form.planProposal ? { plan: planWire(input.form.planProposal) } : {}),
    scene: structuredClone(input.scene),
  };
  return deepFreeze(body);
}

/** Two bodies that differ only in `requestKey` (and the RD-3 `variation`, which only marks a re-run) are the same form. */
export function sameBody(a: ProposeBody, b: ProposeBody): boolean {
  const { requestKey: _a, variation: _va, ...left } = a;
  const { requestKey: _b, variation: _vb, ...right } = b;
  return JSON.stringify(left) === JSON.stringify(right);
}

/** AI-07 E6f: an opening's size and offset in a suggestion. */
const Vec3Guard = z.object({ x: z.number(), y: z.number(), z: z.number() });
const OpeningSpanGuard = z.object({ width: z.number().positive(), height: z.number().positive(), offset: z.number().nonnegative() });

const IntentOutcomeGuard = z.object({
  status: z.enum(['satisfied', 'reduced', 'partial', 'unsupported', 'infeasible', 'unresolved', 'recovery_needed']),
  requirements: z.array(z.object({
    id: z.string(), itemId: z.string(), predicate: z.string(),
    source: z.enum(['canonical', 'followup_hint', 'user_extra', 'keep', 'prohibition', 'legacy_a5', 'pinned']),
    status: z.enum(['satisfied', 'partial', 'unmet', 'unsupported', 'infeasible', 'unverified']),
  })).max(64).optional().catch(undefined),
  // FIX-01 R4: an already-true request; anything but literal true is dropped.
  unchanged: z.literal(true).optional().catch(undefined),
  // S1.2.1: the typed question of a recovery_needed outcome; a malformed or unknown value is dropped, never crashes the panel.
  recovery: z.object({ reason: z.enum(RECOVERY_REASONS), detail: z.string().optional().catch(undefined) }).optional().catch(undefined),
  items: z
    .array(
      z.object({
        itemId: z.string(),
        operation: z.string(),
        frame: z.enum(['view', 'world', 'reference']).optional().catch(undefined),
        direction: z.string().optional().catch(undefined),
        requestedM: z.number().finite().optional().catch(undefined),
        preferredM: z.number().finite().optional().catch(undefined),
        achievedM: z.number().finite(),
        // FIX-01 Part 5: degrees a facing / rotate / beside / against_wall target turned (signed); a malformed value is dropped.
        turnedDeg: z.number().finite().optional().catch(undefined),
      }),
    )
    .default([]),
});

const PlanStatus = z.enum(['satisfied', 'unmet']);
const PlanAttribution = z.enum(['source_verified', 'model_attributed', 'none']);
const PlanReportGuard = z.object({
  outcome: z.string().max(40), applicable: z.boolean(), requiresApproval: z.boolean(), baseVersion: z.number(), sceneDigest: z.string().max(64),
  actions: z.array(z.object({
    actionId: z.string(), targetId: z.string(), mode: z.enum(['move', 'achieve', 'maintain']), status: PlanStatus, effect: z.enum(['moved', 'unchanged']), movedM: z.number().finite(),
    effects: z.array(z.object({ requirementId: z.string(), kind: z.enum(['closer', 'farther']), contributionM: z.number().finite(), status: PlanStatus })).default([]),
    requirements: z.array(z.object({ id: z.string(), itemId: z.string(), source: z.string(), predicate: z.string(), status: z.string() })).default([]),
    // S3.1 (additive, optional: an older receipt has none; a malformed value is dropped, never a crash).
    attribution: z.object({ quantity: PlanAttribution, direction: PlanAttribution }).optional().catch(undefined),
  })).max(8),
  unmetReason: z.string().max(40).optional().catch(undefined),
  refusal: z.object({ code: z.string().max(60), detail: z.string().max(80).optional().catch(undefined) }).optional().catch(undefined),
  residual: z.array(z.object({ text: z.string().max(160), status: z.enum(['unsupported', 'deferred']) })).max(16).optional().catch(undefined),
  failures: z.array(z.object({ category: z.string().max(40), code: z.string().max(60), actionId: z.string().max(128).optional(), requirementId: z.string().max(128).optional(), detail: z.string().max(160).optional() })).max(32).optional().catch(undefined),
});

/** Lenient guard for the response (an older server's receipt must never crash the panel): a bad shape gives `null`. */
const ProposalGuard = z.object({
  proposalId: z.string(),
  replayed: z.boolean().default(false),
  designId: z.string(),
  baseVersion: z.number(),
  mode: z.enum(['FULL_ROOM', 'PLACE_ONLY', 'PICK_ONLY']),
  summary: z.object({
    roomType: z.string().nullable().default(null),
    style: z.array(z.string()).default([]),
    title: z.string().default(''),
  }),
  scene: SceneDocumentSchema,
  aiItemIds: z.array(z.string()),
  band: z
    .object({
      min: z.number(),
      max: z.number(),
      proposalTotal: z.number().default(0),
      belowMin: z.boolean().default(false),
      downgrades: z
        .array(z.object({ slotId: z.string(), fromProductId: z.string(), toProductId: z.string(), savedTry: z.number() }))
        .default([]),
    })
    .nullable(),
  slots: z.array(
    z.object({
      slotId: z.string(),
      layer: z.enum(['FLOOR', 'WALL', 'CEILING', 'DOOR', 'WINDOW', 'LIGHTING', 'APPLIANCE', 'TEXTILE', 'FURNITURE']),
      category: z.string(),
      status: z.enum(['PLACED', 'PICKED', 'FINISH', 'UNPLACED']),
      productId: z.string().nullable(),
      variantId: z.string().nullable().default(null),
      itemIds: z.array(z.string()).default([]),
      unitPrice: z.number().nullable().default(null),
      rationale: z
        .object({
          reason: z.enum(['STYLE_MATCH', 'COLOUR_MATCH', 'SIZE_FIT', 'PRICE_FIT', 'MATERIAL', 'COMPLEMENTS', 'OTHER']),
          note: z.string().nullable().default(null),
        })
        .nullable()
        .default(null),
      target: z
        .object({
          surfaceTarget: z.enum(['FLOOR', 'WALL', 'CEILING']).optional(),
          accentWallIndex: z.number().int().nonnegative().optional(),
          openingId: z.string().optional(),
        })
        .optional(),
      /** AI-07 E6d: a malformed wish is dropped, never the whole proposal. */
      wish: z.object({ colours: z.array(z.string()), matched: z.boolean() }).optional().catch(undefined),
    }),
  ),
  unplaced: z
    .array(
      z.object({
        slotId: z.string(),
        itemId: z.string().nullable().default(null),
        category: z.string().default(''),
        reason: z.string(),
        /** Why a `NO_MATCH` found nothing; absent on proposals stored before it existed. Unknown values are kept as text. */
        cause: z.string().optional(),
        issueCodes: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  warnings: z.array(z.object({ code: z.string(), itemIds: z.array(z.string()).default([]) })).default([]),
  /** S1.2: what the layout did for the requested move; lenient and optional (an older server sends none; a malformed value is dropped, never the whole proposal). */
  intentOutcome: IntentOutcomeGuard.optional().catch(undefined),
  /** S2.3: the plan report; lenient and optional (a malformed value is dropped, which makes the proposal a plain one that is never applied as a plan). */
  plan: PlanReportGuard.optional().catch(undefined),
  unlitFixtureItemIds: z.array(z.string()).default([]),
  /** AI-16 E (S5): the server's added total; a malformed value is dropped, never the whole proposal. */
  addedTotalTry: z.number().optional().catch(undefined),
  /** AI-07 E6e: display text only; a malformed list is dropped, never the whole proposal. */
  unmet: z.array(z.string()).optional().catch(undefined),
  /**
   * AI-15: designer notes. Server-sanitised model text, rendered as plain text only; a malformed list is dropped (no block), never
   * the whole proposal; unknown kinds are left out and the client clamps to 4 x 160 again.
   */
  notes: z
    .array(z.object({ kind: z.string(), text: z.string() }))
    .optional()
    .catch(undefined)
    .transform((list) => {
      const kept = (list ?? [])
        .filter((n): n is AiDesignerNote => (AI_NOTE_KINDS as readonly string[]).includes(n.kind))
        .map((n) => ({ kind: n.kind, text: Array.from(n.text.trim()).slice(0, 160).join('') }))
        .filter((n) => n.text !== '')
        .slice(0, 4);
      return kept.length > 0 ? kept : undefined;
    }),
  /** AI-07 E6f: a malformed list is dropped (no suggestion card), never the whole proposal. */
  openingResizes: z
    .array(
      z.object({
        slotId: z.string(),
        openingId: z.string(),
        openingKind: z.enum(['DOOR', 'WINDOW']),
        productId: z.string(),
        variantId: z.null().catch(null),
        unitPrice: z.number(),
        from: OpeningSpanGuard,
        to: OpeningSpanGuard,
      }),
    )
    .optional()
    .catch(undefined),
  /** AI-20a: a malformed list is dropped (no suggestion rows), never the whole proposal; unknown actions are left out. */
  existingSuggestions: z
    .array(
      z.object({
        id: z.string(),
        itemId: z.string(),
        action: z.string(),
        reason: z.string(),
        note: z.string().nullable().catch(null),
        from: z.object({ productId: z.string(), position: Vec3Guard, rotationY: z.number() }),
        to: z.object({ position: Vec3Guard, rotationY: z.number() }).optional(),
        swap: z.object({ productId: z.string(), variantId: z.null().catch(null), unitPrice: z.number() }).optional(),
        priceDeltaTry: z.number(),
      }),
    )
    .optional()
    .catch(undefined)
    .transform((list) => {
      const kept = (list ?? [])
        .filter((s): s is AiSuggestion => (
          (s.action === 'REMOVE') || (s.action === 'MOVE' && s.to !== undefined) || (s.action === 'SWAP' && s.swap !== undefined)
        ))
        .map((s) => ({ ...s, note: s.note === null ? null : Array.from(s.note.trim()).slice(0, 120).join('') || null }));
      return kept.length > 0 ? kept : undefined;
    }),
  allowance: z.object({ remaining: z.number() }),
});

export function parseProposal(raw: unknown): AiProposal | null {
  const parsed = ProposalGuard.safeParse(raw);
  if (!parsed.success) return null;
  // `target: undefined` members are dropped so `toEqual`-style checks and JSON stay clean.
  return parsed.data as AiProposal;
}

/** `POST /designs/:id/ai/propose`. Not a react-query mutation: `EmbedHost.isSaveMutation` would take `baseVersion` for a save. */
export const proposeRequest = (designId: string, body: ProposeBody, signal?: AbortSignal): Promise<unknown> =>
  api<unknown>(`/designs/${designId}/ai/propose`, { method: 'POST', body, signal });

export const alternativesRequest = (
  designId: string,
  body: AlternativesRequest,
  signal?: AbortSignal,
): Promise<AlternativesResponse> =>
  api<AlternativesResponse>(`/designs/${designId}/ai/alternatives`, { method: 'POST', body, signal });

export const acceptRequest = (designId: string, body: AcceptRequest): Promise<unknown> =>
  api<unknown>(`/designs/${designId}/ai/accept`, { method: 'POST', body });

/** AI-24: image-backed jobs resume by receipt only. This GET cannot create or charge a proposal. */
export const proposalReceiptRequest = (designId: string, requestKey: string, signal?: AbortSignal): Promise<unknown> =>
  api<unknown>(`/designs/${designId}/ai/proposals/${encodeURIComponent(requestKey)}`, { signal });
