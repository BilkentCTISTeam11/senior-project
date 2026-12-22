#!/usr/bin/env node
// RD local evaluation (owner-approved paid run, 2026-12-16, cap 3 USD). Black-box against the LOCAL API, like the web editor:
//   node --env-file=.env docs/tasks/ai-room-design/run-room-design-eval.mjs <fixture-private.json> <out-dir> "<prompt>" [empty|living] [runs]
// Per run: duplicate the seeded living room (optionally emptied) -> new conversation -> one chat message -> if the reply carries a
// room_design card, POST /ai/propose exactly as the card's "Odayı tasarla" review does (FULL_ROOM, no pins, no move consent).
// Nothing is applied. Spend guard: ai_calls of the eval user; stops before a run when this invocation reaches STOP_USD.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const [fixturePath, outDir, prompt, roomArg = 'empty', runsArg = '1'] = process.argv.slice(2);
if (!fixturePath || !outDir || !prompt) throw Error('usage: run-room-design-eval.mjs <fixture> <outDir> "<prompt>" [empty|living] [runs]');
const STOP_USD = Number(process.env.RD_EVAL_STOP_USD ?? 3);
const API = 'http://localhost:3053/api/v1';
const fx = JSON.parse(readFileSync(fixturePath, 'utf8'));
const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw Error('Unexpected DB');
db.search = '';
const psql = (sql) => { const r = spawnSync('psql', [db.toString(), '-X', '-At', '-F', '\t', '-c', sql], { encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
const spentUsd = () => Number(psql(`select coalesce(sum(cost_micro_usd),0) from ai_calls where user_id='${fx.owner.id}'`)) / 1e6;
mkdirSync(outDir, { recursive: true });

let token = '';
const login = async () => {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: fx.owner.email, password: fx.owner.password }) });
  token = (await r.json()).accessToken;
};
const call = async (path, body, method = 'POST') => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (r.status === 401 && attempt === 0) { await login(); continue; }
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  }
};
const chatTurn = async (conversationId, text, designId) => {
  const r = await fetch(`${API}/chat/conversations/${conversationId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ text, designId }) });
  const raw = await r.text(); const events = [];
  for (const block of raw.split(/\n\n/)) {
    const ev = block.match(/^event: (.+)$/m)?.[1]; const data = block.match(/^data: (.*)$/m)?.[1];
    if (ev) { let d; try { d = JSON.parse(data ?? 'null'); } catch { d = data; } events.push({ event: ev, data: d }); }
  }
  return { status: r.status, events };
};
const answerOf = (events) => { let a = ''; for (const e of events) { if (e.event === 'delta') a += e.data.text; if (e.event === 'notice' && e.data?.code === 'reset_text') a = ''; } return a.trim(); };
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

function describeProducts(ids) {
  if (!ids.length) return new Map();
  const rows = psql(`select p.id, p.name, coalesce(c.slug,''), array_to_string(p.colours,','), array_to_string(p.materials,','), array_to_string(p.style_tags,','), coalesce(p.price::text,'') from products p left join categories c on c.id=p.category_id where p.id in (${ids.map(q).join(',')})`);
  return new Map(rows.split('\n').filter(Boolean).map((l) => { const [id, name, cat, colours, materials, styles, price] = l.split('\t'); return [id, { name, cat, colours, materials, styles, price }]; }));
}

async function run(index) {
  let designId;
  if (roomArg.startsWith('template:')) {
    // A fresh copy of a catalogue room template (e.g. template:living-room, 5.4 x 4.2 m) with an empty design.
    const room = await call('/rooms/from-template', { templateKey: roomArg.slice(9), name: `RD eval ${index}` });
    if (room.status !== 201) return { fatal: `room ${room.status} ${JSON.stringify(room.json).slice(0, 200)}` };
    const created = await call('/designs', { roomId: room.json.id, name: `RD eval ${index}` });
    if (created.status !== 201) return { fatal: `design ${created.status} ${JSON.stringify(created.json).slice(0, 200)}` };
    designId = created.json.id;
  } else {
    const dup = await call(`/designs/${fx.designs.living.designId}/duplicate`, {});
    if (dup.status !== 201) return { fatal: `duplicate ${dup.status}` };
    designId = dup.json.id;
  }
  if (roomArg === 'empty') {
    const d = (await call(`/designs/${designId}`, undefined, 'GET')).json;
    const saved = await call(`/designs/${designId}`, { scene: { ...d.scene, items: [] }, baseVersion: d.version }, 'PUT');
    if (saved.status >= 300) return { designId, fatal: `empty ${saved.status} ${JSON.stringify(saved.json).slice(0, 200)}` };
  }
  const conv = (await call('/chat/conversations', {})).json.id;
  const t0 = Date.now();
  const { status, events } = await chatTurn(conv, prompt, designId);
  const cards = events.filter((e) => e.event === 'placement').map((e) => e.data);
  const turn = { status, ms: Date.now() - t0, tier: events.find((e) => e.event === 'tier')?.data,
    tools: events.filter((e) => e.event === 'tool' && e.data.status !== 'started').map((e) => `${e.data.name}:${e.data.status}`),
    cards: cards.map((c) => ({ kind: c.kind, sub: c.kind, brief: c.brief, style: c.style, budgetMaxTry: c.budgetMaxTry })),
    errors: events.filter((e) => e.event === 'error').map((e) => e.data), answer: answerOf(events) };
  const result = { index, designId, conversationId: conv, prompt, room: roomArg, turn };
  const card = cards.find((c) => c.kind === "room_design");
  if (card) {
    const design = (await call(`/designs/${designId}`, undefined, 'GET')).json;
    const tp = Date.now();
    const res = await call(`/designs/${designId}/ai/propose`, { requestKey: randomUUID(), baseVersion: design.version, brief: card.brief, mode: 'FULL_ROOM', locale: 'tr', scene: design.scene });
    const p = res.json ?? {};
    result.propose = { status: res.status, ms: Date.now() - tp, error: res.status >= 300 ? p : undefined };
    if (res.status < 300) {
      const products = describeProducts([...new Set((p.slots ?? []).map((s) => s.productId).filter(Boolean))]);
      result.propose.summary = p.summary; result.propose.band = p.band; result.propose.warnings = p.warnings; result.propose.unplaced = p.unplaced;
      result.propose.lighting = p.lighting ?? p.scene?.lighting ?? null;
      result.propose.slots = (p.slots ?? []).map((s) => ({ layer: s.layer, category: s.category, status: s.status, target: s.target, price: s.unitPrice, reason: s.rationale?.reason, note: s.rationale?.note, product: s.productId ? products.get(s.productId) ?? { id: s.productId } : null }));
      writeFileSync(`${outDir}/scene-${index}.json`, JSON.stringify(p.scene, null, 1));
    }
  }
  return result;
}

await login();
const runs = Number(runsArg);
const startUsd = spentUsd();
for (let i = 0; i < runs; i++) {
  const spent = spentUsd();
  if (spent - startUsd >= STOP_USD) { console.log(`STOP: spent $${(spent - startUsd).toFixed(3)}`); break; }
  let r; try { r = await run(i); } catch (e) { r = { index: i, fatal: String(e?.stack ?? e) }; }
  r.costUsd = +(spentUsd() - spent).toFixed(4);
  appendFileSync(`${outDir}/results.jsonl`, JSON.stringify(r) + '\n');
  console.log(`run ${i} $${r.costUsd} tools=${r.turn?.tools.join(',')} cards=${r.turn?.cards.map((c) => c.sub).join('+') || '-'} propose=${r.propose?.status ?? '-'} slots=${r.propose?.slots?.length ?? '-'} ${r.fatal ?? ''}`);
  console.log(`  answer: ${(r.turn?.answer ?? '').replace(/\s+/g, ' ').slice(0, 300)}`);
  for (const s of r.propose?.slots ?? []) console.log(`  ${s.layer.padEnd(9)} ${s.category.padEnd(18)} ${s.status.padEnd(8)} ${s.price ?? ''} | ${s.product?.name?.slice(0, 60) ?? '-'} | c:${s.product?.colours ?? ''} m:${s.product?.materials ?? ''} s:${s.product?.styles ?? ''}`);
  if (r.propose?.error) console.log('  propose error', JSON.stringify(r.propose.error).slice(0, 400));
  if (r.propose?.unplaced?.length) console.log('  unplaced', JSON.stringify(r.propose.unplaced).slice(0, 400));
}
console.log(`total this invocation $${(spentUsd() - startUsd).toFixed(4)}`);
