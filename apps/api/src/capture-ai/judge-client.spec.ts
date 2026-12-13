import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import { AiClient } from '../ai/ai.client';
import { MemoryBudgetStore } from '../ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../ai/ai-budget-reservations';
import { AI_TOKEN_CAPS, type AiImageBlock, type AiRequest } from '../ai/ai.types';
import type { AiLeaseService } from '../ai/ai-lease.service';
import type { AiUsageService } from '../ai/ai-usage.service';
import { judgeAnswerOf, type StoredJudgement } from './judge-answer';
import { JUDGE_FRAME_BYTES, pickJudgeImages, type JudgeKind } from './judge-images';
import { JUDGE_SYSTEM, judgeFrameLabel, judgeRenderLabel, judgeTask } from './judge-prompt';
import { JUDGE_SCHEMA } from './judge-schema';

/**
 * OC-08: the largest judge call the image budget allows passes the production client's own request checks (images,
 * blocks, schema, effort, output cap) and reaches the provider. Against a mocked SDK: nothing leaves the process.
 */
const mock = vi.hoisted(() => {
  class APIError extends Error { status?: number; constructor(status?: number) { super('api'); this.status = status; } }
  return { count: vi.fn(), stream: vi.fn(), final: vi.fn(), APIError };
});
vi.mock('@anthropic-ai/sdk', () => {
  class SDK {
    messages = {
      create: vi.fn(), countTokens: mock.count,
      stream: (body: unknown, options: unknown) => { mock.stream(body, options); return { finalMessage: () => mock.final(body, options) }; },
    };
  }
  const errors = ['AnthropicError', 'APIError', 'RateLimitError', 'AuthenticationError', 'PermissionDeniedError', 'BadRequestError', 'APIConnectionError', 'APIConnectionTimeoutError', 'APIUserAbortError'];
  Object.assign(SDK, Object.fromEntries(errors.map((name) => [name, class extends mock.APIError {}])));
  return { default: SDK };
});

const VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const image = (mediaType: AiImageBlock['mediaType']): AiImageBlock => {
  const head = mediaType === 'image/jpeg' ? [0xff, 0xd8, 0xff, 0xe0] : [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return { type: 'image', mediaType, data: Buffer.concat([Buffer.from(head), Buffer.alloc(44, 1)]).toString('base64') };
};

/** The message the runner will build: frames, then renders, each after its label, then the task. */
function judgeRequest(kind: JudgeKind): AiRequest<StoredJudgement | null> {
  const plan = pickJudgeImages({ kind, frames: Array.from({ length: 12 }, (_, index) => ({ index, bytes: 200_000 })), renders: { before: true, after: true } });
  const content: ({ type: 'text'; text: string } | AiImageBlock)[] = [];
  plan.frames.forEach((_, i) => content.push({ type: 'text', text: judgeFrameLabel(i + 1, plan.frames.length) }, image('image/jpeg')));
  for (const render of plan.renders) content.push({ type: 'text', text: judgeRenderLabel(kind, render.phase, render.view) }, image('image/png'));
  content.push({ type: 'text', text: judgeTask({ kind, name: 'Gardırop', category: 'gardirop', widthMm: 1290, depthMm: 510, heightMm: 1910 }) });
  expect(content).toHaveLength(plan.blocks);
  return {
    feature: 'capture-judge', vendorId: VENDOR, operationId: 'judge-0192f3a4-5b6c-7d8e-9f01-23456789abce', systemPrefix: JUDGE_SYSTEM,
    schema: JUDGE_SCHEMA as Record<string, unknown>, messages: [{ role: 'user', content }], effort: 'medium',
    maxTokens: AI_TOKEN_CAPS['capture-judge'], timeoutMs: 100_000, parse: judgeAnswerOf,
  };
}

describe('OC-08 judge call through the production client', () => {
  let client: AiClient;
  beforeEach(() => {
    vi.clearAllMocks();
    mock.count.mockResolvedValue({ input_tokens: 30_000 });
    mock.final.mockResolvedValue({
      stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ score: 71, layout: 80, detail: 60, materials: 70, flaws: [], advice: [], noteTr: 'İyi. Arka açık.' }) }],
      usage: { input_tokens: 30_000, output_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const ai = { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    const aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5', monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n };
    const lease = { subject: `vendor:${VENDOR}`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    client = new AiClient({ ai, aiCapture } as unknown as AppConfigService,
      { record: vi.fn().mockResolvedValue('call1'), monthlySpendMicroUsd: vi.fn().mockResolvedValue(0n), vendorMonthlySpendMicroUsd: vi.fn().mockResolvedValue(0n) } as unknown as AiUsageService,
      { acquire: vi.fn().mockResolvedValue(lease) } as unknown as AiLeaseService, new AiBudgetReservations(new MemoryBudgetStore()));
  });

  it.each(['CHILD', 'ROOT'] as const)('sends the fullest %s call the budget allows and reads its answer', async (kind) => {
    const request = judgeRequest(kind);
    const images = request.messages[0]!.content.filter((block) => block.type === 'image').length;
    expect(images).toBe(kind === 'CHILD' ? 20 : 18);
    const result = await client.generate(request);
    expect(mock.stream).toHaveBeenCalledTimes(1);
    const body = mock.stream.mock.calls[0]![0] as { model: string; max_tokens: number; output_config: unknown; messages: { content: unknown[] }[] };
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.max_tokens).toBe(6000);
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: JUDGE_SCHEMA }, effort: 'medium' });
    expect(body.messages[0]!.content).toHaveLength(kind === 'CHILD' ? 41 : 37);
    expect(result.data).toMatchObject({ score: 71, layout: 80, noteTr: 'İyi. Arka açık.' });
  });

  it('is refused by the client when one more image is added: the budget sits at the limit', async () => {
    const request = judgeRequest('CHILD');
    const content = [...request.messages[0]!.content];
    content.splice(1, 0, image('image/jpeg'));
    await expect(client.generate({ ...request, messages: [{ role: 'user', content }] })).rejects.toMatchObject({ code: 'AI_REQUEST_INVALID' });
    expect(mock.stream).not.toHaveBeenCalled();
    // The frame allowance in base64 stays under the client's 12 MiB on its own; renders come on top (see the report).
    expect((JUDGE_FRAME_BYTES * 4) / 3).toBeLessThan(12 * 1_048_576);
  });
});
