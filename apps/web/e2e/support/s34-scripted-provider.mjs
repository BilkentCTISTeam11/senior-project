#!/usr/bin/env node
// S3.4 OFFLINE scripted Anthropic Messages provider: the upstream of s34-ledger-proxy.mjs when s34-live-browser.spec.ts is rehearsed without a real
// provider. Derived from s33-scripted-provider.mjs (same protocol, binds 127.0.0.1 only, never forwards, never needs a real key); the script differs:
// it answers the two S3.4 live turns, with deliberately varied usage numbers (input / cache write / cache read / output) so the ledger settles non-trivially.
//
//   S34_PROVIDER_PORT=8931 S34_PROVIDER_LOG=/tmp/renoda-s3-4/browser/scripted/provider.jsonl node s34-scripted-provider.mjs
//
//   T1 "...30 cm kuzeye ... 30 cm kuzeye ... kanepe ... kalsın"  r0 propose_rearrange with ACTIONS_EXCLUSIVE (tool error)  r1 the planner retry: 2 actions + keepTargets sofa  r2 text
//   T2 "...sehpayı ve TV ünitesini 10 cm geri al (güneye)"  r0 get_my_design  r1 propose_rearrange plan: table and TV unit 10 cm south  r2 text
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname } from 'node:path';

const PORT = Number(process.env.S34_PROVIDER_PORT ?? 8931);
const LOG = process.env.S34_PROVIDER_LOG ?? '/tmp/renoda-s3-4/browser/scripted/provider.jsonl';
const BODIES = process.env.S34_PROVIDER_BODIES ?? `${dirname(LOG)}/provider-bodies`;
mkdirSync(dirname(LOG), { recursive: true });
mkdirSync(BODIES, { recursive: true });
writeFileSync(LOG, '');

const log = (entry) => appendFileSync(LOG, `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`);
const disp = (direction, distanceM) => ({ kind: 'displacement', direction, frame: 'world', distanceM });
const TABLE = { category: 'sehpa', selector: 'only' };
const TV_UNIT = { category: 'tv-unitesi', selector: 'only' };
const SOFA = { category: 'kanepe', selector: 'only' };
const plan = (a, b, keep = true) => ({
  note: 'Sehpa ve TV unitesi hareketi',
  ...(keep ? { keepTargets: [SOFA] } : {}),
  actions: [
    { target: TABLE, mode: 'move', destination: [disp(a[0], a[1])] },
    { target: TV_UNIT, mode: 'move', destination: [disp(b[0], b[1])] },
  ],
});

const textOf = (message) => (Array.isArray(message.content) ? message.content : [])
  .filter((block) => block.type === 'text').map((block) => block.text).join('\n');
const resultsOf = (message) => (Array.isArray(message.content) ? message.content : []).filter((block) => block.type === 'tool_result');
const contentString = (block) => (typeof block.content === 'string' ? block.content : JSON.stringify(block.content));

/** The turn = the last user message that carries text; its round = the number of tool_result messages after it. */
function situation(body) {
  const messages = body.messages ?? [];
  let index = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user' && textOf(messages[i]).trim()) { index = i; break; }
  if (index < 0) return undefined;
  const results = messages.slice(index + 1).flatMap(resultsOf);
  return { userText: textOf(messages[index]), results };
}

