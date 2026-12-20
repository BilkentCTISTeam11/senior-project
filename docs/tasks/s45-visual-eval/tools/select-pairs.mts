/* eslint-disable @typescript-eslint/no-explicit-any -- one-off script over untyped JSON fixtures and test-only kit objects, run through tsx and never typechecked */
// S4.5 Phase D pair selector. Rules: docs/tasks/s45-visual-eval/preregistration.md. Run from packages/scene-engine:
//   npx tsx ../../docs/tasks/s45-visual-eval/tools/select-pairs.mts
// Console output is limited to ids and counts. Quality values (excess, preferences) are written to answer-key.json only.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const L = '../../../../packages/scene-engine/src/layout';
const { BENCHMARK_V2_CONSTRAINTS, BENCHMARK_V2_PROFILES } = await import(`${L}/visual-composition/benchmark-v2/corpus.ts`);
const { nearDuplicate, preference } = await import(`${L}/visual-composition/benchmark-v2/oracle.testkit.ts`);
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

// ---- selection machinery ----
type Gen = 'A' | 'Aprime';
interface Item { stratum: string; pool: string; gen: Gen; kind: 'pair' | 'single'; first: string; second: string | null; roleFirst: string; roleSecond: string | null; profile?: string | null; meta: Record<string, unknown> }
const picked: Item[] = [], log: Record<string, unknown> = {};
const poolCount = new Map<string, number>(), usedPair = new Set<string>();
const pairKeyOf = (i: { pool: string; first: string; second: string | null }): string => `${i.pool}|${[i.first, i.second ?? ''].sort().join('|')}`;
const runOf = (gen: Gen, pool: string): Run => (gen === 'A' ? runA : runP).get(pool)!;
const nearDup = (gen: Gen, pool: string, x: string, y: string): boolean => { const r = runOf(gen, pool); return nearDuplicate(r.byId.get(x).poses, r.byId.get(y).poses); };
function take(stratum: string, quota: number, cands: Item[], forced = false): void {
  const got: Item[] = [], skipped: Record<string, number> = {};
  for (const c of cands) {
    if (got.length >= quota) break;
    if (usedPair.has(pairKeyOf(c))) { skipped.duplicate = (skipped.duplicate ?? 0) + 1; continue; }
    if (!forced && (poolCount.get(c.pool) ?? 0) >= 3) { skipped.poolCap = (skipped.poolCap ?? 0) + 1; continue; }
    if (!runOf(c.gen, c.pool).byId.has(c.first) || (c.second && !runOf(c.gen, c.pool).byId.has(c.second))) fail(`candidate missing ${stratum} ${c.pool}`);
    usedPair.add(pairKeyOf(c)); poolCount.set(c.pool, (poolCount.get(c.pool) ?? 0) + 1); got.push(c);
  }
  picked.push(...got);
  log[stratum] = { quota, available: cands.length, selected: got.length, skipped, short: got.length < quota };
}
const bandOf = (pool: string): string[] => neutral.get(pool).band as string[];
const gateOk = (gen: Gen, pool: string, id: string): boolean => gatePassing(runOf(gen, pool).byId.get(id));
const partnerFor = (stratum: string, pool: string, pick: string): string | null => {
  const opts = bandOf(pool).filter((id) => id !== pick && gateOk('Aprime', pool, id) && !nearDup('Aprime', pool, pick, id));
  return byRank(`${stratum}p`, opts, (id) => `${pool}|${id}`)[0] ?? null;
};

// a1 (forced)
take('a1', 2, ap.ab.rows.filter((r: any) => r.selectedId !== r.armAId).map((r: any): Item => ({ stratum: 'a1', pool: r.pool, gen: 'Aprime', kind: 'pair', first: r.armAId, second: r.selectedId, roleFirst: 'selector-A', roleSecond: 'v2',
  meta: { outcome: r.outcome, reason: r.reason, nearDuplicate: nearDup('Aprime', r.pool, r.armAId, r.selectedId), frozenRow: `s44-final-Aprime ab.rows[${r.pool}]` } })), true);
// c (forced)
take('c', 2, ap.profiles.rowsData.filter((r: any) => r.changedFromNeutral).map((r: any): Item => ({ stratum: 'c', pool: r.pool, gen: 'Aprime', kind: 'pair', first: r.neutralId, second: r.selectedId, roleFirst: 'neutral-pick', roleSecond: 'profile-pick', profile: r.profile,
  meta: { nearDuplicate: nearDup('Aprime', r.pool, r.neutralId, r.selectedId), frozenRow: `s44-final-Aprime profiles.rowsData[${r.pool}/${r.profile}]` } })), true);

