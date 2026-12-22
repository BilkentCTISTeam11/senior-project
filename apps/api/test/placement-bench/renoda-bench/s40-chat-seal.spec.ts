import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from '../../../src/ai/chat/chat.service';
import { ChatTools } from '../../../src/ai/chat/tools';
import type { ChatEvent, ChatStatus } from '../../../src/ai/chat/chat.events';
import type { AiChatRequest, AiChatResult } from '../../../src/ai/ai.types';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';
import { S34_CASES } from '../../live/renoda-s34-cases';
import { BASE_VERSION, DESIGN_ID, productDimsOf, roomDocumentOf, sceneOf } from './plan-cases';
import { chatMessages, type FakeChatRow } from './s31-chat-fixture';
import { chatTools, decode, ON, OWNER, restoreEnv, setEnv } from './s31-wiring';
import { samePoseExactly } from './geometry';

/*
 * S4.0 W3: the legacy multi-target move (archived S3.4 S24:tr first response) is SEALED by the REAL ChatService agent loop. Wiring:
 *   scripted provider (archived tool_use, then a plain answer)  ->  real ChatService  ->  real ChatTools  ->  real ChatDesignTools
 *   (propose_rearrange, LEGACY_GROUP_TO_ACTIONS conversion runs inside the loop)  ->  startPlanCardAttempt / storePlanCard / issuedPlanCardOf
 *   (as in chat.service.ts)  ->  stored assistant row  ->  real AiProposeService plan path reading those stored rows.
 * No provider call, no database, ANTHROPIC_API_KEY blank. Geometry is measured from the scene the service returns, against the baseline scene.
 */
const FIRST = resolve(__dirname, '../../../../../docs/evals-plans/S3_4_results/first-attempts-s34.jsonl');
const archived = new Map(readFileSync(FIRST, 'utf8').split('\n').filter(Boolean).map((line) => { const r = JSON.parse(line) as { key: string; reply: { calls: { input: Record<string, unknown> }[] } }; return [r.key, r.reply] as const; }));
const S24 = S34_CASES.find((c) => c.id === 'S24')!;
const brief = S24.brief.tr!;
const archivedInput = () => structuredClone(archived.get('S24:tr')!.calls[0]!.input);
const CONV = '00000000-0000-4000-8000-0000000000c9';
const MOVED = ['sofa-1', 'table-1', 'chair-1', 'tv-1'];

type Row = { id: string; conversationId: string; role: string; content: unknown; truncated: boolean };
type Sc = { items: { id: string; position: { x: number; y: number; z: number }; rotationY: number }[] };

const answer = (content: unknown[], stop_reason = 'end_turn') => ({ message: { content, stop_reason }, callId: 'scripted', costMicroUsd: 100n, usage: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 1 } as unknown as AiChatResult);

