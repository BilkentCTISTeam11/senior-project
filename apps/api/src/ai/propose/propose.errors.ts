import { AiHttpException } from '../ai-http';

export type ProposalFailureReason =
  | 'BASELINE_BLOCKED' | 'PINNED_UNUSABLE' | 'PINNED_OVER_BUDGET' | 'TOO_MANY_ITEMS' | 'BUDGET_TOO_LOW' | 'NO_CANDIDATES'
  | 'NOTHING_PLACED' | 'TOO_LARGE' | 'RETRIES_EXHAUSTED' | 'COST_CAP' | 'SAVE_RULES' | 'WALL_TIME'
  /** AI-12 F4: the brief was not a room/home design request. No receipt, no debit; the call stays in `ai_calls`. */
  | 'OFF_TOPIC';

const STATUS: Record<ProposalFailureReason, number> = {
  BASELINE_BLOCKED: 422, PINNED_UNUSABLE: 422, PINNED_OVER_BUDGET: 422, TOO_MANY_ITEMS: 422, BUDGET_TOO_LOW: 422,
  NO_CANDIDATES: 422, NOTHING_PLACED: 422, TOO_LARGE: 422, OFF_TOPIC: 422,
  RETRIES_EXHAUSTED: 502, COST_CAP: 502, SAVE_RULES: 502,
  WALL_TIME: 504,
};

/**
 * `AI_PROPOSAL_FAILED`: a proposal that could not be produced. It is a feature code, not an `AiErrorCode`. None of these
 * debits the allowance. `details.reason` plus structured hints (`minimumTotal`, issue codes), never prompt or model text.
 */
export class AiProposalFailedException extends AiHttpException {
  constructor(readonly reason: ProposalFailureReason, hints: Record<string, unknown> = {}) {
    super(STATUS[reason], 'AI_PROPOSAL_FAILED', 'The proposal could not be completed.', { reason, ...hints });
  }
}