// g
const gAll = fx.cases.filter((c: any) => c.origin === 'pair' && c.engine.checks.circulation !== undefined && ['pass', 'fail'].includes(c.engine.checks.circulation)
  && (c.engine.checks.circulation === 'pass') !== c.oracle.labels.circulation && runA.get(c.pool)?.byId.has(c.candidate) && c.candidate !== runA.get(c.pool).context.seed.id);
const label = new Map<string, string>(adj.cases.map((c: any) => [c.id, c.label]));
const gItem = (c: any): Item => ({ stratum: 'g', pool: c.pool, gen: 'A', kind: 'pair', first: runA.get(c.pool).context.seed.id, second: c.candidate, roleFirst: 'pool-baseline', roleSecond: 'disputed-candidate',
  meta: { case: c.id, adjudicationLabel: label.get(c.id) ?? null, engineCirculation: c.engine.checks.circulation, oracleCirculation: c.oracle.labels.circulation, nearDuplicate: nearDup('A', c.pool, runA.get(c.pool).context.seed.id, c.candidate) } });
const onePerPool = <T,>(xs: T[], pool: (t: T) => string): T[] => { const seen = new Set<string>(); return xs.filter((x) => { const p = pool(x); if (seen.has(p)) return false; seen.add(p); return true; }); };
{
  const ranked = byRank('g', gAll, (c: any) => c.id);
  const oc = onePerPool(ranked.filter((c: any) => label.get(c.id) === 'oracle-correct'), (c: any) => c.pool).slice(0, 2);
  const ec = onePerPool(ranked.filter((c: any) => label.get(c.id) === 'engine-correct' && !oc.some((o: any) => o.pool === c.pool)), (c: any) => c.pool).slice(0, 2);
  const rest = ranked.filter((c: any) => !oc.includes(c) && !ec.includes(c));
  take('g', 4, onePerPool([...oc, ...ec, ...rest], (c: any) => c.pool).map(gItem));
  (log.g as any).disagreeingCandidates = gAll.length;
}
// f
{
  const cands: Item[] = [];
  for (const row of pcRows.filter((r) => r.labelsBaseFailed.includes('circulation') || r.labelsBaseFailed.includes('functionalFloor'))) {
    const run = runA.get(row.pool)!, exp = (row as any).exp, base = run.byId.get(row.baseId);
    for (const id of exp.eligibleIds) if (preference(run.byId.get(id).composition, base.composition) === 'b' && !nearDup('A', row.pool, row.baseId, id))
      cands.push({ stratum: 'f', pool: row.pool, gen: 'A', kind: 'pair', first: row.baseId, second: id, roleFirst: 'current-layout', roleSecond: 'functional-eligible-visually-worse', meta: { fixture: row.fixtureId, baselineFailed: row.labelsBaseFailed } });
  }
  const uniq = new Map<string, Item>(); for (const c of cands) if (!uniq.has(pairKeyOf(c))) uniq.set(pairKeyOf(c), c);
  take('f', 3, onePerPool(byRank('f', [...uniq.values()], (c) => `${c.pool}|${c.second}`), (c) => c.pool));
  (log.f as any).candidatePairs = uniq.size;
}
// e
{
  const cands: Item[] = [];
  for (const run of runsP) {
    const pool = run.spec.id, band = bandOf(pool);
    const val = new Map<string, { keys: string; max: number; tol: number }>();
    for (const id of band) {
      const e = run.byId.get(id);
      const rep = assessV2Stage1({ room: run.spec.room, scene: e.candidate.scene, products: engineProducts, graph: run.context.graph, focals: mapFocalDeclarations(run.spec.facts), symmetryPairs: mapSymmetryDeclarations(run.spec.facts) }, new VisualV2Cache());
      const ms = rep.measures.filter((m: any) => m.id === 'vc2:balance.pair');
      if (ms.length) val.set(id, { keys: ms.map((m: any) => m.scopeKey).sort().join(';'), max: Math.max(...ms.map((m: any) => m.value)), tol: ms[0].tolerance });
    }
    for (const x of val.keys()) for (const y of val.keys()) {
      const a = val.get(x)!, b = val.get(y)!;
      if (x === y || a.keys !== b.keys || !(a.max <= a.tol) || !(b.max >= 0.10) || nearDup('Aprime', pool, x, y)) continue;
      cands.push({ stratum: 'e', pool, gen: 'Aprime', kind: 'pair', first: x, second: y, roleFirst: 'balance.pair-within-tolerance', roleSecond: 'balance.pair-at-least-0.10', meta: { pairValueFirst: a.max, pairValueSecond: b.max, tolerance: a.tol } });
    }
  }
  take('e', 3, onePerPool(byRank('e', cands, (c) => `${c.pool}|${c.first}|${c.second}`), (c) => c.pool));
  (log.e as any).candidatePairs = cands.length; (log.e as any).poolsWithCandidates = new Set(cands.map((c) => c.pool)).size;
}
// b
{
  const uniq = new Map<string, Item>();
  for (const row of pcRows) for (const id of row.ids) {
    const k = `${row.pool}|${row.baseId}|${id}`; if (uniq.has(k)) continue;
    uniq.set(k, { stratum: 'b', pool: row.pool, gen: 'A', kind: 'pair', first: row.baseId, second: id, roleFirst: 'current-layout', roleSecond: 'presented-alternative', meta: { oracleVsBase: row.vsBase[id], nearDuplicate: nearDup('A', row.pool, row.baseId, id), fixture: row.fixtureId } });
  }
  const all = byRank('b', [...uniq.values()], (c) => `${c.pool}|${c.second}`);
  const lab = (l: string): Item[] => all.filter((c) => c.meta.oracleVsBase === l).slice(0, 3);
  const chosen = [...lab('worse'), ...lab('tie'), ...lab('better')];
  take('b', 9, [...chosen, ...all.filter((c) => !chosen.includes(c))]);
  (log.b as any).distinctPresented = uniq.size;
}
// a2
{
  const cands: Item[] = [];
  for (const r of byRank('a2', ap.ab.rows.filter((x: any) => x.outcome === 'tie'), (x: any) => x.pool)) {
    const partner = partnerFor('a2', r.pool, r.armAId); if (!partner) continue;
    cands.push({ stratum: 'a2', pool: r.pool, gen: 'Aprime', kind: 'pair', first: r.armAId, second: partner, roleFirst: 'selector-A', roleSecond: 'tie-band-member', meta: { reason: r.reason, bandSize: r.bandSize } });
  }
  take('a2', 4, cands);
}
// d
{
  const POS = new Set(['conversation-open', 'tv-compact', 'work-asymmetric', 'guest-symmetric-oak', 'conflict-explicit-conversation-inferred-tv']);
  const cands: Item[] = [];
  for (const r of ap.profiles.rowsData.filter((x: any) => POS.has(x.profile) && !x.changedFromNeutral)) {
    const partner = partnerFor('d', r.pool, r.selectedId); if (!partner) continue;
    cands.push({ stratum: 'd', pool: r.pool, gen: 'Aprime', kind: 'pair', first: r.selectedId, second: partner, roleFirst: 'profile-pick', roleSecond: 'other-tie-band-member', profile: r.profile, meta: { expected: r.expected } });
  }
  take('d', 3, onePerPool(byRank('d', cands, (c) => `${c.pool}|${c.profile}`), (c) => c.pool));
  (log.d as any).candidateRows = cands.length;
}
// h
{
  const rows = pcRows.filter((r) => r.status === 'no_satisfactory_alternative');
  const cands = byRank('h', onePerPool(rows, (r) => r.pool), (r) => r.pool).map((r): Item => ({ stratum: 'h', pool: r.pool, gen: 'A', kind: 'single', first: r.baseId, second: null, roleFirst: 'current-layout', roleSecond: null, meta: { fixture: r.fixtureId, expectedOutcome: r.expected } }));
  take('h', 2, cands);
}

