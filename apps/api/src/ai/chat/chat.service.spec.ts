import { userRequestOfStored } from '../propose/user-turn';
import type { PlanProposal } from '../propose/plan-proposal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger, NotFoundException } from '@nestjs/common';
import sharp from 'sharp';
import { plainToInstance } from 'class-transformer';
import { AnonymousChatDto } from './chat.dto';
import { ChatService, completeToolHistory } from './chat.service';
import { ChatError, type ChatEvent, type ChatStatus, type ProductCard } from './chat.events';
import { AiHttpException } from '../ai-http';
import { AiChatCreditsError, AiError } from '../ai.errors';
import type { AiChatRequest, AiChatResult } from '../ai.types';
import { untrustedData } from './tools';
import { ChatDesignTools } from './design-tools';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ProductsService } from '../../catalog/products.service';
import type { DesignsService } from '../../rooms/designs.service';
import { buildLayoutRequest, LAYOUT_REQUEST_TOOL, type LayoutRequestIntent } from './layout-alternatives-request';
import { SEMANTIC_CLARIFY, SEMANTIC_CLARIFY_EN } from './semantic-chat';
import { clarificationOf } from './recovery-turn';
import { QUESTION_LIMIT_NOTICE, QUESTION_LIMIT_PROMPT } from './question-limit';

const card: ProductCard = { id: '019a1122-1234-7123-8123-123456789abc', slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'Sofa', dimsCm: { width: 200, depth: 90, height: 80 }, colours: [], styleTags: [], image: null };
const text = (value: string) => ({ type: 'text', text: value });
const call = (id = 't1', name = 'search_products', input: unknown = { limit: 2 }) => ({ type: 'tool_use', id, name, input });
const result = (content: unknown[] = [text('Merhaba')], stop_reason = 'end_turn', outputTokens = 10) => ({ message: { content, stop_reason }, callId: 'a', costMicroUsd: 100n, usage: { inputTokens: 10, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 1 } as unknown as AiChatResult);
function setup(history: { role: string; content: unknown }[] = [], layoutDev = false) {
  const events: ChatEvent[] = [];
  const saved: Record<string, unknown>[] = [];
  const db = {
    aiConversation: { findFirst: vi.fn().mockResolvedValue({ id: 'c', title: 'Yeni konuşma' }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    aiChatMessage: { findMany: vi.fn(async (args?: { orderBy?: { createdAt?: string }[] }) => (args?.orderBy?.[0]?.createdAt === 'desc' ? [...history].reverse() : history)), create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { saved.push(data); return { id: `m${saved.length}` }; }) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  const status: ChatStatus = { currentPlan: { id: 'p', code: 'free', name: 'Free' }, customer: true, enabled: true, tiers: ['fast', 'balanced'], modes: ['fast', 'auto'], creditsUsed: 1, creditsLeft: 19, dailyLeft: 29, monthlyCostCapMicroUsd: 10000000n };
  const credits = {
    assertTurn: vi.fn().mockResolvedValue(status), status: vi.fn().mockResolvedValue(status), charge: vi.fn().mockResolvedValue(undefined),
    turnBudgetMicroUsd: vi.fn().mockResolvedValue(299000n), refundUnbilled: vi.fn().mockResolvedValue(true),
  };
  const router = { choose: vi.fn().mockResolvedValue({ tier: 'fast', model: 'claude-haiku-5-5', reason: 'score_simple' }) };
  const tools = { assertDesignOwner: vi.fn().mockResolvedValue(undefined), definitionsFor: vi.fn().mockReturnValue([{ name: 'search_products' }, { name: 'propose_placement' }]), definitions: [{ name: 'search_products' }], execute: vi.fn().mockResolvedValue({ content: untrustedData({ items: [card] }), products: [card] }) };
  const ai = { streamChat: vi.fn<(request: AiChatRequest) => Promise<AiChatResult>>().mockResolvedValue(result()) };
  const lease = { renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined), subject: 'user:u' };
  const leases = { acquire: vi.fn().mockResolvedValue(lease) };
  const limits = { assertUserMonthlyBudget: vi.fn().mockResolvedValue(undefined) };
  const usage = { operationUsage: vi.fn().mockResolvedValue({ rows: [] }) };
  const config = { chat: { enabled: true, anonEnabled: true, fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' }, ai: { key: 'test-key' }, aiDesignAlternativesDev: layoutDev };
  const delegate = { definition: { name: 'delegate' }, execute: vi.fn().mockResolvedValue({ content: untrustedData({ summary: 'Worker private output', items: [card] }), products: [card] }) };
  const commerce = { definitions: [{ name: 'draft_inquiry' }, { name: 'configure_modular' }], execute: vi.fn().mockResolvedValue({ content: untrustedData({ pending: true }) }) };
  const visual = { definition: { name: 'visual_search' }, execute: vi.fn().mockResolvedValue({ content: untrustedData({ kind: 'style_matches', items: [card] }), products: [card] }) };
  type Args = ConstructorParameters<typeof ChatService>;
  const layout = { prepareChatRequest: vi.fn() };
  const service = new ChatService(db as unknown as Args[0], credits as unknown as Args[1], router as unknown as Args[2], tools as unknown as Args[3], ai as unknown as Args[4], leases as unknown as Args[5], limits as unknown as Args[6], usage as unknown as Args[7], config as unknown as Args[8], delegate as unknown as Args[9], commerce as unknown as Args[10], visual as unknown as Args[11], layout as unknown as Args[12]);
  const abort = new AbortController();
  const emit = (event: ChatEvent) => events.push(event);
  return { commerce, visual, delegate, limits, service, db, credits, router, tools, ai, leases, lease, config, saved, events, abort, emit, layout, send: () => service.send('u', 'c', { text: 'Koltuk' }, emit, abort.signal) };
}
// Owner decision 2026-12-09: AI_TOOL_RECOVERY is ON unless set. These suites predate it and assert the plain (kill switch) behaviour; the recovery suite below stubs 'on' itself.
beforeEach(() => { vi.stubEnv('AI_TOOL_RECOVERY', 'off'); });
afterEach(() => { vi.unstubAllEnvs(); });
describe('chat agent loop', () => {
  it('streams ordered tier, provisional delta, tools, final delta, grounded products, usage and done', async () => {
    const h = setup();
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('Arıyorum'); return result([call()], 'tool_use'); });
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.(`Önerim ${card.id}`); return result([text(`Önerim ${card.id}`)]); });
    await h.send();
    // O1: the prose streamed before the tool round is discarded by the client (reset_text) before the tools run.
    expect(h.events.map((e) => e.event)).toEqual(['tier', 'delta', 'notice', 'tool', 'tool', 'delta', 'products', 'usage', 'done']);
    expect(h.events[2]).toEqual({ event: 'notice', data: { code: 'reset_text' } });
    expect(h.events.find((e) => e.event === 'products')?.data).toEqual({ items: [card] });
    expect(h.lease.release).toHaveBeenCalledOnce();
  });
  it('O1: the tool round is stored and replayed exactly as the provider returned it (thinking, text, tool_use); only the live stream and the reload hide the scratch prose', async () => {
    const h = setup();
    const thinking = { type: 'thinking', thinking: 'plan', signature: 'sig' };
    const round = [thinking, text('Arıyorum'), call()];
    h.ai.streamChat.mockResolvedValueOnce(result(round, 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([text(`Önerim ${card.id}`)]));
    await h.send();
    const toolRow = h.saved.find((row) => row.role === 'assistant' && Array.isArray(row.content) && row.content.some((b) => b.type === 'tool_use'));
    expect(toolRow?.content).toEqual(round);
    const replayed = h.ai.streamChat.mock.calls[1]![0].messages.at(-2)!;
    expect(replayed).toEqual({ role: 'assistant', content: round });
    // What is stored is shown on reload without the scratch prose, glued to nothing: only the user text and the final answer.
    const stored = h.saved.map((row) => ({ role: String(row.role), content: row.content }));
    const detail = await setup(stored).service.detail('u', 'c');
    expect(detail.messages.map((m) => [m.role, m.text])).toEqual([['user', 'Koltuk'], ['assistant', `Önerim ${card.id}`]]);
    expect(JSON.stringify(detail)).not.toContain('Arıyorum');
  });
  it('O1: a stop while the model is writing a tool-calling round does not save the scratch prose as the visible answer', async () => {
    const h = setup();
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('Şimdi arıyorum'); request.onToolUse?.(); h.abort.abort(); throw new AiError('AI_ABORTED'); });
    await h.send();
    expect(h.saved.at(-1)).toMatchObject({ truncated: true, content: [text('Yanıt kesildi.')] });
    expect(JSON.stringify(h.saved.map((row) => row.content))).not.toContain('Şimdi arıyorum');
  });
  it('returns two tool results together in one user message and reuses operation identity', async () => {
    const h = setup(); let second: AiChatRequest | undefined;
    h.ai.streamChat.mockResolvedValueOnce(result([call('one'), call('two')], 'tool_use'));
    h.ai.streamChat.mockImplementationOnce(async (request) => { second = structuredClone({ ...request, onText: undefined, onToolUse: undefined, signal: undefined, lease: undefined }); return result(); });
    await h.send();
    const messages = second!.messages;
    expect(messages.at(-1)?.role).toBe('user');
    expect(messages.at(-1)?.content).toEqual([expect.objectContaining({ type: 'tool_result', tool_use_id: 'one' }), expect.objectContaining({ type: 'tool_result', tool_use_id: 'two' })]);
    expect(new Set(h.ai.streamChat.mock.calls.map(([r]) => r.operationId)).size).toBe(1);
  });
  it('propagates invalid tool inputs as is_error results and sanitizes unknown tool names in events', async () => {
    const h = setup(); h.tools.execute.mockResolvedValue({ content: untrustedData({ error: 'INVALID_TOOL_INPUT' }), is_error: true } as never);
    h.ai.streamChat.mockResolvedValueOnce(result([call('x', 'secret\nevent: done', { limit: 999 })], 'tool_use'));
    await h.send();
    expect(h.saved.find((row) => row.role === 'user' && Array.isArray(row.content) && row.content.some((b) => b.type === 'tool_result'))?.content).toEqual([expect.objectContaining({ is_error: true })]);
    expect(h.events.filter((e) => e.event === 'tool').map((e) => e.data)).toEqual([{ name: 'unknown', status: 'started' }, { name: 'unknown', status: 'error' }]);
  });
  it('runs twelve tool rounds, then makes one tool-free wrap-up call that answers from what it found', async () => {
    const h = setup(); const requests: AiChatRequest[] = [];
    h.ai.streamChat.mockImplementation(async (request) => { requests.push(structuredClone({ ...request, onText: undefined, onToolUse: undefined, signal: undefined, lease: undefined })); return requests.length <= 12 ? result([call(`t${requests.length}`)], 'tool_use') : result([text('Şunu buldum; eksik olan şu.')]); });
    await h.send();
    expect(h.tools.execute).toHaveBeenCalledTimes(12); expect(h.ai.streamChat).toHaveBeenCalledTimes(13);
    expect(requests.slice(0, 12).every((request) => request.toolChoice === undefined)).toBe(true);
    const last = requests[12]!;
    expect(last.toolChoice).toBe('none'); expect(last.tools.length).toBeGreaterThan(0); expect(last.maxTokens).toBe(1500);
    expect(last.system.at(-1)?.text).toContain('tool-call budget');
    expect(last.messages.at(-1)?.role).toBe('user'); expect(completeToolHistory(last.messages.map((m) => ({ role: m.role, content: m.content })))).toBe(true);
    expect(h.saved.at(-1)).toMatchObject({ truncated: false, content: [text('Şunu buldum; eksik olan şu.')] });
    expect(JSON.stringify(h.saved.map((row) => row.content))).not.toContain('uzadı'); expect(h.events.at(-1)?.event).toBe('done');
    expect(h.events.some((e) => e.event === 'error')).toBe(false);
  });
  it('ends a turn whose wrap-up call still asks for a tool with a plain partial answer, never an error or "conversation too long"', async () => {
    const h = setup(); h.ai.streamChat.mockResolvedValue(result([call()], 'tool_use'));
    await h.send();
    expect(h.tools.execute).toHaveBeenCalledTimes(12); expect(h.ai.streamChat).toHaveBeenCalledTimes(13);
    expect(h.events.some((e) => e.event === 'error')).toBe(false); expect(h.events.at(-1)?.event).toBe('done');
    const answer = h.saved.at(-1)!;
    expect(answer).toMatchObject({ role: 'assistant', truncated: true }); expect(JSON.stringify(answer.content)).toContain('net bir sonuca ulaşamadım'); expect(JSON.stringify(answer.content)).not.toContain('uzadı');
    expect(completeToolHistory(h.saved.map((row) => ({ role: String(row.role), content: row.content })))).toBe(true);
  });
  it('wraps up early, before the round cap, when the turn is about to run out of output tokens (no max_tokens stop)', async () => {
    const h = setup(); const requests: AiChatRequest[] = [];
    h.ai.streamChat.mockImplementation(async (request) => { requests.push(structuredClone({ ...request, onText: undefined, onToolUse: undefined, signal: undefined, lease: undefined })); return requests.length <= 3 ? result([call(`t${requests.length}`)], 'tool_use', 1100) : result([text('Elimdekiyle yanıt.')]); });
    await h.send();
    expect(requests).toHaveLength(4); expect(requests[3]!.toolChoice).toBe('none'); expect(requests[3]!.effort).toBe('low');
    expect(h.events.some((e) => e.event === 'notice' && (e.data as { code: string }).code === 'max_tokens')).toBe(false);
    expect(h.saved.at(-1)).toMatchObject({ truncated: false, content: [text('Elimdekiyle yanıt.')] });
  });
  it('ends with a plain partial answer when the wrap-up call fails or returns nothing, but still propagates budget errors', async () => {
    for (const mode of ['provider', 'empty'] as const) {
      const h = setup(); let n = 0;
      h.ai.streamChat.mockImplementation(async () => { n += 1; if (n <= 12) return result([call(`t${n}`)], 'tool_use'); if (mode === 'provider') throw new AiError('AI_PROVIDER_ERROR'); return result([], 'max_tokens'); });
      await h.send();
      expect(h.events.some((e) => e.event === 'error')).toBe(false); expect(h.events.at(-1)?.event).toBe('done');
      expect(JSON.stringify(h.saved.at(-1)!.content)).toContain('net bir sonuca ulaşamadım'); expect(JSON.stringify(h.saved.at(-1)!.content)).not.toContain('Yanıt sınırına');
    }
    const budget = setup(); let m = 0;
    budget.ai.streamChat.mockImplementation(async () => { m += 1; if (m <= 12) return result([call(`t${m}`)], 'tool_use'); throw new AiError('AI_BUDGET_EXCEEDED'); });
    await budget.send();
    expect(budget.events.at(-1)).toEqual({ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } });
  });
  it('replays a wall-finish card from history and drops a malformed one', async () => {
    const { designCardsFromHistory } = await import('./chat.service');
    const placement = { kind: 'wall_finish', designId: card.id, walls: [1, 2], allWalls: false, requestedHex: '#1f4d2b', paint: { source: 'library', key: 'wall/paint-forest', hex: '#2f4a3a', deltaE: 6.2 } };
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement, exact: false }) }])).toEqual({ placement });
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement: { ...placement, walls: [] } }) }])).toEqual({});
  });
  it('replays a replace card with the current item price and size, and drops a malformed current block', async () => {
    const { designCardsFromHistory } = await import('./chat.service');
    const placement = { kind: 'replace', designId: card.id, itemId: 'item-a', product: card, itemName: 'Old sofa', current: { price: 1200, currency: 'TRY', dimsCm: { width: 200, depth: 90, height: 80 } } };
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement }) }])).toEqual({ placement });
    const { current: _current, ...legacy } = placement;
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement: legacy }) }])).toEqual({ placement: legacy });
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement: { ...placement, current: { price: -1 } } }) }])).toEqual({});
  });
  it('replays a remove card with its items, what rests on them and the saving, and drops malformed ones', async () => {
    const { designCardsFromHistory } = await import('./chat.service');
    const placement = { kind: 'remove', designId: card.id, items: [{ itemId: 'tvu', name: 'TV unit', image: null, price: 3000 }], alsoRemoved: [{ itemId: 'tv', name: 'TV', image: 'https://img/tv.jpg', price: 12000 }], saving: 15000, currency: 'TRY' };
    const replay = (value: unknown) => designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', pending: true, placement: value }) }]);
    expect(replay(placement)).toEqual({ placement });
    const { alsoRemoved: _a, saving: _s, currency: _c, ...minimal } = placement;
    expect(replay(minimal)).toEqual({ placement: minimal });
    expect(replay({ ...placement, items: [] })).toEqual({});
    expect(replay({ ...placement, items: Array.from({ length: 9 }, (_, i) => ({ itemId: `i${i}`, name: 'x', image: null })) })).toEqual({});
    expect(replay({ ...placement, saving: -1 })).toEqual({});
  });
  it('continues a very long conversation: newest turns only reach the model, a note lists what was left out, no stop', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => [{ role: 'user', content: [text(`soru ${i}`)] }, { role: 'assistant', content: [text(`cevap ${i}`)] }]).flat();
    const h = setup(rows); let sent: AiChatRequest | undefined;
    h.ai.streamChat.mockImplementationOnce(async (request) => { sent = structuredClone({ ...request, onText: undefined, onToolUse: undefined, signal: undefined, lease: undefined }); return result(); });
    await h.send();
    expect(h.events.some((e) => e.event === 'error')).toBe(false); expect(h.events.at(-1)?.event).toBe('done');
    expect(sent!.messages.length).toBeLessThanOrEqual(100); expect(sent!.messages[0]?.role).toBe('user');
    expect(JSON.stringify(sent!.messages.at(-2))).toContain('cevap 149'); expect(JSON.stringify(sent!.messages.at(-1))).toContain('Koltuk');
    expect(sent!.system.some((block) => block.text.includes('left out'))).toBe(true);
    expect(sent!.system.slice(0, 1)).toHaveLength(1);
  });
  it('reads the newest stored rows, not the oldest, and skips a crashed turn instead of refusing the conversation', async () => {
    const h = setup([{ role: 'user', content: [text('çöken')] }, { role: 'assistant', content: [call('lost')] }, { role: 'user', content: [text('sonraki')] }, { role: 'assistant', content: [text('tamam')] }]);
    let sent: AiChatRequest | undefined;
    h.ai.streamChat.mockImplementationOnce(async (request) => { sent = structuredClone({ ...request, onText: undefined, onToolUse: undefined, signal: undefined, lease: undefined }); return result(); });
    await h.send();
    expect(h.db.aiChatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 600 }));
    expect(JSON.stringify(sent!.messages)).not.toContain('lost'); expect(JSON.stringify(sent!.messages)).toContain('sonraki');
    expect(h.events.some((e) => e.event === 'error')).toBe(false);
  });
  it.each(['returned', 'thrown'])('resets provisional text before a %s refusal', async (mode) => {
    const h = setup(); h.ai.streamChat.mockImplementationOnce(async (request) => {
      request.onText?.('provisional');
      if (mode === 'thrown') throw new AiError('AI_REFUSAL');
      return result([text('unsafe')], 'refusal');
    });
    await h.send();
    expect(h.events.slice(1, 5)).toEqual([{ event: 'delta', data: { text: 'provisional' } }, { event: 'notice', data: { code: 'reset_text' } }, { event: 'notice', data: { code: 'refusal' } }, { event: 'delta', data: { text: expect.stringContaining('yardımcı olamıyorum') } }]);
    expect(h.saved.map((row) => JSON.stringify(row.content)).join('')).not.toContain('unsafe');
    expect(h.events.at(-1)?.event).toBe('done');
  });
  it('marks a max_tokens response truncated and finishes with a notice', async () => {
    const h = setup(); h.ai.streamChat.mockResolvedValue(result([text('short')], 'max_tokens'));
    await h.send();
    expect(h.events).toContainEqual({ event: 'notice', data: { code: 'max_tokens' } });
    expect(h.saved.at(-1)).toMatchObject({ truncated: true, content: [text('short')] });
    expect(h.events.at(-1)?.event).toBe('done');
  });
  it('stores an aborted partial response as truncated without done', async () => {
    const h = setup(); h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('partial'); h.abort.abort(); throw new AiError('AI_ABORTED'); });
    await h.send();
    expect(h.saved.at(-1)).toMatchObject({ truncated: true, content: [text('partial')] });
    expect(h.events.some((e) => e.event === 'done' || e.event === 'error')).toBe(false);
    expect(h.lease.release).toHaveBeenCalledOnce();
  });
  it.each(['CREDITS_EXHAUSTED', 'MODE_NOT_IN_PLAN', 'CHAT_DAILY_LIMIT', 'AI_NOT_CONFIGURED'])('rejects %s before routing, model calls or a charge', async (code) => {
    const h = setup();
    if (code === 'AI_NOT_CONFIGURED') h.config.ai.key = ''; else h.credits.assertTurn.mockRejectedValue(new ChatError(code));
    await h.send(); expect(h.events).toEqual([{ event: 'error', data: { code } }]);
    expect(h.router.choose).not.toHaveBeenCalled(); expect(h.ai.streamChat).not.toHaveBeenCalled();
    expect(h.credits.charge).not.toHaveBeenCalled(); expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
  });
  it('deletes only an owned conversation under the user lease', async () => {
    const h = setup(); await h.service.remove('u', 'c');
    expect(h.leases.acquire).toHaveBeenCalledWith('user:u');
    expect(h.db.aiConversation.updateMany).toHaveBeenCalledWith({ where: { id: 'c', userId: 'u', deletedAt: null }, data: { deletedAt: expect.any(Date) } });
    expect(h.lease.release).toHaveBeenCalledOnce();
    h.db.aiConversation.findFirst.mockResolvedValueOnce(null);
    await expect(h.service.remove('u', 'other')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.db.aiConversation.updateMany).toHaveBeenCalledTimes(1);
  });
  it('returns text and referenced grounded cards without private thinking or raw tool inputs', async () => {
    const h = setup([
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret-thought', signature: 'private' }, call('t', 'search_products', { query: 'private-query' })] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: untrustedData({ items: [card, { id: 'invalid' }] }) }] },
      { role: 'assistant', content: [text(`Product ${card.id}`)] },
      { role: 'assistant', content: [text('No reference')] },
    ]);
    const detail = await h.service.detail('u', 'c');
    expect(detail.messages).toHaveLength(2); expect(detail.messages[0]?.products).toEqual([card]); expect(detail.messages[1]?.products).toEqual([]);
    expect(JSON.stringify(detail)).not.toMatch(/secret-thought|private-query|tool_use|signature/);
  });
});
describe('anonymous chat boundaries', () => {
  it('uses text-only history at fast tier without touching storage', async () => {
    const h = setup(); await h.service.anonymous({ text: ' Hi ', history: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Hi' }] }, h.emit, h.abort.signal);
    expect(h.ai.streamChat).toHaveBeenCalledWith(expect.objectContaining({ userId: undefined, model: 'claude-haiku-5-5', messages: [{ role: 'user', content: [text('Hello')] }, { role: 'assistant', content: [text('Hi')] }, { role: 'user', content: [text('Hi')] }] }));
    expect(h.saved).toHaveLength(0); expect(h.db.aiChatMessage.findMany).not.toHaveBeenCalled(); expect(h.leases.acquire).not.toHaveBeenCalled();
  });
  it('hides the endpoint when disabled', async () => {
    const h = setup(); h.config.chat.anonEnabled = false;
    await expect(h.service.anonymous({ text: 'hi' }, h.emit, h.abort.signal)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.ai.streamChat).not.toHaveBeenCalled();
  });
  it.each(['whitespace', 'unpaired', 'too-long', 'strong'])('rejects invalid anonymous %s before spending', async (kind) => {
    const h = setup();
    const dto = kind === 'whitespace' ? { text: '   ' } : kind === 'strong' ? { text: 'hi', mode: 'strong' as const } : { text: 'hi', history: Array.from({ length: kind === 'too-long' ? 22 : 1 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'assistant' | 'user', text: 'old' })) };
    await h.service.anonymous(dto, h.emit, h.abort.signal);
    expect(h.ai.streamChat).not.toHaveBeenCalled(); expect(h.saved).toHaveLength(0); expect(h.events.at(-1)?.event).toBe('error');
  });
});

it('keeps total chat output within 4000 tokens across tool rounds', async () => {
  const h = setup();
  h.ai.streamChat.mockResolvedValueOnce(result([call()], 'tool_use', 3000));
  await h.send();
  expect(h.ai.streamChat.mock.calls[0]![0].maxTokens).toBe(4000);
  expect(h.ai.streamChat.mock.calls[1]![0].maxTokens).toBe(1000);
});
it('distinguishes the turn cost ceiling and the existing per-user budget cap without sending model requests', async () => {
  const h = setup(); h.ai.streamChat.mockRejectedValueOnce(new AiChatCreditsError());
  await h.send();
  // S6 review: the client's refusal against the turn budget is the turn ceiling (no credits upsell).
  expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'CHAT_TURN_LIMIT' } });
  const monthly = setup(); monthly.limits.assertUserMonthlyBudget.mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
  await monthly.send(); expect(monthly.ai.streamChat).not.toHaveBeenCalled();
  expect(monthly.events.at(-1)).toEqual({ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } });
});