async function chatTurn() {
  setEnv(ON);
  const rows: Row[] = [];
  const events: ChatEvent[] = [];
  const toolResults: { name: string; result: Awaited<ReturnType<ChatTools['execute']>> }[] = [];
  const db = {
    aiConversation: { findFirst: vi.fn().mockResolvedValue({ id: CONV, title: 'Yeni konuşma' }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    aiChatMessage: {
      findMany: vi.fn(async () => rows.filter((r) => r.conversationId === CONV)),
      create: vi.fn(async ({ data }: { data: Omit<Row, 'id'> }) => { const row = { ...structuredClone(data), id: randomUUID() }; rows.push(row); return row; }),
    },
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(db)),
  };
  const designTools = chatTools(S24);
  const tools = new ChatTools({} as never, {} as never, designTools);
  const execute = tools.execute.bind(tools);
  vi.spyOn(tools, 'execute').mockImplementation(async (...args) => { const result = await execute(...args); toolResults.push({ name: args[0], result }); return result; });
  const status: ChatStatus = { currentPlan: { id: 'p', code: 'premium', name: 'Premium' }, customer: true, enabled: true, tiers: ['fast', 'balanced', 'strong'], modes: ['fast', 'auto', 'balanced', 'strong'], creditsUsed: 0, creditsLeft: 3000, dailyLeft: 200, monthlyCostCapMicroUsd: 10000000n };
  const scripts = [answer([{ type: 'tool_use', id: 'tu-1', name: 'propose_rearrange', input: { designId: DESIGN_ID, note: brief.slice(0, 190), ...archivedInput() } }], 'tool_use'), answer([{ type: 'text', text: 'Plan hazır.' }])];
  const requests: AiChatRequest[] = [];
  const ai = { streamChat: vi.fn(async (request: AiChatRequest) => { requests.push({ messages: JSON.parse(JSON.stringify(request.messages)) } as AiChatRequest); const next = scripts.shift(); if (!next) throw new Error('scripted provider exhausted'); return next; }) };
  const lease = { renew: vi.fn(), release: vi.fn(), subject: 'user:owner' };
  const config = { chat: { enabled: true, anonEnabled: true, fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' }, ai: { key: 'offline-fake-never-used' } };
  const service = new ChatService(db as never, { assertTurn: vi.fn().mockResolvedValue(status), status: vi.fn().mockResolvedValue(status), charge: vi.fn().mockResolvedValue(undefined),
    turnBudgetMicroUsd: vi.fn().mockResolvedValue(3_000_000n), refundUnbilled: vi.fn().mockResolvedValue(true) } as never,
    { choose: vi.fn().mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'scripted' }) } as never, tools, ai as never,
    { acquire: vi.fn().mockResolvedValue(lease) } as never, { assertUserMonthlyBudget: vi.fn() } as never, { operationUsage: vi.fn().mockResolvedValue({ rows: [] }) } as never, config as never,
    { definition: { name: 'delegate' }, execute: vi.fn() } as never, { definitions: [{ name: 'draft_inquiry' }], execute: vi.fn() } as never, { definition: { name: 'visual_search' }, execute: vi.fn() } as never);
  await service.send(OWNER, CONV, { text: brief, designId: DESIGN_ID }, (e) => events.push(e), new AbortController().signal);
  return { rows, events, toolResults, ai, requests, tools };
}

/** The real AiProposeService plan path, reading the stored chat rows the real ChatService wrote. */
function world(rows: Row[]) {
  const live: FakeChatRow[] = rows.map((r) => ({ id: r.id, conversationId: r.conversationId, role: r.role, text: '', content: r.content as unknown[], userId: OWNER, deletedAt: null }));
  const scene = sceneOf(S24);
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, scene };
  const ok = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
  const consume = vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot }));
  const service = new AiProposeService(
    { owned: vi.fn(async () => design), roomDocument: vi.fn(async () => roomDocumentOf(S24.room)), evaluate: vi.fn(ok), assertProductRules: vi.fn(async () => undefined) } as never,
    { aiProposalReceipt: vi.fn(async () => null), assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(), forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })), consumeAiProposal: consume } as never,
    { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => ({ subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) })) } as never,
    { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
    { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, { run: vi.fn(async () => { throw new Error('plan path must not run the S1 pipeline'); }) } as never,
    { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() }, aiChatMessage: chatMessages(live) } as never, { get: () => false } as never, { contextForRoom: vi.fn(async () => null) } as never,
  );
  const send = (plan: PlanProposal) => service.propose(OWNER, DESIGN_ID, { requestKey: 'k-' + randomUUID(), baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan } as never);
  const code = (plan: PlanProposal) => send(plan).then(() => 'RESOLVED', (e: { response?: { code?: string; details?: { rule?: string } } }) => e.response?.details?.rule ?? e.response?.code ?? String(e));
  return { send, code, consume };
}

beforeEach(() => { expect(process.env.ANTHROPIC_API_KEY ?? '').toBe(''); });
afterEach(() => { restoreEnv(); vi.restoreAllMocks(); });

