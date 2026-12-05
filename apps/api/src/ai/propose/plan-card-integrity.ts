import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PlanCardSourceSchema, PlanProposalSchema, PlanTurnSourceSchema } from './plan-proposal';

const CandidateSchema = PlanProposalSchema.extend({ source: PlanTurnSourceSchema });
const AttemptSchema = z.object({ attemptId: z.string().uuid(), proposal: CandidateSchema }).strict();
export type PlanCardAttempt = z.infer<typeof AttemptSchema>;

const PLAN_CARD_BLOCK = 'renoda_plan_card';
const StoredCardSchema = z.object({
  type: z.literal(PLAN_CARD_BLOCK), attempt: AttemptSchema,
  note: z.string().max(200).optional(), parentAttemptId: z.string().uuid().optional(), semanticAssessment: z.literal('model_attributed').optional(),
}).strict().refine(({ attempt, parentAttemptId }) => attempt.attemptId !== parentAttemptId);
type StoredPlanCard = z.infer<typeof StoredCardSchema>;

export function startPlanCardAttempt(attemptId: string, value: unknown, turn: {
  designId?: string; userRequest?: string; source?: z.infer<typeof PlanTurnSourceSchema>;
}): PlanCardAttempt | undefined {
  const candidate = AttemptSchema.safeParse({ attemptId, proposal: value });
  if (!candidate.success) return undefined;
  const { proposal } = candidate.data;
  if (proposal.designId !== turn.designId || proposal.userRequest !== turn.userRequest || !isDeepStrictEqual(proposal.source, turn.source)) return undefined;
  return candidate.data;
}

/** A correction must retain every residual in its original category, including repeated entries. */
export function retainsPlanResiduals(attempt: PlanCardAttempt, parent: PlanCardAttempt): boolean {
  return (['deferred', 'unsupported'] as const).every((key) => {
    const remaining = [...(attempt.proposal[key] ?? [])];
    return (parent.proposal[key] ?? []).every((residual) => {
      const index = remaining.indexOf(residual);
      if (index < 0) return false;
      remaining.splice(index, 1);
      return true;
    });
  });
}

/** Only a normal terminal assistant answer stores an issued card. The row id completes the identity. */
export function storePlanCard(attempt: PlanCardAttempt, note: string | undefined, parent?: PlanCardAttempt, modelAssessed = false): StoredPlanCard | undefined {
  if (parent && (parent.proposal.designId !== attempt.proposal.designId || parent.proposal.designVersion !== attempt.proposal.designVersion
    || parent.proposal.userRequest !== attempt.proposal.userRequest || !isDeepStrictEqual(parent.proposal.source, attempt.proposal.source)
    || !retainsPlanResiduals(attempt, parent))) return undefined;
  const parsed = StoredCardSchema.safeParse({ type: PLAN_CARD_BLOCK, attempt, note, ...(parent ? { parentAttemptId: parent.attemptId } : {}), ...(modelAssessed ? { semanticAssessment: 'model_attributed' } : {}) });
  return parsed.success ? parsed.data : undefined;
}

export function isPlanCardBlock(block: unknown): boolean {
  return typeof block === 'object' && block !== null && 'type' in block && block.type === PLAN_CARD_BLOCK;
}

export function issuedPlanCardOf(content: unknown, assistantMessageId: string) {
  if (!Array.isArray(content)) return undefined;
  const cards = content.filter(isPlanCardBlock);
  if (cards.length !== 1) return undefined;
  const parsed = StoredCardSchema.safeParse(cards[0]);
  if (!parsed.success) return undefined;
  const { attempt, parentAttemptId, note, semanticAssessment } = parsed.data;
  const source = PlanCardSourceSchema.safeParse({ ...attempt.proposal.source, assistantMessageId, attemptId: attempt.attemptId,
    ...(parentAttemptId ? { parentAttemptId } : {}), ...(semanticAssessment ? { semanticAssessment } : {}) });
  if (!source.success) return undefined;
  return { kind: 'rearrange' as const, designId: attempt.proposal.designId, designVersion: attempt.proposal.designVersion, products: [],
    ...(note !== undefined ? { note } : {}), planProposal: { ...attempt.proposal, source: source.data } };
}