describe('mapFromHistory', () => {
  it('rebuilds only a well-formed store map from a tool result', async () => {
    const { mapFromHistory } = await import('./chat.service');
    const map = { kind: 'store_map', vendorName: 'V', vendorSlug: 'v', locations: [{ id: 'l', name: 'S', address: 'A', city: 'Ankara', district: null, latitude: 1, longitude: 2 }] };
    expect(mapFromHistory([{ type: 'tool_result', content: `<UNTRUSTED_DATA>\n${JSON.stringify(map)}\n</UNTRUSTED_DATA>` }])).toMatchObject({ vendorSlug: 'v', locations: [{ city: 'Ankara' }] });
    expect(mapFromHistory([{ type: 'tool_result', content: '<UNTRUSTED_DATA>\n{"kind":"store_map"}\n</UNTRUSTED_DATA>' }])).toBeUndefined();
    expect(mapFromHistory([{ type: 'text', text: 'x' }])).toBeUndefined();
  });
});

describe('P2 design context boundary', () => {
  it('rejects a foreign open design before routing, saving or model calls', async () => {
    const h = setup(); h.tools.assertDesignOwner.mockRejectedValue(new NotFoundException());
    await h.service.send('u', 'c', { text: 'Sığar mı?', designId: card.id }, h.emit, h.abort.signal);
    expect(h.tools.assertDesignOwner).toHaveBeenCalledWith('u', card.id);
    expect(h.saved).toHaveLength(0); expect(h.ai.streamChat).not.toHaveBeenCalled();
    expect(h.events).toEqual([{ event: 'error', data: { code: 'NOT_FOUND' } }]);
  });
  it('passes verified context to routing and system, and auth identity to tools', async () => {
    const h = setup();
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    const placement = { designId: card.id, products: [card] };
    h.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_placement', { designId: card.id, productIds: [card.id] })], 'tool_use'));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, ...placement }), placement } as never);
    await h.service.send('u', 'c', { text: 'Yerleştir', designId: card.id }, h.emit, h.abort.signal);
    expect(h.router.choose).toHaveBeenCalledWith(expect.objectContaining({ designId: card.id }));
    expect(h.ai.streamChat.mock.calls[0]![0].system).toContainEqual(expect.objectContaining({ text: expect.stringContaining(card.id) }));
    expect(h.tools.execute).toHaveBeenCalledWith('propose_placement', expect.anything(), 'u');
    expect(h.events).toContainEqual({ event: 'placement', data: placement });
  });
  it('FIX-01 Part 6: a rotate / facing / beside / against_wall card passes the chat placement schema (it is not dropped as invalid)', async () => {
    const h = setup(); h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    const canonicalDestination = [{ kind: 'rotate', deg: -90 }];
    const placement = { designId: card.id, kind: 'rearrange', designVersion: 8, products: [], note: 'turn', moveItemIds: ['chair'], canonicalDestination, userRequest: 'Berjeri 90 derece sola döndür' };
    h.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_rearrange', { designId: card.id, note: 'turn' })], 'tool_use'));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement }), placement } as never);
    await h.service.send('u', 'c', { text: 'Berjeri 90 derece sola döndür', designId: card.id }, h.emit, h.abort.signal);
    expect(h.events).toContainEqual({ event: 'placement', data: expect.objectContaining({ canonicalDestination }) });
    for (const clause of [{ kind: 'facing', referenceId: 'tv' }, { kind: 'beside', referenceId: 'sofa', side: 'left' }, { kind: 'against_wall', wallIndex: 1 }]) {
      const again = setup(); again.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
      again.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
      const card2 = { ...placement, canonicalDestination: [clause] };
      again.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_rearrange', { designId: card.id, note: 'x' })], 'tool_use'));
      again.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement: card2 }), placement: card2 } as never);
      await again.service.send('u', 'c', { text: 'taşı', designId: card.id }, again.emit, again.abort.signal);
      expect(again.events, clause.kind).toContainEqual({ event: 'placement', data: expect.objectContaining({ canonicalDestination: [clause] }) });
    }
  });
  it('S1.4: propose_rearrange gets the user\'s own message (verbatim, at most 2000 characters) as the turn; other tools do not; the canonical card passes through', async () => {
    const h = setup(); h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }, { name: 'propose_placement' }]);
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    const placement = { designId: card.id, kind: 'rearrange', designVersion: 8, products: [], note: 'closer', moveItemIds: ['lamp'], moveReferenceItemId: 'sofa', canonicalDestination: [{ kind: 'closer', referenceId: 'sofa', amount: 'little' }], userRequest: 'Lambayı kanepeye biraz yaklaştır' };
    h.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_rearrange', { designId: card.id, note: 'closer' })], 'tool_use'));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement }), placement } as never);
    await h.service.send('u', 'c', { text: '  Lambayı kanepeye biraz yaklaştır ', designId: card.id }, h.emit, h.abort.signal);
    expect(h.tools.execute).toHaveBeenCalledWith('propose_rearrange', { designId: card.id, note: 'closer' }, 'u', undefined, { userRequest: 'Lambayı kanepeye biraz yaklaştır', source: { conversationId: 'c', messageId: 'm1' } });
    expect(h.events).toContainEqual({ event: 'placement', data: placement });
    // an interaction context still rides as the 4th argument; a long message is cut at 2000 characters
    const long = setup(); long.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    long.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    long.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_rearrange', { designId: card.id, note: 'x' })], 'tool_use'));
    await long.service.send('u', 'c', { text: 'y'.repeat(3000), designId: card.id }, long.emit, long.abort.signal);
    expect(long.tools.execute.mock.calls[0]![4]).toEqual({ userRequest: 'y'.repeat(2000), source: { conversationId: 'c', messageId: 'm1' } });
    // no other tool receives the turn
    const other = setup();
    other.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    other.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_placement', { designId: card.id, productIds: [card.id] })], 'tool_use'));
    await other.service.send('u', 'c', { text: 'Yerleştir', designId: card.id }, other.emit, other.abort.signal);
    expect(other.tools.execute.mock.calls[0]).toHaveLength(3);
  });
  it('never accepts design context or exposes design definitions to anonymous calls', async () => {
    const h = setup();
    await h.service.anonymous({ text: 'Hi', designId: card.id }, h.emit, h.abort.signal);
    expect(h.ai.streamChat).not.toHaveBeenCalled(); expect(h.tools.assertDesignOwner).not.toHaveBeenCalled();
    h.events.length = 0;
    await h.service.anonymous({ text: 'Hi' }, h.emit, h.abort.signal);
    expect(h.tools.definitionsFor).toHaveBeenCalledWith(undefined);
  });
  it('rebuilds only allowlisted design cards from tool results', async () => {
    const { designCardsFromHistory } = await import('./chat.service');
    const data = { kind: 'placement', designId: card.id, products: [card], secret: 'never' };
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData(data) }])).toEqual({ placement: { designId: card.id, products: [card] } });
    expect(designCardsFromHistory([{ type: 'text', text: JSON.stringify(data) }])).toEqual({});
    expect(designCardsFromHistory([{ type: 'tool_result', is_error: true, content: untrustedData(data) }])).toEqual({});
  });
});

