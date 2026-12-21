import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AI_PRICED_MODELS, aiCostMicroUsd } from '../../src/ai/ai-pricing';

// Offline test of apps/web/e2e/support/s34-ledger-proxy.mjs: a loopback fake upstream, a scratch ledger under /tmp/renoda-s3-4/proxy-test/. No provider is contacted.
const PROXY = pathToFileURL(resolve(__dirname, '../../../web/e2e/support/s34-ledger-proxy.mjs')).href;
const DIR = '/tmp/renoda-s3-4/proxy-test';
const LEDGER = `${DIR}/ledger.json`;
const LOG = `${DIR}/proxy.log`;
const MODEL = 'claude-sonnet-5-5';
const SECRET = 'sk-ant-SECRET-SENTINEL';
type Ledger = { http: number; actualMicroUsd: number; unaccountedMicroUsd: number; entries: Array<Record<string, unknown>> };
type Proxy = { port: number; close: () => Promise<void> };
type Mod = {
  startProxy: (o: Record<string, unknown>) => Promise<Proxy>; costMicroUsd: (m: string, u: Record<string, number>) => number;
  reserveFor: (m: string, t: number) => number; PRICES: Record<string, unknown>;
};

let mod: Mod;
let upstream: http.Server;
let upstreamPort = 0;
let seen: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string; ledgerAtDispatch?: Ledger }> = [];
let behaviour: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;
let proxy: Proxy | undefined;

