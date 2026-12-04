// Offline analysis of the live semantic baseline (no network, no paid call). Run: cd apps/api && pnpm exec tsx ../../docs/evals/live-semantic-baseline-2026-12-04/analyze.ts
import * as fs from 'node:fs';
import { join } from 'node:path';
import { intentFallbackOf, negatedMoveBrief } from '../../../apps/api/src/ai/propose/targeted-move';
import { CASES, scoreRelations, type Clause, type RelationsCase, type RunRecord } from '../../../apps/api/test/live/renoda-intent-cases';

const DIR = __dirname;
const recs: RunRecord[] = ['dry', 'full'].flatMap((p) => fs.readFileSync(join(DIR, `runs-${p}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RunRecord));
const ledger = JSON.parse(fs.readFileSync(join(DIR, 'ledger.json'), 'utf8')) as { calls: number; usd: number };
const caseOf = (id: string) => CASES.find((c) => c.id === id)!;
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : '-');

// ---- FINAL clauses: raw clauses + the pipeline fallback (pipeline.ts ~2474): only when the moved item has NO destination clause, and (closer/farther) a server-resolved reference exists.
interface Row { rec: RunRecord; c: (typeof CASES)[number]; brief: string; rawFields: Record<string, 0 | 1>; rawExact: boolean; finalFields: Record<string, 0 | 1>; finalExact: boolean; fallback?: unknown; finalClauses?: Clause[]; failed: boolean }
const rows: Row[] = recs.map((rec) => {
  const c = caseOf(rec.caseId);
  const brief = c.brief[rec.lang];
  const failed = !!rec.error;
  if (c.stage === 'chat' || failed) return { rec, c, brief, rawFields: rec.fields, rawExact: rec.exact, finalFields: rec.fields, finalExact: rec.exact, failed };
  const rc = c as RelationsCase;
  const raw = (rec.clauses as Clause[]) ?? [];
  let finalClauses = raw, fallback: unknown;
  if (raw.length === 0) {
    const fb = intentFallbackOf(brief);
    if (fb && (rc.reference || fb.kind === 'displacement')) {
      fallback = fb;
      finalClauses = [fb.kind === 'displacement' ? { kind: 'displacement', direction: fb.direction, frame: 'view', amount: fb.amount } : { kind: fb.kind, referenceId: rc.reference!, amount: fb.amount }];
    }
  }
  const fin = scoreRelations(rc.expect, finalClauses);
  return { rec, c, brief, rawFields: rec.fields, rawExact: rec.exact, finalFields: fin.fields, finalExact: fin.exact, fallback, finalClauses, failed };
});
const scored = rows.filter((r) => !r.failed);

const out: string[] = [];
const P = (s = '') => out.push(s);
const table = (head: string[], body: (string | number)[][]) => { P(`| ${head.join(' | ')} |`); P(`|${head.map(() => '---').join('|')}|`); for (const b of body) P(`| ${b.join(' | ')} |`); P(); };

// ---- accuracy tables
const acc = (rs: Row[], k: 'rawExact' | 'finalExact') => rs.filter((r) => r[k]).length;
const groups: [string, (r: Row) => boolean][] = [
  ['all (24; timeout counted wrong)', () => true], ['chat', (r) => r.rec.stage === 'chat'], ['relations', (r) => r.rec.stage === 'relations'],
  ['TR', (r) => r.rec.lang === 'tr'], ['EN', (r) => r.rec.lang === 'en'],
  ['chat TR', (r) => r.rec.stage === 'chat' && r.rec.lang === 'tr'], ['chat EN', (r) => r.rec.stage === 'chat' && r.rec.lang === 'en'],
  ['relations TR', (r) => r.rec.stage === 'relations' && r.rec.lang === 'tr'], ['relations EN', (r) => r.rec.stage === 'relations' && r.rec.lang === 'en'],
];
P('## 1. Overall exact accuracy (raw model answer vs FINAL after the deterministic fallback)'); P();
P('A request that failed with AI_TIMEOUT counts as wrong in the "24" columns; the "excl. timeout" columns drop it (23 answered).'); P();
table(['group', 'n', 'RAW exact', 'FINAL exact', 'RAW excl. timeout', 'FINAL excl. timeout'], groups.map(([name, f]) => {
  const g = rows.filter(f), s = g.filter((r) => !r.failed);
  return [name, g.length, pct(acc(g, 'rawExact'), g.length), pct(acc(g, 'finalExact'), g.length), pct(acc(s, 'rawExact'), s.length), pct(acc(s, 'finalExact'), s.length)];
}));
const diff = scored.filter((r) => r.rawExact !== r.finalExact);
P(`Cases where the fallback changed the verdict: ${diff.length}. Cases where it applied at all: ${scored.filter((r) => r.fallback).length}${scored.filter((r) => r.fallback).map((r) => ` ${r.rec.key}`).join(',')}.`); P();

// ---- per-field
const FIELDS: [string, string, 'chat' | 'relations'][] = [
  ['classification', 'classification (chat)', 'chat'], ['targets', 'target resolution (chat)', 'chat'], ['reference', 'reference resolution (chat)', 'chat'], ['note', 'note keeps number/refs (chat)', 'chat'],
  ['kind', 'operation type (kind)', 'relations'], ['direction', 'direction', 'relations'], ['frame', 'frame', 'relations'], ['amount', 'amount', 'relations'],
  ['distanceM', 'distanceM (+-0.005 in harness; +-0.01 spec)', 'relations'], ['referenceId', 'referenceId', 'relations'], ['noExtraClauses', 'no extra clauses', 'relations'], ['noForbiddenKind', 'no forbidden kind (negated)', 'relations'],
];
P('## 2. Per-field accuracy (answered requests only; a field counts only where the case scores it)'); P();
table(['field', 'RAW', 'FINAL'], FIELDS.map(([f, label, stage]) => {
  const g = scored.filter((r) => r.rec.stage === stage && f in r.rawFields);
  return [label, pct(g.filter((r) => r.rawFields[f] === 1).length, g.length), pct(g.filter((r) => r.finalFields[f] === 1).length, g.length)];
}));
P('Note: the harness distance tolerance is 0.005 m; every distanceM answer was exactly 0.1 or 0.2 so +-0.01 gives the same result. The only relations request that returned no answer is the timeout (excluded here).'); P();
P('## 3. TR vs EN, chat vs relations, per case'); P();
table(['case', 'stage', 'lang', 'RAW exact', 'FINAL exact', 'misses (raw)', 'model'], rows.map((r) => [r.rec.caseId, r.rec.stage, r.rec.lang, r.failed ? `ERROR ${r.rec.error}` : r.rawExact ? 'yes' : 'NO', r.failed ? 'ERROR' : r.finalExact ? 'yes' : 'NO', r.failed ? '-' : r.rec.misses.join(',') || '-', r.rec.model ?? '-']));

// ---- semantically wrong but schema-valid
P('## 4. Schema-valid but semantically wrong answers (parsed OK, wrong meaning)'); P();
for (const r of scored.filter((x) => !x.rawExact)) {
  const base = { key: r.rec.key, brief: r.brief, misses: r.rec.misses };
  if (r.rec.stage === 'chat') P(`- ${r.rec.key}: ${JSON.stringify({ ...base, toolNames: r.rec['toolNames'], moveTargets: r.rec['moveTargets'], moveReference: r.rec['moveReference'], note: r.rec['note'], resolved: r.rec['resolved'] })}`);
  else P(`- ${r.rec.key}: ${JSON.stringify({ ...base, clauses: r.rec['clauses'], otherKeys: r.rec['otherKeys'], parsedDiagnostics: r.rec['parsedDiagnostics'], finalClauses: r.finalClauses, fallbackApplied: r.fallback ?? null })}`);
}
P();

// ---- negation
P('## 5. Negated instructions'); P();
const neg = rows.filter((r) => r.rec.caseId === 'rel-negated-closer');
table(['key', 'brief', 'negatedMoveBrief()', 'intentFallbackOf()', 'raw destination clauses', 'final clauses'], neg.map((r) => [r.rec.key, `\`${r.brief}\``, String(negatedMoveBrief(r.brief)), JSON.stringify(intentFallbackOf(r.brief) ?? null), JSON.stringify(r.rec['clauses']), JSON.stringify(r.finalClauses ?? [])]));
P('Probe of the negation detector on other phrasings (deterministic, no model):'); P();
const probes = ['Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.', 'Don\'t move the coffee table closer to the TV unit; leave it where it is.', 'Do not move the coffee table closer to the TV unit.', 'Don\'t move the table closer to the TV unit.', 'Don\'t move it closer.', 'Keep the coffee table where it is, not closer to the TV unit.', 'Do not push the coffee table any closer to the TV unit.', 'Never move the coffee table closer.', 'Sehpayı TV ünitesinden uzaklaştırma.', 'Move the coffee table closer to the TV unit.'];
table(['brief', 'negatedMoveBrief', 'intentFallbackOf'], probes.map((p) => [`\`${p}\``, String(negatedMoveBrief(p)), JSON.stringify(intentFallbackOf(p) ?? null)]));
const replayFile = join(DIR, 'replay-negated-results.json');
if (fs.existsSync(replayFile)) {
  P('Replay of the recorded LIVE A5 answer through the real ProposalPipeline (RenodaBench living room, scripted relations answer, no paid call; spec replay/negated-replay.spec.ts):'); P();
  const rp = JSON.parse(fs.readFileSync(replayFile, 'utf8')) as Record<string, any>[];
  table(['key', 'live clauses', 'clauses reaching layout', 'table moved (m)', 'other items changed', 'intentOutcome', 'warnings'], rp.map((x) => [x.key, JSON.stringify(x.liveClauses), JSON.stringify(x.destinationReachingLayout), x.movedM, JSON.stringify(x.otherItemsChanged), `${x.intentStatus}${x.intentItems.length ? ' ' + JSON.stringify(x.intentItems) : ''}`, x.warnings.join(',')]));
}