describe('P3 delegate and strong orchestration', () => {
  function balanced() {
    const h = setup();
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    return h;
  }
  it('uses configured strong model and medium effort for an admitted route', async () => {
    const h = balanced(); h.router.choose.mockResolvedValue({ tier: 'strong', model: 'claude-opus-5-5', reason: 'explicit' });
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-opus-5-5', effort: 'medium', tools: expect.arrayContaining([h.delegate.definition]) }));
    expect(h.saved.at(-1)).toMatchObject({ tier: 'strong', model: 'claude-opus-5-5' });
  });
  it('preserves authorized tools when Automatic uses a cheaper model', async () => {
    const h = balanced();
    h.router.choose.mockResolvedValue({
      tier: 'fast', toolTier: 'balanced', model: 'claude-haiku-5-5', reason: 'score_standard', notice: { code: 'budget_capped' },
    });
    h.credits.turnBudgetMicroUsd.mockResolvedValue(30_000n);
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledWith(expect.objectContaining({
      model: 'claude-haiku-5-5', effort: 'low', maxCostMicroUsd: 30_000n,
      tools: expect.arrayContaining([h.delegate.definition, { name: 'propose_placement' }]),
    }));
    expect(h.events[0]).toMatchObject({ event: 'tier', data: { tier: 'fast', model: 'claude-haiku-5-5' } });
    expect(h.events[1]).toEqual({ event: 'notice', data: { code: 'budget_capped' } });
    expect(h.saved.at(-1)).toMatchObject({ tier: 'fast', model: 'claude-haiku-5-5' });
  });
  it('keeps one operation, user lease and abort signal when delegating without streaming worker prose', async () => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', { task: 'Shortlist', productIds: [card.id] })], 'tool_use'));
    await h.send();
    expect(h.delegate.execute).toHaveBeenCalledWith({ task: 'Shortlist', productIds: [card.id] }, { userId: 'u', operationId: h.ai.streamChat.mock.calls[0]![0].operationId, lease: h.lease, signal: h.abort.signal, mode: 'auto' });
    expect(h.tools.execute).not.toHaveBeenCalled();
    expect(h.events.filter((e) => e.event === 'delta').map((e) => e.data)).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining('Worker private output') }));
    // S6: the delegate is included in the turn's one charge; each parent round re-reads only the cost budget.
    expect(h.credits.charge).toHaveBeenCalledTimes(1);
    expect(h.credits.turnBudgetMicroUsd).toHaveBeenCalledTimes(3); // router, parent before, parent after worker
    expect(h.credits.status).toHaveBeenCalledTimes(1); // final usage only
  });
  it.each(['fast', 'anonymous'])('does not advertise or execute delegate in %s calls', async (kind) => {
    const h = setup(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', {})], 'tool_use'));
    if (kind === 'anonymous') await h.service.anonymous({ text: 'Hi' }, h.emit, h.abort.signal); else await h.send();
    expect(h.ai.streamChat.mock.calls[0]![0].tools).not.toContainEqual(h.delegate.definition);
    expect(h.delegate.execute).not.toHaveBeenCalled(); expect(h.tools.execute).not.toHaveBeenCalled();
  });
  it('rejects forged names absent from definitions instead of forwarding them to the executor', async () => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'hidden_tool', {})], 'tool_use'));
    await h.send();
    expect(h.tools.execute).not.toHaveBeenCalled(); expect(h.delegate.execute).not.toHaveBeenCalled();
    expect(h.saved.find((row) => row.role === 'user' && JSON.stringify(row.content).includes('UNKNOWN_TOOL'))).toBeDefined();
  });
  it('limits delegates to two calls for the whole parent turn, including multiple rounds', async () => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('one', 'delegate', {}), call('two', 'delegate', {})], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([call('three', 'delegate', {})], 'tool_use'));
    await h.send();
    expect(h.delegate.execute).toHaveBeenCalledTimes(2);
    const rejected = h.saved.find((row) => row.role === 'user' && JSON.stringify(row.content).includes('DELEGATE_UNAVAILABLE'));
    expect(rejected?.content).toEqual([expect.objectContaining({ tool_use_id: 'three', is_error: true })]);
  });
  it.each([
    [new ChatError('CREDITS_EXHAUSTED'), 'CREDITS_EXHAUSTED'],
    [new AiChatCreditsError(), 'CHAT_TURN_LIMIT'],
    [new ChatError('CHAT_TURN_LIMIT'), 'CHAT_TURN_LIMIT'],
    [new AiError('AI_BUDGET_EXCEEDED'), 'AI_BUDGET_EXCEEDED'],
    [new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'), 'AI_BUDGET_EXCEEDED'],
  ])('propagates delegate cap failure without resuming or executing more tools: %s', async (error, code) => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', {}), call('lookup')], 'tool_use'));
    h.delegate.execute.mockRejectedValueOnce(error);
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1); expect(h.tools.execute).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code } });
    expect(completeToolHistory(h.saved.map((row) => ({ role: String(row.role), content: row.content })))).toBe(true);
    expect(h.lease.release).toHaveBeenCalledOnce();
  });
  it('stops after a delegate abort and saves paired errors before releasing the lease', async () => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', {})], 'tool_use'));
    h.delegate.execute.mockImplementationOnce(async () => { h.abort.abort(); throw new AiError('AI_ABORTED'); });
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
    expect(h.events.some((e) => e.event === 'done' || e.event === 'error')).toBe(false);
    expect(completeToolHistory(h.saved.map((row) => ({ role: String(row.role), content: row.content })))).toBe(true);
    expect(h.lease.release).toHaveBeenCalledOnce();
  });
  it.each([
    ['timeout', new AiError('AI_TIMEOUT')],
    ['provider error', new AiError('AI_PROVIDER_ERROR')],
    ['invalid request', new AiError('AI_REQUEST_INVALID')],
    ['invalid output', new AiError('AI_INVALID_OUTPUT')],
  ])('degrades a delegate worker %s to a TOOL_FAILED result and lets the turn answer', async (_name, error) => {
    const h = balanced(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', { task: 'Shortlist', productIds: [card.id] })], 'tool_use'));
    h.delegate.execute.mockRejectedValueOnce(error);
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
    const followUp = h.ai.streamChat.mock.calls[1]![0].messages.at(-1)!;
    expect(followUp.content).toEqual([{ type: 'tool_result', tool_use_id: 'w', content: untrustedData({ error: 'TOOL_FAILED' }), is_error: true }]);
    expect(h.events.filter((e) => e.event === 'tool').map((e) => e.data)).toEqual([{ name: 'delegate', status: 'started' }, { name: 'delegate', status: 'error' }]);
    expect(h.events.some((e) => e.event === 'error')).toBe(false);
    expect(h.events.at(-1)?.event).toBe('done');
    expect(completeToolHistory(h.saved.map((row) => ({ role: String(row.role), content: row.content })))).toBe(true);
  });
  it('degrades a visual search provider failure to TOOL_FAILED instead of aborting the paid turn', async () => {
    const image = { mediaType: 'image/png' as const, data: (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()).toString('base64') };
    const h = setup(); h.ai.streamChat.mockResolvedValueOnce(result([call('v', 'visual_search')], 'tool_use'));
    h.visual.execute.mockRejectedValueOnce(new AiError('AI_UNAVAILABLE'));
    await h.service.send('u', 'c', { text: 'benzer', image, imageConsent: true }, h.emit, h.abort.signal);
    expect(h.ai.streamChat.mock.calls[1]![0].messages.at(-1)!.content).toEqual([expect.objectContaining({ tool_use_id: 'v', is_error: true, content: untrustedData({ error: 'TOOL_FAILED' }) })]);
    expect(h.events.at(-1)?.event).toBe('done');
  });
  it('refuses delegate on the fast tier: not advertised, never executed, answered as an unknown tool', async () => {
    const h = setup(); h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'delegate', { task: 'Shortlist', productIds: [card.id] })], 'tool_use'));
    await h.send();
    expect(h.ai.streamChat.mock.calls[0]![0].tools).not.toContainEqual(h.delegate.definition);
    expect(h.delegate.execute).not.toHaveBeenCalled();
    expect(h.ai.streamChat.mock.calls[1]![0].messages.at(-1)!.content).toEqual([expect.objectContaining({ tool_use_id: 'w', is_error: true, content: untrustedData({ error: 'UNKNOWN_TOOL' }) })]);
  });
  it('drops prior-turn bound thinking once but replays current tool-loop thinking intact', async () => {
    const old = { type: 'thinking', thinking: 'old private reasoning', signature: 'old-bound-signature' };
    const h = setup([{ role: 'user', content: [text('Earlier')] }, { role: 'assistant', content: [old] }, { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'old-hidden' }, text('Answer')] }]);
    const current = { type: 'thinking', thinking: 'current private reasoning', signature: 'current-signature' };
    h.ai.streamChat.mockResolvedValueOnce(result([current, call()], 'tool_use'));
    await h.send();
    const first = h.ai.streamChat.mock.calls[0]![0].messages;
    expect(JSON.stringify(first)).not.toMatch(/old private reasoning|old-bound-signature|old-hidden/);
    expect(first.some((message) => Array.isArray(message.content) && message.content.length === 0)).toBe(false);
    const second = h.ai.streamChat.mock.calls[1]![0].messages;
    expect(second).toContainEqual({ role: 'assistant', content: [current, call()] });
    expect(h.saved.flatMap((row) => Array.isArray(row.content) ? row.content : [])).toContainEqual(current);
  });
});


describe('P4 request-only photos and pending commerce cards', () => {
  const inquiry = { productId: card.id, productSlug: card.slug, productName: card.name, vendorName: card.vendor, body: 'Teslimat süresi nedir?' };
  const modular = { systemId: card.id, systemSlug: 'sofa-system', systemName: 'Sofa system', url: '/configure/sofa-system', summary: 'İki modül' };
  it.each(['draft_inquiry', 'configure_modular'])('emits %s card only after successful final answer', async (name) => {
    const h = setup(); h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' }); const kind = name === 'draft_inquiry' ? 'inquiry' : 'modular';
    const value = kind === 'inquiry' ? inquiry : modular;
    h.commerce.execute.mockResolvedValue({ content: untrustedData({ kind, ...value }), [kind]: value } as never);
    h.ai.streamChat.mockResolvedValueOnce(result([call('commerce', name)], 'tool_use'));
    await h.send();
    expect(h.events).toContainEqual({ event: kind, data: value });
    expect(h.events.findIndex((e) => e.event === kind)).toBeGreaterThan(h.events.findIndex((e) => e.event === 'delta'));
    expect(h.events.at(-1)?.event).toBe('done');
    expect(h.commerce.execute).toHaveBeenCalledWith(name, { limit: 2 }, 'u');
  });
  it.each(['refusal', 'max_tokens'])('suppresses actionable cards after %s', async (reason) => {
    const h = setup(); h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' }); h.commerce.execute.mockResolvedValue({ content: untrustedData({ kind: 'inquiry', ...inquiry }), inquiry } as never);
    h.ai.streamChat.mockResolvedValueOnce(result([call('draft', 'draft_inquiry')], 'tool_use')).mockResolvedValueOnce(result([text('partial')], reason));
    await h.send(); expect(h.events.some((e) => e.event === 'inquiry')).toBe(false);
  });
  it('restores only validated cards on completed history answers', async () => {
    const h = setup([
      { role: 'assistant', content: [call('draft', 'draft_inquiry')] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'draft', content: untrustedData({ kind: 'inquiry', ...inquiry }) }] },
      { role: 'assistant', content: [text('Taslağı inceleyin.')] },
    ]);
    const detail = await h.service.detail('u', 'c');
    expect(detail.messages[0]).toMatchObject({ inquiries: [inquiry] });
    expect(JSON.stringify(detail)).not.toContain('tool_use');
  });
  it('keeps every inquiry draft of a turn, capped at three, in order', async () => {
    const drafts = [1, 2, 3, 4].map((n) => ({ ...inquiry, body: `Soru ${n}` }));
    const h = setup(); h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' }); drafts.forEach((value) => h.commerce.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'inquiry', ...value }), inquiry: value } as never));
    h.ai.streamChat.mockResolvedValueOnce(result(drafts.map((_, n) => call(`d${n}`, 'draft_inquiry')), 'tool_use'));
    await h.send();
    expect(h.events.filter((e) => e.event === 'inquiry').map((e) => e.data)).toEqual(drafts.slice(0, 3));
    expect(h.events.at(-1)?.event).toBe('done');
  });
  it('rebuilds every inquiry draft of a turn (capped at three) across tool rounds on the terminal answer', async () => {
    const drafts = [1, 2, 3, 4].map((n) => ({ ...inquiry, body: `Soru ${n}` }));
    const toolResult = (n: number) => ({ type: 'tool_result', tool_use_id: `d${n}`, content: untrustedData({ kind: 'inquiry', ...drafts[n] }) });
    const h = setup([
      { role: 'assistant', content: [call('d0', 'draft_inquiry'), call('d1', 'draft_inquiry')] },
      { role: 'user', content: [0, 1].map(toolResult) },
      { role: 'assistant', content: [call('d2', 'draft_inquiry'), call('d3', 'draft_inquiry')] },
      { role: 'user', content: [2, 3].map(toolResult) },
      { role: 'assistant', content: [text('Taslakları inceleyin.')] },
    ]);
    const detail = await h.service.detail('u', 'c');
    expect(detail.messages.at(-1)?.inquiries).toEqual(drafts.slice(0, 3));
  });
  it('keeps commerce and visual tools unavailable to anonymous callers', async () => {
    const h = setup(); h.ai.streamChat.mockResolvedValueOnce(result([call('a', 'draft_inquiry'), call('b', 'configure_modular'), call('c', 'visual_search')], 'tool_use'));
    await h.service.anonymous({ text: 'test' }, h.emit, h.abort.signal);
    expect(h.commerce.execute).not.toHaveBeenCalled(); expect(h.visual.execute).not.toHaveBeenCalled();
    expect(h.ai.streamChat.mock.calls[0]![0].tools.map((tool) => tool.name)).not.toContain('draft_inquiry');
  });
  it.each([{ image: { mediaType: 'image/png', data: 'not-image' } }, { imageConsent: false }])('rejects anonymous photo fields before spend', async (fields) => {
    const h = setup(); await h.service.anonymous({ text: 'test', ...fields } as never, h.emit, h.abort.signal);
    expect(h.ai.streamChat).not.toHaveBeenCalled(); expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'IMAGES_NOT_ALLOWED' } });
  });
  it('rejects missing consent before persistence or provider requests', async () => {
    const h = setup(); await h.service.send('u', 'c', { text: 'look', image: { mediaType: 'image/png', data: 'YQ==' } }, h.emit, h.abort.signal);
    expect(h.saved).toHaveLength(0); expect(h.ai.streamChat).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'IMAGE_CONSENT_REQUIRED' } });
  });
  it('does not decode the photo when the per-user budget is already exhausted', async () => {
    const h = setup(); h.limits.assertUserMonthlyBudget.mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
    await h.service.send('u', 'c', { text: 'look', image: { mediaType: 'image/png', data: 'not-an-image' }, imageConsent: true }, h.emit, h.abort.signal);
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } });
    expect(h.saved).toHaveLength(0);
  });
  it('S3.1: with a photo the stored text carries the marker line, the turn text for the tool does not, and the server derives the same text back from the stored row', async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    const h = setup(); h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.ai.streamChat.mockResolvedValueOnce(result([call('p', 'propose_rearrange', { designId: card.id, note: 'x' })], 'tool_use'));
    await h.service.send('u', 'c', { text: ' Lambayı yaklaştır ', designId: card.id, image: { mediaType: 'image/png', data: bytes.toString('base64') }, imageConsent: true }, h.emit, h.abort.signal);
    const storedText = ((h.saved[0]!.content as { text: string }[])[0]!).text;
    expect(storedText).toBe('Lambayı yaklaştır\n[Fotoğraf eklendi; saklanmadı.]');
    expect(h.tools.execute.mock.calls[0]![4]).toEqual({ userRequest: 'Lambayı yaklaştır', source: { conversationId: 'c', messageId: 'm1' } });
    expect(userRequestOfStored(storedText)).toBe('Lambayı yaklaştır');
  });
  it('keeps sanitized photo request-local, shares accounting identity and limits visual execution once', async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    const image = { mediaType: 'image/png' as const, data: bytes.toString('base64') };
    const h = setup(); h.ai.streamChat.mockResolvedValueOnce(result([call('v1', 'visual_search'), call('v2', 'visual_search')], 'tool_use'));
    await h.service.send('u', 'c', { text: 'fotoğrafa benzer', image, imageConsent: true }, h.emit, h.abort.signal);
    expect(h.visual.execute).toHaveBeenCalledOnce();
    const args = h.visual.execute.mock.calls[0] as unknown as [unknown, Record<string, unknown>, Record<string, unknown>];
    expect(args[1]).toMatchObject({ userId: 'u', lease: h.lease, signal: h.abort.signal });
    expect(args[1].operationId).toBe(h.ai.streamChat.mock.calls[0]![0].operationId);
    expect(args[2]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } });
    const stored = JSON.stringify(h.saved.map((row) => row.content)); expect(stored).toContain('[Fotoğraf eklendi; saklanmadı.]');
    expect(stored).not.toContain(image.data); expect(stored).not.toContain('media_type');
    expect(JSON.stringify(h.ai.streamChat.mock.calls.map(([r]) => r.messages))).not.toContain(image.data);
    expect(h.router.choose).toHaveBeenCalledWith(expect.objectContaining({ hasImage: true }));
    const next = setup(); next.ai.streamChat.mockResolvedValueOnce(result([call('old', 'visual_search')], 'tool_use'));
    await next.send(); expect(next.visual.execute).not.toHaveBeenCalled();
  });
});