const ledger = (): Ledger => JSON.parse(readFileSync(LEDGER, 'utf8'));
const write = (l: Partial<Ledger>) => writeFileSync(LEDGER, JSON.stringify({ http: 0, actualMicroUsd: 0, unaccountedMicroUsd: 0, entries: [], ...l }));
const sse = (events: Array<[string, unknown]>) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
const okStream = (usage: Record<string, number>, outputTokens: number) => sse([
  ['message_start', { type: 'message_start', message: { id: 'm', usage } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: outputTokens } }],
  ['message_stop', { type: 'message_stop' }],
]);
const startProxy = async (extra: Record<string, unknown> = {}) => {
  proxy = await mod.startProxy({ ledgerPath: LEDGER, caps: { http: 200, usd: 2 }, logPath: LOG, port: 0, testMode: true, upstream: `http://127.0.0.1:${upstreamPort}`, lockWaitMs: 400, ...extra });
  return proxy;
};
const post = (path: string, body: unknown, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}) =>
  fetch(`http://127.0.0.1:${proxy!.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': SECRET, ...init.headers }, body: JSON.stringify(body), signal: init.signal, redirect: 'manual' });
const gen = (stream = true, maxTokens = 1000) => ({ model: MODEL, max_tokens: maxTokens, stream, messages: [{ role: 'user', content: `PRIVATE-PROMPT-SENTINEL` }] });

beforeAll(async () => {
  mod = (await import(/* @vite-ignore */ PROXY)) as Mod;
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const entry = { path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), ledgerAtDispatch: existsSync(LEDGER) ? ledger() : undefined };
      seen.push(entry);
      behaviour(req, res, entry.body);
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = (upstream.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise((r) => upstream?.close(r)); });
beforeEach(() => {
  rmSync(DIR, { recursive: true, force: true }); mkdirSync(DIR, { recursive: true });
  seen = [];
  behaviour = (_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(okStream({ input_tokens: 1000, cache_creation_input_tokens: 500, cache_read_input_tokens: 200 }, 300)); };
});
afterEach(async () => { await proxy?.close(); proxy = undefined; });

describe('price table', () => {
  it('the proxy copy equals aiCostMicroUsd for every priced model, both tiers, and the reserve formula', () => {
    expect(Object.keys(mod.PRICES).sort()).toEqual([...AI_PRICED_MODELS].sort());
    const usages = [
      { inputTokens: 0, outputTokens: 4096, cacheReadTokens: 0, cacheWriteTokens: 80_000 }, { inputTokens: 1000, outputTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 500 },
      { inputTokens: 90_000, outputTokens: 10, cacheReadTokens: 9_000, cacheWriteTokens: 2_000 }, { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 123_457, outputTokens: 7_777, cacheReadTokens: 3, cacheWriteTokens: 9 }, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    for (const model of AI_PRICED_MODELS) for (const u of usages) expect(mod.costMicroUsd(model, u), `${model} ${JSON.stringify(u)}`).toBe(Number(aiCostMicroUsd(model, u)));
    for (const model of AI_PRICED_MODELS) for (const t of [1, 1024, 4096, 16_000]) {
      expect(mod.reserveFor(model, t)).toBe(Number(aiCostMicroUsd(model, { inputTokens: 0, outputTokens: t, cacheReadTokens: 0, cacheWriteTokens: 80_000 })));
    }
    expect(() => mod.costMicroUsd('claude-unknown', usages[0]!)).toThrow();
  });
});

describe('test-only upstream override', () => {
  it('is refused without the test flag and for any non-127.0.0.1 host; live default is api.anthropic.com', async () => {
    const base = { ledgerPath: LEDGER, caps: { http: 1, usd: 1 }, logPath: LOG, port: 0 };
    await expect(mod.startProxy({ ...base, upstream: 'http://127.0.0.1:1' })).rejects.toThrow(/test-only/);
    await expect(mod.startProxy({ ...base, testMode: true, upstream: 'https://api.anthropic.com.evil.test' })).rejects.toThrow(/test-only/);
    await expect(mod.startProxy({ ...base, testMode: true, upstream: 'http://localhost:1' })).rejects.toThrow(/test-only/);
    await expect(mod.startProxy({ ...base, testMode: true, upstream: 'http://10.0.0.1:1' })).rejects.toThrow(/test-only/);
    await expect(mod.startProxy({ ...base, caps: { http: 0, usd: 0 } })).rejects.toThrow(/positive caps/);
    const live = await mod.startProxy({ ...base, upstream: 'https://api.anthropic.com' });
    await live.close();
    expect(readFileSync(LOG, 'utf8')).toContain('"upstream":"https://api.anthropic.com"');
  });
});

describe('ledger proxy', () => {
  it('reserves before dispatch (http++ and unaccounted += reserve, saved) and settles actual from SSE usage; the stream is passed through unchanged', async () => {
    await startProxy();
    const reserve = Number(aiCostMicroUsd(MODEL, { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 80_000 }));
    const res = await post('/v1/messages', gen());
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toBe(okStream({ input_tokens: 1000, cache_creation_input_tokens: 500, cache_read_input_tokens: 200 }, 300));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers['x-api-key']).toBe(SECRET);
    expect(seen[0]!.ledgerAtDispatch).toMatchObject({ http: 1, actualMicroUsd: 0, unaccountedMicroUsd: reserve });
    const actual = Number(aiCostMicroUsd(MODEL, { inputTokens: 1000, outputTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 500 }));
    const l = ledger();
    expect(l).toMatchObject({ http: 1, actualMicroUsd: actual, unaccountedMicroUsd: 0 });
    expect(l.entries).toHaveLength(1);
    expect(l.entries[0]).toMatchObject({ phase: 'browser', key: 'browser', http: 1, actualMicroUsd: actual, reservedMicroUsd: reserve });
    expect(existsSync(`${LEDGER}.lock`)).toBe(false);
    expect(existsSync(`${LEDGER}.next`)).toBe(false);
  });

  it('settles from a JSON (non-stream) usage object and counts count_tokens as http with no reserve', async () => {
    await startProxy();
    behaviour = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(req.url === '/v1/messages/count_tokens' ? { input_tokens: 42 } : { id: 'm', usage: { input_tokens: 10, output_tokens: 20 } })); };
    expect((await post('/v1/messages/count_tokens', gen(false))).status).toBe(200);
    expect(seen[0]!.ledgerAtDispatch).toMatchObject({ http: 1, unaccountedMicroUsd: 0 });
    expect((await post('/v1/messages', gen(false, 500))).status).toBe(200);
    const l = ledger();
    expect(l).toMatchObject({ http: 2, unaccountedMicroUsd: 0, actualMicroUsd: Number(aiCostMicroUsd(MODEL, { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 })) });
    expect(l.entries.map((e) => e.reservedMicroUsd)).toEqual([0, Number(aiCostMicroUsd(MODEL, { inputTokens: 0, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 80_000 }))]);
  });

  it('refuses at the HTTP cap without forwarding, with the cap message and an unchanged ledger', async () => {
    write({ http: 5 });
    await startProxy({ caps: { http: 5, usd: 2 } });
    const res = await post('/v1/messages', gen());
    const body = await res.json() as { error: { message: string } };
    expect(res.status).toBe(529);
    expect(body.error.message).toContain('S34 cumulative provider cap');
    expect((await post('/v1/messages/count_tokens', gen(false))).status).toBe(529);
    expect(seen).toHaveLength(0);
    expect(ledger()).toMatchObject({ http: 5, actualMicroUsd: 0, unaccountedMicroUsd: 0, entries: [] });
  });

  it('refuses when actual + unaccounted + reserve would exceed the USD cap, without forwarding; a cheaper request that still fits goes through', async () => {
    const reserve = Number(aiCostMicroUsd(MODEL, { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 80_000 }));
    write({ http: 3, actualMicroUsd: 1_000_000, unaccountedMicroUsd: 1_000_000 - reserve + 1 });
    await startProxy({ caps: { http: 200, usd: 2 } });
    const res = await post('/v1/messages', gen());
    expect(res.status).toBe(529);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('S34 cumulative provider cap');
    expect(seen).toHaveLength(0);
    expect(ledger()).toMatchObject({ http: 3, actualMicroUsd: 1_000_000, unaccountedMicroUsd: 1_000_000 - reserve + 1 });
    write({ http: 3, actualMicroUsd: 1_000_000, unaccountedMicroUsd: 1_000_000 - reserve }); // exactly at the cap is allowed (strictly greater refuses)
    expect((await post('/v1/messages', gen())).status).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it('refuses unknown paths, methods and unpriced models without forwarding', async () => {
    await startProxy();
    for (const path of ['/v1/models', '/v1/messages/batches', '/v1/complete', '/', '/v1/messages/count_tokens/x', '/v1/files']) expect((await post(path, gen())).status, path).toBe(403);
    expect((await fetch(`http://127.0.0.1:${proxy!.port}/v1/messages`, { method: 'GET' })).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${proxy!.port}/v1/messages`, { method: 'DELETE' })).status).toBe(403);
    expect((await post('/v1/messages', { ...gen(), model: 'claude-not-priced' })).status).toBe(529);
    expect((await post('/v1/messages', { model: MODEL, stream: true })).status).toBe(529);
    expect(seen).toHaveLength(0);
    expect(existsSync(LEDGER) ? ledger().http : 0).toBe(0);
  });

  it('respects a held lock: nothing is dispatched while a foreign lock exists, and it proceeds once the lock is released; the foreign lock is never removed', async () => {
    await startProxy();
    writeFileSync(`${LEDGER}.lock`, '');
    const refused = await post('/v1/messages', gen());
    expect(refused.status).toBe(529);
    expect(seen).toHaveLength(0);
    expect(existsSync(`${LEDGER}.lock`)).toBe(true);
    setTimeout(() => rmSync(`${LEDGER}.lock`), 120);
    expect((await post('/v1/messages', gen())).status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(ledger().http).toBe(1);
    expect(existsSync(`${LEDGER}.lock`)).toBe(false);
  });

  it('keeps the whole reservation as unaccounted when the upstream stream is cut before usage is complete', async () => {
    await startProxy();
    behaviour = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse([['message_start', { type: 'message_start', message: { id: 'm', usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }]]));
      setTimeout(() => res.destroy(), 30);
    };
    const reserve = Number(aiCostMicroUsd(MODEL, { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 80_000 }));
    const res = await post('/v1/messages', gen());
    await res.text().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect(ledger()).toMatchObject({ http: 1, actualMicroUsd: 0, unaccountedMicroUsd: reserve });
    expect(ledger().entries[0]).toMatchObject({ phase: 'browser', actualMicroUsd: 0, reservedMicroUsd: reserve });
    expect(existsSync(`${LEDGER}.lock`)).toBe(false);
  });

  it('keeps the reservation when the client aborts mid-stream, and on an upstream SSE error event or an upstream error status', async () => {
    await startProxy();
    behaviour = (_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(sse([['message_start', { type: 'message_start', message: { id: 'm', usage: { input_tokens: 5 } } }]])); };
    const reserve = Number(aiCostMicroUsd(MODEL, { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 80_000 }));
    const controller = new AbortController();
    const res = await post('/v1/messages', gen(), { signal: controller.signal });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect(ledger()).toMatchObject({ http: 1, actualMicroUsd: 0, unaccountedMicroUsd: reserve });

    behaviour = (_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse([['message_start', { type: 'message_start', message: { id: 'm', usage: { input_tokens: 5 } } }], ['error', { type: 'error', error: { type: 'overloaded_error', message: 'x' } }]])); };
    await (await post('/v1/messages', gen())).text();
    expect(ledger()).toMatchObject({ http: 2, actualMicroUsd: 0, unaccountedMicroUsd: reserve * 2 });

    behaviour = (_req, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"type":"api_error","message":"x"}}'); };
    expect((await post('/v1/messages', gen())).status).toBe(500);
    expect(ledger()).toMatchObject({ http: 3, actualMicroUsd: 0, unaccountedMicroUsd: reserve * 3 });
    expect(ledger().entries).toHaveLength(3);
  });

  it('never follows or forwards an upstream redirect', async () => {
    await startProxy();
    behaviour = (_req, res) => { res.writeHead(302, { location: 'https://evil.test/steal' }); res.end(); };
    const res = await post('/v1/messages', gen());
    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
    expect(seen).toHaveLength(1);
    expect(ledger().unaccountedMicroUsd).toBeGreaterThan(0);
  });

  it('serialises concurrent requests through the lock (no lost update) and logs no headers, keys or bodies', async () => {
    await startProxy({ lockWaitMs: 3000 });
    const results = await Promise.all(Array.from({ length: 8 }, () => post('/v1/messages', gen()).then((r) => r.text().then(() => r.status))));
    expect(results).toEqual(Array(8).fill(200));
    const actual = Number(aiCostMicroUsd(MODEL, { inputTokens: 1000, outputTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 500 }));
    expect(ledger()).toMatchObject({ http: 8, actualMicroUsd: actual * 8, unaccountedMicroUsd: 0 });
    const log = readFileSync(LOG, 'utf8');
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain('PRIVATE-PROMPT-SENTINEL');
    expect(log).not.toMatch(/x-api-key|authorization/i);
    const rows = log.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(rows.filter((r) => r.path === '/v1/messages' && r.status === 200)).toHaveLength(8);
    expect(rows.at(-1)).toMatchObject({ reservedMicroUsd: expect.any(Number), actualMicroUsd: actual, ledger: { http: 8, unaccountedMicroUsd: 0 } });
  });
});