// ---- cost / latency / tokens
const stat = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const med = s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN; return { n: xs.length, mean: xs.reduce((a, b) => a + b, 0) / (xs.length || 1), median: med, max: s.at(-1) ?? NaN }; };
P('## 6. Cost, latency, tokens'); P();
const totalUsd = recs.reduce((n, r) => n + r.costUsd, 0);
P(`Ledger: ${ledger.calls} requests, ${ledger.usd.toFixed(6)} USD (sum of JSONL: ${totalUsd.toFixed(6)} USD). Cap 24 requests / 1.00 USD.`); P();
const stages = ['chat', 'relations'] as const;
table(['stage', 'model', 'requests', 'USD total', 'USD / request', 'input tok', 'output tok', 'cacheRead tok', 'cacheWrite tok'], stages.map((s) => {
  const g = recs.filter((r) => r.stage === s), sum = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite') => g.reduce((n, r) => n + r.tokens[k], 0);
  return [s, [...new Set(g.flatMap((r) => (r.models as string[]) ?? []))].join(','), g.length, g.reduce((n, r) => n + r.costUsd, 0).toFixed(5), (g.reduce((n, r) => n + r.costUsd, 0) / g.length).toFixed(5), sum('input'), sum('output'), sum('cacheRead'), sum('cacheWrite')];
}));
const lat = (g: RunRecord[]) => stat(g.map((r) => r.latencyMs ?? NaN));
table(['stage', 'subset', 'n', 'mean ms', 'median ms', 'max ms'], [
  ...stages.flatMap((s) => { const a = lat(recs.filter((r) => r.stage === s)), b = lat(recs.filter((r) => r.stage === s && !r.error)); return [[s, 'all', a.n, Math.round(a.mean), Math.round(a.median), Math.round(a.max)], [s, 'excl. the timeout', b.n, Math.round(b.mean), Math.round(b.median), Math.round(b.max)]]; }),
  ['chat', 'excl. the first (cache write) call', ...(() => { const b = lat(recs.filter((r) => r.stage === 'chat' && r.tokens.cacheWrite > 5000 === false)); return [b.n, Math.round(b.mean), Math.round(b.median), Math.round(b.max)]; })()],
]);
const t = recs.find((r) => r.error);
if (t) P(`Failed request: ${t.key} ${t.error} after ${t.latencyMs} ms, cost recorded ${t.costUsd} USD, tokens 0 (no answer; the harness client timeout is 30 s).`);
fs.writeFileSync(join(DIR, 'analysis-tables.md'), out.join('\n') + '\n');
fs.writeFileSync(join(DIR, 'analysis-rows.json'), JSON.stringify(rows.map((r) => ({ key: r.rec.key, rawExact: r.rawExact, finalExact: r.finalExact, rawFields: r.rawFields, finalFields: r.finalFields, fallback: r.fallback ?? null, failed: r.failed })), null, 1));
console.log(out.join('\n'));