it('keeps transformed text-only anonymous DTOs working when optional photo fields are undefined', async () => { const h = setup(); await h.service.anonymous(plainToInstance(AnonymousChatDto, { text: 'hi' }), h.emit, h.abort.signal); expect(h.events.at(-1)?.event).toBe('done'); });


it.each(['refused', 'successful'])('restores commerce cards only on a terminal %s answer, never intermediate tool prose', async (ending) => {
  const inquiry = { productId: card.id, productSlug: card.slug, productName: card.name, vendorName: card.vendor, body: 'Teslimat?' };
  const h = setup([
    { role: 'assistant', content: [call('one', 'draft_inquiry')] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'one', content: untrustedData({ kind: 'inquiry', ...inquiry }) }] },
    { role: 'assistant', content: [text('Bir de kontrol ediyorum'), call('two')] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'two', content: untrustedData({ items: [card] }) }] },
    { role: 'assistant', content: [text(ending === 'refused' ? 'Bu isteğe yardımcı olamıyorum. Ev, mobilya veya katalog hakkında başka bir soru sorabilirsiniz.' : 'Taslağı inceleyin.')] },
  ]);
  const detail = await h.service.detail('u', 'c');
  // The tool round's prose is not shown at all, so the cards can only ride on the terminal answer.
  expect(detail.messages).toHaveLength(1); expect(JSON.stringify(detail)).not.toContain('Bir de kontrol ediyorum');
  if (ending === 'refused') expect(detail.messages.every((row) => !row.inquiries)).toBe(true);
  else expect(detail.messages.at(-1)?.inquiries).toEqual([inquiry]);
});

describe('P2b pending edit cards', () => {
  it.each([
    { kind: 'place', designId: card.id, products: [card] },
    { kind: 'rearrange', designId: card.id, products: [], note: 'Koltuğu pencereye çevir' },
    { kind: 'rearrange', designId: card.id, products: [], note: 'next to the other armchair', moveItemIds: ['chair-a'], moveReferenceItemId: 'chair-b' },
    { kind: 'rearrange', designId: card.id, products: [], note: 'between the sofa and the armchair', moveItemIds: ['lamp-a'], moveReferenceItemIds: ['sofa-a', 'chair-a'] },
    { kind: 'rearrange', designId: card.id, products: [{ ...card, quantity: 4 }], moveItemIds: ['table-a'] },
    { kind: 'replace', designId: card.id, itemId: 'existing-item', product: card, itemName: 'Eski koltuk' },
  ])('streams and restores a validated $kind card without executing an edit', async (placement) => {
    const h = setup();
    const name = placement.kind === 'rearrange' ? 'propose_rearrange' : placement.kind === 'replace' ? 'propose_replace' : 'propose_placement';
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name }]);
    h.ai.streamChat.mockResolvedValueOnce(result([call('edit', name, { designId: card.id })], 'tool_use'));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement }), placement } as never);
    await h.send();
    expect(h.events).toContainEqual({ event: 'placement', data: placement });
    const { designCardsFromHistory } = await import('./chat.service');
    expect(designCardsFromHistory([{ type: 'tool_result', content: untrustedData({ kind: 'placement', placement }) }])).toEqual({ placement });
    expect(h.tools.execute).toHaveBeenCalledOnce();
  });
  it.each(['propose_rearrange', 'propose_replace'])('does not advertise or execute %s at fast tier', async (name) => {
    const h = setup(); h.tools.definitionsFor.mockReturnValue([{ name }]);
    h.ai.streamChat.mockResolvedValueOnce(result([call('edit', name, { designId: card.id })], 'tool_use'));
    await h.send();
    expect(h.ai.streamChat.mock.calls[0]![0].tools).not.toContainEqual({ name });
    expect(h.tools.execute).not.toHaveBeenCalled();
    expect(JSON.stringify(h.saved.map((row) => row.content))).toContain('UNKNOWN_TOOL');
  });
});

describe('coordinated plan card persistence', () => {
  const conversationId = '00000000-0000-4000-8000-0000000000c1';
  const idOf = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const userRequest = 'Move the two chairs west.';
  const proposal: PlanProposal = {
    designId: card.id, designVersion: 8, userRequest, source: { conversationId, messageId: idOf(1) },
    actions: [{ id: 'a1', targetId: 'chair', mode: 'move', destination: [{ kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }] }],
    deferred: ['paint the wall'],
  };
  const planTurn = (end: AiChatResult = result(), planProposal = proposal) => {
    const rows: { id: string; role: string; content: unknown; truncated?: boolean }[] = [];
    const h = setup(rows);
    h.db.aiChatMessage.create.mockImplementation(async ({ data }) => {
      const id = idOf(rows.length + 1);
      rows.push({ id, role: String(data.role), content: data.content, truncated: data.truncated === true });
      return { id };
    });
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    h.ai.streamChat.mockResolvedValueOnce(result([call('plan', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(end);
    const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: 'Chairs', planProposal };
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement }), placement } as never);
    const send = () => h.service.send('u', conversationId, { text: userRequest, designId: card.id }, h.emit, h.abort.signal);
    return { ...h, rows, placement, send };
  };

  it.each([false, true])('verifies one corrected attempt and holds on verifier disagreement (%s)', async (disagreement) => {
    const instruction = 'Move the chair 20 cm west and paint the wall.';
    const corrected: PlanProposal = { ...proposal, userRequest: instruction };
    const wrong = structuredClone(corrected);
    wrong.actions[0]!.destination = [{ kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.2 }];
    const h = planTurn();
    h.ai.streamChat.mockReset();
    h.tools.execute.mockReset();
    const asCard = (planProposal: PlanProposal) => {
      const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: instruction, planProposal };
      return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
    };
    const context = { content: untrustedData({ designId: card.id, designVersion: 8, itemCount: 1, items: [{ itemId: 'chair', category: 'sandalye' }] }) };
    const extraction = (direction: 'west' | 'east') => result([text(JSON.stringify({
      moves: [{ targetId: 'chair', mode: 'move', quote: 'Move the chair 20 cm west', clauses: [{ destination: { kind: 'displacement', direction, frame: 'world', distanceM: 0.2 }, quote: '20 cm west' }] }],
      keep: [], prohibitions: [], residuals: [{ status: 'deferred', quote: 'paint the wall' }], unknowns: [],
    }))]);
    h.tools.execute.mockResolvedValueOnce(asCard(wrong)).mockResolvedValueOnce(context)
      .mockResolvedValueOnce(asCard(corrected)).mockResolvedValueOnce(context);
    h.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction('west'))
      .mockResolvedValueOnce(result([call('correction', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction(disagreement ? 'east' : 'west'))
      .mockResolvedValueOnce(result());
    vi.stubEnv('AI_SEMANTIC_CORRECTION', 'on');
    try { await h.service.send('u', conversationId, { text: instruction, designId: card.id }, h.emit, h.abort.signal); }
    finally { vi.unstubAllEnvs(); }
    expect(JSON.stringify(h.ai.streamChat.mock.calls[2]![0].messages)).toContain('SEMANTIC_CORRECTION_REQUIRED');
    expect(h.tools.execute.mock.calls.filter(([name]) => name === 'propose_rearrange')).toHaveLength(2);
    expect(h.ai.streamChat.mock.calls.filter(([request]) => request.outputSchema !== undefined)).toHaveLength(2);
    const emitted = h.events.find(event => event.event === 'placement');
    if (disagreement) {
      expect(emitted).toBeUndefined();
      expect(h.ai.streamChat).toHaveBeenCalledTimes(4);
    } else {
      expect(emitted).toMatchObject({ data: { planProposal: { source: { ...proposal.source, parentAttemptId: idOf(2), attemptId: idOf(4) },
        deferred: ['paint the wall'] } } });
      expect(h.ai.streamChat).toHaveBeenCalledTimes(5);
    }
  });

  it.each([false, true])('S4.0: a verifier PASS on a first-attempt card does not mark it model-assessed; a corrected card is (corrected=%s)', async (correctedTurn) => {
    const instruction = 'Move the chair 20 cm west.';
    const good: PlanProposal = { ...proposal, userRequest: instruction, deferred: undefined };
    const wrong = structuredClone(good);
    wrong.actions[0]!.destination = [{ kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.2 }];
    const h = planTurn();
    h.ai.streamChat.mockReset();
    h.tools.execute.mockReset();
    const asCard = (planProposal: PlanProposal) => {
      const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: instruction, planProposal };
      return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
    };
    const context = { content: untrustedData({ designId: card.id, designVersion: 8, itemCount: 1, items: [{ itemId: 'chair', category: 'sandalye' }] }) };
    const extraction = result([text(JSON.stringify({
      moves: [{ targetId: 'chair', mode: 'move', quote: 'Move the chair 20 cm west', clauses: [{ destination: { kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }, quote: '20 cm west' }] }],
      keep: [], prohibitions: [], residuals: [], unknowns: [],
    }))]);
    if (correctedTurn) {
      h.tools.execute.mockResolvedValueOnce(asCard(wrong)).mockResolvedValueOnce(context).mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      h.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction)
        .mockResolvedValueOnce(result([call('correction', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction).mockResolvedValueOnce(result());
    } else {
      h.tools.execute.mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      h.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction).mockResolvedValueOnce(result());
    }
    vi.stubEnv('AI_SEMANTIC_CORRECTION', 'on');
    try { await h.service.send('u', conversationId, { text: instruction, designId: card.id }, h.emit, h.abort.signal); }
    finally { vi.unstubAllEnvs(); }
    const emitted = h.events.find(event => event.event === 'placement') as { data: { planProposal: { source: Record<string, unknown> } } } | undefined;
    expect(emitted).toBeDefined();
    if (correctedTurn) expect(emitted!.data.planProposal.source).toMatchObject({ semanticAssessment: 'model_attributed', parentAttemptId: idOf(2) });
    else { expect(emitted!.data.planProposal.source.semanticAssessment).toBeUndefined(); expect(emitted!.data.planProposal.source.parentAttemptId).toBeUndefined(); }
  });

  describe('S6 turn budget inside the semantic correction', () => {
    const instruction = 'Move the chair 20 cm west.';
    const good: PlanProposal = { ...proposal, userRequest: instruction, deferred: undefined };
    const wrong = structuredClone(good);
    wrong.actions[0]!.destination = [{ kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.2 }];
    const asCard = (planProposal: PlanProposal) => {
      const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: instruction, planProposal };
      return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
    };
    const context = { content: untrustedData({ designId: card.id, designVersion: 8, itemCount: 1, items: [{ itemId: 'chair', category: 'sandalye' }] }) };
    const extraction = result([text(JSON.stringify({
      moves: [{ targetId: 'chair', mode: 'move', quote: 'Move the chair 20 cm west', clauses: [{ destination: { kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }, quote: '20 cm west' }] }],
      keep: [], prohibitions: [], residuals: [], unknowns: [],
    }))]);
    const fit = { productId: card.id, fits: true } as never;
    const turn = () => {
      const h = planTurn();
      h.ai.streamChat.mockReset();
      h.tools.execute.mockReset();
      h.tools.definitionsFor.mockReturnValue([{ name: 'check_fit' }, { name: 'propose_rearrange' }]);
      return h;
    };
    const run = async (h: ReturnType<typeof turn>) => {
      vi.stubEnv('AI_SEMANTIC_CORRECTION', 'on');
      try { await h.service.send('u', conversationId, { text: instruction, designId: card.id }, h.emit, h.abort.signal); }
      finally { vi.unstubAllEnvs(); }
    };
    const clarified = (h: ReturnType<typeof turn>, question = `${SEMANTIC_CLARIFY}\n\n${SEMANTIC_CLARIFY_EN}`) => {
      expect(h.events.some((event) => event.event === 'error')).toBe(false);
      expect(h.events.some((event) => event.event === 'placement')).toBe(false);
      expect(h.events.at(-1)?.event).toBe('done');
      expect(h.events.filter((event) => event.event === 'delta').at(-1)?.data).toEqual({ text: question });
      expect(h.rows.at(-1)).toMatchObject({ role: 'assistant', truncated: false });
      expect(JSON.stringify(h.rows)).not.toContain('renoda_plan_card');
      expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
    };

    it.each([
      ['the turn ceiling is spent before the correction call', 'budget', 2],
      ['the client refuses the correction call against the ceiling', 'client', 3],
    ] as const)('%s: one clarification question, the earlier fit card kept, no failed turn and no extra provider request', async (_name, where, calls) => {
      const h = turn();
      h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'fit', fit }), fit } as never).mockResolvedValueOnce(asCard(wrong)).mockResolvedValueOnce(context);
      h.ai.streamChat.mockResolvedValueOnce(result([call('fit', 'check_fit'), call('initial', 'propose_rearrange')], 'tool_use')).mockResolvedValueOnce(extraction);
      if (where === 'budget') {
        // router, first round, verifier: within the ceiling; the correction round: spent.
        h.credits.turnBudgetMicroUsd.mockResolvedValueOnce(299000n).mockResolvedValueOnce(299000n).mockResolvedValueOnce(299000n)
          .mockRejectedValueOnce(new ChatError('CHAT_TURN_LIMIT'));
      } else {
        h.ai.streamChat.mockRejectedValueOnce(new AiChatCreditsError());
      }
      await run(h);
      expect(h.ai.streamChat).toHaveBeenCalledTimes(calls);
      expect(JSON.stringify(h.ai.streamChat.mock.calls[1]![0].messages)).not.toContain('SEMANTIC_CORRECTION_REQUIRED');
      expect(h.tools.execute.mock.calls.filter(([name]) => name === 'propose_rearrange')).toHaveLength(1);
      // The one question names what the first (rejected) card got wrong.
      const named = clarificationOf(['SEMANTIC_DIRECTION_MISMATCH']);
      expect(named).toBeDefined();
      clarified(h, `${named!.tr}\n\n${named!.en}`);
      expect(h.events).toContainEqual({ event: 'fit', data: fit });
    });

    it('the turn ceiling spent before the verifier: the card is never issued unverified, no verifier request, one clarification question', async () => {
      const h = turn();
      h.tools.execute.mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      h.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use'));
      h.credits.turnBudgetMicroUsd.mockResolvedValueOnce(299000n).mockResolvedValueOnce(299000n).mockRejectedValueOnce(new ChatError('CHAT_TURN_LIMIT'));
      await run(h);
      expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
      clarified(h);
    });

    it('a monthly cap hit at the verifier keeps its own code (AI_BUDGET_EXCEEDED), never a semantic clarification', async () => {
      const h = turn();
      h.tools.execute.mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      h.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use'));
      // send's pre-charge check, the first round, then the verifier.
      h.limits.assertUserMonthlyBudget.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
      await run(h);
      expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
      expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } });
      expect(h.events.some((event) => event.event === 'placement' || event.event === 'done')).toBe(false);
      expect(JSON.stringify(h.rows)).not.toContain(SEMANTIC_CLARIFY);
    });

    it('a user abort during the verifier ends the turn as an abort, never as a clarification; the verifier deadline alone still clarifies', async () => {
      const aborted = turn();
      aborted.tools.execute.mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      aborted.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use'))
        .mockImplementationOnce(async () => { aborted.abort.abort(); throw new AiError('AI_ABORTED'); });
      await run(aborted);
      expect(aborted.events.some((event) => ['error', 'done', 'placement'].includes(event.event))).toBe(false);
      expect(JSON.stringify(aborted.rows)).not.toContain(SEMANTIC_CLARIFY);

      const deadline = turn();
      deadline.tools.execute.mockResolvedValueOnce(asCard(good)).mockResolvedValueOnce(context);
      deadline.ai.streamChat.mockResolvedValueOnce(result([call('initial', 'propose_rearrange')], 'tool_use')).mockRejectedValueOnce(new AiError('AI_ABORTED'));
      await run(deadline);
      clarified(deadline);
    });
  });

  it('streams and restores the same persisted card identity without replaying server metadata to the provider', async () => {
    const h = planTurn();
    await h.send();
    const issued = { ...h.placement, planProposal: { ...proposal, source: { ...proposal.source, attemptId: idOf(2), assistantMessageId: idOf(4) } } };
    expect(h.events).toContainEqual({ event: 'placement', data: issued });
    expect(h.events).toContainEqual({ event: 'done', data: { messageId: idOf(4) } });
    expect((await h.service.detail('u', conversationId)).messages.at(-1)?.placement).toEqual(issued);
    await h.send();
    const messages = h.ai.streamChat.mock.calls[2]![0].messages;
    expect(messages).toContainEqual({ role: 'assistant', content: [text('Merhaba')] });
    expect(JSON.stringify(messages)).not.toContain('renoda_plan_card');
  });

  it.each(['max_tokens', 'refusal'])('does not issue or restore a plan after %s', async (stop) => {
    const h = planTurn(result([text('Incomplete')], stop));
    await h.send();
    expect(h.events.some((event) => event.event === 'placement')).toBe(false);
    expect((await h.service.detail('u', conversationId)).messages.at(-1)?.placement).toBeUndefined();
    expect(JSON.stringify(h.rows)).not.toContain('renoda_plan_card');
  });

  it('rejects a candidate from a different stored turn and never restores an old raw plan tool result', async () => {
    const h = planTurn(result(), { ...proposal, source: { conversationId, messageId: idOf(99) } });
    await h.send();
    expect(h.events.some((event) => event.event === 'placement')).toBe(false);
    expect(JSON.stringify(h.rows)).toContain('PLAN_CARD_NOT_ISSUED');
    const raw = [{ type: 'tool_result', tool_use_id: 'old', content: untrustedData({ kind: 'placement', placement: h.placement }) }];
    h.rows[2]!.content = raw;
    expect((await h.service.detail('u', conversationId)).messages.at(-1)?.placement).toBeUndefined();
  });
});

