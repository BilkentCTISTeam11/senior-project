#!/usr/bin/env node
// S3.3 scripted Anthropic Messages provider (test double). Binds 127.0.0.1 ONLY, never forwards anything, never needs a real key.
// Implements just what apps/api/src/ai/ai.client.ts uses for chat: POST /v1/messages (stream:true, SSE incl. tool_use blocks) and
// POST /v1/messages/count_tokens. Answers from a fixed script keyed by turn (the user's own words) and round (tool_result blocks seen
// after that user message). ANY other request => HTTP 500 + a log line, so the browser test fails loudly.
//
//   S33_PROVIDER_PORT=8911 S33_PROVIDER_LOG=/tmp/renoda-s3-3/browser/provider.jsonl node s33-scripted-provider.mjs
//
// Script (fixture: sehpa = coffee table, tv-unitesi = TV unit, each category has exactly one item):
//   T1 "...30 cm kuzeye ... 30 cm kuzeye ..." (same direction + number stated twice => source-verified attribution)  r0 propose_rearrange with a tool-contract error the normaliser cannot fix (actions AND moveTargets together,
//                                     ACTIONS_EXCLUSIVE; the recorded C04:tr exchange shape is repaired deterministically by AI_TOOL_RECOVERY,
//                                     so it would never reach the planner retry)
//                                  r1 (the one planner retry) corrected structured plan: table and TV unit 0.3 m north
//                                  r2 short text
//   T2 "...doğuya ... 12 m ..."  r0 get_my_design  r1 propose_rearrange (valid plan: table east 0.3 m, TV unit 12 m from the table = partial, needs approval)  r2 short text
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname } from 'node:path';

const PORT = Number(process.env.S33_PROVIDER_PORT ?? 8911);
const LOG = process.env.S33_PROVIDER_LOG ?? '/tmp/renoda-s3-3/browser/provider.jsonl';
const BODIES = process.env.S33_PROVIDER_BODIES ?? `${dirname(LOG)}/provider-bodies`;
mkdirSync(dirname(LOG), { recursive: true });
mkdirSync(BODIES, { recursive: true });
writeFileSync(LOG, '');

const log = (entry) => appendFileSync(LOG, `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`);
const disp = (direction, distanceM) => ({ kind: 'displacement', direction, frame: 'world', distanceM });
const TABLE = { category: 'sehpa', selector: 'only' };
const TV_UNIT = { category: 'tv-unitesi', selector: 'only' };
const plan = (a, b) => ({
  note: 'Sehpa ve TV unitesi hareketi',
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
    id: 'T1', match: /kuzeye[\s\S]*kuzeye/i,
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
        return { text: 'Hareket kartını hazırladım: sehpa ve TV ünitesi 30 cm kuzeye. Onaylarsanız uygulanır.' };
      },
    ],
  },
  {
    id: 'T2', match: /doğuya[\s\S]*12 m/i,
    rounds: [
      (ctx) => ({ tool: 'get_my_design', input: { designId: ctx.designId } }),
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last || last.is_error || !contentString(last).includes('lastApplied')) return { fail: 'T2 round 1 expects get_my_design with interaction.lastApplied (the previous applied movement)' };
        return { tool: 'propose_rearrange', input: {
          designId: ctx.designId,
          note: 'Sehpa doğuya, TV ünitesi sehpadan 12 m uzağa',
          actions: [
            { target: TABLE, mode: 'move', destination: [disp('east', 0.3)] },
            { target: TV_UNIT, mode: 'move', references: [TABLE], destination: [{ kind: 'distance', ref: 'ref1', distanceM: 12 }], dependsOn: [1] },
          ],
        } };
      },
      (ctx) => {
        const last = ctx.results.at(-1);
        if (!last || last.is_error || !contentString(last).includes('placement')) return { fail: 'T2 round 2 expects the card tool_result (no error)' };
        return { text: 'İkinci kartı hazırladım: sehpa 30 cm doğuya; TV ünitesini sehpadan 12 m uzağa koymak bu odaya sığmayabilir.' };
      },
    ],
  },
];

let seq = 0;
const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

function stream(res, model, step, seqId) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const id = `msg_s33_${seqId}`;
  const usage = { input_tokens: 1200, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  sse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } });
  if (step.tool) {
    const toolId = `toolu_s33_${seqId}`;
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: toolId, name: step.tool, input: {} } });
    const json = JSON.stringify(step.input);
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json.slice(0, 40) } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json.slice(40) } });
  } else {
    sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: step.text } });
  }
  sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
  sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 60 } });
  sse(res, 'message_stop', { type: 'message_stop' });
  res.end();
}

const reject = (res, entry, why) => {
  log({ ...entry, status: 500, unexpected: why });
  res.writeHead(500, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `s33 scripted provider: ${why}` } }));
};

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0];
    const entry = { seq: ++seq, method: req.method, path };
    if (req.method === 'GET' && path === '/__s33/health') { res.writeHead(200); return res.end('ok'); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return reject(res, entry, 'body is not JSON'); }
    if (req.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(path)) return reject(res, entry, `unexpected endpoint ${req.method} ${path}`);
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
server.listen(PORT, '127.0.0.1', () => console.log(`s33 scripted provider on http://127.0.0.1:${PORT} log=${LOG}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