// ---- output assembly ----
const total = picked.length;
const items = picked.map((p) => ({ ...p, key: pairKeyOf(p) }));
const repeats = byRank('repeat', items.filter((i) => i.kind === 'pair' && ['a2', 'b', 'd', 'e', 'f', 'g'].includes(i.stratum)), (i) => i.key).slice(0, 2);
interface Entry { id: string; key: string; item: typeof items[number]; leftId: string | null; rightId: string | null; leftRole: string; rightRole: string | null; repeatOf: string | null }
const entries: Entry[] = [];
const mk = (it: typeof items[number], mirror: boolean, repeatOf: string | null): Entry => {
  const seed = repeatOf ? `${it.key}|repeat` : it.key;
  const firstLeft = parseInt(rank('side', it.key)[0]!, 16) % 2 === 0;
  const flip = repeatOf ? !firstLeft : firstLeft; // repeats mirror the original
  const l = it.kind === 'single' ? it.first : flip ? it.first : it.second!, r = it.kind === 'single' ? null : flip ? it.second! : it.first;
  void mirror;
  return { id: `p-${rank('id', seed).slice(0, 6)}`, key: seed, item: it, leftId: l, rightId: r, leftRole: flip || it.kind === 'single' ? it.roleFirst : it.roleSecond!, rightRole: it.kind === 'single' ? null : flip ? it.roleSecond : it.roleFirst, repeatOf };
};
for (const it of items) entries.push(mk(it, false, null));
const idOf = new Map(entries.map((e) => [e.item.key, e.id]));
for (const it of repeats) entries.push(mk(it, true, idOf.get(it.key)!));
if (new Set(entries.map((e) => e.id)).size !== entries.length) fail('opaque id collision');
entries.sort((a, b) => { const x = rank('order', a.key), y = rank('order', b.key); return x < y ? -1 : 1; });
entries.forEach((e, i) => { void i; });