const TURNS = [
  {
    id: 'T1', match: /kuzeye[\s\S]*kuzeye[\s\S]*kanepe/i,
    rounds: [
      (ctx) => ({ tool: 'propose_rearrange', input: { designId: ctx.designId, ...plan(['north', 0.3], ['north', 0.3]), moveTargets: [TABLE, TV_UNIT], destination: [disp('north', 0.3)] } }),
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last?.is_error || !contentString(last).includes('ACTIONS_EXCLUSIVE')) return { fail: 'T1 round 1 expects the ACTIONS_EXCLUSIVE tool error as the last tool_result' };
        if (!ctx.retryHint) return { fail: 'T1 round 1 expects the TOOL_RETRY system block of the one planner retry' };
        return { tool: 'propose_rearrange', input: { designId: ctx.designId, ...plan(['north', 0.3], ['north', 0.3]) } };
      },
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last || last.is_error || !contentString(last).includes('placement')) return { fail: 'T1 round 2 expects the card tool_result (no error)' };
        return { text: 'Hareket kartini hazirladim: sehpa ve TV unitesi 30 cm kuzeye, kanepe yerinde kalir.' };
      },
    ],
  },
  {
    id: 'T2', match: /ünitesini 10 cm geri/i,
    rounds: [
      (ctx) => ({ tool: 'get_my_design', input: { designId: ctx.designId } }),
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last || last.is_error || !contentString(last).includes('lastApplied')) return { fail: 'T2 round 1 expects get_my_design with interaction.lastApplied (the previous applied movement)' };
        return { tool: 'propose_rearrange', input: { designId: ctx.designId, ...plan(['south', 0.1], ['south', 0.1], false) } };
      },
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last || last.is_error || !contentString(last).includes('placement')) return { fail: 'T2 round 2 expects the card tool_result (no error)' };
        return { text: 'Sehpa ve TV unitesini 10 cm geri (guneye) aldim.' };
      },
    ],
  },
];

/** The S3.2 semantic verifier call (output_config.format json_schema): answers the extraction the user's own words imply, bound to the scene item ids it was sent. */
const idOf = (items, category) => items.find((item) => item.category === category)?.itemId;
const EXTRACTIONS = [
  { id: 'T1', match: /kuzeye[\s\S]*kuzeye[\s\S]*kanepe/i, build: (text, items) => ({
    moves: [
      { targetId: idOf(items, 'sehpa'), mode: 'move', quote: 'Sehpayı 30 cm kuzeye al', clauses: [{ destination: { kind: 'displacement', direction: 'north', distanceM: 0.3 }, quote: '30 cm kuzeye' }] },
      { targetId: idOf(items, 'tv-unitesi'), mode: 'move', quote: 'TV ünitesini de 30 cm kuzeye al', clauses: [{ destination: { kind: 'displacement', direction: 'north', distanceM: 0.3 }, quote: '30 cm kuzeye' }] },
    ],
    keep: [{ targetId: idOf(items, 'kanepe'), quote: 'kanepe olduğu yerde kalsın' }], prohibitions: [], residuals: [], unknowns: [],
  }) },
  { id: 'T2', match: /ünitesini 10 cm geri/i, build: (text, items) => ({
    moves: [
      { targetId: idOf(items, 'sehpa'), mode: 'move', quote: 'sehpayı ve TV ünitesini 10 cm geri al', clauses: [{ destination: { kind: 'displacement', direction: 'south', distanceM: 0.1 }, quote: '10 cm geri' }] },
      { targetId: idOf(items, 'tv-unitesi'), mode: 'move', quote: 'sehpayı ve TV ünitesini 10 cm geri al', clauses: [{ destination: { kind: 'displacement', direction: 'south', distanceM: 0.1 }, quote: '10 cm geri' }] },
    ],
    keep: [], prohibitions: [], residuals: [], unknowns: [],
  }) },
];
const extractionOf = (body) => {
  let parsed; try { parsed = JSON.parse(body.messages?.[0]?.content?.[0]?.text ?? ''); } catch { return undefined; }
  const userText = parsed?.userText; const items = parsed?.scene?.items ?? [];
  const turn = EXTRACTIONS.find((candidate) => candidate.match.test(userText ?? ''));
  return { userText, items, turn };
};

let seq = 0;
const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