describe('AI-30 review fixes', () => {
  const removeCard = { kind: 'remove', designId: card.id, items: [{ itemId: 'lamp', name: 'Lamp', image: null }] };
  const paintCard = { kind: 'wall_finish', designId: card.id, walls: [1], allWalls: false, requestedHex: '#1f4d2b', paint: { source: 'library', key: 'wall/forest', hex: '#2f4a3a', deltaE: 3 } };
  const balanced = (h: ReturnType<typeof setup>) => {
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'search_products' }, { name: 'propose_remove' }, { name: 'propose_wall_finish' }]);
  };

  it('Y1: a second propose_* in one turn is not executed and gets ONE_CARD_PER_TURN; the first card stays', async () => {
    const h = setup(); balanced(h);
    h.ai.streamChat.mockResolvedValueOnce(result([call('r', 'propose_remove', { designId: card.id }), call('w', 'propose_wall_finish', { designId: card.id })], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([text('Lambayı kaldırmayı hazırladım; duvar boyasını sonra hazırlarım.')]));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement: removeCard }), placement: removeCard } as never);
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement: paintCard }), placement: paintCard } as never);
    await h.send();
    expect(h.tools.execute).toHaveBeenCalledOnce();
    expect(h.tools.execute).toHaveBeenCalledWith('propose_remove', expect.anything(), 'u');
    const toolResults = h.saved.find((row) => row.role === 'user' && Array.isArray(row.content) && row.content.some((b) => b.type === 'tool_result'))!.content as { tool_use_id: string; is_error?: boolean; content: string }[];
    expect(toolResults[0]).not.toHaveProperty('is_error');
    expect(toolResults[1]).toMatchObject({ tool_use_id: 'w', is_error: true });
    expect(toolResults[1]!.content).toContain('ONE_CARD_PER_TURN');
    expect(toolResults[1]!.content).toContain('Only one change card per turn. Tell the user this change will be prepared next, after they apply the current card.');
    const placements = h.events.filter((e) => e.event === 'placement');
    expect(placements).toEqual([{ event: 'placement', data: removeCard }]);
    expect(h.events.filter((e) => e.event === 'tool').map((e) => e.data)).toEqual([
      { name: 'propose_remove', status: 'started' }, { name: 'propose_remove', status: 'done' },
      { name: 'propose_wall_finish', status: 'started' }, { name: 'propose_wall_finish', status: 'error' }]);
  });
  it('RD-1: real ctx.messages become userTexts (since the last card, oldest first, no tool or assistant text) and a second propose_* after propose_room_design gets ONE_CARD_PER_TURN', async () => {
    vi.stubEnv('AI_CHAT_ROOM_DESIGN', 'on');
    const roomCard = { kind: 'room_design', designId: card.id, designVersion: 1, brief: 'japandi salon' };
    const prior = [
      { role: 'user', content: [text('kapıyı değiştir')] },
      { role: 'assistant', content: [call('o', 'propose_remove', {})] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'o', content: untrustedData({ kind: 'placement', pending: true, placement: removeCard }) }] },
      { role: 'assistant', content: [text('ASSISTANT PROSE hazır')] },
    ];
    const h = setup(prior);
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'search_products' }, { name: 'propose_room_design' }, { name: 'propose_wall_finish' }]);
    h.ai.streamChat.mockResolvedValueOnce(result([call('r', 'propose_room_design', { designId: card.id }), call('w', 'propose_wall_finish', { designId: card.id })], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([text('Hazır.')]));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement: roomCard }), placement: roomCard } as never);
    await h.service.send('u', 'c', { text: 'japandi bir salon tasarla' }, h.emit, h.abort.signal);
    expect(h.tools.execute).toHaveBeenCalledOnce();
    expect(h.tools.execute).toHaveBeenCalledWith('propose_room_design', expect.anything(), 'u', undefined, expect.objectContaining({ userTexts: ['japandi bir salon tasarla'] }));
    const toolResults = h.saved.find((row) => row.role === 'user' && Array.isArray(row.content) && row.content.some((b) => b.type === 'tool_result'))!.content as { tool_use_id: string; is_error?: boolean; content: string }[];
    expect(toolResults[1]).toMatchObject({ tool_use_id: 'w', is_error: true });
    expect(toolResults[1]!.content).toContain('ONE_CARD_PER_TURN');
    expect(h.events.filter((e) => e.event === 'placement')).toEqual([{ event: 'placement', data: roomCard }]);
  });
  it('Y1: the limit holds across rounds, and a failed first propose_* does not use up the slot', async () => {
    const h = setup(); balanced(h);
    h.ai.streamChat.mockResolvedValueOnce(result([call('r', 'propose_remove', {})], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([call('w', 'propose_wall_finish', {})], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([call('w2', 'propose_wall_finish', {})], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([text('Tamam.')]));
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ error: 'ITEM_AMBIGUOUS' }), is_error: true } as never);
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', pending: true, placement: paintCard }), placement: paintCard } as never);
    await h.send();
    expect(h.tools.execute).toHaveBeenCalledTimes(2); // error did not take the slot; the paint card did; the third call was refused
    expect(h.events.filter((e) => e.event === 'placement')).toEqual([{ event: 'placement', data: paintCard }]);
    expect(JSON.stringify(h.saved.map((row) => row.content))).toContain('ONE_CARD_PER_TURN');
  });
  it('Y1: the prompt carries the one-card rule', async () => {
    const { chatSystem } = await import('./chat.prompt');
    expect(chatSystem(true)[0]!.text).toMatch(/at most one propose_\* tool per user message/);
    expect(chatSystem(true)[0]!.text).toContain('ONE_CARD_PER_TURN');
  });

  it('O1: text streamed in a tool_use round is cleared on the client, kept in the replayed model history, and not shown as part of the final answer', async () => {
    const h = setup();
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('Now I will look for smaller coffee tables.'); return result([text('Now I will look for smaller coffee tables.'), call()], 'tool_use'); });
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('Kataloğda şunlar var.'); return result([text('Kataloğda şunlar var.')]); });
    await h.send();
    const names = h.events.map((e) => (e.event === 'notice' ? `notice:${(e.data as { code: string }).code}` : e.event));
    expect(names.slice(0, 5)).toEqual(['tier', 'delta', 'notice:reset_text', 'tool', 'tool']);
    expect(names.indexOf('notice:reset_text')).toBeLessThan(names.lastIndexOf('delta'));
    const assistantRows = h.saved.filter((row) => row.role === 'assistant');
    // Stored exactly as the provider returned it; the final answer row holds only the final text.
    expect(assistantRows[0]!.content).toEqual([text('Now I will look for smaller coffee tables.'), expect.objectContaining({ type: 'tool_use' })]);
    expect(assistantRows[1]!.content).toEqual([text('Kataloğda şunlar var.')]);
    expect(h.ai.streamChat.mock.calls[1]![0].messages.at(-2)).toEqual({ role: 'assistant', content: [text('Now I will look for smaller coffee tables.'), expect.objectContaining({ type: 'tool_use' })] });
  });
  it('O1: a tool round without prose sends no reset_text', async () => {
    const h = setup();
    h.ai.streamChat.mockResolvedValueOnce(result([call()], 'tool_use'));
    await h.send();
    expect(h.events.some((e) => e.event === 'notice' && (e.data as { code: string }).code === 'reset_text')).toBe(false);
  });

  it.each([['AI_BUSY', 'CHAT_BUSY'], ['AI_RATE_LIMITED', 'CHAT_RATE_LIMITED'], ['AI_TIMEOUT', 'CHAT_TIMEOUT'], ['AI_PROVIDER_ERROR', 'CHAT_FAILED'], ['AI_UNAVAILABLE', 'CHAT_FAILED']] as const)('O6: %s becomes SSE error %s', async (code, expected) => {
    const h = setup(); h.ai.streamChat.mockRejectedValue(new AiError(code));
    await h.send();
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: expected } });
  });
  it('O6: a busy lease at turn start reports CHAT_BUSY', async () => {
    const h = setup(); h.leases.acquire.mockRejectedValue(new AiError('AI_BUSY'));
    await h.send();
    expect(h.events).toEqual([{ event: 'error', data: { code: 'CHAT_BUSY' } }]);
  });

  it('O7: without design tools (fast tier) the prompt sends design changes to Balanced mode instead of promising them', async () => {
    const { chatSystem } = await import('./chat.prompt');
    const withTools = chatSystem(true)[0]!.text; const without = chatSystem(false)[0]!.text;
    expect(withTools).toContain('Never say you cannot delete products');
    expect(without).not.toContain('Never say you cannot delete products');
    expect(without).not.toContain('propose_remove'); expect(without).not.toContain('get_my_design');
    expect(without).toContain('Balanced mode'); expect(without).toContain('Do not search the catalogue to carry out a design change');
    expect(without).toContain('Only products returned by the catalogue tools exist.');
    const h = setup(); await h.send(); // fast tier
    expect(h.ai.streamChat.mock.calls[0]![0].system[0]!.text).toContain('Balanced mode');
    const b = setup(); balanced(b); await b.send();
    expect(b.ai.streamChat.mock.calls[0]![0].system[0]!.text).toContain('Never say you cannot delete products');
  });
  it('O7: anonymous visitors get the no-design-tools prompt', async () => {
    const h = setup(); await h.service.anonymous({ text: 'Hi' }, h.emit, h.abort.signal);
    expect(h.ai.streamChat.mock.calls[0]![0].system[0]!.text).toContain('Balanced mode');
  });
});

