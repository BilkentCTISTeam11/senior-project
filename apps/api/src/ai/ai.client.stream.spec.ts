import Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import type { AppConfigService } from '../config/app-config.service';
import { AiClient } from './ai.client';
import type { AiError } from './ai.errors';
import type { AiRequest } from './ai.types';
import { MemoryBudgetStore } from './ai-budget-memory-store';
import { AiBudgetReservations } from './ai-budget-reservations';
import type { AiLeaseService } from './ai-lease.service';
import type { AiUsageService } from './ai-usage.service';
import { perfBudget } from '../testing/perfBudget';

/**
 * OC-04 04b: the real SDK 1.3.0 (not mocked) streams a capture call from a local HTTP server on 127.0.0.1 that this file starts
 * on a free port. No network beyond loopback, no key beyond a fake one. Proves, with the SDK's own stream code: the final message's
 * usage is booked; a socket dropped mid-stream and an SSE `error` event are AI_UNAVAILABLE, booked at the worst case, with the
 * reserve released and no unhandled rejection (a process-level listener is attached for each test and checked after the event
 * loop has drained); a caller abort closes the HTTP connection.
 */
type Mode = 'ok' | 'drop' | 'error-event' | 'hang';
const V1 = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 7)]).toString('base64');
/** Opus worst case of 100 counted prompt tokens and 1 000 output: 100 x 5 + 1 000 x 20 (USD/M) = 20 500 micro-USD. */
const WORST = 20_500n;

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const START = sse('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [],
  stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 30, cache_read_input_tokens: 20 } } });
const REST = [
  sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Here:\n```json\n{"value":' } }),
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '1}\n```' } }),
  sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
  sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } }),
  sse('message_stop', { type: 'message_stop' }),
].join('');

