import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { AppConfigService } from '../config/app-config.service';
import { AGENT_REVISION_SOURCE_MAX_BYTES } from '../photo-model/agent-loop';
import { colourDemandsOf, colourDemandsText } from '../photo-model/agent-colour';
import { agentOpeningText, agentSystemPrompt, agentTools, REVIEWER_SYSTEM, reviewerTools, revisionOpeningTexts } from '../photo-model/agent-prompts';
import { AGENT_COMPLEX_LONG_CALL, AGENT_ESCALATED_TIER, AGENT_REVISE_CAPS, AGENT_TIERS, buildPhaseTier, effectiveTier, reviewerTierOf, type AgentTier, type AgentTierName } from '../photo-model/agent-tier';
import { AGENT_LEAN_SEED_ZOOMS, buildPhaseSeed, seedZooms } from '../photo-model/agent-lean';
import { EVIDENCE_MAX_FRAMES } from '../storage/evidence-storage.service';
import { resolveMessages, type StoredMessage, type StoredUserBlock } from '../photo-model/agent-transcript';
import { PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD } from '../photo-model/run-state';
import { AiClient, converseRequestSize } from './ai.client';
import { AiError, AiNotSentError, AiPrefixMismatchError, AiRequestInvalidError } from './ai.errors';
import { aiCostMicroUsd } from './ai-pricing';
import {
  AI_CAPTURE_IMAGE_DATA_CHARS, AI_CONVERSE_LIMITS, AI_CONVERSE_MODELS, AI_CONVERSE_PRICED_CACHE_TTLS, AI_TOKEN_CAPS,
  type AiConverseMessage, type AiConverseRequest, type AiConverseUserBlock, type AiImageBlock, type AiProviderBlock, type AiToolDefinition, type AiToolResultBlock,
} from './ai.types';
import type { AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import { ledgerReserves } from './__fixtures__/ledger-reserves';

/**
 * OC-17 part A1 (spec §5.2, §12): `AiClient.converse`, the tool-use call of the photo model's script agent and its reviewer,
 * against a mocked SDK (no network, no paid call). What is pinned: the request's validation and limits, the wire body, the
 * model and its approval, the reserves and the ledger row of every outcome, and that `generate` is not touched by any of it.
 */
const mock = vi.hoisted(() => {
  class AnthropicError extends Error {}
  class APIError extends AnthropicError { status?: number; headers?: Headers; constructor(status?: number) { super('api'); this.status = status; } }
  class RateLimitError extends APIError {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class BadRequestError extends APIError {}
  class APIConnectionError extends APIError {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  class APIUserAbortError extends APIError {}
  return { create: vi.fn(), count: vi.fn(), stream: vi.fn(), final: vi.fn(), constructor: vi.fn(), errors: { AnthropicError, APIError, RateLimitError,
    AuthenticationError, PermissionDeniedError, BadRequestError, APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    constructor(options: unknown) { mock.constructor(options); }
    messages = {
      create: mock.create, countTokens: mock.count,
      stream: (body: unknown, options: unknown) => { mock.stream(body, options); return { finalMessage: () => mock.final(body, options) }; },
    };
  }
  Object.assign(SDK, mock.errors);
  return { default: SDK };
});

const V1 = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const KEY = 'test-only-never-network-KEY';
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
const b64 = (head: number[], bytes = 48) => Buffer.concat([Buffer.from(head), Buffer.from('IMAGE-SECRET-BYTES'.padEnd(bytes, '.'))]).toString('base64');
const jpeg = (over: Partial<AiImageBlock> = {}): AiImageBlock => ({ type: 'image', mediaType: 'image/jpeg', data: b64(JPEG_HEAD), ...over });
const png = (): { type: 'image'; mediaType: 'image/png'; data: string } => ({ type: 'image', mediaType: 'image/png', data: b64(PNG_HEAD) });
const text = (value: string) => ({ type: 'text' as const, text: value });

const TOOLS: AiToolDefinition[] = [
  { name: 'zoom', description: 'See a region of one photo, enlarged.', input_schema: { type: 'object', properties: { photo: { type: 'integer' } }, required: ['photo'] } },
  { name: 'build', description: 'Build the model.', input_schema: { type: 'object', properties: { language: { type: 'string' }, code: { type: 'string' } }, required: ['language', 'code'] } },
  { name: 'check', description: 'Ask the reviewer.', input_schema: { type: 'object', properties: {} } },
  { name: 'finish', description: 'Finish.', input_schema: { type: 'object', properties: { summary: { type: 'string' } } } },
];
/** An assistant turn as the provider gave it: a thinking block with its signature, a text and two tool uses. */
const ASSISTANT: AiProviderBlock[] = [
  { type: 'thinking', thinking: '', signature: 'c2lnbmF0dXJlLWJ5dGVz' },
  { type: 'redacted_thinking', data: 'b3BhcXVl' },
  { type: 'text', text: 'Zooming on the apron.', citations: null },
  { type: 'tool_use', id: 'toolu_01AbCdEf', name: 'zoom', input: { photo: 0, x0: 10, y0: 20.5, x1: 400, y1: 300 }, caller: { type: 'direct' } },
  { type: 'tool_use', id: 'toolu_02GhIjKl', name: 'build', input: { language: 'forma', code: 'part top = box(800, 500, 30)\n' } },
];
const result = (id: string, over: Partial<AiToolResultBlock> = {}): AiToolResultBlock => ({ type: 'tool_result', tool_use_id: id, content: [text('zoom of photo 0'), png()], ...over });
const FIRST: AiConverseUserBlock[] = [text('Photo 0:'), jpeg(), text('Photo 1:'), jpeg({ cache: true }), text('Real overall size: W 800 mm, D 500 mm, H 450 mm. Begin.')];
const conversation = (): AiConverseMessage[] => [
  { role: 'user', content: FIRST },
  { role: 'assistant', content: ASSISTANT },
  { role: 'user', content: [result('toolu_01AbCdEf'), result('toolu_02GhIjKl', { content: [text('forma: exit 1')], is_error: true, cache: true })] },
];
const converse = (over: Partial<AiConverseRequest> = {}): AiConverseRequest => ({
  feature: 'capture-build', vendorId: V1, operationId: 'pm-run-1', systemPrefix: 'You write Forma-Pipe scripts.', tools: TOOLS, messages: conversation(),
  effort: 'high', maxTokens: 16_000, timeoutMs: 240_000, leaseScope: 'build', ...over,
});
const USAGE = { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 };
const toolAnswer = (over: Record<string, unknown> = {}) => ({
  stop_reason: 'tool_use', usage: USAGE,
  content: [{ type: 'thinking', thinking: '', signature: 'bmV3LXNpZw==' }, { type: 'tool_use', id: 'toolu_03MnOpQr', name: 'finish', input: { summary: 'done' } }], ...over,
});
/** Worst cases at a counted prompt of 100 tokens and 16 000 output: Opus 100 x 5 + 16 000 x 20, Sonnet half of it (USD/M). */
const OPUS_WORST_AT_100 = 320_500n;
const SONNET_WORST_AT_100 = 160_250n;

describe('AiClient.converse (OC-17 part A1)', () => {
  let client: AiClient;
  let record: ReturnType<typeof vi.fn>;
  let acquire: ReturnType<typeof vi.fn>;
  let lease: { subject: string; ttlMs?: number; renew: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
  let ai: { key: string; model: string; baseUrl: string; monthlyBudgetMicroUsd: bigint; leaseTtlSeconds: number };
  let aiCapture: { precheckModel: string; buildModel: string; judgeModel: string; monthlyBudgetMicroUsd: bigint; vendorMonthlyBudgetMicroUsd: bigint; buildMonthlyBudgetMicroUsd: bigint };
  let spend: { app: bigint; capture: bigint; vendor: bigint };
  const settle = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));
  // P0 merge: the reserves live in main's shared ledger (its in-memory stand-in here).
  let budgetStore: MemoryBudgetStore;
  const ledger = () => ledgerReserves(budgetStore);
  const reserves = () => ledger().totalMicroUsd;
  const nothingSent = () => {
    expect(acquire).not.toHaveBeenCalled(); expect(mock.count).not.toHaveBeenCalled();
    expect(mock.stream).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
  };
  const sent = () => mock.stream.mock.calls[0]![0] as { model: string; system: unknown; tools: unknown; messages: { role: string; content: Record<string, unknown>[] }[]; max_tokens: number; output_config: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    mock.count.mockResolvedValue({ input_tokens: 100 });
    mock.final.mockResolvedValue(toolAnswer());
    ai = { key: KEY, model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-6', judgeModel: 'claude-opus-5-6',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n, buildMonthlyBudgetMicroUsd: 180_000_000n };
    spend = { app: 0n, capture: 0n, vendor: 0n };
    record = vi.fn().mockResolvedValue('call1');
    lease = { subject: `vendor:${V1}:build`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    acquire = vi.fn().mockResolvedValue(lease);
    budgetStore = new MemoryBudgetStore();
    client = new AiClient({ ai, aiCapture } as unknown as AppConfigService,
      {
        record,
        monthlySpendMicroUsd: vi.fn(async (scope?: unknown) => (scope && typeof scope === 'object' && 'features' in scope ? spend.capture : spend.app)),
        vendorMonthlySpendMicroUsd: vi.fn(async () => spend.vendor),
      } as unknown as AiUsageService,
      { acquire } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  describe('the wire body', () => {
    it('is F0\'s: system with one breakpoint, the tools, the messages, max_tokens and the effort; no thinking, no tool_choice, streamed', async () => {
      await client.converse(converse());
      const body = sent();
      expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system', 'tools']);
      expect(body).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 16_000, output_config: { effort: 'high' } });
      expect(body.system).toEqual([{ type: 'text', text: 'You write Forma-Pipe scripts.', cache_control: { type: 'ephemeral' } }]);
      expect(body.tools).toEqual(TOOLS);
      expect(mock.create).not.toHaveBeenCalled(); expect(mock.final).toHaveBeenCalledOnce();
      // The count sees what the message sends: the tools too.
      expect(mock.count.mock.calls[0]![0]).toEqual({ model: body.model, system: body.system, tools: body.tools, messages: body.messages, output_config: body.output_config });
      expect(mock.constructor).toHaveBeenCalledWith(expect.objectContaining({ apiKey: KEY, baseURL: 'https://api.anthropic.com', maxRetries: 0 }));
    });

    it('user blocks: images as base64 sources, tool results with their text, images and is_error; a cache mark becomes cache_control on that block', async () => {
      await client.converse(converse());
      const [first, , results] = sent().messages;
      expect(first!.content).toEqual([
        { type: 'text', text: 'Photo 0:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(JPEG_HEAD) } },
        { type: 'text', text: 'Photo 1:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(JPEG_HEAD) }, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'Real overall size: W 800 mm, D 500 mm, H 450 mm. Begin.' },
      ]);
      expect(results!.content).toEqual([
        { type: 'tool_result', tool_use_id: 'toolu_01AbCdEf', content: [{ type: 'text', text: 'zoom of photo 0' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(PNG_HEAD) } }] },
        { type: 'tool_result', tool_use_id: 'toolu_02GhIjKl', content: [{ type: 'text', text: 'forma: exit 1' }], is_error: true, cache_control: { type: 'ephemeral' } },
      ]);
      // Three breakpoints in all: the system's, the fixed image's and the moving one.
      expect(JSON.stringify(sent()).match(/cache_control/g)).toHaveLength(3);
    });

    it('OC-29 F: a call that asks for tool_choice none sends it on the count and on the message; every other call sends none', async () => {
      await client.converse(converse({ toolChoice: 'none' }));
      expect(sent()).toMatchObject({ tool_choice: { type: 'none' } });
      expect(sent().tools).toHaveLength(converse().tools.length);
      expect(mock.count.mock.calls[0]![0]).toMatchObject({ tool_choice: { type: 'none' } });
      vi.clearAllMocks();
      mock.count.mockResolvedValue({ input_tokens: 100 });
      mock.final.mockResolvedValue(toolAnswer());
      await client.converse(converse());
      expect(sent()).not.toHaveProperty('tool_choice');
      expect(mock.count.mock.calls[0]![0]).not.toHaveProperty('tool_choice');
      // Any other value is refused before anything is sent.
      vi.clearAllMocks();
      const error = await client.converse(converse({ toolChoice: 'any' as unknown as 'none' })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AiRequestInvalidError);
      nothingSent();
    });

    it('assistant blocks go back as the very objects the caller holds: byte-equal, thinking signatures and unknown fields included', async () => {
      const before = JSON.stringify(ASSISTANT);
      const request = converse();
      await client.converse(request);
      const assistant = sent().messages[1]!;
      expect(JSON.stringify(assistant.content)).toBe(before);
      // The same objects, not copies: nothing can have been added, dropped or reordered on the way.
      assistant.content.forEach((block, index) => expect(block).toBe(ASSISTANT[index]));
      expect(JSON.stringify(ASSISTANT)).toBe(before);
    });
  });

  describe('the answer', () => {
    it('tool_use is success: the blocks come back as plain JSON values, with the usage, the call id, the model and the duration', async () => {
      const hidden = { type: 'tool_use', id: 'toolu_03MnOpQr', name: 'build', input: { language: 'python', code: 'print(1)' } };
      // The SDK's stream leaves a hidden (non-enumerable) buffer on a tool-use block; it must not travel on.
      Object.defineProperty(hidden, '__json_buf', { value: '{"language":"python"', enumerable: false });
      mock.final.mockResolvedValue(toolAnswer({ content: [{ type: 'thinking', thinking: '', signature: 'c2ln' }, { type: 'text', text: 'Building.' }, hidden] }));
      const answer = await client.converse(converse());
      expect(answer).toMatchObject({ stopReason: 'tool_use', callId: 'call1', model: 'claude-opus-5-6', usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 30 } });
      expect(answer.content).toEqual([{ type: 'thinking', thinking: '', signature: 'c2ln' }, { type: 'text', text: 'Building.' }, { type: 'tool_use', id: 'toolu_03MnOpQr', name: 'build', input: { language: 'python', code: 'print(1)' } }]);
      expect(answer.content[2]).not.toBe(hidden);
      expect(Object.getOwnPropertyNames(answer.content[2])).toEqual(['type', 'id', 'name', 'input']);
      expect(typeof answer.durationMs).toBe('number');
      // What came back can be sent back as it is.
      await expect(client.converse(converse({ messages: [...conversation(), { role: 'assistant', content: answer.content }, { role: 'user', content: [result('toolu_03MnOpQr')] }] }))).resolves.toBeDefined();
    });

    it('end_turn without a tool use is success too; no JSON is parsed out of the text', async () => {
      mock.final.mockResolvedValue({ stop_reason: 'end_turn', usage: USAGE, content: [{ type: 'text', text: 'not json {' }] });
      await expect(client.converse(converse())).resolves.toMatchObject({ stopReason: 'end_turn', content: [{ type: 'text', text: 'not json {' }] });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'success', stopReason: 'end_turn', feature: 'capture-build', model: 'claude-opus-5-6', operationId: 'pm-run-1', vendorId: V1 });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('userId');
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
    });

    it.each([
      ['max_tokens', 'AI_MAX_TOKENS', 'truncated'],
      ['refusal', 'AI_REFUSAL', 'refusal'],
    ])('%s is %s, booked with its real usage', async (stop_reason, code, outcome) => {
      mock.final.mockResolvedValue(toolAnswer({ stop_reason }));
      await expect(client.converse(converse())).rejects.toMatchObject({ code });
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome, stopReason: stop_reason, usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 30 } });
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });

    it.each([
      ['another stop reason', toolAnswer({ stop_reason: 'pause_turn' }), '$:stop_reason'],
      ['no stop reason', toolAnswer({ stop_reason: null }), '$:stop_reason'],
      ['an unknown block type', toolAnswer({ content: [{ type: 'server_tool_use', id: 'x', name: 'web_search', input: {} }] }), '$:content_shape'],
      ['a tool the request did not offer', toolAnswer({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'bash', input: {} }] }), '$:content_shape'],
      ['a tool use without an input object', toolAnswer({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'zoom', input: 'photo 0' }] }), '$:content_shape'],
      ['a block that carries cache_control', toolAnswer({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'zoom', input: {}, cache_control: { type: 'ephemeral' } }] }), '$:content_shape'],
      ['a tool use with an id that is not a provider id', toolAnswer({ content: [{ type: 'tool_use', id: '../../x', name: 'zoom', input: {} }] }), '$:content_shape'],
      ['tool_use without a tool-use block', toolAnswer({ content: [{ type: 'text', text: 'hm' }] }), '$:content_shape'],
      ['end_turn with a tool-use block', toolAnswer({ stop_reason: 'end_turn' }), '$:content_shape'],
      ['no block at all', toolAnswer({ stop_reason: 'end_turn', content: [] }), '$:content_shape'],
      ['content that is not a list', toolAnswer({ content: 'text' }), '$:content_shape'],
    ])('%s is AI_INVALID_OUTPUT, booked with its usage (it was paid for)', async (_name, answer, issue) => {
      mock.final.mockResolvedValue(answer);
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT', issues: [issue] });
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid_output', issues: [issue], usage: { outputTokens: 3 } });
      expect(reserves()).toBe(0n);
    });

    it('an answer whose usage is unusable is booked at the worst case and fails as AI_ACCOUNTING_FAILED', async () => {
      mock.final.mockResolvedValue(toolAnswer({ usage: { input_tokens: 'many', output_tokens: 3 } }));
      const error = await client.converse(converse()).catch((e: unknown) => e);
      // P0 merge review B2: sent and booked, so never the "not sent" error.
      expect(error).toMatchObject({ code: 'AI_ACCOUNTING_FAILED' }); expect(error).not.toBeInstanceOf(AiNotSentError);
      expect(record.mock.calls[0]![0]).toMatchObject({ usage: null, outcome: 'success', estimatedCostMicroUsd: OPUS_WORST_AT_100 });
    });
  });

  describe('OC-31: the prefix check', () => {
    const refusal = () => Object.assign(new mock.errors.BadRequestError(400), { message: '400 messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or ...' });

    it('a refusal in the free count or in the message is AiPrefixMismatchError, with no cost and no reserve left', async () => {
      mock.count.mockRejectedValueOnce(refusal());
      expect(await client.converse(converse()).catch((e: unknown) => e)).toBeInstanceOf(AiPrefixMismatchError);
      expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      mock.final.mockRejectedValueOnce(refusal());
      expect(await client.converse(converse()).catch((e: unknown) => e)).toMatchObject({ code: 'AI_PROVIDER_REQUEST', name: 'AiPrefixMismatchError' });
      expect(record.mock.calls[0]![0]).not.toHaveProperty('estimatedCostMicroUsd');
      expect(reserves()).toBe(0n);
      mock.count.mockRejectedValueOnce(new mock.errors.BadRequestError(400));
      expect(await client.converse(converse()).catch((e: unknown) => e)).not.toBeInstanceOf(AiPrefixMismatchError);
    });

    it('dropBoundThinking sends the setting and its beta header on the count and the message; without it neither is sent', async () => {
      await client.converse(converse({ dropBoundThinking: true }));
      for (const [body, options] of [mock.count.mock.calls[0]!, mock.stream.mock.calls[0]!]) {
        expect(body).toMatchObject({ thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } } });
        expect(options).toMatchObject({ headers: { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' }, timeout: expect.any(Number) });
      }
      vi.clearAllMocks();
      await client.converse(converse());
      for (const [body, options] of [mock.count.mock.calls[0]!, mock.stream.mock.calls[0]!]) {
        expect(body).not.toHaveProperty('thinking'); expect(options).not.toHaveProperty('headers');
      }
    });
  });

  describe('the model', () => {
    it('is the feature\'s setting unless the call names one; both features run on the build setting', async () => {
      await client.converse(converse({ feature: 'capture-review' }));
      expect(sent().model).toBe('claude-opus-5-6');
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'capture-review', model: 'claude-opus-5-6' });
    });

    it('owner 2026-12-13: a call may name Sonnet for the script agent and the reviewer; it is counted, reserved and booked as Sonnet', async () => {
      expect([...AI_CONVERSE_MODELS]).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6']);
      for (const feature of ['capture-build', 'capture-review'] as const) {
        vi.clearAllMocks();
        let duringCall = -1n;
        mock.final.mockImplementation(async () => { duringCall = reserves(); return toolAnswer(); });
        await expect(client.converse(converse({ feature, model: 'claude-sonnet-5-6' }))).resolves.toMatchObject({ model: 'claude-sonnet-5-6' });
        expect(mock.count.mock.calls[0]![0]).toMatchObject({ model: 'claude-sonnet-5-6' });
        expect(sent().model).toBe('claude-sonnet-5-6');
        expect(duringCall).toBe(SONNET_WORST_AT_100);
        expect(record.mock.calls[0]![0]).toMatchObject({ feature, model: 'claude-sonnet-5-6', outcome: 'success' });
      }
      // The ledger prices such a row at Sonnet's rates (official table re-read 2026-12-14: cache read 0.10 USD/M).
      expect(aiCostMicroUsd('claude-sonnet-5-6', { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 30 })).toBe(127n);
    });

    it('OC-20 (owner 2026-12-14): the reviewer may be named Opus at effort medium while Sonnet builds; it is sent, counted and booked as Opus', async () => {
      aiCapture.buildModel = 'claude-sonnet-5-6';
      await expect(client.converse(converse({ feature: 'capture-review', model: 'claude-opus-5-6', effort: 'medium' }))).resolves.toMatchObject({ model: 'claude-opus-5-6' });
      expect(mock.count.mock.calls[0]![0]).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'medium' } });
      expect(sent()).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'medium' } });
      expect(record.mock.calls[0]![0]).toMatchObject({ feature: 'capture-review', model: 'claude-opus-5-6', outcome: 'success' });
      aiCapture.buildModel = 'claude-opus-5-6';
    });

    it('Sonnet stays out of every other path: the build SETTING cannot be Sonnet, here or in generate; Haiku and unknown names cannot be named', async () => {
      aiCapture.buildModel = 'claude-sonnet-5-6';
      // Even a setting of Sonnet is taken by converse only because the feature is approved for it; `generate` still refuses it.
      await expect(client.converse(converse())).resolves.toMatchObject({ model: 'claude-sonnet-5-6' });
      vi.clearAllMocks();
      await expect(client.generate({
        feature: 'capture-build', vendorId: V1, operationId: 'op-1', systemPrefix: 's', messages: [{ role: 'user', content: [text('x')] }], effort: 'high', maxTokens: 1000,
        timeoutMs: 100_000, leaseScope: 'build', parse: (value) => value,
      })).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
      nothingSent();
      aiCapture.buildModel = 'claude-opus-5-6';
      for (const model of ['claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', '', 42]) {
        await expect(client.converse(converse({ model: model as never }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      }
      aiCapture.buildModel = 'claude-unknown-9';
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_MODEL_UNPRICED' });
      nothingSent();
    });
  });

  describe('the request is refused before any lease, count or ledger row', () => {
    const big = (chars: number) => jpeg({ data: b64(JPEG_HEAD, chars) });
    const invalid: [string, Partial<Record<keyof AiConverseRequest | 'userId' | 'schema' | 'parse' | 'extra', unknown>>][] = [
      ['a feature that is not the agent\'s or the reviewer\'s', { feature: 'capture-precheck' }],
      ['an existing feature', { feature: 'brief' }],
      ['a vendor id that is not a canonical uuid v7', { vendorId: 'vendor-1' }],
      ['a user id', { userId: 'u1' }],
      ['a schema (that is generate\'s)', { schema: { type: 'object' } }],
      ['a parse function (that is generate\'s)', { parse: () => 1 }],
      ['an unknown key', { extra: true }],
      ['no lease scope', { leaseScope: undefined }],
      ['another lease scope', { leaseScope: 'judge' }],
      ['no deadline', { timeoutMs: undefined }],
      ['a deadline past the build lease less 5 s', { timeoutMs: 395_001 }],
      ['effort above high', { effort: 'xhigh' }],
      ['more than 20 000 output tokens', { maxTokens: AI_CONVERSE_LIMITS.maxTokens + 1 }],
      ['no tools', { tools: [] }],
      ['six tools', { tools: [...TOOLS, { ...TOOLS[0]!, name: 'extra' }, { ...TOOLS[0]!, name: 'more' }] }],
      ['a tool name outside ^[a-z_]{1,32}$', { tools: [{ ...TOOLS[0]!, name: 'Zoom-1' }] }],
      ['two tools of one name', { tools: [TOOLS[0]!, TOOLS[0]!] }],
      ['a tool schema that is not an object schema', { tools: [{ ...TOOLS[0]!, input_schema: { type: 'string' } }] }],
      ['a tool with an unknown key', { tools: [{ ...TOOLS[0]!, strict: true }] }],
      // OC-27 sc-4a: the limit is 12 288 bytes (8 192 before); OC-27 D (sc-4e): 13 312.
      ['tool definitions over 13 KB', { tools: [{ ...TOOLS[0]!, description: 'd'.repeat(4300) }, { ...TOOLS[1]!, description: 'd'.repeat(4300) }, { ...TOOLS[2]!, description: 'd'.repeat(4300) }, { ...TOOLS[3]!, description: 'd'.repeat(500) }] }],
      ['no messages', { messages: [] }],
      ['a conversation that starts with the assistant', { messages: [{ role: 'assistant', content: ASSISTANT }, { role: 'user', content: [text('x')] }] }],
      ['a conversation that ends with the assistant (prefill)', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: ASSISTANT }] }],
      ['a system message', { messages: [{ role: 'user', content: [text('x')] }, { role: 'system', content: [text('y')] }, { role: 'user', content: [text('x')] }] }],
      ['121 messages', { messages: Array.from({ length: 121 }, () => ({ role: 'user', content: [text('x')] })) }],
      ['an empty user message', { messages: [{ role: 'user', content: [] }] }],
      ['a user block with an unknown key', { messages: [{ role: 'user', content: [{ ...text('x'), citations: [] }] }] }],
      ['an image whose bytes are not its type', { messages: [{ role: 'user', content: [{ ...jpeg(), mediaType: 'image/png' }] }] }],
      ['an image inside a tool result whose bytes are not its type', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: ASSISTANT }, { role: 'user', content: [result('toolu_01AbCdEf', { content: [{ ...png(), mediaType: 'image/jpeg' }] })] }] }],
      ['a tool result with an id that is not a provider id', { messages: [{ role: 'user', content: [result('../x')] }] }],
      ['an empty tool result', { messages: [{ role: 'user', content: [result('toolu_1', { content: [] })] }] }],
      ['a tool result nested in a tool result', { messages: [{ role: 'user', content: [result('toolu_1', { content: [result('toolu_2') as never] })] }] }],
      ['a cache mark inside a tool result', { messages: [{ role: 'user', content: [result('toolu_1', { content: [{ ...text('x'), cache: true } as never] })] }] }],
      ['an assistant block of an unknown type', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: [{ type: 'server_tool_use', id: 'a', name: 'b', input: {} }] }, { role: 'user', content: [text('x')] }] }],
      ['an assistant tool use without an input object', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'zoom' }] }, { role: 'user', content: [text('x')] }] }],
      ['an assistant text block that carries cache_control (an uncounted breakpoint)', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: [{ type: 'text', text: 'hm', cache_control: { type: 'ephemeral' } }] }, { role: 'user', content: [text('x')] }] }],
      ['an assistant tool use that carries cache_control', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'zoom', input: {}, cache_control: { type: 'ephemeral', ttl: '1h' } }] }, { role: 'user', content: [result('toolu_1')] }] }],
      ['an assistant thinking block that carries cache_control: null', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's', cache_control: null }, { type: 'text', text: 'a' }] }, { role: 'user', content: [text('x')] }] }],
      ['an assistant message that is a string', { messages: [{ role: 'user', content: [text('x')] }, { role: 'assistant', content: 'hello' }, { role: 'user', content: [text('x')] }] }],
      ['65 images, counting those inside tool results', { messages: [{ role: 'user', content: [...Array.from({ length: 60 }, () => jpeg()), result('toolu_1', { content: Array.from({ length: 5 }, png) })] }] }],
      ['three cache marks on message blocks', { messages: [{ role: 'user', content: [jpeg({ cache: true }), { ...text('a'), cache: true }, result('toolu_1', { cache: true })] }] }],
    ];
    it.each(invalid)('%s: AI_REQUEST_INVALID', async (_name, over) => {
      await expect(client.converse({ ...converse(), ...over } as unknown as AiConverseRequest)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
    });
    it.each([null, undefined, 'converse', 42, []])('%j is AI_REQUEST_INVALID, never a TypeError', async (request) => {
      await expect(client.converse(request as unknown as AiConverseRequest)).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
    });

    it('at the limits it is taken: 120 messages, 64 images (tool results included), two message breakpoints, five tools, 16 000 tokens, 395 s', async () => {
      const messages: AiConverseMessage[] = [{ role: 'user', content: [...Array.from({ length: 59 }, () => jpeg()), jpeg({ cache: true })] }];
      while (messages.length < 119) {
        messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${messages.length}`, name: 'zoom', input: { photo: 0 } }] });
        messages.push({ role: 'user', content: [result(`toolu_${messages.length - 1}`, { content: [text('ok')] })] });
      }
      messages.push({ role: 'user', content: [result('toolu_last', { content: [png(), png(), png(), png()], cache: true })] });
      expect(messages).toHaveLength(120);
      await expect(client.converse(converse({ tools: [...TOOLS, { ...TOOLS[0]!, name: 'extra' }], messages, maxTokens: AI_CONVERSE_LIMITS.maxTokens, timeoutMs: 395_000 }))).resolves.toMatchObject({ stopReason: 'tool_use' });
      expect(JSON.stringify(sent().messages).match(/"type":"image"/g)).toHaveLength(64);
    });

    it('the envelope: over 2 MiB of JSON with the image data emptied is AI_INPUT_TOO_LARGE; a script inside a tool-use input counts, image data does not', async () => {
      const script = (bytes: number): AiConverseMessage[] => [
        { role: 'user', content: [text('x'), big(600_000)] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'build', input: { language: 'forma', code: 'a'.repeat(bytes) } }] },
        { role: 'user', content: [result('toolu_1')] },
      ];
      await expect(client.converse(converse({ messages: script(1_900_000) }))).resolves.toBeDefined();
      vi.clearAllMocks();
      await expect(client.converse(converse({ messages: script(2 * 1_048_576) }))).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      nothingSent();
      const size = converseRequestSize({ systemPrefix: 's', tools: TOOLS, messages: script(1000) });
      expect(size.imageDataChars).toBe(big(600_000).data.length + png().data.length);
      expect(size.jsonBytes).toBeLessThan(3000);
    });

    it('image data over 12 MiB in all, tool results included, is AI_INPUT_TOO_LARGE', async () => {
      const half = AI_CAPTURE_IMAGE_DATA_CHARS / 2;
      const data = b64(JPEG_HEAD, (half / 4) * 3 - JPEG_HEAD.length);
      expect(data.length).toBe(half);
      const messages = (extra: number): AiConverseMessage[] => [
        { role: 'user', content: [jpeg({ data })] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'zoom', input: {} }] },
        { role: 'user', content: [result('toolu_1', { content: [{ type: 'image', mediaType: 'image/jpeg', data: b64(JPEG_HEAD, ((half + extra) / 4) * 3 - JPEG_HEAD.length) }] })] },
      ];
      await expect(client.converse(converse({ messages: messages(0) }))).resolves.toBeDefined();
      vi.clearAllMocks();
      await expect(client.converse(converse({ messages: messages(4) }))).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      nothingSent();
      // OC-36: a call may name more, up to the ceilings; images likewise.
      await expect(client.converse(converse({ messages: messages(4), maxImageDataChars: AI_CONVERSE_LIMITS.maxImageDataCharsCeiling }))).resolves.toBeDefined();
      vi.clearAllMocks();
      const many = (n: number): AiConverseMessage[] => [{ role: 'user', content: Array.from({ length: n }, () => jpeg()) }];
      await expect(client.converse(converse({ messages: many(AI_CONVERSE_LIMITS.maxImages + 1) }))).rejects.toMatchObject({ reason: 'messages.images:too_big' });
      for (const over of [{ maxImages: AI_CONVERSE_LIMITS.maxImagesCeiling + 1 }, { maxImageDataChars: AI_CONVERSE_LIMITS.maxImageDataCharsCeiling + 1 }, { maxImages: 0 }]) {
        await expect(client.converse(converse({ messages: many(1), ...over }))).rejects.toMatchObject({ reason: expect.stringMatching(/^maxImage/) });
      }
      nothingSent();
      await expect(client.converse(converse({ messages: many(AI_CONVERSE_LIMITS.maxImages + 1), maxImages: AI_CONVERSE_LIMITS.maxImages + 4 }))).resolves.toBeDefined();
    });

    it('the one-hour cache TTL is part of the request but has no price yet: refused, never sent (spec §17 item 28)', async () => {
      expect(AI_CONVERSE_PRICED_CACHE_TTLS).toEqual(['5m']);
      await expect(client.converse(converse({ cacheTtl: '1h' }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.converse(converse({ cacheTtl: '2h' as never }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
      await client.converse(converse({ cacheTtl: '5m' }));
      expect(JSON.stringify(sent())).not.toContain('ttl');
    });
  });

  describe('gates, lease and budget, as a capture build call', () => {
    it.each([
      ['the capture ceiling', { monthlyBudgetMicroUsd: 0n }],
      ['the vendor ceiling', { vendorMonthlyBudgetMicroUsd: 0n }],
      ['the build ceiling', { buildMonthlyBudgetMicroUsd: 0n }],
    ])('%s at 0 is AI_BUDGET_EXCEEDED before anything is sent', async (_name, change) => {
      Object.assign(aiCapture, change);
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      nothingSent();
    });

    it('no key is AI_NOT_CONFIGURED; a signal already aborted is AI_ABORTED; neither takes a lease', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(client.converse(converse({ signal: controller.signal }))).rejects.toMatchObject({ code: 'AI_ABORTED' });
      ai.key = ' ';
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
      nothingSent();
    });

    it('takes the vendor\'s build lease for 400 s, renews it before the call and releases it after; a caller-owned lease is used and kept', async () => {
      await client.converse(converse());
      expect(acquire).toHaveBeenCalledExactlyOnceWith(`vendor:${V1}:build`, { ttlSeconds: 400 });
      expect(lease.renew).toHaveBeenCalledOnce(); expect(lease.release).toHaveBeenCalledOnce();
      vi.clearAllMocks();
      const own = { subject: `vendor:${V1}:build`, ttlMs: 400_000, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
      await client.converse(converse({ lease: own as never }));
      expect(acquire).not.toHaveBeenCalled(); expect(own.renew).toHaveBeenCalledOnce(); expect(own.release).not.toHaveBeenCalled();
      // A lease of another subject, or one too short for the deadline, is refused.
      await expect(client.converse(converse({ lease: { ...own, subject: `vendor:${V1}` } as never }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.converse(converse({ lease: { ...own, ttlMs: 120_000 } as never, timeoutMs: 240_000 }))).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    });

    it('a busy lease is AI_BUSY with nothing sent or booked', async () => {
      acquire.mockRejectedValue(Object.assign(new Error('busy'), { code: 'AI_BUSY' }));
      await expect(settle(client.converse(converse()))).resolves.toBe('AI_BUSY');
      expect(mock.count).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n);
    });

    it('reserves the output-only worst case before the count and the counted worst case after it, as a build reserve, and gives it back', async () => {
      let atCount = -1n;
      let atStream = -1n;
      let buildAtStream = -1n;
      mock.count.mockImplementation(async () => { atCount = reserves(); return { input_tokens: 100 }; });
      mock.final.mockImplementation(async () => { atStream = reserves(); buildAtStream = ledger().buildMicroUsd; return toolAnswer(); });
      await client.converse(converse());
      expect(atCount).toBe(320_000n);
      expect(atStream).toBe(OPUS_WORST_AT_100);
      expect(buildAtStream).toBe(OPUS_WORST_AT_100);
      expect(reserves()).toBe(0n); expect(ledger().vendorCount).toBe(0);
    });

    it('a ceiling the worst case would cross is AI_BUDGET_EXCEEDED: before the count (nothing uploaded) or after it (no message, no row)', async () => {
      spend.vendor = aiCapture.vendorMonthlyBudgetMicroUsd - 320_000n + 1n;
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).not.toHaveBeenCalled();
      spend.vendor = aiCapture.vendorMonthlyBudgetMicroUsd - OPUS_WORST_AT_100 + 1n;
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledTimes(2);
    });

    // P0 merge review B2: a ledger that cannot be checked before the send is "not sent" (AiNotSentError, AI_UNAVAILABLE), never
    // the AI_ACCOUNTING_FAILED that means a sent call with unusable usage.
    it('a ledger store that is down before the count: AiNotSentError (AI_UNAVAILABLE), nothing counted, sent or booked', async () => {
      vi.spyOn(budgetStore, 'epoch').mockRejectedValue(new Error('redis down'));
      const error = await client.converse(converse()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AiNotSentError);
      expect(error).toMatchObject({ code: 'AI_UNAVAILABLE', notSent: true });
      expect(mock.count).not.toHaveBeenCalled(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });

    it('a spend read that fails, or a store that goes down between the count and the send (the resize): not sent either', async () => {
      const usage = (client as unknown as { usage: { vendorMonthlySpendMicroUsd: ReturnType<typeof vi.fn> } }).usage;
      usage.vendorMonthlySpendMicroUsd.mockRejectedValueOnce(new AiError('AI_ACCOUNTING_FAILED'));
      await expect(client.converse(converse())).rejects.toBeInstanceOf(AiNotSentError);
      expect(mock.count).not.toHaveBeenCalled();

      const reserve = budgetStore.reserve.bind(budgetStore);
      let n = 0;
      vi.spyOn(budgetStore, 'reserve').mockImplementation(async (request) => { n += 1; if (n === 2) throw new Error('redis down'); return reserve(request); });
      const error = await client.converse(converse()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AiNotSentError);
      expect(mock.count).toHaveBeenCalledOnce(); expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      expect(reserves()).toBe(0n);
    });

    it('stale epochs past the retries are not sent; a refusal of the ledger stays AI_BUDGET_EXCEEDED (not AiNotSentError)', async () => {
      vi.spyOn(budgetStore, 'reserve').mockResolvedValue('stale');
      await expect(client.converse(converse())).rejects.toBeInstanceOf(AiNotSentError);
      vi.mocked(budgetStore.reserve).mockResolvedValue('refused');
      const refused = await client.converse(converse()).catch((e: unknown) => e);
      expect(refused).toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
      expect(refused).not.toBeInstanceOf(AiNotSentError);
      expect(mock.stream).not.toHaveBeenCalled();
    });

    it('a counted prompt over 100 000 tokens is AI_INPUT_TOO_LARGE with no message and no row; exactly 100 000 is sent', async () => {
      mock.count.mockResolvedValue({ input_tokens: AI_CONVERSE_LIMITS.maxPromptTokens + 1 });
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n);
      mock.count.mockResolvedValue({ input_tokens: AI_CONVERSE_LIMITS.maxPromptTokens });
      let atStream = -1n;
      mock.final.mockImplementation(async () => { atStream = reserves(); return toolAnswer(); });
      await expect(client.converse(converse({ maxTokens: AI_CONVERSE_LIMITS.maxTokens }))).resolves.toBeDefined();
      // The largest reserve a converse call can hold is the DETAILED round's reserve under the product cap (spec §4, §5.2).
      expect(atStream).toBe(PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD);
    });

    it('OC-29 A1: a call may give its own prompt limit up to the ceiling (200 000): counted against it, reserved at the counted prompt; above the ceiling the request is refused', async () => {
      const own = AI_CONVERSE_LIMITS.maxPromptTokensCeiling;
      mock.count.mockResolvedValue({ input_tokens: own + 1 });
      await expect(client.converse(converse({ maxPromptTokens: own }))).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n);
      // Over the default 100 000 but within the call's own limit: sent, and reserved at the counted prompt.
      mock.count.mockResolvedValue({ input_tokens: own });
      let atStream = -1n;
      mock.final.mockImplementation(async () => { atStream = reserves(); return toolAnswer(); });
      await expect(client.converse(converse({ maxPromptTokens: own, maxTokens: AI_CONVERSE_LIMITS.maxTokens }))).resolves.toBeDefined();
      const worst = aiCostMicroUsd('claude-opus-5-6', { inputTokens: 0, outputTokens: AI_CONVERSE_LIMITS.maxTokens, cacheReadTokens: 0, cacheWriteTokens: own });
      expect(worst).toBe(1_400_000n);
      expect(atStream).toBe(worst);
      // Without its own limit the same prompt is refused, as before.
      await expect(client.converse(converse())).rejects.toMatchObject({ code: 'AI_INPUT_TOO_LARGE' });
      for (const bad of [own + 1, 0, 1.5]) {
        const error = await client.converse(converse({ maxPromptTokens: bad })).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AiRequestInvalidError);
        expect((error as AiRequestInvalidError).reason).toMatch(/^maxPromptTokens:/);
      }
    });

    it('0.90 USD (OC-27 D1; 0.82 before): the worst case of one converse call on Opus, from the client\'s own limits and the price table', () => {
      const worst = aiCostMicroUsd('claude-opus-5-6', { inputTokens: 0, outputTokens: AI_CONVERSE_LIMITS.maxTokens, cacheReadTokens: 0, cacheWriteTokens: AI_CONVERSE_LIMITS.maxPromptTokens });
      expect(worst).toBe(900_000n);
      expect(PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD).toBe(worst);
      // `generate`'s own caps are not converse's: a build call there may still ask for 32 000 tokens.
      expect(AI_TOKEN_CAPS['capture-build']).toBe(32_000);
      expect(AI_CONVERSE_LIMITS.maxTokens).toBe(20_000);
      // Every tier row asks at most today's 16 000; only OC-27 D1's COMPLEX long call asks the cap (its 0.08 USD more).
      for (const tier of [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]) expect(tier.maxTokens).toBeLessThanOrEqual(16_000);
      expect(AGENT_COMPLEX_LONG_CALL.maxTokens).toBe(AI_CONVERSE_LIMITS.maxTokens);
    });
  });

  describe('failures of the call itself', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    const waitForStream = () => new Promise<void>((ready) => {
      mock.final.mockImplementation((_body: unknown, options: { signal: AbortSignal }) => new Promise((_done, reject) => {
        options.signal.addEventListener('abort', () => reject(new mock.errors.APIUserAbortError()), { once: true });
        ready();
      }));
    });

    it('the caller\'s abort reaches the stream: AI_ABORTED, booked at the worst case, reserve and lease given back', async () => {
      const ready = waitForStream();
      const controller = new AbortController();
      const outcome = settle(client.converse(converse({ signal: controller.signal })));
      await ready;
      const signal = (mock.stream.mock.calls[0]![1] as { signal: AbortSignal }).signal;
      expect(signal.aborted).toBe(false);
      expect(reserves()).toBe(OPUS_WORST_AT_100);
      controller.abort();
      expect(signal.aborted).toBe(true);
      await expect(outcome).resolves.toBe('AI_ABORTED');
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted', usage: null, stopReason: null, estimatedCostMicroUsd: OPUS_WORST_AT_100, model: 'claude-opus-5-6', feature: 'capture-build' });
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });

    it('an abort on Sonnet is booked at Sonnet\'s worst case', async () => {
      const ready = waitForStream();
      const controller = new AbortController();
      const outcome = settle(client.converse(converse({ signal: controller.signal, model: 'claude-sonnet-5-6' })));
      await ready;
      controller.abort();
      await expect(outcome).resolves.toBe('AI_ABORTED');
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted', estimatedCostMicroUsd: SONNET_WORST_AT_100, model: 'claude-sonnet-5-6' });
    });

    it('a stalled stream that ignores its signal is cut off at the deadline plus the grace and booked at the worst case', async () => {
      mock.final.mockImplementation(() => new Promise(() => undefined));
      const outcome = settle(client.converse(converse({ timeoutMs: 240_000 })));
      await vi.advanceTimersByTimeAsync(239_000);
      expect(reserves()).toBe(OPUS_WORST_AT_100);
      await vi.advanceTimersByTimeAsync(1_501);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', estimatedCostMicroUsd: OPUS_WORST_AT_100 });
      expect((mock.stream.mock.calls[0]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });

    it('the count gets at most 30 s and the stream what is left; a hanging count is cut off with no stream and no row', async () => {
      await client.converse(converse({ timeoutMs: 240_000 }));
      expect(mock.count.mock.calls[0]![1]).toMatchObject({ timeout: 30_000, maxRetries: 0 });
      expect(mock.stream.mock.calls[0]![1]).toMatchObject({ timeout: 240_000, maxRetries: 0 });
      vi.clearAllMocks();
      mock.count.mockImplementation(() => new Promise(() => undefined));
      const outcome = settle(client.converse(converse({ timeoutMs: 240_000 })));
      await vi.advanceTimersByTimeAsync(30_501);
      await expect(outcome).resolves.toBe('AI_TIMEOUT');
      expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n);
    });

    it.each([
      ['a broken stream', () => new mock.errors.AnthropicError('stream broke'), 'AI_UNAVAILABLE', true],
      ['a 529 in the stream', () => new mock.errors.APIError(529), 'AI_UNAVAILABLE', true],
      ['a lost connection', () => new mock.errors.APIConnectionError(), 'AI_UNAVAILABLE', true],
      ['a connection timeout', () => new mock.errors.APIConnectionTimeoutError(), 'AI_TIMEOUT', true],
      ['a rate limit (answered before any work)', () => new mock.errors.RateLimitError(429), 'AI_RATE_LIMITED', false],
      ['a 400 (answered before any work)', () => new mock.errors.BadRequestError(400), 'AI_PROVIDER_REQUEST', false],
      ['an auth failure (answered before any work)', () => new mock.errors.AuthenticationError(401), 'AI_PROVIDER_AUTH', false],
    ])('%s is %s; booked at the worst case only when it may have been billed', async (_name, error, code, billed) => {
      mock.final.mockRejectedValue(error());
      await expect(settle(client.converse(converse()))).resolves.toBe(code);
      expect(record).toHaveBeenCalledOnce();
      const row = record.mock.calls[0]![0] as Record<string, unknown>;
      expect(row).toMatchObject({ outcome: 'provider_error', usage: null });
      expect(row.estimatedCostMicroUsd).toBe(billed ? OPUS_WORST_AT_100 : undefined);
      expect(reserves()).toBe(0n); expect(lease.release).toHaveBeenCalledOnce();
    });

    it('a count that fails books nothing: nothing was sent', async () => {
      mock.count.mockRejectedValue(new mock.errors.APIError(500));
      await expect(settle(client.converse(converse()))).resolves.toBe('AI_UNAVAILABLE');
      expect(mock.stream).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled(); expect(reserves()).toBe(0n);
    });

    it('a ledger write that fails after a provider error does not hide the provider\'s error', async () => {
      mock.final.mockRejectedValue(new mock.errors.APIError(503));
      record.mockRejectedValue(new Error('db down'));
      await expect(settle(client.converse(converse()))).resolves.toBe('AI_UNAVAILABLE');
    });
  });

  describe('OC-21b: sc-3 requests as the loop makes them (run c33a603e: five tools were refused before sending)', () => {
    // The run's product (oc-test sehpa, 640 x 640 x 630 mm), its hint and a set of six photos.
    const product = { name: 'oc-test sehpa', category: 'Sehpa', width: 0.64, depth: 0.64, height: 0.63 };
    const hint = 'Tabla parlak ceviz kaplama; orta ayak ve kaide şampanya altını #CDB696';
    const sizes = Array.from({ length: 6 }, () => ({ width: 1536, height: 2048 }));
    const colours = colourDemandsOf([{ text: product.name, source: 'product' }, { text: product.category, source: 'product' }, { text: hint, source: 'hint' }]);
    const overviews = (): StoredUserBlock[] => sizes.flatMap((_size, i): StoredUserBlock[] => [{ type: 'text', text: `Photo ${i}:` }, { type: 'image', ref: { kind: 'photo', i }, ...(i === sizes.length - 1 ? { fixed: true as const } : {}) }]);
    const resolve = (stored: StoredMessage[]) => resolveMessages(stored, async (ref) => (ref.kind === 'preview' ? png() : jpeg()));
    // What `PhotoModelAgentLoop.converse` passes: the tier's model, effort, maxTokens and timeout; the loop's own tools and system prompt.
    const request = (tier: AgentTier, revision: boolean, messages: AiConverseMessage[], checks: number): AiConverseRequest => ({
      feature: 'capture-build', vendorId: V1, leaseScope: 'build', operationId: 'pm-c33a603e', systemPrefix: agentSystemPrompt('S'.repeat(2000), sizes, 1024, true, true, revision),
      tools: agentTools(checks, revision, true, true), messages, effort: tier.effort, maxTokens: tier.maxTokens, timeoutMs: tier.timeoutMs, model: tier.model,
    });
    const firstOpening = (): StoredMessage => ({ role: 'user', content: [...overviews(), { type: 'text', text: agentOpeningText(product, { hint, colours: colourDemandsText(colours) }) }] });

    it('OC-29 E (lean): the build phase\'s seed at the largest photo set (12 photos, 12 zooms) is sent as the loop makes it, and so is its next turn', async () => {
      const twelve = Array.from({ length: EVIDENCE_MAX_FRAMES }, () => ({ width: 1536, height: 2048 }));
      const opening: StoredUserBlock[] = [...twelve.flatMap((_size, i): StoredUserBlock[] => [{ type: 'text', text: `Photo ${i}:` }, { type: 'image', ref: { kind: 'photo', i }, ...(i === 11 ? { fixed: true as const } : {}) }]),
        { type: 'text', text: agentOpeningText(product, { hint, colours: colourDemandsText(colours) }) }];
      const zooms = Array.from({ length: AGENT_LEAN_SEED_ZOOMS }, (_v, i) => ({ ref: { kind: 'zoom' as const, photo: i, x0: 0, y0: 0, x1: 400, y1: 400, sha: 'ab'.repeat(32) }, text: 'x'.repeat(300), part: `part ${i}` }));
      const seed = buildPhaseSeed(opening, seedZooms(zooms), 'T'.repeat(6000))!;
      const tier = buildPhaseTier(effectiveTier({ tier: 'COMPLEX', longCalls: true }, { oneReview: true })!);
      const resolved = await resolve([{ role: 'user', content: seed }]);
      await expect(client.converse(request(tier, false, resolved.messages, tier.checks))).resolves.toMatchObject({ stopReason: 'tool_use' });
      expect(sent()).toMatchObject({ model: 'claude-sonnet-5-6', max_tokens: 20_000 });
      expect(resolved.images).toBe(24);
      // The next turn: the build's result, at the conversation's one effort (no per-message change, no beta, no system message).
      const answer: StoredMessage = { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01Build', name: 'build', input: { language: 'python', code: 'print(1)' } }] };
      const turn: StoredMessage = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01Build', content: [{ type: 'text', text: 'forma OK.' }, { type: 'image', ref: { kind: 'preview', build: 1, wait: 'abc', tries: 1, view: 'front' } }] }] };
      const next = await resolveMessages([{ role: 'user', content: seed }, answer, turn], async (ref) => (ref.kind === 'preview' ? png() : jpeg()));
      vi.clearAllMocks();
      mock.count.mockResolvedValue({ input_tokens: 100 });
      mock.final.mockResolvedValue(toolAnswer());
      await expect(client.converse(request(tier, false, next.messages, tier.checks))).resolves.toMatchObject({ stopReason: 'tool_use' });
      expect(sent()).not.toHaveProperty('betas');
      expect(sent().messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    });

    it('OC-27 D1: a COMPLEX round with long calls is sent as it is (20 000 tokens, 300 s under the 400 s build lease): never AI_REQUEST_INVALID', async () => {
      const tier = effectiveTier({ tier: 'COMPLEX', longCalls: true })!;
      expect(tier).toMatchObject({ maxTokens: 20_000, timeoutMs: 300_000 });
      const opening = await resolve([firstOpening()]);
      await expect(client.converse(request(tier, false, opening.messages, tier.checks))).resolves.toMatchObject({ stopReason: 'tool_use' });
      expect(sent()).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 20_000 });
      const reviewer = reviewerTierOf(tier);
      await expect(client.converse({ ...request(reviewer, false, opening.messages, tier.checks), feature: 'capture-review' })).resolves.toBeDefined();
    });

    it.each<AgentTierName>(['MODERATE', 'COMPLEX'])('a first round of %s: the opening, then the call after a measure and a build, are sent with the five tools', async (name) => {
      const tier = effectiveTier({ tier: name })!;
      const tools = agentTools(tier.checks, false, true, true);
      expect(tools.map((tool) => tool.name)).toEqual(['zoom', 'build', 'check', 'finish', 'measure']);
      expect(colours.length).toBeGreaterThan(0);
      const opening = await resolve([firstOpening()]);
      await client.converse(request(tier, false, opening.messages, tier.checks));
      expect(sent()).toMatchObject({ model: tier.model, max_tokens: tier.maxTokens, tools });
      expect(sent().messages[0]!.content.at(-1)!.text).toContain(hint);
      // The second call: the agent's measure and build answered, the moving breakpoint on the newest block.
      const stored: StoredMessage[] = [
        firstOpening(),
        { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'c2ln' }, { type: 'tool_use', id: 'toolu_m1', name: 'measure', input: { scales: [], parts: [], profiles: [], thickness: [] } },
          { type: 'tool_use', id: 'toolu_b1', name: 'build', input: { language: 'forma', code: 'units("mm")\n' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_m1', content: [{ type: 'text', text: 'Table accepted.' }] },
          { type: 'tool_result', tool_use_id: 'toolu_b1', content: [{ type: 'text', text: 'forma: ok' }, { type: 'image', ref: { kind: 'preview', build: 1, wait: 'w', tries: 1, view: 'front' } }] }] },
      ];
      vi.clearAllMocks();
      await client.converse(request(tier, false, (await resolve(stored)).messages, tier.checks));
      expect(mock.stream).toHaveBeenCalledOnce();
    });

    it('OC-27 sc-4a: the tools with finish\'s colour regions (over the old 8 192 bytes) are sent; one byte over the cap (13 312 since sc-4e) is refused before sending', async () => {
      const tier = effectiveTier({ tier: 'COMPLEX' })!;
      const opening = await resolve([firstOpening()]);
      for (const revision of [false, true]) {
        const tools = agentTools(tier.checks, revision, true, true, true);
        expect(tools.find((tool) => tool.name === 'finish')!.input_schema.properties).toHaveProperty('colour_regions');
        expect(Buffer.byteLength(JSON.stringify(tools), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
        vi.clearAllMocks();
        await client.converse({ ...request(tier, revision, opening.messages, tier.checks), tools });
        expect(sent()).toMatchObject({ tools });
      }
      expect(Buffer.byteLength(JSON.stringify(agentTools(tier.checks, false, true, true, true)), 'utf8')).toBeGreaterThan(8192);
      expect(AI_CONVERSE_LIMITS.maxToolsJsonBytes).toBe(13_312);
      // Padded to exactly the limit it is sent; one byte more is refused (the size rule: tools:custom) and nothing is sent.
      const base = agentTools(tier.checks, false, true, true, true);
      const pad = (extra: number) => {
        const tools = structuredClone(base);
        const zoom = tools[0]!;
        const over = AI_CONVERSE_LIMITS.maxToolsJsonBytes - Buffer.byteLength(JSON.stringify(tools), 'utf8') + extra;
        zoom.input_schema = { ...zoom.input_schema, padding: 'x'.repeat(over - Buffer.byteLength(JSON.stringify({ padding: '' }), 'utf8') + 1) };
        return tools;
      };
      expect(Buffer.byteLength(JSON.stringify(pad(0)), 'utf8')).toBe(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
      vi.clearAllMocks();
      await expect(client.converse({ ...request(tier, false, opening.messages, tier.checks), tools: pad(0) })).resolves.toBeDefined();
      vi.clearAllMocks();
      const error = await client.converse({ ...request(tier, false, opening.messages, tier.checks), tools: pad(1) }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AiRequestInvalidError);
      expect((error as AiRequestInvalidError).reason).toBe('tools:custom');
      expect(mock.stream).not.toHaveBeenCalled();
    });

    it.each<AgentTierName>(['MODERATE', 'COMPLEX'])('a revision round of %s (no measure: four tools) is sent, and its reviewer (the reviewer tier) too', async (name) => {
      const tier = effectiveTier({ tier: name, revision: {} })!;
      expect(tier.checks).toBe(AGENT_REVISE_CAPS.checks);
      const texts = revisionOpeningTexts({
        product, baseN: 1, previousSize: null, previews: true, language: 'python', source: 'print("units(\\"mm\\")")', parts: [{ name: 'top', material: 'walnut', min: [-320, -320, 600], max: [320, 320, 630] }],
        summary: 'A round table.', swatches: [], evidence: [], request: 'Tabla daha ince olmalı.', sc2: true, hint, colours: colourDemandsText(colours),
      });
      const opening = await resolve([{ role: 'user', content: [...overviews(), { type: 'text', text: 'Current model render front:' }, { type: 'image', ref: { kind: 'preview', build: 1, wait: 'w', tries: 1, view: 'front', round: 'r0' } }, ...texts.map((text) => ({ type: 'text' as const, text }))] }]);
      const sendRequest = request(tier, true, opening.messages, tier.checks);
      expect(sendRequest.tools.map((tool) => tool.name)).toEqual(['zoom', 'build', 'check', 'finish']);
      await client.converse(sendRequest);
      expect(mock.stream).toHaveBeenCalledOnce();
      vi.clearAllMocks();
      const reviewer = reviewerTierOf(AGENT_TIERS[name]);
      mock.final.mockResolvedValue(toolAnswer({ content: [{ type: 'tool_use', id: 'toolu_z1', name: 'zoom', input: { photo: 0, x0: 0, y0: 0, x1: 10, y1: 10 } }] }));
      await client.converse({ ...converse({ feature: 'capture-review', systemPrefix: REVIEWER_SYSTEM, tools: reviewerTools(true), messages: opening.messages }),
        effort: reviewer.effort, maxTokens: reviewer.maxTokens, timeoutMs: reviewer.timeoutMs, model: reviewer.model });
      expect(sent()).toMatchObject({ model: reviewer.model, output_config: { effort: reviewer.effort } });
    });

    it('a refused request says why (a field path and a code), never a value, a text or an image', async () => {
      const refused = async (over: Partial<AiConverseRequest>) => {
        const error = await client.converse(converse(over)).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AiRequestInvalidError);
        return (error as AiRequestInvalidError).reason;
      };
      const tools = [...TOOLS, { ...TOOLS[0]!, name: 'extra' }, { ...TOOLS[0]!, name: 'secret_tool' }];
      expect(await refused({ tools })).toBe('tools:too_big');
      expect(await refused({ messages: [{ role: 'user', content: [{ type: 'text', text: '' }] }] })).toBe('messages.0.content.0.text:too_small');
      expect(await refused({ timeoutMs: 395_001 })).toBe('timeoutMs:past_lease');
      expect(await refused({ messages: [{ role: 'user', content: [{ ...text('IMAGE-SECRET-BYTES'), extra: 'SECRET' } as never] }] })).not.toMatch(/SECRET|IMAGE/);
      nothingSent();
    });
  });

  describe('OC-17 part A5: a revision round\'s first request', () => {
    it('is accepted as the loop makes it: the revision tools (finish with "changed") and the program at its largest, in a block of its own', async () => {
      const tools = agentTools(AGENT_REVISE_CAPS.checks, true);
      expect(Buffer.byteLength(JSON.stringify(tools), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
      const source = 'x'.repeat(AGENT_REVISION_SOURCE_MAX_BYTES);
      const texts = revisionOpeningTexts({
        product: { name: 'Sehpa', category: 'Sehpa', width: 0.8, depth: 0.3, height: 0.5 }, baseN: 1, previousSize: null, previews: true, language: 'python', source,
        parts: Array.from({ length: 64 }, (_v, i) => ({ name: `part_${i}`, material: 'walnut', min: [-400, -150, 0], max: [400, 150, 500] })), summary: 'A low table.',
        swatches: [], evidence: [], request: 'Tabla daha kalın olmalı. </vendor_request>',
      });
      for (const block of texts) expect(block.length).toBeLessThanOrEqual(100_000);
      const opening: AiConverseUserBlock[] = [text('Photo 0:'), jpeg({ cache: true }), text('Current model render front:'), png(), ...texts.map(text)];
      await client.converse(converse({ tools, messages: [{ role: 'user', content: opening }] }));
      const body = sent();
      expect(body.tools).toEqual(tools);
      expect(body.messages[0]!.content.filter((block) => block.type === 'text').map((block) => block.text)).toContain(texts[1]);
      expect(record).toHaveBeenCalledOnce();
    });
  });

  describe('generate is as it was', () => {
    it('still refuses tool results and assistant tool-use blocks, never sends tools, and fails an answer that asks for a tool', async () => {
      const base = {
        feature: 'capture-build' as const, vendorId: V1, operationId: 'op-1', systemPrefix: 's', effort: 'high' as const, maxTokens: 1000, timeoutMs: 100_000,
        leaseScope: 'build' as const, parse: (value: unknown) => value,
      };
      await expect(client.generate({ ...base, messages: [{ role: 'user', content: [result('toolu_1') as never] }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      await expect(client.generate({ ...base, messages: conversation() as never })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
      nothingSent();
      mock.final.mockResolvedValue(toolAnswer());
      await expect(client.generate({ ...base, messages: [{ role: 'user', content: [text('x')] }] })).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
      // A `tools` key given to generate is dropped as before (its schema is not strict): it is never sent, and the answer still fails.
      vi.clearAllMocks();
      await expect(client.generate({ ...base, messages: [{ role: 'user', content: [text('x')] }], tools: TOOLS } as never)).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
      expect(Object.keys(mock.stream.mock.calls[0]![0] as object).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
      expect(Object.keys(mock.count.mock.calls[0]![0] as object)).not.toContain('tools');
      // Its own token cap (32 000) is not converse's.
      await expect(client.generate({ ...base, maxTokens: 32_000, messages: [{ role: 'user', content: [text('x')] }] })).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
      await expect(client.generate({ ...base, maxTokens: 32_001, messages: [{ role: 'user', content: [text('x')] }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    });
  });
});