describe('S1.3 interaction context in the chat turn', () => {
  const designId = card.id;
  const opBase = { status: 'applied' as const, kind: 'closer', amount: 'little', targetIds: ['lamp'], referenceIds: ['sofa'] };
  const interaction = (operations: Record<string, unknown>[], over: Record<string, unknown> = {}) => ({ designId, designVersion: 2, selectedItemIds: ['sofa'], operations, ...over });
  const balanced = (h: ReturnType<typeof setup>) => {
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'search_products' }, { name: 'get_my_design' }]);
  };

  it('hands a valid context of the OPEN design to the tools; another design or an invalid shape is ignored, never an error', async () => {
    for (const [ctx, passed] of [
      [interaction([{ id: 'o1', ...opBase }]), true],
      [interaction([{ id: 'o1', ...opBase }], { designId: '019a1122-1234-7123-8123-000000000000' }), false],
      [{ ...interaction([]), extra: 1 }, false],
    ] as const) {
      const h = setup(); balanced(h);
      h.ai.streamChat.mockResolvedValueOnce(result([call('g', 'get_my_design', { designId })], 'tool_use'));
      await h.service.send('u', 'c', { text: 'Biraz daha', designId, interaction: ctx as never }, h.emit, h.abort.signal);
      if (passed) expect(h.tools.execute).toHaveBeenCalledWith('get_my_design', { designId }, 'u', expect.objectContaining({ designId, operations: [expect.objectContaining({ id: 'o1' })] }));
      else expect(h.tools.execute).toHaveBeenCalledWith('get_my_design', { designId }, 'u');
    }
    // no open design: nothing to scope the context to
    const none = setup(); balanced(none);
    none.ai.streamChat.mockResolvedValueOnce(result([call('s', 'search_products', { limit: 1 })], 'tool_use'));
    await none.service.send('u', 'c', { text: 'x', interaction: interaction([]) as never }, none.emit, none.abort.signal);
    expect(none.tools.execute).toHaveBeenCalledWith('search_products', { limit: 1 }, 'u');
  });

  /** The real design tools behind the service: the digest the MODEL reads in the get_my_design tool result. */
  function realTools(h: ReturnType<typeof setup>) {
    process.env.AI_TARGETED_MOVE = '1';
    const roomId = '019a1122-1234-7123-8123-123456789abe';
    const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7 });
    const scene = { ...emptyScene(roomId), items: [
      { id: 'lamp', productId: 'lamp-product', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MANUAL' as const },
      { id: 'sofa', productId: 'sofa-product', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MANUAL' as const },
    ] };
    const designs = { get: vi.fn().mockResolvedValue({ id: designId, roomId, name: 'D', itemCount: 2, version: 2, scene, cost: { total: 1 } }),
      catalogFor: vi.fn().mockResolvedValue({ dims: new Map([['lamp-product', { width: 0.4, depth: 0.4, height: 1.6, categorySlug: 'lambader' }], ['sofa-product', { width: 2, depth: 1, height: 1, categorySlug: 'kanepe' }]]),
        priced: new Map([['lamp-product', { name: 'Floor lamp' }], ['sofa-product', { name: 'Corner sofa' }]]) }) };
    const prisma = { room: { findFirst: vi.fn().mockResolvedValue({ id: roomId, name: 'R', document }) } };
    const real = new ChatDesignTools(prisma as unknown as PrismaService, designs as unknown as DesignsService, {} as unknown as ProductsService);
    h.tools.execute.mockImplementation((name: string, input: unknown, userId?: string, ctx?: never) => real.execute(name, input, userId, ctx) as never);
  }
  const lastToolResult = (h: ReturnType<typeof setup>) => {
    const request = h.ai.streamChat.mock.calls.at(-1)![0];
    const message = request.messages.at(-1)!;
    const block = (message.content as { type: string; content: string }[]).find((b) => b.type === 'tool_result')!;
    return JSON.parse(block.content.split('\n')[1]!) as { interaction?: Record<string, unknown> };
  };
  const readDesign = async (ctx: unknown) => {
    const h = setup(); balanced(h); realTools(h);
    h.ai.streamChat.mockResolvedValueOnce(result([call('g', 'get_my_design', { designId })], 'tool_use'));
    await h.service.send('u', 'c', { text: 'Biraz daha', designId, interaction: ctx as never }, h.emit, h.abort.signal);
    return lastToolResult(h);
  };

  it('the digest rides inside the get_my_design tool result (no extra call): selection, the previous APPLIED movement with names, open operations', async () => {
    const before = process.env.AI_TARGETED_MOVE;
    try {
      const out = await readDesign(interaction([{ id: 'o1', ...opBase, achievedM: 0.1 }, { id: 'o2', ...opBase, status: 'proposed', targetIds: ['sofa'], referenceIds: [] }]));
      expect(out.interaction).toEqual({
        designVersion: 2, currentVersion: 2,
        selected: [{ itemId: 'sofa', name: 'Corner sofa', category: 'kanepe' }],
        lastApplied: { operationId: 'o1', target: [{ itemId: 'lamp', name: 'Floor lamp', category: 'lambader' }], reference: [{ itemId: 'sofa', name: 'Corner sofa', category: 'kanepe' }], kind: 'closer', amount: 'little', achievedM: 0.1 },
        pending: [{ operationId: 'o2', status: 'proposed', kind: 'closer', target: [{ itemId: 'sofa', name: 'Corner sofa', category: 'kanepe' }], reference: [] }],
      });
    } finally { if (before === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = before; }
  });

  it('proposed, previewing, rejected and undone operations are never "the previous movement"', async () => {
    const before = process.env.AI_TARGETED_MOVE;
    try {
      const out = await readDesign(interaction(['proposed', 'previewing', 'rejected', 'undone'].map((status, n) => ({ id: `o${n}`, ...opBase, status }))));
      expect(out.interaction).toMatchObject({ lastApplied: null });
      expect((out.interaction!.pending as { status: string }[]).map((p) => p.status).sort()).toEqual(['previewing', 'proposed']);
      expect(JSON.stringify(out.interaction)).not.toContain('"rejected"');
      // an applied operation that was later undone (same id) is not the previous movement either; without a context the field is absent
      expect((await readDesign(interaction([{ id: 'o1', ...opBase }, { id: 'o1', ...opBase, status: 'undone' }]))).interaction).toMatchObject({ lastApplied: null });
      expect((await readDesign(undefined)).interaction).toBeUndefined();
      // a context recorded for another design is not shown
      expect((await readDesign(interaction([{ id: 'o1', ...opBase }], { designId: '019a1122-1234-7123-8123-000000000000' }))).interaction).toBeUndefined();
    } finally { if (before === undefined) delete process.env.AI_TARGETED_MOVE; else process.env.AI_TARGETED_MOVE = before; }
  });
});

