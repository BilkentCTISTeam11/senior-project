#!/usr/bin/env node
// S3.4 cumulative-ledger provider proxy. A 127.0.0.1 HTTP proxy used as the isolated API's AI_BASE_URL during the live browser run, so every
// provider request (messages, count_tokens, retries, routing) is accounted in THE SAME ledger file as the paid A+B evaluation
// (apps/api/test/live/s32-ledger.ts): same JSON shape, same cross-process lock protocol (`<ledger>.lock`, O_EXCL 'wx'), same reserve formula
// (aiCostMicroUsd(model, {inputTokens:0, outputTokens:max_tokens, cacheReadTokens:0, cacheWriteTokens:80000})), same refusal rule.
//
//   S34_PROXY_LEDGER=/tmp/renoda-s3-4/live/provider-ledger-ab.json S34_PROXY_CAP_HTTP=200 S34_PROXY_CAP_USD=2 node s34-ledger-proxy.mjs
//
// Env: S34_PROXY_LEDGER (required), S34_PROXY_CAP_HTTP and S34_PROXY_CAP_USD (required, no defaults), S34_PROXY_PORT (default 8921),
//      S34_PROXY_LOG (default /tmp/renoda-s3-4/browser/proxy.log), S34_PROXY_KEY (ledger entry key, default 'browser'),
//      TEST ONLY: S34_PROXY_TEST_MODE=1 together with S34_PROXY_UPSTREAM=http://127.0.0.1:<port> sends to a local fake instead of the provider.
// Never logs headers, keys or bodies. Only POST /v1/messages and POST /v1/messages/count_tokens; no redirect is ever followed or passed on.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const USD = 1_000_000;
const LIVE_UPSTREAM = 'https://api.anthropic.com';
const MAX_BODY = 8 * 1024 * 1024;
const LOCK_WAIT_MS = 5_000;
const ALLOWED = new Set(['/v1/messages', '/v1/messages/count_tokens']);

// Copy of apps/api/src/ai/ai-pricing.ts AI_PRICES (thousandths of a micro-USD per token). s34-ledger-proxy.spec.ts asserts equality with aiCostMicroUsd.
export const PRICES = {
  'claude-haiku-5-5': { short: [100n, 500n, 125n, 10n], long: [500n, 2500n, 625n, 50n] },
  'claude-opus-5-5': { short: [4000n, 20000n, 5000n, 200n], long: [4000n, 20000n, 5000n, 200n] },
  'claude-sonnet-5-5': { short: [2000n, 10000n, 2500n, 200n], long: [2000n, 10000n, 2500n, 200n] }, // [input, output, cacheWrite, cacheRead]
  'claude-opus-5-6': { short: [4000n, 20000n, 5000n, 200n], long: [4000n, 20000n, 5000n, 200n] },
  'claude-sonnet-5-6': { short: [2000n, 10000n, 2500n, 100n], long: [2000n, 10000n, 2500n, 100n] },
};
export function costMicroUsd(model, u) {
  if (typeof model !== 'string' || !Object.hasOwn(PRICES, model)) throw new Error('S34 unpriced model');
  for (const v of Object.values(u)) if (!Number.isSafeInteger(v) || v < 0) throw new Error('S34 invalid usage');
  const prompt = BigInt(u.inputTokens) + BigInt(u.cacheReadTokens) + BigInt(u.cacheWriteTokens);
  const [input, output, cacheWrite, cacheRead] = PRICES[model][prompt > 100_000n ? 'long' : 'short'];
  const total = BigInt(u.inputTokens) * input + BigInt(u.outputTokens) * output + BigInt(u.cacheWriteTokens) * cacheWrite + BigInt(u.cacheReadTokens) * cacheRead;
  return Number((total + 999n) / 1000n);
}
export const reserveFor = (model, maxTokens) => costMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: 80_000 });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Same lock protocol as withS32Ledger (O_EXCL on `<path>.lock`), but waits a bounded time instead of failing at once. Never breaks a foreign lock. */
async function withLock(path, fn, waitMs = LOCK_WAIT_MS) {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  let fd;
  for (;;) {
    try { fd = openSync(lock, 'wx', 0o600); break; } catch (error) {
      if (error?.code !== 'EEXIST' || Date.now() > deadline) throw new Error('S34 ledger lock unavailable', { cause: error });
      await sleep(20);
    }
  }
  try { return fn(); } finally { closeSync(fd); unlinkSync(lock); }
}
function load(path) {
  const ledger = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { http: 0, actualMicroUsd: 0, unaccountedMicroUsd: 0, entries: [] };
  if (!Number.isSafeInteger(ledger.http) || !Number.isSafeInteger(ledger.actualMicroUsd) || !Number.isSafeInteger(ledger.unaccountedMicroUsd)
      || Math.min(ledger.http, ledger.actualMicroUsd, ledger.unaccountedMicroUsd) < 0 || !Array.isArray(ledger.entries)) throw new Error('S34 ledger invalid');
  return ledger;
}
function save(path, ledger) { writeFileSync(`${path}.next`, JSON.stringify(ledger, null, 2), { mode: 0o600 }); renameSync(`${path}.next`, path); }