function stream(res, model, step, seqId) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const id = `msg_s34_${seqId}`;
  const usage = { input_tokens: 900 + (seqId % 5) * 100, output_tokens: 1, cache_creation_input_tokens: seqId % 2 ? 4200 : 0, cache_read_input_tokens: seqId % 2 ? 0 : 4200 };
  sse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } });
  if (step.tool) {
    const toolId = `toolu_s34_${seqId}`;
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: toolId, name: step.tool, input: {} } });
    const json = JSON.stringify(step.input);
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json.slice(0, 40) } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json.slice(40) } });
  } else {
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: step.text } });
  }
  sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
  sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 60 + seqId } });
  sse(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

const reject = (res, entry, why) => {
  log({ ...entry, status: 500, unexpected: why });
  res.writeHead(500, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `s34 scripted provider: ${why}` } }));
};

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0];
    const entry = { seq: ++seq, method: req.method, path };
    if (req.method === 'GET' && path === '/__s34/health') { res.writeHead(200); return res.end('ok'); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return reject(res, entry, 'body is not JSON'); }
    if (req.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(path)) return reject(res, entry, `unexpected endpoint ${req.method} ${path}`);
    if (body.output_config?.format?.type === 'json_schema') {
      const ex = extractionOf(body);
      Object.assign(entry, { model: body.model, stream: body.stream === true, turn: ex?.turn?.id ?? null, kind: 'semantic-extraction' });
      writeFileSync(`${BODIES}/${String(entry.seq).padStart(3, '0')}-${path.split('/').pop()}.json`, JSON.stringify(body));
      if (!ex?.turn) return reject(res, entry, 'semantic extraction for a turn that is not in the script');
      if (path === '/v1/messages/count_tokens') { log({ ...entry, status: 200 }); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ input_tokens: 2400 })); }
      const answer = ex.turn.build(ex.userText, ex.items);
      if (!answer) return reject(res, entry, `no extraction scripted for ${ex.turn.id}`);
      log({ ...entry, status: 200, reply: { extraction: true } });
      return stream(res, body.model, { text: JSON.stringify(answer) }, entry.seq);
    }
    const system = JSON.stringify(body.system ?? '');
    const designId = /Verified open design context: ([0-9a-f-]{36})/.exec(system)?.[1];
    const retryBlock = (Array.isArray(body.system) ? body.system : []).some((b) => typeof b.text === 'string' && b.text.startsWith('Repair the propose_rearrange call once'));
    const sit = situation(body);
    const turn = sit ? TURNS.find((candidate) => candidate.match.test(sit.userText)) : undefined;
    const round = sit?.results.length ?? -1;
    Object.assign(entry, { model: body.model, stream: body.stream === true, turn: turn?.id ?? null, round,
      toolResults: sit?.results.map((r) => ({ isError: r.is_error === true, error: /"error":\s*"([A-Z_]+)"/.exec(contentString(r))?.[1] ?? null })) ?? [],
      userText: sit?.userText.slice(0, 160), tools: (body.tools ?? []).map((t) => t.name), messageCount: (body.messages ?? []).length });
    writeFileSync(`${BODIES}/${String(entry.seq).padStart(3, '0')}-${path.split('/').pop()}.json`, JSON.stringify(body));
    if (path === '/v1/messages/count_tokens') {
      if (!turn) return reject(res, entry, 'count_tokens for a turn that is not in the script');
      log({ ...entry, status: 200 });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: 1200 }));
    }
    if (body.stream !== true) return reject(res, entry, 'non-streaming /v1/messages is not scripted');
    if (!turn) return reject(res, entry, `no scripted turn matches the user text (${sit?.userText.slice(0, 80)})`);
    const makeStep = turn.rounds[round];
    if (!makeStep) return reject(res, entry, `turn ${turn.id} has no round ${round}`);
    const step = makeStep({ results: sit.results, designId, retryHint: retryBlock });
    entry.retryHint = retryBlock;
    if (step.fail) return reject(res, entry, step.fail);
    log({ ...entry, status: 200, reply: step.tool ? { tool_use: step.tool } : { text: true } });
    stream(res, body.model, step, entry.seq);
  });
});
server.listen(PORT, '127.0.0.1', () => console.log(`s34 scripted provider on http://127.0.0.1:${PORT} log=${LOG}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