describe('AiClient OC-04 04b: real SDK streaming against a local SSE server', () => {
  let server: Server;
  let baseUrl: string;
  let mode: Mode;
  let bodies: { path: string; body: Record<string, unknown> }[];
  let closed: Promise<void>;
  let client: AiClient;
  let budgetStore: MemoryBudgetStore;
  let record: ReturnType<typeof vi.fn>;
  let unhandled: ReturnType<typeof vi.fn<(reason: unknown) => void>>;

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      // Each test owns its connection. Undici must not reuse a socket closed by the previous test's teardown.
      res.setHeader('Connection', 'close');
      let raw = '';
      req.on('data', (chunk: Buffer) => { raw += chunk.toString(); });
      req.on('end', () => {
        bodies.push({ path: req.url ?? '', body: JSON.parse(raw || '{}') as Record<string, unknown> });
        if (req.url?.startsWith('/v1/messages/count_tokens')) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 100 }));
          return;
        }
        closed = new Promise((resolve) => { res.on('close', () => resolve()); });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(START);
        if (mode === 'ok') res.end(REST);
        else if (mode === 'drop') setTimeout(() => req.socket.destroy(), 20); // mid-stream, no message_stop, no clean end
        else if (mode === 'error-event') res.end(sse('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
        // 'hang': nothing more until the client goes away
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  beforeEach(() => {
    bodies = [];
    record = vi.fn().mockResolvedValue('call1');
    unhandled = vi.fn<(reason: unknown) => void>();
    process.on('unhandledRejection', unhandled);
    const ai = { key: 'test-only-never-network', model: 'claude-haiku-5-5', baseUrl, monthlyBudgetMicroUsd: 200_000_000n, leaseTtlSeconds: 120 };
    const aiCapture = { precheckModel: 'claude-haiku-5-5', buildModel: 'claude-opus-5-5', judgeModel: 'claude-opus-5-5',
      monthlyBudgetMicroUsd: 180_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n, buildMonthlyBudgetMicroUsd: 180_000_000n };
    const lease = { subject: `vendor:${V1}`, renew: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    budgetStore = new MemoryBudgetStore();
    client = new AiClient({ ai, aiCapture, aiEnrich: { model: 'claude-haiku-5-5' } } as unknown as AppConfigService,
      { record, monthlySpendMicroUsd: vi.fn().mockResolvedValue(0n), vendorMonthlySpendMicroUsd: vi.fn().mockResolvedValue(0n) } as unknown as AiUsageService,
      { acquire: vi.fn().mockResolvedValue(lease) } as unknown as AiLeaseService, new AiBudgetReservations(budgetStore));
  });
  afterEach(async () => {
    // Let every late settlement of the SDK run, then check that none of them was an unhandled rejection.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(budgetStore.reserved('capture')).toBe(0n);
    server.closeAllConnections();
  });

  const build = (over: Partial<AiRequest<{ value: number }>> = {}): AiRequest<{ value: number }> => ({
    feature: 'capture-build', vendorId: V1, operationId: 'op-1', systemPrefix: 'Stable instructions',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Photo 0' }, { type: 'image', mediaType: 'image/jpeg', data: JPEG, cache: true }, { type: 'text', text: 'Task' }] }],
    effort: 'high', leaseScope: 'build', maxTokens: 1_000, timeoutMs: 10_000,
    parse: (value) => z.object({ value: z.number() }).strict().parse(value), ...over,
  });
  const settle = (promise: Promise<unknown>) => promise.then(() => 'resolved', (e: unknown) => (e as AiError).code ?? String(e));

  it('streams the answer, reads the plain JSON and books the final message\'s usage; the wire carries stream: true and the image', async () => {
    mode = 'ok';
    await expect(client.generate(build())).resolves.toMatchObject({ data: { value: 1 }, model: 'claude-opus-5-5' });
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'success', stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 7, cacheReadTokens: 20, cacheWriteTokens: 30 } });
    expect(bodies.map((b) => b.path.split('?')[0])).toEqual(['/v1/messages/count_tokens', '/v1/messages']);
    const sent = bodies[1]!.body;
    expect(sent).toMatchObject({ stream: true, model: 'claude-opus-5-5', max_tokens: 1_000, output_config: { effort: 'high' } });
    expect(sent).not.toHaveProperty('thinking');
    expect((sent.messages as { content: unknown[] }[])[0]!.content[1]).toEqual(
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: JPEG }, cache_control: { type: 'ephemeral' } });
    expect(bodies[0]!.body).toMatchObject({ output_config: { effort: 'high' } });
    expect(bodies[0]!.body).not.toHaveProperty('stream');
  });

  it('a socket dropped mid-stream is AI_UNAVAILABLE, booked at the worst case, with no unhandled rejection', async () => {
    mode = 'drop';
    await expect(settle(client.generate(build()))).resolves.toBe('AI_UNAVAILABLE');
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', usage: null, estimatedCostMicroUsd: WORST });
  });

  it('an SSE error event (APIError without a status) is AI_UNAVAILABLE and booked at the worst case', async () => {
    mode = 'error-event';
    await expect(settle(client.generate(build()))).resolves.toBe('AI_UNAVAILABLE');
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', usage: null, estimatedCostMicroUsd: WORST });
  });

  it('a caller abort mid-stream reaches the SDK: the HTTP connection closes and the call is AI_ABORTED, booked at the worst case', async () => {
    mode = 'hang';
    const controller = new AbortController();
    const outcome = settle(client.generate(build({ signal: controller.signal })));
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    controller.abort();
    await expect(outcome).resolves.toBe('AI_ABORTED');
    await closed; // the server saw the client go away
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'aborted', estimatedCostMicroUsd: WORST });
  });

  it('control: the detector works. `.finalMessage()` called only after an await lets the same early error escape as unhandled', async () => {
    mode = 'error-event';
    const sdk = new Anthropic({ apiKey: 'test-only-never-network', baseURL: baseUrl, maxRetries: 0, logLevel: 'off' });
    const stream = sdk.messages.stream({ model: 'claude-opus-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] });
    await new Promise((resolve) => setTimeout(resolve, 200)); // the error arrives while nothing listens
    await stream.finalMessage().catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toHaveBeenCalled();
    unhandled.mockClear(); // the trap was triggered on purpose here; afterEach checks the client's tests only
  });

  it('a stream that stalls after its headers is cut off by the deadline (the SDK timeout ends at the headers)', async () => {
    mode = 'hang';
    const started = Date.now();
    await expect(settle(client.generate(build({ timeoutMs: 1_000 })))).resolves.toBe('AI_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(perfBudget(3_000));
    await closed;
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'provider_error', estimatedCostMicroUsd: WORST });
  });
});
