/**
 * S2.3 Phase D: how a coordinated multi-action plan (the card's untrusted `planProposal` and the server's `plan: PlanReport`) is shown.
 * Pure: the chat hook builds the view (names resolved from the editor), the card turns it into text. Nothing here decides what is applied;
 * the apply policy lives in `ai.store.applySelected` and `useChatPlacement`.
 */
import { effectiveProduct } from '@keyif/scene-engine';
import { z } from 'zod';
import type { SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import type { AiPlanReport, PlanProposalWire } from './ai.types';

/** S2.3: the card's untrusted plan; strict at every level so an unknown field never rides along (the wire copy is whitelisted again in `planWire`). */
const planClause = z.object({ kind: z.string().min(1).max(64), referenceId: z.string().min(1).max(128).optional(), otherReferenceId: z.string().min(1).max(128).optional(), direction: z.string().min(1).max(64).optional(), frame: z.string().min(1).max(32).optional(), amount: z.string().min(1).max(64).optional(), distanceM: z.number().finite().min(0).max(100).optional() }).strict();
const planIds = z.array(z.string().min(1).max(128)).max(8);
const planTurn = z.object({ conversationId: z.string().uuid(), messageId: z.string().uuid() }).strict();
const issuedPlanSource = planTurn.extend({ assistantMessageId: z.string().uuid(), attemptId: z.string().uuid(), parentAttemptId: z.string().uuid().optional(), semanticAssessment: z.literal('model_attributed').optional() });
export const planProposalSchema = z.object({
  designId: z.string().min(1).max(128), designVersion: z.number().int().min(0), userRequest: z.string().trim().min(1).max(2000),
  source: z.union([issuedPlanSource, planTurn]).optional(),
  actions: z.array(z.object({ id: z.string().min(1).max(128), targetId: z.string().min(1).max(128), mode: z.enum(['move', 'achieve', 'maintain']), destination: z.array(planClause).min(1).max(2), dependsOn: planIds.optional(), jointWith: planIds.optional() }).strict()).min(1).max(8),
  unsupported: z.array(z.string().min(1).max(120)).min(1).max(4).optional(),
  /** S3.1: what the model will do with another tool or turn; carried to the server as a residual, never dropped. */
  deferred: z.array(z.string().min(1).max(120)).min(1).max(4).optional(), keepItemIds: planIds.min(1).optional(),
}).strict();
export interface PlanResidualView { text: string; status: 'unsupported' | 'deferred' }
export interface PlanClauseView { kind: string; ref?: string; other?: string; direction?: string; distanceM?: number }
export interface PlanActionView {
  actionId: string; targetId: string; name: string; mode: 'move' | 'achieve' | 'maintain';
  /** What the card asked for (absent when the view is built from a response alone). */
  destination: PlanClauseView[];
  /** What the server measured (absent before a response). */
  status?: 'satisfied' | 'unmet'; effect?: 'moved' | 'unchanged'; movedM?: number;
}
export interface PlanView {
  /** The server's outcome word (`satisfied`, `partial`, `unsafe`, ...) once a response exists. */
  outcome?: string; applicable?: boolean; requiresApproval?: boolean;
  actions: PlanActionView[];
  requirements: { id: string; predicate: string; status: string; actionId: string }[];
  /**
   * S4.0: what the plan does NOT do, one canonical list (the card's `unsupported` + `deferred` and the server's `residual`, merged by wording).
   * `unsupported` = no tool can do it; `deferred` = a separate step (an existing tool) outside this card. Never satisfied, never dropped.
   */
  residual: PlanResidualView[];
  /** i18n key of the reason a plan did not (fully) apply; absent for a satisfied plan. */
  reasonKey?: string;
}

const REASON_CODES = new Set([
  'STALE_REVISION', 'STALE', 'CONTRADICTORY_ACTIONS', 'UNSUPPORTED_OPERATION', 'UNRESOLVED_ACTION', 'AMBIGUOUS_REFERENCE', 'MISSING_REFERENCE',
  'BINDING', 'POLICY', 'INVALID_BUDGET', 'UNSAFE_BASELINE', 'POST_SAVE_GATE', 'POST_PHYSICAL_SAFETY', 'POST_PRODUCT_RULES', 'POST_LEDGER', 'PLAN_SHADOW',
  'INVALID_PLAN', 'DUPLICATE_ID',
]);
const OUTCOME_WORDS = new Set(['partial', 'infeasible', 'not_found', 'budget_exhausted', 'unsupported', 'contradictory', 'unresolved', 'stale', 'rejected', 'unsafe']);
const KEY = 'assistant.design.plan';

/** The reason a plan response did not apply (or only partly): refusal code first, then the outcome word, then a generic sentence. */
export function planReasonKey(plan: Pick<AiPlanReport, 'outcome' | 'refusal' | 'unmetReason'> | null | undefined): string {
  if (!plan) return `${KEY}.reason.GENERIC`;
  const code = plan.refusal?.code;
  if (code && REASON_CODES.has(code)) return `${KEY}.reason.${code}`;
  // Refusal codes that are an outcome word in capitals (INFEASIBLE, NOT_FOUND, BUDGET_EXHAUSTED, UNSAFE, ...).
  if (code && OUTCOME_WORDS.has(code.toLowerCase())) return `${KEY}.outcome.${code.toLowerCase()}`;
  if (OUTCOME_WORDS.has(plan.outcome)) return `${KEY}.outcome.${plan.outcome}`;
  if (plan.unmetReason && OUTCOME_WORDS.has(plan.unmetReason)) return `${KEY}.outcome.${plan.unmetReason}`;
  return `${KEY}.reason.GENERIC`;
}

const ERROR_CODES = new Set(['PLAN_EXECUTOR_DISABLED', 'PLAN_VETO', 'PLAN_INVALID', 'PLAN_ITEM_UNKNOWN', 'PLAN_DESIGN_MISMATCH', 'PLAN_FIELD_FORBIDDEN', 'PLAN_EXCLUSIVE', 'PLAN_NEEDS_MOVE_CONSENT']);
const CARD_INTEGRITY_CODES = new Set(['PLAN_CARD_UNBOUND', 'PLAN_CARD_MISMATCH', 'USER_REQUEST_UNBOUND', 'USER_REQUEST_MISMATCH']);
/** Server codes of a refused plan REQUEST (an HTTP error, no receipt) that mean "the card is out of date" (the card is stale, ask again). */
export const PLAN_STALE_CODES: ReadonlySet<string> = new Set(['VERSION_CONFLICT', 'SCENE_STALE', 'PLAN_STALE']);
/** The i18n key of an HTTP error of a plan request, or null when it is not a plan-specific error (the generic proposal failure then applies). */
export function planErrorKey(code: string, details?: unknown): string | null {
  if (PLAN_STALE_CODES.has(code)) return 'assistant.design.staleMoveCard';
  if (CARD_INTEGRITY_CODES.has(code)) return `${KEY}.error.PLAN_CARD_INVALID`;
  const rule = details && typeof details === 'object' && typeof (details as { rule?: unknown }).rule === 'string' ? (details as { rule: string }).rule : undefined;
  const effective = code === 'VALIDATION_FAILED' && rule ? rule : code;
  return ERROR_CODES.has(effective) ? `${KEY}.error.${effective}` : null;
}

const clauseOf = (clause: { kind: string; referenceId?: string; otherReferenceId?: string; direction?: string; distanceM?: number }, nameOf: (id: string) => string): PlanClauseView =>
  ({ kind: clause.kind, ...(clause.direction ? { direction: clause.direction } : {}), ...(clause.distanceM !== undefined ? { distanceM: clause.distanceM } : {}), ...(clause.referenceId ? { ref: nameOf(clause.referenceId) } : {}), ...(clause.otherReferenceId ? { other: nameOf(clause.otherReferenceId) } : {}) });

/** Names of the scene's items as the editor shows them (`fallback` for an item the scene no longer holds). */
export function itemNamer(scene: SceneDocument | null | undefined, products: Record<string, EditorProduct>, fallback: string): (id: string) => string {
  return (id) => {
    const placed = scene?.items.find((item) => item.id === id);
    return (placed && effectiveProduct(placed, products[placed.productId])?.name) || fallback;
  };
}

/** Same folding as the server's `propose/residuals.ts` `residualKey` (case, diacritics, Turkish dotless i, punctuation, spacing). */
const residualKey = (text: string): string => text.normalize('NFD').replace(/\p{M}+/gu, '').replace(/ı/g, 'i').replace(/İ/g, 'i').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Merge residual rows by exact folded wording: the first text is shown, `unsupported` wins when both categories name it. Paraphrases stay separate rows. */
export function mergeResidualViews(...groups: readonly (readonly PlanResidualView[])[]): PlanResidualView[] {
  const out: PlanResidualView[] = [];
  const at = new Map<string, number>();
  for (const row of groups.flat()) {
    const key = residualKey(row.text);
    if (!key) continue;
    const index = at.get(key);
    if (index === undefined) { at.set(key, out.length); out.push({ text: row.text, status: row.status }); }
    else if (row.status === 'unsupported') out[index] = { text: out[index]!.text, status: 'unsupported' };
  }
  return out;
}

/** What the card asks for, before any response. */
export function requestedPlanView(plan: PlanProposalWire, nameOf: (id: string) => string): PlanView {
  return {
    actions: plan.actions.map((action) => ({ actionId: action.id, targetId: action.targetId, name: nameOf(action.targetId), mode: action.mode, destination: action.destination.map((clause) => clauseOf(clause, nameOf)) })),
    requirements: [], residual: mergeResidualViews((plan.unsupported ?? []).map((text) => ({ text, status: 'unsupported' as const })), (plan.deferred ?? []).map((text) => ({ text, status: 'deferred' as const }))),
  };
}

/** The requested actions together with the server's report (per action movement, requirements, reason). Display only. */
export function reportedPlanView(plan: PlanProposalWire, report: AiPlanReport, nameOf: (id: string) => string): PlanView {
  const base = requestedPlanView(plan, nameOf);
  const byId = new Map(report.actions.map((action) => [action.actionId, action] as const));
  const satisfied = report.outcome === 'satisfied';
  return {
    ...base, outcome: report.outcome, applicable: report.applicable, requiresApproval: report.requiresApproval,
    actions: base.actions.map((action) => {
      const reported = byId.get(action.actionId);
      return reported ? { ...action, status: reported.status, effect: reported.effect, movedM: reported.movedM } : action;
    }),
    requirements: report.actions.flatMap((action) => action.requirements.filter((r) => r.source !== 'keep' && r.source !== 'prohibition').map((r) => ({ id: r.id, predicate: r.predicate, status: r.status, actionId: action.actionId }))),
    // S4.0: what the plan did not do (never satisfied): the card's own residuals and the server's report, ONE row per requirement.
    residual: mergeResidualViews(base.residual, (report.residual ?? []).map((r) => ({ text: r.text, status: r.status }))),
    ...(satisfied && report.applicable ? {} : { reasonKey: planReasonKey(report) }),
  };
}
