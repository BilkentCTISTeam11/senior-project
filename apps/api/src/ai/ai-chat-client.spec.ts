import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { AiClient } from './ai.client';
import { aiCostMicroUsd } from './ai-pricing';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import { AiChatCreditsError, AiError } from './ai.errors';
import type { AiChatRequest } from './ai.types';
import { envSchema } from '../config/env.schema';
import { AppConfigService } from '../config/app-config.service';

const mock = vi.hoisted(() => {
  class APIError extends Error { status?: number }
  class APIUserAbortError extends APIError {}
  class APIConnectionError extends APIError {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  return { count: vi.fn(), stream: vi.fn(), errors: { APIError, APIUserAbortError, APIConnectionError,
    APIConnectionTimeoutError, RateLimitError: class extends APIError {}, AuthenticationError: class extends APIError {},
    PermissionDeniedError: class extends APIError {}, BadRequestError: class extends APIError {} } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK { messages = { countTokens: mock.count, stream: mock.stream }; }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});
const request = (): AiChatRequest => ({ feature: 'chat', operationId: 'turn-1', model: 'claude-haiku-5-5',
  userId: 'u1', system: [{ type: 'text', text: 'Frozen instructions' }],
  messages: [{ role: 'user', content: 'Find a chair' }], effort: 'low',
  tools: [{ name: 'search_products', input_schema: { type: 'object', properties: {} }, strict: true }] });
const message = () => ({ id: 'm1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'Answer' }], usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 } });

describe('AiClient streaming chat boundary', () => {
  let client: AiClient;
  let record: ReturnType<typeof vi.fn>;
  let spend: ReturnType<typeof vi.fn>;
  let renew: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let release: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let acquire: ReturnType<typeof vi.fn>;
  let budgetStore: MemoryBudgetStore;
  let answer: ReturnType<typeof message>;
  let textListener: (text: string) => void;
  let streamEventListener: (event: unknown) => void;
  let final: ReturnType<typeof vi.fn>;
  let abort: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 100 });
    record = vi.fn().mockResolvedValue('call-1');
    spend = vi.fn().mockResolvedValue(0n);
    renew = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    acquire = vi.fn().mockResolvedValue({ subject: 'user:u1', renew, release });
    answer = message(); final = vi.fn().mockImplementation(async () => { textListener('Answer'); return answer; });
    abort = vi.fn();
    mock.stream.mockImplementation(() => ({ on: (event: string, listener: never) => { if (event === 'text') textListener = listener; else if (event === 'streamEvent') streamEventListener = listener; }, finalMessage: final, abort }));
    budgetStore = new MemoryBudgetStore();
    client = new AiClient({ ai: { key: 'fake', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 20_000_000n },
      chat: { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' } } as never,
    { record, monthlySpendMicroUsd: spend } as never, { acquire } as never, new AiBudgetReservations(budgetStore));
  });
  it('streams provisional text, passes SDK-native tools and stable cache boundaries, records exact usage', async () => {
    let finish!: (value: unknown) => void;
    final.mockImplementation(() => { textListener('An'); return new Promise((resolve) => { finish = resolve; }); });
    const onText = vi.fn();
    const input = request(); const before = JSON.stringify(input);
    const pending = client.streamChat({ ...input, onText });
    await vi.waitFor(() => expect(onText).toHaveBeenCalledWith('An'));
    expect(record).not.toHaveBeenCalled(); finish(answer);
    await expect(pending).resolves.toMatchObject({ callId: 'call-1', costMicroUsd: 7n, usage: { inputTokens: 10 }, message: answer });
    const body = mock.stream.mock.calls[0]![0];
    expect(body).toMatchObject({ max_tokens: 4000, thinking: { type: 'adaptive' }, output_config: { effort: 'low' },
      tools: input.tools, tool_choice: { type: 'auto' }, system: [{ cache_control: { type: 'ephemeral' } }],
      messages: [{ content: [{ type: 'text', text: 'Find a chair', cache_control: { type: 'ephemeral' } }] }] });
    const { max_tokens: _cap, ...countBody } = body;
    expect(mock.count.mock.calls[0]![0]).toEqual(countBody);
    expect(mock.stream.mock.calls[0]![1]).toMatchObject({ maxRetries: 0, signal: expect.any(AbortSignal) });
    expect(JSON.stringify(input)).toBe(before); expect(release).toHaveBeenCalledOnce();
  });
  it('uses sorted native SDK tools and keeps dynamic context outside the explicit frozen boundary', async () => {
    const input = request();
    input.tools.push({ name: 'compare_products', input_schema: { type: 'object', properties: {} }, strict: true });
    input.system.push({ type: 'text', text: 'Verified design id a' });
    input.stableSystemBlocks = 1;
    await client.streamChat(input);
    const body = mock.stream.mock.calls[0]![0];
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['compare_products', 'search_products']);
    expect(body.system).toEqual([{ type: 'text', text: 'Frozen instructions', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Verified design id a' }]);
    expect(input.tools[0]?.name).toBe('search_products');
    await expect(client.streamChat({ ...request(), stableSystemBlocks: 0 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
  });
  it('allows caller-owned lease only for the same user and never releases it', async () => {
    const lease = { subject: 'user:u1', renew, release };
    await client.streamChat({ ...request(), lease });
    expect(acquire).not.toHaveBeenCalled(); expect(renew).toHaveBeenCalledOnce(); expect(release).not.toHaveBeenCalled();
    await expect(client.streamChat({ ...request(), userId: 'u2', lease })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
  });
  it.each(['tool_use', 'max_tokens'])('returns %s for the agent to inspect after accounting', async (reason) => {
    answer.stop_reason = reason;
    await expect(client.streamChat(request())).resolves.toMatchObject({ message: { stop_reason: reason } });
    expect(record.mock.lastCall![0].outcome).toBe(reason === 'max_tokens' ? 'truncated' : 'success');
  });
  it('records refusal before throwing a safe refusal error', async () => {
    answer.stop_reason = 'refusal';
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_REFUSAL' });
    expect(record.mock.lastCall![0]).toMatchObject({ outcome: 'refusal', usage: { inputTokens: 10 } });
  });
  it('retains provisional text on abort and estimates incomplete billed usage', async () => {
    const onText = vi.fn();
    final.mockImplementation(async () => { textListener('Partial'); throw new mock.errors.APIUserAbortError('PRIVATE'); });
    await expect(client.streamChat({ ...request(), onText })).rejects.toMatchObject({ code: 'AI_ABORTED', message: 'AI_ABORTED' });
    expect(onText).toHaveBeenCalledWith('Partial'); expect(abort).toHaveBeenCalledOnce();
    // No message_start seen: the counted prompt (100) at the plain input rate (no evidence of a cache write) plus the streamed characters ("Partial" -> 2 tokens), not the reservation.
    expect(record.mock.lastCall![0]).toMatchObject({ usage: { inputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 2 }, outcome: 'aborted' });
    expect(record.mock.lastCall![0]).not.toHaveProperty('estimatedCostMicroUsd');
  });
  it('Y4: an abort mid-stream books message_start input plus the streamed output, far below the reservation', async () => {
    final.mockImplementation(async () => {
      streamEventListener({ type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 5000, cache_creation_input_tokens: 40 } } });
      for (const piece of ['Merhaba, ', 'size ', 'yardımcı ', 'olayım.']) { streamEventListener({ type: 'content_block_delta', delta: { type: 'text_delta', text: piece } }); textListener(piece); }
      throw new mock.errors.APIUserAbortError('stop');
    });
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_ABORTED' });
    const booked = record.mock.lastCall![0];
    expect(booked).toMatchObject({ outcome: 'aborted', usage: { inputTokens: 12, cacheReadTokens: 5000, cacheWriteTokens: 40, outputTokens: Math.ceil(30 / 3.5) } });
    expect(booked).not.toHaveProperty('estimatedCostMicroUsd');
    const reservation = 2013n; // worst case for this request (see the earlier estimate expectations)
    const cost = (await import('./ai-pricing')).aiCostMicroUsd('claude-haiku-5-5', booked.usage);
    expect(cost).toBeGreaterThan(0n); expect(cost).toBeLessThan(reservation / 2n);
  });
  it('Y4: a stop during long thinking with few streamed characters books at least the time floor, still below the reservation', async () => {
    let clock = 1_000; client.now = () => clock;
    final.mockImplementation(async () => {
      streamEventListener({ type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
      streamEventListener({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Hmm' } });
      clock += 30_000; // 30 s of thinking: 2400 tokens at 0.08 tok/ms
      throw new mock.errors.APIUserAbortError('stop');
    });
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_ABORTED' });
    const booked = record.mock.lastCall![0];
    expect(booked.usage.outputTokens).toBe(2400); // far above the 1 token the characters alone give
    expect(booked.usage.outputTokens).toBeLessThan(4000); // the call's maxTokens, i.e. the reservation's output
    expect(booked).not.toHaveProperty('estimatedCostMicroUsd');
    const { aiCostMicroUsd } = await import('./ai-pricing');
    expect(aiCostMicroUsd('claude-haiku-5-5', booked.usage)).toBeLessThan(2013n);
    expect(booked.durationMs).toBe(30_000);
  });
  it('Y4: the time floor never exceeds the call\'s maxTokens and the character estimate still wins when larger', async () => {
    let clock = 0; client.now = () => clock;
    final.mockImplementation(async () => {
      streamEventListener({ type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
      clock += 600_000; // a stop after ten minutes would floor at 48000 tokens
      throw new mock.errors.APIUserAbortError('stop');
    });
    await expect(client.streamChat({ ...request(), maxTokens: 1500 })).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(record.mock.lastCall![0].usage.outputTokens).toBe(1500);
    final.mockImplementation(async () => {
      streamEventListener({ type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
      textListener('x'.repeat(3500)); clock += 1000; // 1000 chars-estimate tokens vs a floor of 80
      throw new mock.errors.APIUserAbortError('stop');
    });
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(record.mock.lastCall![0].usage.outputTokens).toBe(1000);
  });
  it('tells the caller when the model starts a tool call, so earlier streamed prose is known to be scratch text', async () => {
    const onToolUse = vi.fn();
    final.mockImplementation(async () => {
      streamEventListener({ type: 'content_block_start', content_block: { type: 'text', text: '' } });
      expect(onToolUse).not.toHaveBeenCalled();
      streamEventListener({ type: 'content_block_start', content_block: { type: 'tool_use', id: 't', name: 'search_products', input: {} } });
      return answer;
    });
    await client.streamChat({ ...request(), onToolUse });
    expect(onToolUse).toHaveBeenCalledOnce();
  });
  it('Y4: provider-reported message_delta usage beats the character estimate', async () => {
    final.mockImplementation(async () => {
      streamEventListener({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
      textListener('x'.repeat(700));
      streamEventListener({ type: 'message_delta', usage: { output_tokens: 33, input_tokens: null, cache_read_input_tokens: null, cache_creation_input_tokens: null } });
      throw new mock.errors.APIUserAbortError('stop');
    });
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(record.mock.lastCall![0]).toMatchObject({ usage: { inputTokens: 10, outputTokens: 33 } });
  });
  it('does not estimate explicitly rejected provider requests', async () => {
    final.mockRejectedValue(new mock.errors.BadRequestError('PRIVATE'));
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_PROVIDER_REQUEST' });
    expect(record.mock.lastCall![0]).not.toHaveProperty('estimatedCostMicroUsd');
  });
  it('AI-30: the chat ceiling sums only the chat features and refuses before the count; unset means no separate check', async () => {
    const chatClient = new AiClient({ ai: { key: 'fake', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n },
      chat: { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5', monthlyBudgetMicroUsd: 100_000_000n } } as never,
    { record, monthlySpendMicroUsd: spend } as never, { acquire } as never, new AiBudgetReservations(budgetStore));
    // Whole-app spend 150 USD fits the 200 USD total; the chat rows alone are 99.99 USD, so the worst case crosses the 100 USD chat ceiling.
    spend.mockImplementation(async (scope?: { features: readonly string[] }) => (scope ? 99_990_000n : 150_000_000n));
    await expect(chatClient.streamChat(request())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    expect(spend).toHaveBeenCalledWith({ features: ['chat', 'chat-router', 'chat-worker'] });
    expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
    spend.mockImplementation(async (scope?: { features: readonly string[] }) => (scope ? 50_000_000n : 150_000_000n));
    await expect(chatClient.streamChat(request())).resolves.toMatchObject({ callId: 'call-1' });
    // The default client has no chat ceiling: only the unscoped whole-app sum is read.
    spend.mockReset(); spend.mockResolvedValue(0n);
    await client.streamChat(request());
    expect(spend.mock.calls.every((call) => call.length === 0 || call[0] === undefined)).toBe(true);
  });
  describe('shared budget reservations (AI-30 + the Redis ledger)', () => {
    /** One chat call's worst case on Haiku: an 80K-token prompt written to cache plus the default 4 000 output tokens. */
    const WORST = aiCostMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 4000, cacheReadTokens: 0, cacheWriteTokens: 80_000 });
    const chatClient = (over: { app?: bigint; chat?: bigint }) => new AiClient({
      ai: { key: 'fake', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: over.app ?? 200_000_000n },
      chat: { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5', ...(over.chat === undefined ? {} : { monthlyBudgetMicroUsd: over.chat }) },
    } as never, { record, monthlySpendMicroUsd: spend } as never, { acquire } as never, new AiBudgetReservations(budgetStore));
    const settled = (call: Promise<unknown>) => call.then(() => 'ok', (e: AiError) => e.code);

    it.each([
      ['the chat ceiling', { chat: WORST }],
      ['the whole-app ceiling', { app: WORST }],
    ] as const)('two concurrent chat calls whose worst cases fit %s only once: exactly one passes, and the reserve is held until the row is written', async (_name, ceilings) => {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      final.mockImplementation(async () => { textListener('Answer'); await gate; return answer; });
      const seen: { app: bigint; chat: bigint }[] = [];
      record.mockImplementation(async () => { seen.push({ app: budgetStore.reserved('app'), chat: budgetStore.reserved('chat') }); return 'call-1'; });
      const rig = chatClient(ceilings);
      const calls = [settled(rig.streamChat(request())), settled(rig.streamChat({ ...request(), operationId: 'turn-2' }))];
      await vi.waitFor(() => expect(final).toHaveBeenCalledOnce());
      expect(budgetStore.reserved('app')).toBe(WORST);
      expect(budgetStore.reserved('chat')).toBe('chat' in ceilings ? WORST : 0n); // no chat scope while no chat ceiling is set
      open();
      expect((await Promise.all(calls)).sort()).toEqual(['AI_BUDGET_EXCEEDED', 'ok']);
      expect(mock.count).toHaveBeenCalledOnce(); expect(record).toHaveBeenCalledOnce();
      expect(seen).toEqual([{ app: WORST, chat: 'chat' in ceilings ? WORST : 0n }]);
      expect([budgetStore.reserved('app'), budgetStore.reserved('chat')]).toEqual([0n, 0n]);
    });
    it('releases the reserve after a failed stream too (its row is booked first)', async () => {
      final.mockRejectedValue(new mock.errors.APIConnectionError('x'));
      const seen: bigint[] = [];
      record.mockImplementation(async () => { seen.push(budgetStore.reserved('app')); return 'call-1'; });
      await expect(chatClient({ chat: 100_000_000n }).streamChat(request())).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
      expect(seen).toEqual([WORST]);
      expect([budgetStore.reserved('app'), budgetStore.reserved('chat')]).toEqual([0n, 0n]);
    });
    it('fails closed when the shared ledger is down: AI_ACCOUNTING_FAILED before the count, the lease released', async () => {
      const quiet = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const rig = chatClient({ chat: 100_000_000n });
      vi.spyOn(budgetStore, 'reserve').mockRejectedValue(new Error('ECONNREFUSED'));
      await expect(rig.streamChat(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
      quiet.mockRestore();
    });
  });
  it('blocks counted input exceeding the prompt or remaining credit budget before streaming', async () => {
    const error: unknown = await client.streamChat({ ...request(), maxCostMicroUsd: 2012n }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(AiChatCreditsError);
    expect(error).toBeInstanceOf(AiError);
    expect(error).toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    spend.mockResolvedValue(20_000_000n);
    const globalError: unknown = await client.streamChat(request()).catch((failure: unknown) => failure);
    expect(globalError).toBeInstanceOf(AiError);
    expect(globalError).not.toBeInstanceOf(AiChatCreditsError);
    expect(globalError).toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    spend.mockResolvedValue(0n);
    mock.count.mockResolvedValue({ input_tokens: 80001 });
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
    expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
  });
  it('fails closed on invalid final usage while booking the conservative estimate', async () => {
    answer.usage.input_tokens = -1;
    await expect(client.streamChat(request())).rejects.toMatchObject({ code: 'AI_ACCOUNTING_FAILED' });
    expect(record.mock.lastCall![0]).toMatchObject({ usage: null, estimatedCostMicroUsd: 2013n });
  });
  it('enforces feature caps and rejects unconfigured model overrides before counting', async () => {
    await expect(client.streamChat({ ...request(), feature: 'chat-router', maxTokens: 257 })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    await expect(client.streamChat({ ...request(), model: 'other' })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.count).not.toHaveBeenCalled();
  });
  it('sends router output schemas and prices the configured balanced model', async () => {
    const outputSchema = { type: 'object' };
    await client.streamChat({ ...request(), feature: 'chat-router', maxTokens: 256, tools: [], outputSchema, model: 'claude-sonnet-5-5', effort: 'medium' });
    expect(mock.stream.mock.calls[0]![0]).toMatchObject({ model: 'claude-sonnet-5-5', output_config: { effort: 'medium', format: { type: 'json_schema', schema: outputSchema } } });
    expect(mock.stream.mock.calls[0]![0]).not.toHaveProperty('tool_choice');
  });
  it('forbids a new tool call with toolChoice none while keeping the tool definitions, and admits up to 128 messages', async () => {
    const messages = Array.from({ length: 101 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: 'x' }));
    await client.streamChat({ ...request(), messages, toolChoice: 'none' });
    expect(mock.stream.mock.calls[0]![0]).toMatchObject({ tool_choice: { type: 'none' }, tools: [{ name: 'search_products' }] });
    await expect(client.streamChat({ ...request(), messages: [...messages.slice(0, 101), ...Array.from({ length: 28 }, (_, i) => ({ role: i % 2 ? 'user' as const : 'assistant' as const, content: 'x' }))] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
  });
  it('defaults all chat environment flags and exposes typed chat config', () => {
    const names = ['AI_CHAT_ENABLED', 'AI_CHAT_ANON_ENABLED', 'AI_CHAT_MODEL_FAST', 'AI_CHAT_MODEL_BALANCED', 'AI_CHAT_MODEL_STRONG', 'AI_CHAT_MONTHLY_BUDGET_USD'] as const;
    const values: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, envSchema.shape[name].parse(undefined)]));
    expect(new AppConfigService({ get: (name: string) => values[name] } as never).chat).toEqual({ enabled: false, anonEnabled: false,
      fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5', monthlyBudgetMicroUsd: null });
    values.AI_CHAT_MONTHLY_BUDGET_USD = 100;
    expect(new AppConfigService({ get: (name: string) => values[name] } as never).chat.monthlyBudgetMicroUsd).toBe(100_000_000n);
    expect(envSchema.shape.AI_CHAT_ENABLED.parse('false')).toBe(false);
    expect(envSchema.shape.AI_CHAT_ENABLED.parse('true')).toBe(true);
    expect(() => envSchema.shape.AI_CHAT_MODEL_FAST.parse(' ')).toThrow();
  });
  it('admits exactly one bounded base64 JPEG only to a tool-free worker', async () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/2Q==' } } as const;
    const photo = { ...request(), feature: 'chat-worker' as const, tools: [], messages: [{ role: 'user' as const, content: [image] }] };
    await expect(client.streamChat(photo)).resolves.toHaveProperty('callId');
    expect(mock.stream.mock.calls[0]![0].messages[0].content[0]).toEqual(image); // No explicit provider cache breakpoint on photos.
    for (const invalid of [
      { ...photo, feature: 'chat' as const }, { ...photo, feature: 'chat-router' as const },
      { ...photo, tools: request().tools },
      { ...photo, messages: [{ role: 'user' as const, content: [image, image] }] },
      { ...photo, messages: [{ role: 'user' as const, content: [{ ...image, source: { ...image.source, data: 'x'.repeat(220001) } }] }] },
      { ...photo, messages: [{ role: 'user' as const, content: [{ ...image, source: { ...image.source, data: 'Y Q==' } }] }] },
      { ...photo, messages: [{ role: 'user' as const, content: [{ ...image, source: { type: 'url', url: 'https://private.invalid/image.jpg' } }] }] },
    ]) await expect(client.streamChat(invalid as AiChatRequest)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.count).toHaveBeenCalledOnce();
  });

});
