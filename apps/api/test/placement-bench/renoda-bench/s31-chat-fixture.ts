import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { issuedPlanCardOf, storePlanCard } from '../../../src/ai/propose/plan-card-integrity';
import { PlanTurnSourceSchema, type PlanProposal } from '../../../src/ai/propose/plan-proposal';

/**
 * S3.1 test fixture: a fake `prisma.aiChatMessage` that honours the exact filter the plan path uses (message id, conversation id, role,
 * conversation owner and deletion), so a test proves the binding rules and not just a canned answer.
 */
export const CONV_ID = '00000000-0000-4000-8000-0000000000c1';
export const MSG_ID = '00000000-0000-4000-8000-0000000000e1';
export const CONV_SOURCE = { conversationId: CONV_ID, messageId: MSG_ID } as const;

export interface FakeChatRow { id: string; conversationId: string; role: string; text: string; content?: unknown[]; userId: string; deletedAt: Date | null }
export const chatRow = (text: string, over: Partial<FakeChatRow> = {}): FakeChatRow =>
  ({ id: MSG_ID, conversationId: CONV_ID, role: 'user', text, userId: 'owner', deletedAt: null, ...over });

export function chatMessages(rows: FakeChatRow[]) {
  return {
    findFirst: vi.fn(async ({ where }: { where: { id: string; conversationId: string; role: string; conversation: { id?: string; userId: string; deletedAt: null } } }) => {
      const row = rows.find((r) => r.id === where.id && r.conversationId === where.conversationId && r.role === where.role
        && r.conversationId === (where.conversation.id ?? r.conversationId) && r.userId === where.conversation.userId && r.deletedAt === where.conversation.deletedAt);
      return row ? { content: row.content ?? [{ type: 'text', text: row.text }] } : null;
    }),
  };
}

/**
 * A growing store of stored user messages for specs that build plan cards through the chat TOOL (which has no stored turn here):
 * `bind(plan)` registers the card's own text as a stored user message of `owner` and returns the card with its `source`. A card that
 * already carries a `source` is returned unchanged, so a test can alter the client text AFTER binding (the S3.1 mismatch case).
 */
export function chatBinder(owner: string) {
  const rows: FakeChatRow[] = [];
  let n = 0;
  const bound = new WeakMap<object, unknown>();
  const bind = (plan: PlanProposal): PlanProposal => {
    if (plan.source) return issueFixturePlan(plan, rows, owner);
    if (bound.has(plan)) return bound.get(plan) as PlanProposal;
    const id = `00000000-0000-4000-8000-${String(0x1000 + ++n).padStart(12, '0')}`;
    rows.push(chatRow(plan.userRequest, { id, userId: owner }));
    const out = issueFixturePlan({ ...plan, source: { conversationId: CONV_ID, messageId: id } }, rows, owner);
    bound.set(plan, out);
    return out;
  };
  return { rows, bind, aiChatMessage: chatMessages(rows) };
}

export function issueFixturePlan(plan: PlanProposal, rows: FakeChatRow[], owner: string): PlanProposal {
  const source = PlanTurnSourceSchema.safeParse(plan.source);
  if (!source.success) return plan;
  const id = randomUUID();
  const block = storePlanCard({ attemptId: randomUUID(), proposal: { ...plan, source: source.data } }, undefined);
  const card = block && issuedPlanCardOf([block], id);
  if (!card) return plan;
  rows.push(chatRow('Plan ready.', { id, role: 'assistant', content: [block], userId: owner, conversationId: source.data.conversationId }));
  return card.planProposal;
}
