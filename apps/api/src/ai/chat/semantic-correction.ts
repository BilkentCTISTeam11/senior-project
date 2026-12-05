import type { PlanFailure } from '../propose/plan-failures';
import type { Placement } from './chat.events';

type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
const normalize = (s: string) => s.trim().normalize('NFC');
const residualsOf = (card: Rearrange) => [
  ...(card.planProposal?.unsupported ?? []).map(text => ['unsupported', normalize(text)].join(':')),
  ...(card.planProposal?.deferred ?? []).map(text => ['deferred', normalize(text)].join(':')),
  ...(card.extraConstraints ?? []).map(text => ['legacy', normalize(text)].join(':')),
];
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
  const remaining = residualsOf(next);
  for (const residual of residualsOf(first)) {
    const index = remaining.indexOf(residual);
    if (index < 0) failures.push({ category: 'missing_requirement', code: 'CORRECTION_RESIDUAL_DROPPED' });
    else remaining.splice(index, 1);
  }
  return failures;
}

export type SemanticCheck = { verified: boolean; failures: readonly PlanFailure[]; retryable: boolean };
export type CorrectionDecision =
  | { kind: 'accept'; parentAttemptId?: string }
  | { kind: 'retry'; failures: readonly PlanFailure[] }
  | { kind: 'clarify'; failures: readonly PlanFailure[] };

const correctable = new Set<PlanFailure['category']>([
  'missing_requirement', 'wrong_target', 'wrong_reference', 'quantity_mismatch', 'direction_mismatch', 'contradiction',
]);

export class SemanticCorrectionTurn {
  private first?: { card: Rearrange; attemptId: string };
  private phase: 'initial' | 'pending' | 'correction' | 'closed' = 'initial';

  get pending() { return this.phase === 'pending'; }
  get correcting() { return this.phase === 'correction'; }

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
    const unsafe = previous ? correctionIntegrity(previous.card, card) : [];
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