const DESC: Record<string, { en: string; tr: string }> = {
  'conversation-open': { en: 'Likes seats arranged so people can face each other and talk, and wants open space to walk around.', tr: 'Oturma yerlerinin birbirine bakacak biçimde, sohbete uygun düzenlenmesini ve etrafta rahat yürünecek açık alan olmasını ister.' },
  'tv-compact': { en: 'Likes the seating to face the TV, with furniture grouped fairly close together.', tr: 'Oturma düzeninin televizyona bakmasını ve eşyaların birbirine oldukça yakın gruplanmasını ister.' },
  'work-asymmetric': { en: 'Uses the room mainly for working and prefers a deliberately asymmetric, not mirrored, arrangement.', tr: 'Odayı ağırlıklı olarak çalışmak için kullanır ve kasıtlı olarak asimetrik, yani aynalanmamış bir düzeni tercih eder.' },
  'guest-symmetric-oak': { en: 'Often hosts guests and prefers a balanced, symmetric arrangement.', tr: 'Sık sık misafir ağırlar ve dengeli, simetrik bir düzeni tercih eder.' },
  'conflict-explicit-conversation-inferred-tv': { en: 'Likes seats arranged so people can face each other and talk.', tr: 'Oturma yerlerinin birbirine bakacak biçimde, sohbete uygun düzenlenmesini ister.' },
};
const EVAL_ROOT = '/tmp/renoda-s4-5/visual-eval';
const pairs = entries.map((e, i) => ({
  id: e.id, order: i + 1, kind: e.item.kind, room: e.item.pool, generation: e.item.gen,
  ...(e.item.kind === 'pair' ? { left: { candidateId: e.leftId }, right: { candidateId: e.rightId } } : { layout: { candidateId: e.leftId } }),
  profile: e.item.profile ? { descriptionEn: DESC[e.item.profile]!.en, descriptionTr: DESC[e.item.profile]!.tr } : null,
  form: e.item.kind === 'single' ? 'single-layout' : e.item.profile ? 'pair-with-profile' : 'pair',
}));
const pairsDoc = { schemaVersion: 1, seed: SEED, preregistration: 'preregistration.md', count: pairs.length, pairs };
writeFileSync(join(OUT, 'pairs.json'), JSON.stringify(pairsDoc, null, 2) + '\n');

const q6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const sideInfo = (e: Entry, id: string | null, gen: Gen): unknown => { if (!id) return null; const en = runOf(gen, e.item.pool).byId.get(id); return { candidateId: id, gatePassing: gatePassing(en), compositionExcess: q6(en.composition.excess), compositionIssues: en.composition.issues }; };
const key = { schemaVersion: 1, seed: SEED, warning: 'ANSWER KEY. The review page must never load, import or bundle this file.', entries: entries.map((e, i) => ({
  id: e.id, order: i + 1, stratum: e.item.stratum, repeatOf: e.repeatOf, kind: e.item.kind, room: e.item.pool, generation: e.item.gen, profile: e.item.profile ?? null,
  left: { role: e.leftRole, ...(sideInfo(e, e.leftId, e.item.gen) as object) }, right: e.rightId ? { role: e.rightRole, ...(sideInfo(e, e.rightId, e.item.gen) as object) } : null,
  meta: e.item.meta })), };
writeFileSync(join(OUT, 'answer-key.json'), JSON.stringify(key, null, 2) + '\n');
writeFileSync(join(OUT, 'selection-log.json'), JSON.stringify({ seed: SEED, gate: 'passed', phaseCVsBase: vsTot, strata: log, totalSelected: total, repeats: repeats.length, totalItems: entries.length, perPool: Object.fromEntries([...poolCount].sort()) }, null, 2) + '\n');
console.log(JSON.stringify({ gate: 'passed', totalSelected: total, items: entries.length, strata: Object.fromEntries(Object.entries(log).map(([k, v]: any) => [k, `${v.selected}/${v.quota}${v.short ? ' SHORT' : ''}`])) }));
void EVAL_ROOT;
