import type { PlanFailure } from '../propose/plan-failures';
import { canonicalResiduals, droppedResiduals, type Residual } from '../propose/residuals';
import type { Placement } from './chat.events';
import { mechanismOf, recoveryCategoryOf, scopeIntegrity, type RecoveryCategory, type RecoveryScope } from './recovery-turn';

type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
const legacyRows = (card: Rearrange): Residual[] => (card.extraConstraints ?? []).map(text => ({ text, status: 'unsupported' as const }));
const residualsOf = (card: Rearrange) => canonicalResiduals(card.planProposal ?? {});
const movableOf = (card: Rearrange) => card.planProposal
  ? card.planProposal.actions.filter(a => a.mode !== 'maintain').map(a => a.targetId)
  : card.moveItemIds ?? [];
const keepOf = (card: Rearrange) => card.planProposal?.keepItemIds ?? card.keepItemIds ?? [];

export const semanticCorrectionEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.NODE_ENV !== 'production' && env.AI_SEMANTIC_CORRECTION === 'on';

/** Use the initial server-resolved authorization as a ceiling. Empty legacy scope is never whole-room consent here. */
export function correctionIntegrity(first: Rearrange, next: Rearrange): PlanFailure[] {
  const failures: PlanFailure[] = [];
  if (first.designId !== next.designId || first.designVersion !== next.designVersion)
    failures.push({ category: 'revision_conflict', code: 'CORRECTION_REVISION_CHANGED' });
  const permitted = new Set(movableOf(first)), keep = new Set(keepOf(next));
  if (movableOf(next).some(id => !permitted.has(id)) || keepOf(first).some(id => !keep.has(id))
      || next.products.length > 0 || (!next.planProposal && !next.moveItemIds?.length))
    failures.push({ category: 'integration_conflict', code: 'CORRECTION_AUTHORIZATION_CHANGED' });
  // S4.0: one canonical comparison (propose/residuals.ts). Case / punctuation of a residual may change; its requirement and its category may not.
  const dropped = [
    ...droppedResiduals(residualsOf(first), residualsOf(next), { sameStatus: true }),
    ...droppedResiduals(legacyRows(first), legacyRows(next)),
  ];
  for (const _ of dropped) failures.push({ category: 'missing_requirement', code: 'CORRECTION_RESIDUAL_DROPPED' });
  return failures;
}

export type SemanticCheck = { verified: boolean; failures: readonly PlanFailure[]; retryable: boolean };
export type CorrectionDecision =
  | { kind: 'accept'; parentAttemptId?: string }
  | { kind: 'retry'; failures: readonly PlanFailure[] }
  | { kind: 'clarify'; failures: readonly PlanFailure[] };

/** S3.3: what to do with a propose_rearrange TOOL error of the first attempt. `answer` = no retry, the typed error goes back to the model to tell the user. */
export type ToolFailureDecision =
  | { kind: 'retry'; category: RecoveryCategory }
  | { kind: 'answer'; category: RecoveryCategory }
  | { kind: 'clarify'; category: RecoveryCategory; failures: readonly PlanFailure[] };

const correctable = new Set<PlanFailure['category']>([
  'missing_requirement', 'wrong_target', 'wrong_reference', 'quantity_mismatch', 'direction_mismatch', 'contradiction',
]);

export class SemanticCorrectionTurn {
  private first?: { card?: Rearrange; scope?: RecoveryScope; attemptId: string };
  private phase: 'initial' | 'pending' | 'correction' | 'closed' = 'initial';
  private blocked = false;
  /** S3.3: the category that entered the shared retry (diagnostics). */
  retryCategory?: RecoveryCategory;

  get pending() { return this.phase === 'pending'; }
  get correcting() { return this.phase === 'correction'; }
  /** S3.3: after a non-retryable tool failure no further propose_rearrange call of this turn runs. */
  get cardsBlocked() { return this.blocked; }
  /** S3.3: the first attempt's scope when it was a tool error (the lineage parent of the repaired card). */
  get toolScope() { return this.first?.scope; }
  get toolAttemptId() { return this.first?.scope ? this.first.attemptId : undefined; }

  /**
   * S3.3: a propose_rearrange TOOL error on the FIRST attempt. tool_contract and semantic errors take the ONE shared retry (the same attempt a
   * semantic correction uses) when the server could derive an authorised scope from the raw input; without one it is a clarification. Ambiguous,
   * unsupported, infeasible, exhausted and security / revision errors never retry.
   */
  failTool(code: string, scope: RecoveryScope | undefined, attemptId: string): ToolFailureDecision {
    const category = recoveryCategoryOf(code);
    if (this.phase !== 'initial') return { kind: 'clarify', category, failures: [{ category: 'integration_conflict', code: 'CORRECTION_LIMIT' }] };
    if (mechanismOf(category) !== 'planner_retry') { this.blocked = true; this.phase = 'closed'; return { kind: 'answer', category }; }
    if (!scope) { this.phase = 'closed'; return { kind: 'clarify', category, failures: [{ category: 'missing_requirement', code: 'RECOVERY_SCOPE_UNRESOLVED' }] }; }
    this.first = { scope, attemptId };
    this.retryCategory = category;
    this.phase = 'pending';
    return { kind: 'retry', category };
  }

  /** Call once, immediately before the one planner retry. */
  startCorrection() {
    if (!this.pending) return false;
    this.phase = 'correction';
    return true;
  }

  async inspect(card: Rearrange, attemptId: string, verify: () => Promise<SemanticCheck>): Promise<CorrectionDecision> {
    if (this.phase !== 'initial' && this.phase !== 'correction')
      return { kind: 'clarify', failures: [{ category: 'integration_conflict', code: 'CORRECTION_LIMIT' }] };
    const previous = this.correcting ? this.first : undefined;
    this.phase = 'closed';
    const unsafe = previous?.card ? correctionIntegrity(previous.card, card) : previous?.scope ? scopeIntegrity(previous.scope, card) : [];
    if (unsafe.length) return { kind: 'clarify', failures: unsafe };

    const verdict = await verify();
    if (verdict.verified && !verdict.failures.length)
      return { kind: 'accept', ...(previous ? { parentAttemptId: previous.attemptId } : {}) };
    if (!previous && verdict.retryable && verdict.failures.length && verdict.failures.every(f => correctable.has(f.category))) {
      this.first = { card: structuredClone(card), attemptId };
      this.phase = 'pending';
      return { kind: 'retry', failures: verdict.failures };
    }
    return { kind: 'clarify', failures: verdict.failures };
  }
}

/** Extra calls stay inside the chat turn's lease, credit balance and an independent feature cap. */
export class SemanticTurnBudget {
  planner = 0;
  verifier = 0;
  correction = 0;
  http = 0;
  costMicroUsd = 0n;
  confirmations = 0;
  /** S3.3: the pre-loop routing classifier call (a provider call like any other: counted here and in `http`). */
  routing = 0;
  readonly started = performance.now();
  get remaining() { return 400_000n - this.costMicroUsd; }

  begin(kind: 'planner' | 'verifier' | 'correction') {
    if (this.remaining <= 0n || this.http + 2 > 30 || (kind === 'verifier' && this.verifier >= 2)
      || (kind === 'correction' && this.correction >= 1)) return false;
    this[kind]++;
    return true;
  }

  providerRequest = () => {
    if (this.http >= 30) throw new Error('Semantic turn provider limit');
    this.http++;
  };
}

/** S3.3: the one per-turn ledger (planner, verifier, correction, routing and every provider HTTP request, count_tokens and retries included). */
export type TurnLedger = SemanticTurnBudget;
