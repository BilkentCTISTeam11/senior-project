#!/usr/bin/env node
// Live AI evaluation runner (owner-approved paid run, 2026-12-07). Black-box: talks to the LOCAL API exactly as the web editor does.
//   node --env-file=.env docs/tasks/live-eval/run-live-eval.mjs <fixture-private.json> <out-dir> [ids,comma,separated]
// Each prompt: duplicate the seeded room -> new conversation -> chat message(s) -> for a move/add card, POST /ai/propose (preview only).
// Nothing is applied, except the first turn of the G (follow-up) group, on its own disposable copy.
// Spend guard: sums ai_calls.cost_micro_usd for the eval user; stops before a prompt when the total reaches STOP_USD.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { PROMPTS } from './prompts-v1.mjs';

const [fixturePath, outDir, only] = process.argv.slice(2);
if (!fixturePath || !outDir) throw Error('usage: run-live-eval.mjs <fixture> <outDir> [ids]');
const STOP_USD = Number(process.env.LIVE_EVAL_STOP_USD ?? 8);
const API = 'http://localhost:3053/api/v1';
const VIEW_HEADING_RAD = Number(process.env.LIVE_EVAL_VIEW_HEADING_RAD ?? Math.PI); // PLAN_HEADING_RAD in apps/web/src/editor/viewHeading.ts
const fx = JSON.parse(readFileSync(fixturePath, 'utf8'));
const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw Error('Unexpected DB');
db.search = '';
const psql = (sql) => { const r = spawnSync('psql', [db.toString(), '-X', '-At', '-c', sql], { encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
const spentUsd = () => Number(psql(`select coalesce(sum(cost_micro_usd),0) from ai_calls where user_id='${fx.owner.id}'`)) / 1e6;

let token = '';
const login = async () => {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: fx.owner.email, password: fx.owner.password }) });
  token = (await r.json()).accessToken;
};
const call = async (path, body, method = 'POST') => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (r.status === 401 && attempt === 0) { await login(); continue; }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  }
};
/** One chat turn over SSE; returns the parsed events. */
const chatTurn = async (conversationId, text, designId, interaction) => {
  const r = await fetch(`${API}/chat/conversations/${conversationId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, designId, ...(interaction ? { interaction } : {}) }) });
  const raw = await r.text();
  const events = [];
  for (const block of raw.split(/\n\n/)) {
    const ev = block.match(/^event: (.+)$/m)?.[1]; const data = block.match(/^data: (.*)$/m)?.[1];
    if (ev) { let d; try { d = JSON.parse(data ?? 'null'); } catch { d = data; } events.push({ event: ev, data: d }); }
  }
  return { status: r.status, events };
};
const answerOf = (events) => { let a = ''; for (const e of events) { if (e.event === 'delta') a += e.data.text; if (e.event === 'notice' && e.data?.code === 'reset_text') a = ''; } return a.trim(); };

function proposeBody(card, design) {
  const move = card.kind === 'rearrange';
  const targets = move ? card.moveItemIds : undefined;
  const planned = move && !!card.planProposal;
  const brief = (card.note?.trim() || (move ? 'Yerleşimi düzenle' : 'Öneri')).slice(0, 200);
  return {
    requestKey: randomUUID(), baseVersion: design.version, brief, mode: 'PLACE_ONLY',
    ...(move ? { allowMoveManual: true } : {}),
    ...(!planned && targets?.length ? { moveItemIds: targets, ...(card.moveReferenceItemIds ? { moveReferenceItemIds: card.moveReferenceItemIds } : card.moveReferenceItemId ? { moveReferenceItemId: card.moveReferenceItemId } : {}) } : {}),
    ...(!planned && move && card.arrangeVariant ? { arrangeVariant: card.arrangeVariant } : {}),
    ...(!planned && move && card.seatingIntent ? { seatingIntent: card.seatingIntent } : {}),
    ...(!planned && targets?.length && card.destinationHint ? { destinationHint: card.destinationHint } : {}),
    ...(!planned && targets?.length && card.canonicalDestination?.length ? { canonicalDestination: card.canonicalDestination } : {}),
    ...(!planned && targets?.length && card.userRequest ? { userRequest: card.userRequest } : {}),
    ...(!planned && targets?.length && card.extraConstraints?.length ? { extraConstraints: card.extraConstraints } : {}),
    ...(!planned && targets?.length && card.keepItemIds?.length ? { keepItemIds: card.keepItemIds } : {}),
    ...(!move && card.products?.length ? { pinnedProductIds: card.products.map((p) => p.id).slice(0, 12) } : {}),
    locale: 'tr',
    // As the web does from the floor-plan view (viewHeading.ts PLAN_HEADING_RAD), so view-relative directions resolve.
    viewHeadingRad: VIEW_HEADING_RAD,
    ...(planned ? { plan: planWire(card.planProposal) } : {}),
    scene: design.scene,
  };
}
function planWire(plan) {
  const turn = plan.source && { conversationId: plan.source.conversationId, messageId: plan.source.messageId };
  const source = turn && plan.source?.assistantMessageId !== undefined
    ? { ...turn, assistantMessageId: plan.source.assistantMessageId, attemptId: plan.source.attemptId, ...(plan.source.parentAttemptId !== undefined ? { parentAttemptId: plan.source.parentAttemptId } : {}), ...(plan.source.semanticAssessment ? { semanticAssessment: plan.source.semanticAssessment } : {}) }
    : turn;
  return { designId: plan.designId, designVersion: plan.designVersion, userRequest: plan.userRequest, ...(source ? { source } : {}),
    actions: plan.actions.map((a) => ({ id: a.id, targetId: a.targetId, mode: a.mode, destination: a.destination.map((c) => Object.fromEntries(Object.entries(c).filter(([k, v]) => ['kind', 'referenceId', 'otherReferenceId', 'direction', 'frame', 'amount', 'distanceM'].includes(k) && v !== undefined))),
      ...(a.dependsOn !== undefined ? { dependsOn: [...a.dependsOn] } : {}), ...(a.jointWith !== undefined ? { jointWith: [...a.jointWith] } : {}) })),
    ...(plan.unsupported?.length ? { unsupported: plan.unsupported } : {}), ...(plan.deferred?.length ? { deferred: plan.deferred } : {}), ...(plan.keepItemIds?.length ? { keepItemIds: plan.keepItemIds } : {}) };
}
/** Items whose pose changed between two scenes, plus added and removed ids. */
function diff(before, after) {
  const b = new Map(before.items.map((i) => [i.id, i])); const a = new Map((after?.items ?? []).map((i) => [i.id, i]));
  const moved = [];
  for (const [id, item] of a) {
    const old = b.get(id); if (!old) continue;
    const dm = Math.hypot(item.position.x - old.position.x, item.position.z - old.position.z); const dr = Math.abs(item.rotationY - old.rotationY) * 180 / Math.PI;
    if (dm > 0.02 || dr > 1) moved.push({ id, dm: +dm.toFixed(2), drDeg: Math.round(dr), from: [+old.position.x.toFixed(2), +old.position.z.toFixed(2)], to: [+item.position.x.toFixed(2), +item.position.z.toFixed(2)] });
  }
  return { moved, added: [...a.keys()].filter((id) => !b.has(id)), removed: [...b.keys()].filter((id) => !a.has(id)) };
}

async function preview(card, designId) {
  const design = (await call(`/designs/${designId}`, undefined, 'GET')).json;
  const tp = Date.now();
  const res = await call(`/designs/${designId}/ai/propose`, proposeBody(card, design));
  const proposeMs = Date.now() - tp;
  const p = res.json ?? {};
  const scene = p.scene ?? p.proposal?.scene ?? p.result?.scene;
  return { proposeMs, status: res.status, error: res.status >= 300 ? (p.code ?? p.error ?? p.message ?? p) : undefined,
    warnings: (p.warnings ?? p.proposal?.warnings ?? []).map((w) => w.code ?? w), keys: Object.keys(p).slice(0, 30),
    outcome: p.intentOutcome, unmet: p.unmet, notes: p.notes, summary: p.summary, unplaced: p.unplaced, diff: scene ? diff(design.scene, scene) : null, scene, version: design.version };
}

async function runTurn(conv, text, designId, interaction) {
  const t0 = Date.now();
  const { status, events } = await chatTurn(conv, text, designId, interaction);
  const cards = events.filter((e) => e.event === 'placement' || e.event === 'layout_alternatives_request');
  const turn = { text, status, ms: Date.now() - t0, tier: events.find((e) => e.event === 'tier')?.data,
    tools: events.filter((e) => e.event === 'tool' && e.data.status !== 'started').map((e) => `${e.data.name}:${e.data.status}`),
    cards: cards.map((c) => ({ event: c.event, ...c.data })), errors: events.filter((e) => e.event === 'error').map((e) => e.data),
    notices: events.filter((e) => e.event === 'notice').map((e) => e.data.code), answer: answerOf(events), previews: [] };
  for (const c of cards) {
    if (c.event === 'placement' && (c.data.kind === 'rearrange' || c.data.kind === 'place' || c.data.kind === 'placement')) {
      const pv = await preview(c.data, designId); turn.previews.push({ kind: c.data.kind, ...pv, scene: undefined, _scene: pv.scene });
    }
  }
  return turn;
}

async function runPrompt(p) {
  const base = p.room === 'dense' ? fx.designs.dense.designId : fx.designs.living.designId;
  const dup = await call(`/designs/${base}/duplicate`, {});
  if (dup.status !== 201) return { id: p.id, fatal: `duplicate ${dup.status}` };
  const designId = dup.json.id;
  const conv = (await call('/chat/conversations', {})).json.id;
  const turns = [];
  const t1 = await runTurn(conv, p.turns[0], designId);
  turns.push(t1);
  if (p.turns[1]) {
    // Apply the first move preview (as pressing Apply would), then send the follow-up with the applied operation in the interaction context.
    const pv = t1.previews.find((x) => x._scene && x.diff?.moved.length);
    const card = t1.cards.find((c) => c.kind === 'rearrange');
    let interaction;
    if (pv && card) {
      const saved = await call(`/designs/${designId}`, { scene: pv._scene, baseVersion: pv.version }, 'PUT');
      const version = saved.json?.version ?? pv.version + 1;
      const targets = card.moveItemIds ?? pv.diff.moved.map((m) => m.id);
      const afterPoses = Object.fromEntries(pv._scene.items.filter((i) => targets.includes(i.id)).map((i) => [i.id, { x: i.position.x, z: i.position.z, rotationY: i.rotationY }]));
      const hint = card.destinationHint;
      interaction = { designId, designVersion: version, selectedItemIds: [], operations: [{ id: randomUUID(), status: 'applied', targetIds: targets, referenceIds: card.moveReferenceItemId ? [card.moveReferenceItemId] : (card.moveReferenceItemIds ?? []),
        ...(hint?.kind ? { kind: hint.kind } : card.canonicalDestination?.[0]?.kind ? { kind: card.canonicalDestination[0].kind } : {}),
        ...(card.canonicalDestination?.length ? { canonicalDestination: card.canonicalDestination } : {}),
        ...(hint?.direction ? { direction: hint.direction } : {}), ...(hint?.amount ? { amount: hint.amount } : {}), ...(hint?.frame ? { frame: hint.frame } : {}),
        achievedM: Math.max(...pv.diff.moved.map((m) => m.dm)), appliedAtVersion: version, afterPoses }] };
      t1.applied = { status: saved.status, version };
    } else t1.applied = { skipped: 'no movable preview in turn 1' };
    turns.push(await runTurn(conv, p.turns[1], designId, interaction));
  }
  for (const t of turns) for (const pv of t.previews) delete pv._scene;
  // Tool inputs and error codes are not in the SSE stream; read them from the stored conversation (this eval user's own rows).
  const rows = psql(`select content::text from ai_chat_messages where conversation_id='${conv}' order by created_at`).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const toolCalls = rows.flat().filter((b) => b.type === 'tool_use').map((b) => ({ name: b.name, input: b.input }));
  const toolErrors = rows.flat().filter((b) => b.type === 'tool_result' && b.is_error).map((b) => (String(b.content).match(/"error":"([A-Z_]+)"/) ?? [])[1] ?? 'ERROR');
  // The copy is this run's own disposable design: delete it so the plan's design limit is never reached.
  await call(`/designs/${designId}`, undefined, 'DELETE');
  return { toolCalls, toolErrors, id: p.id, group: p.group, room: p.room ?? 'living', expected: p.expected, designId, conversationId: conv, turns };
}

await login();
const out = `${outDir}/results.jsonl`;
const done = new Set(existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
const list = PROMPTS.filter((p) => (!only || only.split(',').includes(p.id)) && !done.has(p.id));
const startUsd = spentUsd();
console.log(`prompts ${list.length}, spent so far $${startUsd.toFixed(3)}, stop when this run reaches $${STOP_USD}`);
for (const p of list) {
  const spent = spentUsd();
  if (spent - startUsd >= STOP_USD) { console.log(`STOP: this run spent $${(spent - startUsd).toFixed(3)} >= $${STOP_USD}`); break; }
  let r;
  try { r = await runPrompt(p); } catch (e) { r = { id: p.id, fatal: String(e?.message ?? e) }; }
  r.costUsd = +(spentUsd() - spent).toFixed(4);
  appendFileSync(out, JSON.stringify(r) + '\n');
  const t = r.turns?.at(-1);
  console.log(`${p.id} $${r.costUsd} err=${r.toolErrors?.join(',') || '-'} cards=${t?.cards.map((c) => c.kind ?? c.event).join('+') || '-'} moved=${t?.previews.map((x) => x.diff?.moved.map((m) => m.id).join('/') ?? x.status).join(',') || '-'} warn=${t?.previews.flatMap((x) => x.warnings).join(',') || '-'} | ${(t?.answer ?? r.fatal ?? '').replace(/\s+/g, ' ').slice(0, 110)}`);
}
writeFileSync(`${outDir}/spend.txt`, `eval user total $${spentUsd().toFixed(4)}\n`);
