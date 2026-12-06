// S4.5 Phase D step 2: scene export. Runs the SAME reproduction gate as select-pairs.mts (copied verbatim), then exports the exact candidate
// scenes named by the committed pairs.json. It never reads answer-key.json and never changes pairs.json.
// Run from packages/scene-engine: node <tsx cli> ../../docs/tasks/s45-visual-eval/tools/export-scenes.mts
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const L = '../../../../packages/scene-engine/src/layout';
const { BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_PROFILES } = await import(`${L}/visual-composition/benchmark-v2/corpus.ts`);
const { nearDuplicate, preference, eligible } = await import(`${L}/visual-composition/benchmark-v2/oracle.testkit.ts`);
const { allPoolRuns, alternativeExpectation, engineProducts, gatePassing } = await import(`${L}/visual-composition/evaluation-v2/pools.testkit.ts`);
const { allPoolRunsPrime } = await import(`${L}/visual-composition/evaluation-v2/pools-prime.testkit.ts`);
const { mapProfile, mapConstraints, VERIFY_MODE } = await import(`${L}/visual-composition/evaluation-v2/mappings.ts`);
const { mapFocalDeclarations, mapSymmetryDeclarations } = await import(`${L}/visual-composition/evaluation-v2/mappings2.ts`);
const { compareCandidatesV2, VisualV2Cache, assessV2Stage1, v2Comparator } = await import(`${L}/visual-composition/v2/index.ts`);
const { selectAlternatives } = await import(`${L}/alternatives/index.ts`);
type Run = any; // testkit types are test-only; this script only reads documented fields.

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..');
const FROZEN = resolve(HERE, '../../../../packages/scene-engine/src/layout/alternatives/adjudication');
const SEED = 4545;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const rank = (purpose: string, key: string): string => sha(`${SEED}|${purpose}|${key}`);
const byRank = <T,>(purpose: string, items: readonly T[], key: (t: T) => string): T[] => [...items].sort((a, b) => { const x = rank(purpose, key(a)), y = rank(purpose, key(b)); return x < y ? -1 : x > y ? 1 : 0; });
const fail = (msg: string): never => { console.error(`REPRODUCTION GATE FAILED: ${msg}`); process.exit(2); };
const readJson = (rel: string): any => JSON.parse(readFileSync(join(FROZEN, rel), 'utf8'));