describe('S3.3 bounded tool recovery (scripted provider, scripted tool; AI_TOOL_RECOVERY)', () => {
  const conversationId = '00000000-0000-4000-8000-0000000000c1';
  const idOf = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const request = 'Move the chair 20 cm west and paint the wall.';
  const scope = { designId: card.id, designVersion: 8, moveIds: ['chair'], keepIds: [] as string[], modes: { chair: 'move' }, residuals: ['deferred:paint the wall'] };
  const plan = (over: Partial<PlanProposal> = {}, targetId = 'chair'): PlanProposal => ({
    designId: card.id, designVersion: 8, userRequest: request, source: { conversationId, messageId: idOf(1) },
    actions: [{ id: 'a1', targetId, mode: 'move', destination: [{ kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }] }], deferred: ['paint the wall'], ...over,
  });
  const cardOf = (planProposal: PlanProposal) => {
    const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: request, planProposal };
    return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
  };
  type Step = (turn: { recovery?: { errorCode?: string; scope?: typeof scope; normalized?: string[] } } | undefined) => unknown;
  const failure = (code: string, withScope: typeof scope | null = scope): Step => (turn) => {
    if (turn?.recovery) { turn.recovery.errorCode = code; if (withScope) turn.recovery.scope = withScope; }
    return { content: untrustedData({ error: code, hint: 'fix it' }), is_error: true };
  };
  const ok = (planProposal: PlanProposal = plan()): Step => () => cardOf(planProposal);
  const context = { content: untrustedData({ designId: card.id, designVersion: 8, itemCount: 1, items: [{ itemId: 'chair', category: 'sandalye' }] }) };
  /** Every propose_rearrange call takes the next scripted step; get_my_design (the verifier's owner-checked read) returns the scene. */
  function turn(steps: Step[], provider: AiChatResult[]) {
    const rows: { id: string; role: string; content: unknown }[] = [];
    const h = setup(rows);
    h.db.aiChatMessage.create.mockImplementation(async ({ data }) => { const id = idOf(rows.length + 1); rows.push({ id, role: String(data.role), content: data.content }); return { id }; });
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    const queue = [...steps];
    h.tools.execute.mockImplementation((async (name: string, _input: unknown, _user: unknown, _inter: unknown, t: Parameters<Step>[0]) =>
      name === 'get_my_design' ? context : (queue.shift() ?? (() => { throw new Error('unscripted propose_rearrange call'); }))(t)) as never);
    for (const response of provider) h.ai.streamChat.mockResolvedValueOnce(response);
    const proposeCalls = () => h.tools.execute.mock.calls.filter(([name]) => name === 'propose_rearrange');
    const send = async (env: Record<string, string>) => {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      try { await h.service.send('u', conversationId, { text: request, designId: card.id }, h.emit, h.abort.signal); } finally { vi.unstubAllEnvs(); }
    };
    return { ...h, rows, proposeCalls, send };
  }
  const propose = (id: string) => result([call(id, 'propose_rearrange', { designId: card.id })], 'tool_use');
  const RECOVERY = { AI_TOOL_RECOVERY: 'on' };
  const placementOf = (events: ChatEvent[]) => events.find((event) => event.event === 'placement')?.data as { planProposal?: { source?: Record<string, string>; deferred?: string[] } } | undefined;
  const clarified = (events: ChatEvent[]) => JSON.stringify(events).includes('doğrulayamadım');
  const systemText = (call: AiChatRequest) => JSON.stringify(call.system);

  it('with AI_TOOL_RECOVERY UNSET (the default, ON) delegate and visual_search are still offered on an owner design turn with a photo, and a recovery correction still works', async () => {
    vi.unstubAllEnvs(); // nothing set: the production default
    const image = { mediaType: 'image/png' as const, data: (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()).toString('base64') };
    const h = turn([failure('EXCHANGE_INVALID'), ok()], [propose('first'), propose('second'), result([text('Kart hazır.')])]);
    await h.service.send('u', conversationId, { text: request, designId: card.id, image, imageConsent: true }, h.emit, h.abort.signal);
    const offered = (h.ai.streamChat.mock.calls[0]![0].tools ?? []).map((tool: { name: string }) => tool.name);
    expect(offered).toEqual(expect.arrayContaining(['delegate', 'visual_search', 'propose_rearrange']));
    // the correction round still ran (recovery is on without any env)
    expect(h.ai.streamChat).toHaveBeenCalledTimes(3);
    expect(systemText(h.ai.streamChat.mock.calls[1]![0])).toContain('Repair the propose_rearrange call once');
    expect(placementOf(h.events)).toBeDefined();
  });
  it('while the semantic VERIFIER runs (AI_SEMANTIC_CORRECTION=on) delegate and visual_search are still withdrawn', async () => {
    const image = { mediaType: 'image/png' as const, data: (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()).toString('base64') };
    const h = turn([ok()], [propose('first'), result([text('x')])]);
    vi.stubEnv('AI_SEMANTIC_CORRECTION', 'on');
    try { await h.service.send('u', conversationId, { text: request, designId: card.id, image, imageConsent: true }, h.emit, h.abort.signal); } finally { vi.unstubAllEnvs(); }
    const offered = (h.ai.streamChat.mock.calls[0]![0].tools ?? []).map((tool: { name: string }) => tool.name);
    expect(offered).not.toContain('delegate');
    expect(offered).not.toContain('visual_search');
  });
  it('a tool-contract error takes ONE shared retry: the typed error reaches the planner, the repaired card carries the parent attempt, no verifier call is made', async () => {
    const h = turn([failure('EXCHANGE_INVALID'), ok()], [propose('first'), propose('second'), result([text('Kart hazır.')])]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(3);
    expect(systemText(h.ai.streamChat.mock.calls[0]![0])).not.toContain('Repair the propose_rearrange call once');
    expect(systemText(h.ai.streamChat.mock.calls[1]![0])).toContain('Repair the propose_rearrange call once');
    expect(JSON.stringify(h.ai.streamChat.mock.calls[1]![0].messages)).toContain('EXCHANGE_INVALID');
    expect(h.ai.streamChat.mock.calls.filter(([r]) => r.outputSchema !== undefined)).toHaveLength(0);
    expect(h.proposeCalls()).toHaveLength(2);
    expect(placementOf(h.events)?.planProposal?.source).toMatchObject({ parentAttemptId: idOf(2), attemptId: idOf(4) });
    expect(placementOf(h.events)?.planProposal?.deferred).toEqual(['paint the wall']);
    expect(clarified(h.events)).toBe(false);
  });

  it('a correct first attempt makes ZERO extra calls: one planner call, no retry, no verifier, no ledger beyond the planner', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const h = turn([ok()], [propose('first'), result([text('Kart hazır.')])]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
    expect(h.tools.execute).toHaveBeenCalledTimes(1);
    expect(placementOf(h.events)?.planProposal?.source).not.toHaveProperty('parentAttemptId');
    const usage = log.mock.calls.map(([entry]) => entry as Record<string, unknown>).find((entry) => entry.code === 'SEMANTIC_TURN_USAGE');
    expect(usage).toMatchObject({ plannerCalls: 2, verifierCalls: 0, correctionCalls: 0, routingCalls: 0, confirmationRequests: 0 });
    expect(usage).not.toHaveProperty('recoveryCategory');
    log.mockRestore();
  });

  it('records the deterministic normalisations of the turn (provenance) without a retry', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const normalised: Step = (t) => { if (t?.recovery) t.recovery.normalized = ['EXCHANGE_REFERENCES_FILLED']; return cardOf(plan()); };
    const h = turn([normalised], [propose('first'), result([text('Kart hazır.')])]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.map(([entry]) => entry as Record<string, unknown>).find((entry) => entry.code === 'SEMANTIC_TURN_USAGE')).toMatchObject({ normalized: ['EXCHANGE_REFERENCES_FILLED'], correctionCalls: 0 });
    log.mockRestore();
  });

  it('tool error, then a second tool error: the shared budget is spent, the user is asked', async () => {
    const h = turn([failure('EXCHANGE_INVALID'), failure('EXCHANGE_INVALID')], [propose('first'), propose('second')]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
    expect(h.proposeCalls()).toHaveLength(2);
    expect(clarified(h.events)).toBe(true);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('FIX-01 P2b.2: the final clarification names the missing piece of the last typed error, not the generic text', async () => {
    const h = turn([failure('ACTION_TARGET_NOT_SINGLE'), failure('ACTION_TARGET_NOT_SINGLE')], [propose('first'), propose('second')]);
    await h.send(RECOVERY);
    const said = JSON.stringify(h.events);
    expect(said).toContain('Her taşıma için hangi eşyanın nereye gideceğini');
    expect(said).toContain('For each move, could you tell me which item goes where?');
    expect(clarified(h.events)).toBe(false);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('tool error, a repaired card, then a SEMANTIC failure: no second correction (one shared attempt) -> clarification', async () => {
    const wrong = plan(); wrong.actions[0]!.destination = [{ kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.2 }];
    const extraction = result([text(JSON.stringify({ moves: [{ targetId: 'chair', mode: 'move', quote: 'Move the chair 20 cm west', clauses: [{ destination: { kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }, quote: '20 cm west' }] }],
      keep: [], prohibitions: [], residuals: [{ status: 'deferred', quote: 'paint the wall' }], unknowns: [] }))]);
    const h = turn([failure('INVALID_TOOL_INPUT'), ok(wrong)], [propose('first'), propose('second'), extraction]);
    await h.send({ ...RECOVERY, AI_SEMANTIC_CORRECTION: 'on' });
    expect(h.ai.streamChat).toHaveBeenCalledTimes(3);
    expect(h.proposeCalls()).toHaveLength(2);
    // FIX-01 P2b.2: the last typed failure (a wrong direction) is named, not the generic text.
    expect(JSON.stringify(h.events)).toContain('Hangi yöne taşımamı istediğinizi');
    expect(placementOf(h.events)).toBeUndefined();
  });

  describe('FIX-02 live run 3: a corrected SINGLE (legacy) card after a tool error', () => {
    const bare = { ...scope, residuals: [] as string[], destKinds: ['beside'] };
    const legacy = (over: Record<string, unknown> = {}, kind: 'near' | 'beside' = 'near'): Step => () => {
      const placement = { designId: card.id, kind: 'rearrange' as const, designVersion: 8, products: [], note: request, moveItemIds: ['chair'],
        canonicalDestination: [kind === 'near' ? { kind: 'near' as const, referenceId: 'sofa' } : { kind: 'beside' as const, referenceId: 'sofa', side: 'left' as const }], ...over };
      return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
    };
    const failing = (offered?: string[], scoped: typeof bare | null = bare): Step => (turn) => {
      if (turn?.recovery) { turn.recovery.errorCode = 'DESTINATION_INVALID'; if (scoped) turn.recovery.scope = { ...scoped, ...(offered ? { offeredKinds: offered } : {}) }; }
      return { content: untrustedData({ error: 'DESTINATION_INVALID', hint: 'use near', ...(offered ? { offeredKinds: offered } : {}) }), is_error: true };
    };
    it('goes through when it stays inside the scope; a kind swap (beside -> near) is accepted only when the error hint offered it, and the model is told to say so', async () => {
      const offered = turn([failing(['near']), legacy()], [propose('first'), propose('second'), result([text('Yanına koydum.')])]);
      await offered.send(RECOVERY);
      expect(clarified(offered.events)).toBe(false);
      expect(placementOf(offered.events)).toBeDefined();
      expect(JSON.stringify(offered.rows)).toContain('substitution');
      expect(JSON.stringify(offered.rows)).toContain('instead of');
      const unoffered = turn([failing(undefined), legacy()], [propose('first'), propose('second'), result([text('x')])]);
      await unoffered.send(RECOVERY);
      expect(clarified(unoffered.events)).toBe(true);
      expect(placementOf(unoffered.events)).toBeUndefined();
      const same = turn([failing(undefined), legacy({}, 'beside')], [propose('first'), propose('second'), result([text('Kart hazır.')])]);
      await same.send(RECOVERY);
      expect(clarified(same.events)).toBe(false);
      expect(JSON.stringify(same.rows)).not.toContain('substitution');
    });
    it('a card that targets another item or drops a residual is a clarification (scope integrity runs)', async () => {
      const other = turn([failing(['near']), legacy({ moveItemIds: ['lamp'] })], [propose('first'), propose('second')]);
      await other.send(RECOVERY);
      expect(clarified(other.events)).toBe(true);
      expect(placementOf(other.events)).toBeUndefined();
      const dropped = turn([failing(['near'], scope as typeof bare), legacy()], [propose('first'), propose('second')]);
      await dropped.send(RECOVERY);
      expect(clarified(dropped.events)).toBe(true);
    });
    it('the correction closes after the accepted card: a LATER propose_rearrange of the turn does not issue another card', async () => {
      const h = turn([failing(['near']), legacy(), legacy()], [propose('first'), propose('second'), propose('third'), result([text('ok')])]);
      await h.send(RECOVERY);
      expect(h.proposeCalls()).toHaveLength(2);
      expect(JSON.stringify(h.rows)).toContain('ONE_CARD_PER_TURN');
      expect(placementOf(h.events)).toBeDefined();
    });
    it('a card that was never inspected (another design) is not issued unverified: it fails closed as before', async () => {
      const h = turn([legacy({ designId: 'another-design' })], [propose('first'), result([text('Kart hazır.')])]);
      await h.send(RECOVERY);
      expect(placementOf(h.events)).toBeUndefined();
      expect(JSON.stringify(h.rows)).toContain('SEMANTIC_CLARIFICATION_REQUIRED');
    });
    it('a second tool error shows the real error (never an empty clarification) and names the latest code', async () => {
      const twice = turn([failing(undefined), failure('EXCHANGE_INVALID', null)], [propose('first'), propose('second'), result([text('Açıklayayım.')])]);
      await twice.send(RECOVERY);
      expect(JSON.stringify(twice.rows)).toContain('EXCHANGE_INVALID');
      expect(JSON.stringify(twice.rows)).not.toContain('SEMANTIC_CLARIFICATION_REQUIRED');
    });
  });

  it('a repair that adds a movement target the first attempt never named is refused (clarification)', async () => {
    const h = turn([failure('EXCHANGE_INVALID'), ok(plan({}, 'sofa'))], [propose('first'), propose('second')]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
    expect(clarified(h.events)).toBe(true);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('a repair that adds a second movement to the first one is refused too', async () => {
    const wider = plan(); wider.actions.push({ id: 'a2', targetId: 'sofa', mode: 'move', destination: [{ kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.2 }] });
    const h = turn([failure('EXCHANGE_INVALID'), ok(wider)], [propose('first'), propose('second')]);
    await h.send(RECOVERY);
    expect(clarified(h.events)).toBe(true);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('a repair that drops a deferred residual of the first attempt is refused (an unresolved omission is never full success)', async () => {
    const h = turn([failure('UNSUPPORTED_NEEDS_ACTIONS'), ok(plan({ deferred: undefined }))], [propose('first'), propose('second')]);
    await h.send(RECOVERY);
    expect(clarified(h.events)).toBe(true);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('a repair that drops a keep target or changes an explicit mode is refused', async () => {
    const keepScope = { ...scope, keepIds: ['sofa'] };
    const dropped = turn([failure('EXCHANGE_INVALID', keepScope), ok()], [propose('first'), propose('second')]);
    await dropped.send(RECOVERY);
    expect(clarified(dropped.events)).toBe(true);
    const achieve = plan(); achieve.actions[0]!.mode = 'achieve';
    const moded = turn([failure('EXCHANGE_INVALID'), ok(achieve)], [propose('first'), propose('second')]);
    await moded.send(RECOVERY);
    expect(clarified(moded.events)).toBe(true);
  });

  it('without a server-derived scope the failure is a clarification (no retry)', async () => {
    const h = turn([failure('EXCHANGE_INVALID', null)], [propose('first')]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
    expect(clarified(h.events)).toBe(true);
  });

  it.each([
    ['ITEM_AMBIGUOUS', 'ambiguous reference'], ['CONTEXT_STALE', 'stale editor context'], ['REPLAN_EXHAUSTED', 'search exhaustion'], ['NOT_FOUND', 'search exhaustion'],
    ['COMPOSITION_MEMBER_UNSUPPORTED', 'unsupported'], ['INFEASIBLE', 'physical infeasibility'], ['PROHIBITED_BY_USER', 'security'], ['SOMETHING_NEW', 'unknown code'],
  ])('%s (%s): no planner retry; a second propose_rearrange of the turn is not executed; the model answers', async (code) => {
    const h = turn([failure(code)], [propose('first'), propose('again'), result([text('Hangi sandalye?')])]);
    await h.send(RECOVERY);
    expect(h.proposeCalls()).toHaveLength(1);
    expect(JSON.stringify(h.rows)).toContain('RECOVERY_NO_RETRY');
    expect(systemText(h.ai.streamChat.mock.calls[1]![0])).not.toContain('Repair the propose_rearrange call once');
    expect(h.events.some((event) => event.event === 'delta' && JSON.stringify(event.data).includes('Hangi sandalye?'))).toBe(true);
    expect(placementOf(h.events)).toBeUndefined();
  });

  it('an exhausted provider-request budget stops the recovery (clarification, no second planner call)', async () => {
    const h = turn([failure('EXCHANGE_INVALID')], [propose('first')]);
    h.ai.streamChat.mockReset();
    h.ai.streamChat.mockImplementationOnce(async (r) => { for (let i = 0; i < 29; i++) r.beforeProviderRequest?.('generation'); return propose('first'); });
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
    expect(clarified(h.events)).toBe(true);
  });

  it('an exhausted cost budget stops the recovery too', async () => {
    const h = turn([failure('EXCHANGE_INVALID')], [{ ...propose('first'), costMicroUsd: 500_000n }]);
    await h.send(RECOVERY);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
    expect(clarified(h.events)).toBe(true);
  });

  it('the routing call joins the per-turn ledger: one ledger is handed to the router and to the loop, and its routing + HTTP show in the usage log', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const h = turn([ok()], [propose('first'), result([text('Kart hazır.')])]);
    h.router.choose.mockImplementation((async (input: { ledger?: { routing: number; providerRequest: () => void } }) => {
      input.ledger!.routing++; input.ledger!.providerRequest();
      return { tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'classifier_standard' };
    }) as never);
    await h.send(RECOVERY);
    expect(h.router.choose.mock.calls[0]![0]).toHaveProperty('ledger');
    expect(log.mock.calls.map(([entry]) => entry as Record<string, unknown>).find((entry) => entry.code === 'SEMANTIC_TURN_USAGE')).toMatchObject({ routingCalls: 1, httpRequests: 1, plannerCalls: 2 });
    log.mockRestore();
  });

  it('flag OFF: no ledger for the router, no recovery sink for the tool, a tool error is just a tool result (the model may retry freely, as before)', async () => {
    const h = turn([failure('EXCHANGE_INVALID'), ok()], [propose('first'), propose('second'), result([text('Kart hazır.')])]);
    await h.send({ AI_TOOL_RECOVERY: 'off' }); // the kill switch
    expect(h.router.choose.mock.calls[0]![0]).not.toHaveProperty('ledger');
    for (const [, , , , t] of h.proposeCalls()) expect(t).toEqual({ userRequest: request, source: { conversationId, messageId: idOf(1) } });
    expect(systemText(h.ai.streamChat.mock.calls[1]![0])).not.toContain('Repair the propose_rearrange call once');
    expect(h.proposeCalls()).toHaveLength(2);
    expect(clarified(h.events)).toBe(false);
  });
});

describe('S5.1 scoped layout request card', () => {
  const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const intent: LayoutRequestIntent = {
    scope: 'whole-room', scopeQuote: 'Suggest layout alternatives for this room.',
    keepTargets: [{ category: 'kanepe', selector: 'only', quote: 'Keep the sofa where it is.' }],
    unsupported: [], preference: { balance: 'symmetric', quote: 'I prefer a symmetric layout.' },
  };
  const instruction = [intent.scopeQuote, intent.keepTargets[0]!.quote, intent.preference!.quote].join(' ');
  const fixture = (on: boolean) => {
    const history: { role: string; content: unknown; id: string; createdAt: Date; truncated?: boolean }[] = [];
    const h = setup(history, on);
    h.db.aiChatMessage.create.mockImplementation(async ({ data }) => {
      const id = idOf(history.length + 1);
      history.push({ id, role: String(data.role), content: data.content, createdAt: new Date(), truncated: data.truncated === true });
      return { id };
    });
    h.router.choose.mockResolvedValue({ tier: 'balanced', model: 'claude-sonnet-5-5', reason: 'explicit' });
    h.tools.definitionsFor.mockReturnValue([{ name: 'propose_rearrange' }]);
    const send = (userText = instruction) => h.service.send('u', 'c', { text: userText, designId: card.id }, h.emit, h.abort.signal);
    const stored = buildLayoutRequest({ userMessageId: idOf(1), designId: card.id, baseVersion: 8, baselineDigest: 'a'.repeat(64),
      requestText: instruction, intent, selectedItemIds: [], protectedItemIds: ['sofa'] })!;
    return { ...h, history, send, stored };
  };

  it('persists and replays the same scope card, strips duplicate model blocks and keeps server metadata out of provider history', async () => {
    const h = fixture(true);
    h.layout.prepareChatRequest.mockResolvedValue(h.stored);
    h.ai.streamChat.mockResolvedValueOnce(result([call('scope', LAYOUT_REQUEST_TOOL, intent)], 'tool_use'))
      .mockResolvedValueOnce(result([text('Confirm room scope.'), { ...h.stored, protectedItemIds: [] }]));
    await h.send();
    expect(h.ai.streamChat.mock.calls[0]![0].tools.some(({ name }) => name === LAYOUT_REQUEST_TOOL)).toBe(true);
    expect(h.layout.prepareChatRequest).toHaveBeenCalledWith('u', card.id, { conversationId: 'c', messageId: idOf(1) }, intent, undefined);
    const expected = { requestId: idOf(4), designId: card.id, baseVersion: 8, scope: 'whole-room', requestText: instruction,
      protectedItemIds: ['sofa'], preferences: { balance: 'symmetric' } };
    expect(h.history.at(-1)?.content).toEqual([text('Confirm room scope.'), h.stored]);
    expect(h.events).toContainEqual({ event: 'layout_alternatives_request', data: expected });
    expect(h.events).not.toContainEqual(expect.objectContaining({ event: 'placement' }));
    expect((await h.service.detail('u', 'c')).messages.at(-1)?.layoutAlternativesRequest).toEqual(expected);
    await h.send();
    expect(JSON.stringify(h.ai.streamChat.mock.calls[2]![0].messages)).not.toContain(h.stored.type);
  });

  it.each([
    [{ protectedItemIds: [], scope: 'whole-room' }, instruction, 0],
    [{ ...intent, scope: 'targeted' }, 'Move the sofa beside the door.', 1],
  ])('clarifies an unauthorized request without issuing a scope card', async (input, userText, calls) => {
    const h = fixture(true);
    h.ai.streamChat.mockResolvedValueOnce(result([call('scope', LAYOUT_REQUEST_TOOL, input)], 'tool_use'))
      .mockResolvedValueOnce(result([text('I moved it.')]));
    await h.send(userText);
    expect(h.layout.prepareChatRequest).toHaveBeenCalledTimes(calls);
    expect(h.events).not.toContainEqual(expect.objectContaining({ event: 'layout_alternatives_request' }));
    expect((await h.service.detail('u', 'c')).messages.at(-1)?.text).toContain('which items should stay in place');
  });

  it.each([[false, false], [true, false], [true, true]])('keeps the legacy prompt and blocks only unscoped dev cards (dev=%s, targeted=%s)', async (on, targeted) => {
    const h = fixture(on);
    const placement = { designId: card.id, kind: 'rearrange', products: [], ...(targeted ? { moveItemIds: ['sofa'] } : {}) };
    h.tools.execute.mockResolvedValueOnce({ content: untrustedData({ kind: 'placement', placement }), placement } as never);
    h.ai.streamChat.mockResolvedValueOnce(result([call('old', 'propose_rearrange', { designId: card.id })], 'tool_use'))
      .mockResolvedValueOnce(result([text('Pending.')]));
    await h.send();
    expect(h.ai.streamChat.mock.calls[0]![0].tools.some(({ name }) => name === LAYOUT_REQUEST_TOOL)).toBe(on);
    expect(h.ai.streamChat.mock.calls[0]![0].system.some(({ text }) => text.includes(LAYOUT_REQUEST_TOOL))).toBe(on);
    expect(h.events.some(({ event }) => event === 'placement')).toBe(!on || targeted);
  });

});

describe('S6 §4.4 chat credits', () => {
  it('charges the chosen mode once per user message, after the turn checks and before routing, under the lease', async () => {
    const h = setup();
    const order: string[] = [];
    h.credits.assertTurn.mockImplementationOnce(async () => { order.push('assertTurn'); return h.credits.status(); });
    h.credits.charge.mockImplementationOnce(async () => { order.push('charge'); });
    h.router.choose.mockImplementationOnce(async () => { order.push('route'); return { tier: 'fast', model: 'claude-haiku-5-5', reason: 'score_simple' }; });
    h.ai.streamChat.mockResolvedValueOnce(result([call()], 'tool_use'));
    await h.service.send('u', 'c', { text: 'Koltuk', mode: 'fast' }, h.emit, h.abort.signal);
    expect(order).toEqual(['assertTurn', 'charge', 'route']);
    expect(h.credits.charge).toHaveBeenCalledTimes(1);
    const operationId = h.ai.streamChat.mock.calls[0]![0].operationId;
    expect(h.credits.charge).toHaveBeenCalledWith('u', 'fast', operationId);
    expect(h.credits.assertTurn).toHaveBeenCalledWith('u', 'fast');
    expect(h.leases.acquire.mock.invocationCallOrder[0]).toBeLessThan(h.credits.charge.mock.invocationCallOrder[0]!);
    expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
    expect(h.events.find((e) => e.event === 'usage')?.data).toEqual({ creditsUsed: 1, creditsLeft: 19, dailyLeft: 29 });
  });
  it('defaults to auto and passes the turn budget, not the credits, as every call\'s cost ceiling', async () => {
    const h = setup(); h.credits.turnBudgetMicroUsd.mockResolvedValue(123n);
    await h.send();
    expect(h.credits.charge).toHaveBeenCalledWith('u', 'auto', expect.stringMatching(/^chat-/));
    expect(h.router.choose).toHaveBeenCalledWith(expect.objectContaining({ maxCostMicroUsd: 123n, mode: 'auto' }));
    expect(h.ai.streamChat.mock.calls[0]![0].maxCostMicroUsd).toBe(123n);
    expect(h.credits.turnBudgetMicroUsd).toHaveBeenCalledWith('auto', expect.stringMatching(/^chat-/));
  });
  it('does not end a paid turn because the pool reached zero: a later round checks only the cost budget', async () => {
    const h = setup();
    h.credits.status.mockResolvedValue({ ...(await h.credits.status()), creditsLeft: 0 });
    h.ai.streamChat.mockResolvedValueOnce(result([call()], 'tool_use'));
    await h.send();
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2); expect(h.events.at(-1)?.event).toBe('done');
  });
  it('a used-up turn ceiling stops the next round with CHAT_TURN_LIMIT (no upsell) and no provider call', async () => {
    const h = setup(); h.credits.turnBudgetMicroUsd.mockResolvedValueOnce(299000n).mockRejectedValueOnce(new ChatError('CHAT_TURN_LIMIT'));
    await h.send();
    expect(h.ai.streamChat).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'CHAT_TURN_LIMIT' } });
  });
  it('the monthly cost cap is checked before the charge: an exhausted cap answers AI_BUDGET_EXCEEDED and never charges', async () => {
    const h = setup(); h.limits.assertUserMonthlyBudget.mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
    await h.send();
    expect(h.credits.charge).not.toHaveBeenCalled(); expect(h.router.choose).not.toHaveBeenCalled(); expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
    expect(h.events).toEqual([{ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } }]);
  });
  it('a router failure on the monthly cap (provider-side budget) also answers AI_BUDGET_EXCEEDED', async () => {
    const h = setup(); h.router.choose.mockRejectedValueOnce(new AiHttpException(429, 'AI_USER_BUDGET_EXCEEDED', 'budget'));
    await h.send();
    expect(h.events.at(-1)).toEqual({ event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } });
  });
  it('asks for a refund (unbilled only) when the turn fails on the server after the charge', async () => {
    const h = setup(); h.router.choose.mockRejectedValueOnce(new AiError('AI_UNAVAILABLE'));
    await h.send();
    const operationId = h.credits.charge.mock.calls[0]![2];
    expect(h.credits.refundUnbilled).toHaveBeenCalledWith('u', operationId);
    expect(h.events.at(-1)?.event).toBe('error');
  });
  it('never refunds a client abort', async () => {
    const h = setup(); h.ai.streamChat.mockImplementationOnce(async () => { h.abort.abort(); throw new AiError('AI_ABORTED'); });
    await h.send();
    expect(h.credits.charge).toHaveBeenCalledTimes(1);
    expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
  });
  it('a failed charge (exhausted under the lease) stops before the message is stored or routed', async () => {
    const h = setup(); h.credits.charge.mockRejectedValueOnce(new ChatError('CREDITS_EXHAUSTED', { needed: 1, total: 0 }));
    await h.send();
    expect(h.saved).toHaveLength(0); expect(h.router.choose).not.toHaveBeenCalled();
    expect(h.credits.refundUnbilled).not.toHaveBeenCalled();
    expect(h.events).toEqual([{ event: 'error', data: { code: 'CREDITS_EXHAUSTED', needed: 1, total: 0 } }]);
  });
});

describe('R-091 request key: a resend is charged once', () => {
  const KEY = '019a1122-1234-7123-8123-00000000aaaa';
  /** `setup` plus stored messages that can be read back, request rows and a credit ledger that behaves like `spend`. */
  function keyed() {
    const h = setup();
    const rows = () => h.saved.map((data, i) => ({ truncated: false, createdAt: new Date(), ...data, id: `m${i + 1}` }) as Record<string, unknown>);
    h.db.aiChatMessage.findMany.mockImplementation(async (args) => (args?.orderBy?.[0]?.createdAt === 'desc' ? rows().reverse() : rows()) as never);
    const requests: { id: string; userId: string; requestKey: string; operationId: string; inputHash: string; answerMessageId: string | null }[] = [];
    const find = (where: { userId: string; requestKey: string }) => requests.find((r) => r.userId === where.userId && r.requestKey === where.requestKey);
    const aiChatRequest = {
      findUnique: vi.fn(async ({ where }: { where: { userId_requestKey: { userId: string; requestKey: string } } }) => { const row = find(where.userId_requestKey); return row ? { ...row } : null; }),
      create: vi.fn(async ({ data }: { data: Omit<(typeof requests)[number], 'id' | 'answerMessageId'> }) => { requests.push({ ...data, id: `r${requests.length + 1}`, answerMessageId: null }); }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => { Object.assign(requests.find((r) => r.id === where.id)!, data); }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string; requestKey: string }; data: object }) => { Object.assign(find(where)!, data); }),
    };
    Object.assign(h.db, { aiChatRequest });
    Object.assign(h.db.aiChatMessage, { findFirst: vi.fn(async ({ where }: { where: { id: string } }) => rows().find((r) => r.id === where.id) ?? null) });
    /** operationId → status; its size is the number of charges. */
    const ledger = new Map<string, string>();
    h.credits.charge.mockImplementation(async (_user: string, _mode: string, op: string) => { if (!ledger.has(op)) ledger.set(op, 'SPENT'); });
    h.credits.refundUnbilled.mockImplementation(async (_user: string, op: string) => { ledger.set(op, 'REFUNDED'); return true; });
    Object.assign(h.credits, { chargeStatus: vi.fn(async (_user: string, op: string) => ledger.get(op) ?? null) });
    /** No credits and no daily message left: only a turn that is already paid passes. */
    const exhaust = () => h.credits.assertTurn.mockImplementation(async (_user: string, _mode: string, paid?: boolean) => { if (!paid) throw new ChatError('CREDITS_EXHAUSTED'); return h.credits.status(); });
    const run = async (dto: Partial<Parameters<ChatService['send']>[2]> = {}, options: { user?: string; conversation?: string; abort?: AbortController } = {}) => {
      const events: ChatEvent[] = [];
      await h.service.send(options.user ?? 'u', options.conversation ?? 'c', { text: 'Koltuk', requestKey: KEY, ...dto }, (e) => events.push(e), (options.abort ?? new AbortController()).signal);
      return events;
    };
    const disconnect = () => {
      const abort = new AbortController();
      h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.('yarım'); abort.abort(); throw new AiError('AI_ABORTED'); });
      return run({}, { abort });
    };
    return { ...h, run, disconnect, exhaust, requests, ledger, aiChatRequest };
  }
  const code = (events: ChatEvent[]) => events.flatMap((e) => (e.event === 'error' ? [e.data.code] : []));

  it('without a key every send is a new charged turn and no request row is touched', async () => {
    const h = keyed();
    await h.run({ requestKey: undefined }); await h.run({ requestKey: undefined });
    expect(h.ledger.size).toBe(2);
    expect(h.aiChatRequest.findUnique).not.toHaveBeenCalled(); expect(h.aiChatRequest.create).not.toHaveBeenCalled(); expect(h.aiChatRequest.updateMany).not.toHaveBeenCalled();
  });
  it('a disconnect mid-turn and a resend: one charge, one operation, also with no credits left; the partial answer does not count', async () => {
    const h = keyed();
    await h.disconnect();
    expect(h.requests[0]?.answerMessageId).toBeNull();
    h.exhaust();
    const events = await h.run();
    expect(events.at(-1)?.event).toBe('done');
    expect(h.ledger.size).toBe(1);
    expect(new Set(h.ai.streamChat.mock.calls.map(([r]) => r.operationId))).toEqual(new Set(h.ledger.keys()));
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
  });
  it('a finished answer is replayed: no provider call, charge, new row or turn check', async () => {
    const h = keyed();
    h.ai.streamChat.mockResolvedValueOnce(result([call()], 'tool_use'));
    h.ai.streamChat.mockResolvedValueOnce(result([text(`Önerim ${card.id}`)]));
    const first = await h.run();
    const messageId = (first.at(-1)!.data as { messageId: string }).messageId;
    const stored = h.saved.length;
    h.credits.assertTurn.mockClear(); h.credits.charge.mockClear(); h.exhaust();
    const events = await h.run();
    expect(events.map((e) => e.event)).toEqual(['tier', 'delta', 'products', 'usage', 'done']);
    expect(events[1]).toEqual({ event: 'delta', data: { text: `Önerim ${card.id}` } });
    expect(events[2]).toEqual({ event: 'products', data: { items: [card] } });
    expect(events.at(-1)).toEqual({ event: 'done', data: { messageId } });
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2); expect(h.saved).toHaveLength(stored);
    expect(h.credits.charge).not.toHaveBeenCalled(); expect(h.credits.assertTurn).not.toHaveBeenCalled();
  });
  it('an answer completed just as the connection dropped is replayed', async () => {
    const h = keyed(); const abort = new AbortController();
    h.ai.streamChat.mockImplementationOnce(async () => { abort.abort(); return result([text('Tam yanıt')]); });
    expect((await h.run({}, { abort })).some((e) => e.event === 'done')).toBe(false);
    const events = await h.run();
    expect(events).toContainEqual({ event: 'delta', data: { text: 'Tam yanıt' } }); expect(events.at(-1)?.event).toBe('done');
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1); expect(h.ledger.size).toBe(1);
  });
  it('a refusal is a final answer and replays as one', async () => {
    const h = keyed(); h.ai.streamChat.mockResolvedValueOnce(result([], 'refusal'));
    await h.run();
    const events = await h.run();
    expect(events).toContainEqual({ event: 'notice', data: { code: 'refusal' } }); expect(events.at(-1)?.event).toBe('done');
    expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
  });
  it('a finished key whose answer is no longer stored runs again under the same charge', async () => {
    const h = keyed(); await h.run(); h.saved.length = 0;
    expect((await h.run()).at(-1)?.event).toBe('done');
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2); expect(h.ledger.size).toBe(1);
  });
  it.each([
    ['text', { text: 'Masa' }, 'c'],
    ['mode', { mode: 'balanced' as const }, 'c'],
    ['design', { designId: card.id }, 'c'],
    ['image', { image: { mediaType: 'image/png', data: 'AAAA' }, imageConsent: true }, 'c'],
    ['conversation', {}, 'c2'],
  ])('the same key with a changed %s answers AI_IDEMPOTENCY_CONFLICT: nothing charged or stored', async (_name, dto, conversation) => {
    const h = keyed(); await h.run();
    const stored = h.saved.length; h.credits.charge.mockClear();
    expect(await h.run(dto, { conversation })).toEqual([{ event: 'error', data: { code: 'AI_IDEMPOTENCY_CONFLICT' } }]);
    expect(h.credits.charge).not.toHaveBeenCalled(); expect(h.saved).toHaveLength(stored); expect(h.ai.streamChat).toHaveBeenCalledTimes(1);
  });
  it('a changed interaction, surrounding spaces or a spelled-out auto mode are the same request', async () => {
    const h = keyed(); await h.run({ designId: card.id });
    const events = await h.run({ text: ' Koltuk ', mode: 'auto', designId: card.id, interaction: { designId: card.id } as never });
    expect(code(events)).toEqual([]); expect(events.at(-1)?.event).toBe('done');
  });
  it('a refunded turn retried is charged once under a new operation', async () => {
    const h = keyed();
    h.router.choose.mockRejectedValueOnce(new AiError('AI_PROVIDER_ERROR'));
    expect(code(await h.run())).toEqual(['CHAT_FAILED']);
    const refunded = h.requests[0]!.operationId;
    expect(h.ledger.get(refunded)).toBe('REFUNDED');
    expect((await h.run()).at(-1)?.event).toBe('done');
    expect(h.requests[0]!.operationId).not.toBe(refunded);
    expect([...h.ledger.values()]).toEqual(['REFUNDED', 'SPENT']);
    expect(h.credits.assertTurn).toHaveBeenLastCalledWith('u', 'auto');
  });
  it('a stop between the request row and the charge: the resend passes every turn check and is charged exactly once', async () => {
    const h = keyed(); h.credits.charge.mockRejectedValueOnce(new Error('process stopped'));
    await h.run();
    expect(h.requests).toHaveLength(1); expect(h.ledger.size).toBe(0);
    expect((await h.run()).at(-1)?.event).toBe('done');
    expect(h.credits.assertTurn).toHaveBeenLastCalledWith('u', 'auto');
    expect([...h.ledger.keys()]).toEqual([h.requests[0]!.operationId]);
  });
  it('a turn refused by its checks stores no request row', async () => {
    const h = keyed(); h.exhaust();
    expect(code(await h.run())).toEqual(['CREDITS_EXHAUSTED']);
    expect(h.requests).toHaveLength(0);
  });
  it('another user with the same key is independent', async () => {
    const h = keyed(); await h.run(); await h.run({ text: 'Masa' }, { user: 'u2' });
    expect(h.requests.map((r) => r.userId)).toEqual(['u', 'u2']); expect(h.ledger.size).toBe(2);
    expect(h.ai.streamChat).toHaveBeenCalledTimes(2);
  });
});

