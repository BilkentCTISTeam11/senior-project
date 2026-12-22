// Loopback-only provider double for the exact prompts in the S5.1 runbook.
import http from 'node:http';

const turns = new Map([
  ['Suggest layout alternatives for this room.', 'alternatives'],
  ['Suggest layout alternatives for this room. Keep the sofa where it is. I prefer a symmetric layout.', 'alternatives'],
  ['Move the coffee table 10 cm north.', 'targeted'],
  ['Move the coffee table 10 cm north and move the TV stand 10 cm north.', 'coordinated'],
]);
const send = (res, event, value) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...value })}\n\n`);
let sequence = 0;
const displacement = { kind: 'displacement', distanceM: 0.1, direction: 'north', frame: 'world' };
const target = (category) => ({ category, selector: 'only' });

const server = http.createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  if (req.method === 'GET' && path === '/health') return res.end('ok');
  let body;
  try {
    let data = '';
    for await (const chunk of req) {
      data += chunk;
      if (data.length > 1_000_000) throw new Error('request too large');
    }
    body = JSON.parse(data);
  } catch { res.writeHead(400); return res.end(); }
  const user = body.messages?.findLast((m) => m.role === 'user' && m.content.some(({ type }) => type === 'text'));
  const turn = turns.get(user?.content.find(({ type }) => type === 'text')?.text.trim());
  const id = ++sequence;
  const record = { id, path, turn, tools: body.tools?.map(({ name }) => name) };
  if (req.method !== 'POST' || !turn || !['/v1/messages', '/v1/messages/count_tokens'].includes(path)) {
    console.log(JSON.stringify({ ...record, status: 400 }));
    res.writeHead(400, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Prompt not scripted for this local fixture' } }));
  }
  if (path.endsWith('count_tokens')) {
    console.log(JSON.stringify({ ...record, status: 200 }));
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"input_tokens":600}');
  }
  const followUp = body.messages.slice(body.messages.lastIndexOf(user) + 1).some((m) => m.content.some(({ type }) => type === 'tool_result'));
  const designId = /Verified open design context: ([0-9a-f-]{36})/.exec(JSON.stringify(body.system))?.[1];
  const offered = (name) => body.tools?.some((tool) => tool.name === name);
  let tool;
  let input;
  if (!followUp && turn === 'alternatives' && offered('request_layout_alternatives')) {
    tool = 'request_layout_alternatives';
    const withPreferences = user.content.find(({ type }) => type === 'text').text.includes('Keep the sofa');
    input = { scope: 'whole-room', scopeQuote: 'Suggest layout alternatives for this room.',
      keepTargets: withPreferences ? [{ category: 'kanepe', selector: 'only', quote: 'Keep the sofa where it is.' }] : [],
      unsupported: [], preference: withPreferences ? { balance: 'symmetric', quote: 'I prefer a symmetric layout.' } : null };
  } else if (!followUp && offered('propose_rearrange') && turn === 'targeted') {
    tool = 'propose_rearrange'; input = { designId, note: 'Move the coffee table 10 cm north.', moveTargets: [target('sehpa')], destination: [displacement] };
  } else if (!followUp && offered('propose_rearrange') && turn === 'coordinated') {
    tool = 'propose_rearrange'; input = { designId, note: 'Move the coffee table and TV stand 10 cm north.', actions:
      ['sehpa', 'tv-unitesi'].map((category) => ({ target: target(category), mode: 'move', destination: [displacement] })) };
  }
  const reply = followUp ? 'Review the result below.' : 'This capability is unavailable in this local fixture.';
  console.log(JSON.stringify({ ...record, status: 200, tool, followUp }));
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const usage = { input_tokens: 600, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  send(res, 'message_start', { message: { id: `msg_s51_${id}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
  send(res, 'content_block_start', { index: 0, content_block: tool
    ? { type: 'tool_use', name: tool, id: `toolu_s51_${id}`, input: {} }
    : { type: 'text', text: '' } });
  send(res, 'content_block_delta', { index: 0, delta: tool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(input) }
    : { type: 'text_delta', text: reply } });
  send(res, 'content_block_stop', { index: 0 });
  send(res, 'message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 35 } });
  send(res, 'message_stop', {});
  res.end();
});
server.listen(Number(process.env.S51_PROVIDER_PORT ?? 7151), '127.0.0.1');
