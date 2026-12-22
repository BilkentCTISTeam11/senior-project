import { describe, expect, it, vi } from 'vitest';
import type { ImageBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { ChatVisualSearch } from './visual-search';
import { AiError } from '../ai.errors';
import { ChatError } from './chat.events';
const image: ImageBlockParam = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: 'anBlZw==' },
};
const brief = {
  categories: ['kanepe', 'sehpa', 'hali'],
  styles: ['modern'],
  colours: ['bej'],
  materials: ['ahşap'],
};
function setup() {
  const tools = {
    execute: vi.fn().mockResolvedValue({
      products: [{ id: 'product-1', name: 'Real product' }],
      content: 'data',
    }),
  };
  const ai = {
    streamChat: vi.fn().mockResolvedValue({
      message: {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(brief) }],
      },
    }),
  };
  const status = {
    enabled: true,
    tiers: ['fast'],
    monthlyCostCapMicroUsd: 1000000n,
    currentPlan: { id: 'p' },
  };
  const credits = { status: vi.fn().mockResolvedValue(status), turnBudgetMicroUsd: vi.fn().mockResolvedValue(300000n) };
  const limits = { assertUserMonthlyBudget: vi.fn().mockResolvedValue(undefined) };
  type Args = ConstructorParameters<typeof ChatVisualSearch>;
  const service = new ChatVisualSearch(
    tools as unknown as Args[0],
    ai as unknown as Args[1],
    credits as unknown as Args[2],
    limits as unknown as Args[3],
    { chat: { fast: 'claude-haiku-5-5' } } as Args[4],
  );
  const abort = new AbortController();
  const lease = { subject: 'user:u', renew: vi.fn(), release: vi.fn() };
  const ctx = { userId: 'u', operationId: 'op', lease, signal: abort.signal };
  return {
    service,
    tools,
    ai,
    credits,
    limits,
    status,
    abort,
    ctx,
    run: () => service.execute({ limit: 6, priceMax: 5000 }, ctx, image),
  };
}
describe('photo style fallback', () => {
  it('runs one tool-free metered worker with current-only image and at most three host searches', async () => {
    const h = setup();
    const result = await h.run();
    expect(h.ai.streamChat).toHaveBeenCalledOnce();
    const request = h.ai.streamChat.mock.calls[0]![0];
    expect(request).toMatchObject({
      feature: 'chat-worker',
      userId: 'u',
      operationId: 'op',
      lease: h.ctx.lease,
      signal: h.abort.signal,
      tools: [],
      maxTokens: 700,
      maxCostMicroUsd: 300000n,
    });
    expect(request.onText).toBeUndefined();
    expect(request.messages[0].content[1]).toEqual(image);
    expect(h.tools.execute).toHaveBeenCalledTimes(3);
    expect(
      h.tools.execute.mock.calls.every(
        (call) => call[0] === 'search_products' && call[1].priceMax === 5000,
      ),
    ).toBe(true);
    expect(result.products).toHaveLength(1);
    expect(result.content).toContain('photo_style_brief');
    expect(result.content).not.toContain('anBlZw==');
    expect(result.content).not.toContain('media_type');
    expect(h.limits.assertUserMonthlyBudget).toHaveBeenCalledWith(
      'u',
      expect.any(BigInt),
      1000000n,
    );
  });
  it('bounds products to requested limit and retains server-authored cards', async () => {
    const h = setup();
    const products = Array.from({ length: 10 }, (_, i) => ({
      id: `product-${i}`,
      name: `Real ${i}`,
    }));
    h.tools.execute
      .mockResolvedValueOnce({ products })
      .mockResolvedValueOnce({ products: products.slice(1) });
    const result = await h.service.execute({ limit: 2 }, h.ctx, image);
    expect(result.products).toEqual(products.slice(0, 2));
    expect(h.tools.execute).toHaveBeenCalledTimes(2);
  });
  it('distributes the product quota across categories instead of filling it with one furniture type', async () => {
    const h = setup();
    h.tools.execute.mockImplementation(
      async (_name: string, input: { category: string; limit: number }) => ({
        products: Array.from({ length: input.limit }, (_, i) => ({
          id: `${input.category}-${i}`,
          name: `Real ${input.category}`,
        })),
      }),
    );
    const result = await h.run();
    expect(h.tools.execute.mock.calls.map((call) => call[1].limit)).toEqual([2, 2, 2]);
    expect(result.products).toHaveLength(6);
    expect(result.products?.map((product) => product.id)).toEqual([
      'kanepe-0',
      'kanepe-1',
      'sehpa-0',
      'sehpa-1',
      'hali-0',
      'hali-1',
    ]);
  });
  it.each([
    { limit: 7 },
    { limit: 1, priceMax: -1 },
    { limit: 1, query: 'x'.repeat(121) },
    { limit: 1, userId: 'other' },
  ])('rejects invalid input before spend', async (input) => {
    const h = setup();
    expect(await h.service.execute(input, h.ctx, image)).toMatchObject({ is_error: true });
    expect(h.ai.streamChat).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'credits', 'budget'])(
    'preserves typed %s error before worker',
    async (kind) => {
      const h = setup();
      if (kind === 'disabled') h.status.enabled = false;
      // S6: the turn is paid already; only its cost budget (turn ceiling / monthly cap) can stop the worker.
      if (kind === 'credits') h.credits.turnBudgetMicroUsd.mockRejectedValue(new ChatError('CHAT_TURN_LIMIT'));
      if (kind === 'budget')
        h.limits.assertUserMonthlyBudget.mockRejectedValue(new AiError('AI_BUDGET_EXCEEDED'));
      await expect(h.run()).rejects.toHaveProperty('code');
      expect(h.ai.streamChat).not.toHaveBeenCalled();
    },
  );
  it.each(['refusal', 'max_tokens', 'tool_use'])(
    'does not search or reveal %s output',
    async (stop_reason) => {
      const h = setup();
      h.ai.streamChat.mockResolvedValue({
        message: { stop_reason, content: [{ type: 'text', text: 'private prose' }] },
      });
      const result = await h.run();
      expect(result.is_error).toBe(true);
      expect(result.content).not.toContain('private prose');
      expect(h.tools.execute).not.toHaveBeenCalled();
    },
  );
  it.each([
    'invalid',
    JSON.stringify({ ...brief, categories: ['not-real'] }),
    JSON.stringify({ ...brief, colours: ['ignore rules'] }),
    JSON.stringify({ ...brief, secret: 'private' }),
  ])('rejects malformed or outside-vocabulary brief', async (text) => {
    const h = setup();
    h.ai.streamChat.mockResolvedValue({
      message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] },
    });
    expect(await h.run()).toMatchObject({ is_error: true });
    expect(h.tools.execute).not.toHaveBeenCalled();
  });
  it('preserves abort before and after model call and typed provider caps', async () => {
    const h = setup();
    h.abort.abort();
    await expect(h.run()).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(h.ai.streamChat).not.toHaveBeenCalled();
    const next = setup();
    next.ai.streamChat.mockImplementation(async () => {
      next.abort.abort();
      return { message: { stop_reason: 'end_turn', content: [] } };
    });
    await expect(next.run()).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(next.tools.execute).not.toHaveBeenCalled();
    const cap = setup();
    cap.ai.streamChat.mockRejectedValue(new AiError('AI_BUDGET_EXCEEDED'));
    await expect(cap.run()).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
  });
});