describe('S4.0 W3: the legacy S24:tr group move is sealed as a plan card by the real ChatService loop', () => {
  it('seals, issues, executes through the service; a tampered and an unissued copy are refused', async () => {
    const t = await chatTurn();
    expect(t.events.some((e) => e.event === 'error'), JSON.stringify(t.events.filter((e) => e.event === 'error'))).toBe(false);

    // (1) the tool result inside the loop: normalized + a 4-action plan on the four ids
    const toolCall = t.toolResults.filter((r) => r.name === 'propose_rearrange');
    expect(toolCall).toHaveLength(1);
    const result = toolCall[0]!.result;
    expect(result.is_error, result.content).toBeUndefined();
    expect(decode(result.content).normalized).toEqual(['LEGACY_GROUP_TO_ACTIONS']);
    const toolPlan = (result.placement as { planProposal: PlanProposal }).planProposal;
    expect(toolPlan.actions.map((a) => a.targetId)).toEqual(MOVED);
    expect(toolPlan.actions.every((a) => a.mode === 'move')).toBe(true);
    // the model's tool_result reached the provider on round two (the loop really ran the tool)
    expect(JSON.stringify(t.requests[1]!.messages)).toContain('LEGACY_GROUP_TO_ACTIONS');

    // (2) sealed: a stored plan-card block on the terminal assistant row, no model-assessed mark, no parent; the streamed card carries the issued identity
    const assistant = t.rows.filter((r) => r.role === 'assistant');
    const sealedRows = assistant.filter((r) => Array.isArray(r.content) && (r.content as { type?: string }[]).some((b) => b.type === 'renoda_plan_card'));
    expect(sealedRows).toHaveLength(1);
    const block = (sealedRows[0]!.content as Record<string, unknown>[]).find((b) => b.type === 'renoda_plan_card') as { attempt: { attemptId: string; proposal: PlanProposal }; semanticAssessment?: string; parentAttemptId?: string };
    expect(block.semanticAssessment).toBeUndefined();
    expect(block.parentAttemptId).toBeUndefined();
    expect(block.attempt.proposal.actions.map((a) => a.targetId)).toEqual(MOVED);
    const placementEvents = t.events.filter((e) => e.event === 'placement');
    expect(placementEvents).toHaveLength(1);
    const card = (placementEvents[0] as unknown as { data: { planProposal: PlanProposal } }).data.planProposal;
    expect(card.source).toMatchObject({ conversationId: CONV, assistantMessageId: sealedRows[0]!.id, attemptId: block.attempt.attemptId });
    expect(card.source).not.toHaveProperty('parentAttemptId');
    expect(card.source).not.toHaveProperty('semanticAssessment');
    expect(card.userRequest).toBe(brief);
    expect(card.actions.map((a) => a.targetId)).toEqual(MOVED);

    // (3) the issued card executes through the real service plan path; poses measured independently against the baseline
    const w = world(t.rows);
    const out = await w.send(card);
    expect(w.consume).toHaveBeenCalledTimes(1);
    const after = (out as unknown as { scene: Sc }).scene;
    const before = sceneOf(S24) as unknown as Sc;
    const dz: Record<string, number> = {};
    for (const id of MOVED) {
      const b = before.items.find((i) => i.id === id)!, a = after.items.find((i) => i.id === id)!;
      dz[id] = a.position.z - b.position.z;
      expect(Math.abs(dz[id]! - 0.4), `${id} dz`).toBeLessThanOrEqual(0.01);
      expect(a.position.x).toBeCloseTo(b.position.x, 2);
    }
    const others = before.items.filter((i) => !MOVED.includes(i.id));
    expect(others.map((i) => i.id)).toEqual(expect.arrayContaining(['cabinet-1']));
    for (const item of others) expect(samePoseExactly(item as never, after.items.find((i) => i.id === item.id) as never), `${item.id} untouched`).toBe(true);
    console.log('S4.0 W3 evidence', JSON.stringify({ normalized: decode(result.content).normalized, targets: toolPlan.actions.map((a) => a.targetId), assistantMessageId: (card.source as { assistantMessageId?: string }).assistantMessageId, attemptId: block.attempt.attemptId, dz, untouched: others.map((i) => i.id), plan: (out as unknown as { plan: { outcome: string; applicable: boolean } }).plan.outcome }));

    // (4) tampered (one action destination changed) and unissued (no assistant seal) are refused; neither consumes a receipt
    const tampered: PlanProposal = { ...card, actions: card.actions.map((a, i) => (i === 0 ? { ...a, destination: [{ kind: 'displacement', direction: 'south', distanceM: 0.9, frame: 'world' } as never] } : a)) };
    const refused = world(t.rows);
    expect(await refused.code(tampered)).toBe('PLAN_CARD_MISMATCH');
    const { source, ...rest } = card;
    const unissued: PlanProposal = { ...rest, source: { conversationId: source!.conversationId, messageId: source!.messageId } } as PlanProposal;
    expect(await refused.code(unissued)).toBe('PLAN_CARD_UNBOUND');
    expect(refused.consume).not.toHaveBeenCalled();
  });
});