/** Usage parser for the Anthropic response: SSE (message_start + message_delta) or a JSON message. Returns undefined unless complete. */
export class UsageReader {
  constructor(stream) { this.stream = stream; this.buf = ''; this.start = undefined; this.outputTokens = undefined; this.error = false; this.text = ''; }
  push(chunk) {
    if (!this.stream) { if (this.text.length < MAX_BODY) this.text += chunk.toString('utf8'); return; }
    this.buf += chunk.toString('utf8').replaceAll('\r\n', '\n');
    let at;
    while ((at = this.buf.indexOf('\n\n')) >= 0) { this.event(this.buf.slice(0, at)); this.buf = this.buf.slice(at + 2); }
    if (this.buf.length > MAX_BODY) this.buf = '';
  }
  event(block) {
    const name = /^event: ?(.+)$/m.exec(block)?.[1];
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (name === 'error') this.error = true;
    let parsed; try { parsed = data ? JSON.parse(data) : undefined; } catch { return; }
    if (parsed?.type === 'error') this.error = true;
    if (parsed?.type === 'message_start') this.start = parsed.message?.usage;
    if (parsed?.type === 'message_delta' && Number.isSafeInteger(parsed.usage?.output_tokens)) this.outputTokens = parsed.usage.output_tokens;
  }
  usage() {
    if (this.stream) {
      if (this.buf.trim()) this.event(this.buf);
      if (this.error || !this.start || this.outputTokens === undefined) return undefined;
      return this.normalise({ ...this.start, output_tokens: this.outputTokens });
    }
    try { const body = JSON.parse(this.text); return body?.usage ? this.normalise(body.usage) : undefined; } catch { return undefined; }
  }
  normalise(u) {
    const out = { inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0 };
    return Object.values(out).every((v) => Number.isSafeInteger(v) && v >= 0) ? out : undefined;
  }
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length', 'accept-encoding']);

/** Starts the proxy. Returns { server, port, close }. `testMode` + `upstream` (127.0.0.1 only) are for offline tests; live is always api.anthropic.com. */
export async function startProxy(opts) {
  const { ledgerPath, caps, logPath, port = 8921, key = 'browser', testMode = false, lockWaitMs = LOCK_WAIT_MS } = opts;
  const lockedBy = (fn) => withLock(ledgerPath, fn, lockWaitMs);
  if (!ledgerPath || !Number.isSafeInteger(caps?.http) || caps.http <= 0 || !(caps?.usd > 0)) throw new Error('S34 proxy needs ledgerPath and positive caps');
  let upstream = new URL(LIVE_UPSTREAM);
  if (opts.upstream && opts.upstream !== LIVE_UPSTREAM) {
    const url = new URL(opts.upstream);
    if (!testMode || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('S34 upstream override is test-only and must be http://127.0.0.1');
    upstream = url;
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  const log = (o) => appendFileSync(logPath, `${JSON.stringify({ t: new Date().toISOString(), ...o })}\n`);
  const refuse = (res, status, type, message, extra) => {
    log({ ...extra, status, refused: true });
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type, message } }));
  };

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? '').split('?')[0];
    const base = { method: req.method, path: pathname };
    if (req.method !== 'POST' || !ALLOWED.has(pathname)) { req.resume(); return refuse(res, 403, 'permission_error', 'S34 proxy: endpoint not allowed', base); }
    const chunks = []; let size = 0; let tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) tooBig = true; else chunks.push(c); });
    req.on('error', () => undefined);
    req.on('end', () => {
      if (tooBig) return refuse(res, 413, 'request_too_large', 'S34 proxy: body too large', base);
      void handle(Buffer.concat(chunks), req, res, base, pathname).catch(() => { if (!res.headersSent) refuse(res, 529, 'overloaded_error', 'S34 cumulative provider cap: proxy failure, nothing dispatched', base); else res.destroy(); });
    });
  });

  async function handle(body, req, res, base, pathname) {
    const isGeneration = pathname === '/v1/messages';
    let model; let maxTokens; let stream = false;
    try {
      const parsed = JSON.parse(body.toString('utf8'));
      model = parsed.model; maxTokens = parsed.max_tokens; stream = parsed.stream === true;
    } catch { return refuse(res, 400, 'invalid_request_error', 'S34 proxy: body is not JSON', base); }
    let reserve = 0;
    if (isGeneration) {
      try { if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new Error('max_tokens'); reserve = reserveFor(model, maxTokens); } catch {
        return refuse(res, 529, 'overloaded_error', 'S34 cumulative provider cap: unpriced model or missing max_tokens, nothing dispatched', base);
      }
    }
    // Reserve under the lock; nothing is forwarded unless the reservation was saved.
    let totals;
    try {
      totals = await lockedBy(() => {
        const ledger = load(ledgerPath);
        if (ledger.http >= caps.http || ledger.actualMicroUsd + ledger.unaccountedMicroUsd + reserve > caps.usd * USD) return { refused: true, ledger };
        ledger.http++; ledger.unaccountedMicroUsd += reserve; save(ledgerPath, ledger);
        return { refused: false, ledger, http: ledger.http };
      });
    } catch (error) { return refuse(res, 529, 'overloaded_error', `S34 cumulative provider cap: ${error.message}, nothing dispatched`, base); }
    if (totals.refused) {
      const l = totals.ledger;
      return refuse(res, 529, 'overloaded_error', 'S34 cumulative provider cap: refused before dispatch', { ...base, reservedMicroUsd: reserve, ledger: { http: l.http, actualMicroUsd: l.actualMicroUsd, unaccountedMicroUsd: l.unaccountedMicroUsd } });
    }
    const started = performance.now();
    const reader = new UsageReader(stream);
    let settled = false; let upstreamStatus; let completed = false;
    const settle = async () => {
      if (settled) return; settled = true;
      let usage; let actual = 0;
      if (completed && upstreamStatus >= 200 && upstreamStatus < 300 && isGeneration) { usage = reader.usage(); if (usage) { try { actual = costMicroUsd(model, usage); } catch { usage = undefined; } } }
      const known = isGeneration ? Boolean(usage) : completed;
      try {
        const final = await lockedBy(() => {
          const ledger = load(ledgerPath);
          if (known) { ledger.actualMicroUsd += actual; ledger.unaccountedMicroUsd = Math.max(0, ledger.unaccountedMicroUsd - reserve); }
          ledger.entries.push({ phase: 'browser', key, http: 1, actualMicroUsd: actual, reservedMicroUsd: reserve, ms: Math.round(performance.now() - started) });
          save(ledgerPath, ledger);
          return ledger;
        });
        log({ ...base, status: upstreamStatus ?? 'aborted', stream, reservedMicroUsd: reserve, actualMicroUsd: actual, kept: !known ? reserve : 0, ledger: { http: final.http, actualMicroUsd: final.actualMicroUsd, unaccountedMicroUsd: final.unaccountedMicroUsd } });
      } catch { log({ ...base, status: upstreamStatus ?? 'aborted', settleFailed: true, reservedMicroUsd: reserve }); }
    };

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!HOP.has(name)) headers[name] = value;
    headers['content-length'] = String(body.length);
    headers['accept-encoding'] = 'identity';
    const transport = upstream.protocol === 'https:' ? https : http;
    const up = transport.request({ host: upstream.hostname, port: upstream.port || (upstream.protocol === 'https:' ? 443 : 80), method: 'POST', path: req.url, headers: { ...headers, host: upstream.host } }, (ur) => {
      upstreamStatus = ur.statusCode;
      if (upstreamStatus >= 300 && upstreamStatus < 400) { ur.resume(); ur.on('end', () => { completed = false; void settle(); }); if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'S34 proxy: upstream redirect refused' } })); } return; }
      const out = {};
      for (const [name, value] of Object.entries(ur.headers)) if (!HOP.has(name) || name === 'content-length') out[name] = value;
      res.writeHead(upstreamStatus, out);
      ur.on('data', (chunk) => { reader.push(chunk); res.write(chunk); });
      // Settle (ledger final) before the client sees the end of the response, so the next request or a ledger read is deterministic.
      ur.on('end', () => { completed = true; void settle().finally(() => res.end()); });
      ur.on('aborted', () => { void settle(); });
      ur.on('close', () => { void settle(); });
      ur.on('error', () => { res.destroy(); void settle(); });
    });
    up.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'S34 proxy: upstream error' } })); } else res.destroy(); void settle(); });
    // Client went away before the upstream finished: stop the upstream, usage stays unknown => the reservation is kept.
    res.on('close', () => { if (!completed) { up.destroy(); void settle(); } });
    up.end(body);
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const bound = server.address().port;
  log({ started: true, port: bound, caps, upstream: upstream.origin, testMode });
  return { server, port: bound, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const ledgerPath = env.S34_PROXY_LEDGER;
  const caps = { http: Number(env.S34_PROXY_CAP_HTTP), usd: Number(env.S34_PROXY_CAP_USD) };
  if (!ledgerPath || !(caps.http > 0) || !(caps.usd > 0)) { console.error('S34 proxy: S34_PROXY_LEDGER, S34_PROXY_CAP_HTTP and S34_PROXY_CAP_USD are required'); process.exit(2); }
  const testMode = env.S34_PROXY_TEST_MODE === '1';
  const proxy = await startProxy({ ledgerPath, caps, testMode, upstream: env.S34_PROXY_UPSTREAM, port: Number(env.S34_PROXY_PORT ?? 8921), key: env.S34_PROXY_KEY ?? 'browser', logPath: env.S34_PROXY_LOG ?? '/tmp/renoda-s3-4/browser/proxy.log' });
  console.log(`s34 ledger proxy on http://127.0.0.1:${proxy.port} ledger=${ledgerPath} caps=http:${caps.http},usd:${caps.usd} upstream=${testMode && env.S34_PROXY_UPSTREAM ? env.S34_PROXY_UPSTREAM : LIVE_UPSTREAM}`);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => void proxy.close().then(() => process.exit(0)));
}