describe('GENEL-29: at most three clarifying questions', () => {
  const QUESTIONS = ['Odanız kaç metrekare?', 'Hangi rengi seversiniz?', 'Bütçeniz nedir?', 'Evcil hayvanınız var mı?', 'Kaç kişi yaşıyor?', 'Hangi yöne bakıyor?', 'Perde ister misiniz?'];
  /** What the client shows: the deltas after the last reset_text. */
  const shown = (events: ChatEvent[]) => events.reduce((out, e) => (e.event === 'notice' && e.data.code === 'reset_text' ? '' : e.event === 'delta' ? out + e.data.text : out), '');
  const ask = async (history: { role: string; content: unknown }[], answer: unknown[]) => {
    const h = setup(history);
    h.ai.streamChat.mockImplementationOnce(async (request) => { request.onText?.((answer as { text: string }[]).map((b) => b.text).join('')); return result(answer); });
    await h.send();
    const system = h.ai.streamChat.mock.calls[0]![0].system!.map((b) => b.text).join('\n');
    const stored = ((h.saved.at(-1)!.content as { text?: string }[]).map((b) => b.text ?? '')).join('');
    return { h, system, stored, shown: shown(h.events) };
  };

  it('seven turns that all ask show three questions; the model is told to stop from the fourth turn on', async () => {
    const history: { role: string; content: unknown }[] = [];
    const seen: string[] = [];
    for (const [i, question] of QUESTIONS.entries()) {
      const turn = await ask(history, [text(question)]);
      expect(turn.shown).toBe(turn.stored);
      expect(turn.system.includes(QUESTION_LIMIT_PROMPT)).toBe(i >= 3);
      seen.push(turn.shown);
      history.push({ role: 'user', content: [text('cevap')] }, { role: 'assistant', content: [text(turn.stored)] });
    }
    expect(seen).toEqual([...QUESTIONS.slice(0, 3), ...Array(4).fill(QUESTION_LIMIT_NOTICE)]);
  });
  it('six questions in one answer show three, stored as shown', async () => {
    const turn = await ask([], [text('1) Oda kaç m²? 2) Renk? 3) Bütçe? 4) Kaç kişi? 5) Tarz? 6) Hayvan var mı?')]);
    expect(turn.stored).toBe(`1) Oda kaç m²? 2) Renk? 3) Bütçe?\n\n${QUESTION_LIMIT_NOTICE}`);
    expect(turn.shown).toBe(turn.stored);
  });
  it('an answer inside the limit is streamed and stored as it is', async () => {
    const turn = await ask([], [text('Kaç m²?')]);
    expect(turn.stored).toBe('Kaç m²?');
    expect(turn.h.events.filter((e) => e.event === 'notice')).toEqual([]);
  });
  it('holds for an anonymous chat, whose history comes with the request', async () => {
    const h = setup();
    h.ai.streamChat.mockResolvedValueOnce(result([text('Perde ister misiniz?')]));
    const history = QUESTIONS.slice(0, 3).flatMap((q) => [{ role: 'user' as const, text: 'cevap' }, { role: 'assistant' as const, text: q }]);
    await h.service.anonymous({ text: 'Güney', history } as AnonymousChatDto, h.emit, h.abort.signal);
    expect(shown(h.events)).toBe(QUESTION_LIMIT_NOTICE);
  });
  it('three advice answers with a closing offer use nothing up: "Lambayı sil" still gets the question which one', async () => {
    vi.stubEnv('AI_TOOL_RECOVERY', 'on');
    const history = ['Keten perde yakışır. Başka bir önerim ister misin?', 'Halı ön ayakların altına girmeli. Devam edeyim mi?', '2700 K seç. Yardımcı olayım mı?']
      .flatMap((a) => [{ role: 'user', content: [text('soru')] }, { role: 'assistant', content: [text(a)] }]);
    const asked = await ask(history, [text('İki lamba var. Hangisini sileyim: ayaklı lamba mı, masa lambası mı?')]);
    expect(asked.system).not.toContain(QUESTION_LIMIT_PROMPT);
    expect(asked.shown).toBe('İki lamba var. Hangisini sileyim: ayaklı lamba mı, masa lambası mı?');
  });
  it('the fixed question of the server is shown even after three clarifying questions', async () => {
    const h = setup(QUESTIONS.slice(0, 3).flatMap((q) => [{ role: 'user', content: [text('cevap')] }, { role: 'assistant', content: [text(q)] }]));
    const named = clarificationOf(['ITEM_AMBIGUOUS'])!;
    h.ai.streamChat.mockResolvedValueOnce(result([text(`${named.tr}\n\n${named.en}`)]));
    await h.send();
    expect(shown(h.events)).toBe(`${named.tr}\n\n${named.en}`);
  });
  it('a product answer may still end with a question', async () => {
    const history = QUESTIONS.slice(0, 3).flatMap((q) => [{ role: 'user', content: [text('cevap')] }, { role: 'assistant', content: [text(q)] }]);
    const answer = 'Bunu öneririm: [Sofa](/p/sofa). Beğendiniz mi?';
    expect((await ask(history, [text(answer)])).shown).toBe(answer);
  });
});