// ---- 4.1 frozen files pinned ----
for (const line of readFileSync(join(FROZEN, 's44-original/SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [h, f] = line.split(/\s+/); if (sha256File(join(FROZEN, 's44-original', f!)) !== h) fail(`sha mismatch ${f}`);
}
function sha256File(p: string): string { return createHash('sha256').update(readFileSync(p)).digest('hex'); }
const ap = readJson('s44-original/s44-final-Aprime-ab-profiles-perf.json');
const pc = readJson('s44-original/s44-final-phaseC.json');
const fx = readJson('fixtures.json');
const adj = readJson('adjudication-results.json');

const runsA: Run[] = allPoolRuns(), runsP: Run[] = allPoolRunsPrime();
const runA = new Map<string, Run>(runsA.map((r: Run) => [r.spec.id, r])), runP = new Map<string, Run>(runsP.map((r: Run) => [r.spec.id, r]));
const inputOf = (run: Run, extra: Record<string, unknown> = {}) => ({ cache: new VisualV2Cache(), selection: run.selection, pool: run.pool, room: run.spec.room, products: engineProducts, graph: run.context.graph,
  focals: mapFocalDeclarations(run.spec.facts), symmetryPairs: mapSymmetryDeclarations(run.spec.facts), ...extra });

// ---- 4.2 / 4.3 A' rows and profile rows ----
const neutral = new Map<string, any>();
for (const row of ap.ab.rows) {
  const run = runP.get(row.pool) ?? fail(`pool ${row.pool}`);
  const r = compareCandidatesV2(inputOf(run)); neutral.set(row.pool, r);
  if (run.selection.winner.id !== row.armAId || r.armAId !== row.armAId || r.selectedId !== row.selectedId || r.band.length !== row.bandSize || r.outcome !== row.outcome || r.reason !== row.reason) fail(`A' row ${row.pool}`);
}
const profById = new Map<string, any>(BENCHMARK_V2_PROFILES.map((p: any) => [p.id, p]));
for (const row of ap.profiles.rowsData) {
  const run = runP.get(row.pool)!, p = profById.get(row.profile), m = mapProfile(p);
  const r = compareCandidatesV2(inputOf(run, { profile: m.profile, catalogueTagsAvailable: m.catalogueTagsAvailable }));
  if (r.selectedId !== row.selectedId || neutral.get(row.pool).selectedId !== row.neutralId) fail(`profile row ${row.pool}/${row.profile}`);
}

// ---- 4.4 Phase C recomputation ----
interface PcRow { fixtureId: string; pool: string; kind: string; baseId: string; ids: string[]; status: string; expected: string; labelsBaseFailed: string[]; vsBase: Record<string, 'better' | 'tie' | 'worse'> }
const pcRows: PcRow[] = [];
const vsTot = { better: 0, tie: 0, worse: 0 };
for (const run of runsA) for (const f of BENCHMARK_V2_CONSTRAINTS.filter((c: any) => c.poolId === run.spec.id)) {
  const exp = alternativeExpectation(run, f);
  const context = { room: run.spec.room, roomId: run.spec.scene.roomId, products: engineProducts, graph: run.context.graph, constraints: mapConstraints(run.spec, f), baseline: run.spec.scene, mode: VERIFY_MODE };
  const candidates = [...run.byId.values()].map((e: any) => ({ id: e.candidate.id, scene: e.candidate.scene, baseRevision: f.baseRevisionId }));
  const bridge = { room: run.spec.room, products: engineProducts, graph: run.context.graph, focals: mapFocalDeclarations(run.spec.facts), symmetryPairs: mapSymmetryDeclarations(run.spec.facts) };
  const sel = selectAlternatives({ context, candidates, comparator: v2Comparator({ ...bridge, candidates }) });
  const baseId = run.context.seed.id, base = run.byId.get(baseId);
  const vsBase: PcRow['vsBase'] = {};
  for (const a of sel.alternatives) { const p = preference(run.byId.get(a.id).composition, base.composition); const k = p === 'a' ? 'better' : p === 'b' ? 'worse' : 'tie'; vsBase[a.id] = k; vsTot[k]++; }
  pcRows.push({ fixtureId: f.id, pool: run.spec.id, kind: f.kind, baseId, ids: sel.alternatives.map((a: any) => a.id), status: sel.status, expected: exp.outcome,
    labelsBaseFailed: Object.entries(exp.labels[baseId]).filter(([, v]) => !v).map(([k]) => k), vsBase });
  (pcRows[pcRows.length - 1] as any).exp = exp;
}
if (pcRows.length !== pc.per.length) fail('phase C fixture count');
for (const row of pcRows) { const fr = pc.per.find((p: any) => p.fixture === row.fixtureId); if (!fr || JSON.stringify(fr.ids) !== JSON.stringify(row.ids) || fr.status !== row.status) fail(`phase C ${row.fixtureId}`); }
if (vsTot.better !== pc.summary.vsBase.better || vsTot.tie !== pc.summary.vsBase.tie || vsTot.worse !== pc.summary.vsBase.worse) fail('phase C vsBase totals');


// ---- export ----
import { mkdirSync } from 'node:fs';
const VE = '/tmp/renoda-s4-5/visual-eval';
mkdirSync(VE, { recursive: true });
const pairsDoc = JSON.parse(readFileSync(join(OUT, 'pairs.json'), 'utf8'));
const canon = (scene: any): string => JSON.stringify({ roomId: scene.roomId, items: [...scene.items].sort((a: any, b: any) => (a.id < b.id ? -1 : 1)).map((i: any) => ({ id: i.id, productId: i.productId, anchor: i.anchor, x: i.position.x, y: i.position.y, z: i.position.z, rot: i.rotationY })) });
const data: Record<string, unknown> = {}, shas: Record<string, unknown> = {};
for (const p of pairsDoc.pairs) {
  const run = (p.generation === 'A' ? runA : runP).get(p.room) ?? fail(`pool ${p.room}`);
  const sides: Record<string, any> = {};
  for (const [k, ref] of [['left', p.left ?? p.layout], ['right', p.right]] as const) {
    if (!ref) continue;
    const e = run.byId.get(ref.candidateId) ?? fail(`candidate ${ref.candidateId} missing in ${p.room}`);
    sides[k] = { scene: JSON.parse(JSON.stringify(e.candidate.scene)), candidateId: ref.candidateId, sha: sha(canon(e.candidate.scene)) };
  }
  if (sides.right) { const a = sides.left.scene.items.map((i: any) => `${i.id}:${i.productId}`).sort().join(), b = sides.right.scene.items.map((i: any) => `${i.id}:${i.productId}`).sort().join(); if (a !== b) fail(`inventory differs ${p.id}`); }
  const pids = new Set<string>(sides.left.scene.items.map((i: any) => i.productId));
  const specProducts = (await import(`${L}/visual-composition/benchmark-v2/corpus.ts`)).BENCHMARK_V2_PRODUCTS.filter((x: any) => pids.has(x.productId));
  data[p.id] = { id: p.id, kind: p.kind, room: run.spec.room, products: specProducts.map((x: any) => ({ productId: x.productId, category: x.categorySlug, width: x.width, depth: x.depth, height: x.height })),
    left: sides.left.scene, right: sides.right?.scene ?? null };
  shas[p.id] = { room: p.room, generation: p.generation, left: { candidateId: sides.left.candidateId, sceneSha: sides.left.sha }, right: sides.right ? { candidateId: sides.right.candidateId, sceneSha: sides.right.sha } : null };
}
writeFileSync(join(VE, 'scene-data.json'), JSON.stringify(data));
writeFileSync(join(OUT, 'scene-shas.json'), JSON.stringify({ schemaVersion: 1, seed: SEED, pairsJsonSha256: sha256File(join(OUT, 'pairs.json')), gate: 'passed', shas }, null, 2) + '\n');
console.log(JSON.stringify({ gate: 'passed', pairs: pairsDoc.pairs.length, exported: Object.keys(data).length }));
