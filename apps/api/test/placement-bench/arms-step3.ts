import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { captureSafe } from '../../src/ai/propose/proposal-trace';
import { loadScenes, REPO, type BenchScene } from './scenes';
import { importCaptures } from './runner';
import { runScene, type BenchResult } from './run';
import { renderSheet } from './render';
import { identityVsBaseline, rowOf, setArm, type Arm, type Row } from './arms';

/**
 * AI-29 step 3 bench: all 25 scenes (24 fixtures + a-capture-1), arms A (flag off), B (flag on, generator off = ghost fix only),
 * C (flag on, generator on). `--ref <runId>` compares arm C with the C results of an earlier run (its results-C-full.json).
 * Run: TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step3.ts --run-id ai29-step3a-r1 --ref ai29-step3-pre
 * The report fragment is written to out/placement-bench/<run>/report.md (the results doc is composed from it).
 */
const stable = (r: BenchResult) => JSON.stringify([r.finalScene, r.unplaced, r.measurements]);
const items = (r: BenchResult) => JSON.stringify(r.finalScene.items);
const f = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? 'n/a' : n.toFixed(d));

export async function main(args = process.argv.slice(2)): Promise<void> {
  const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const runId = arg('--run-id') ?? 'ai29-step3a-r1';
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id');
  const captures = importCaptures('/Users/utkukaya/renoda-captures/layout');
  const scenes: BenchScene[] = [...loadScenes(), ...captures.scenes.filter((s) => s.id === 'a-capture-1')];
  const say = (s: string) => process.stdout.write(`${s}\n`);
  const out: Record<Arm, BenchResult[]> = { A: [], B: [], C: [] };
  const deterministic: Record<string, boolean> = {};
  for (const arm of ['A', 'B', 'C'] as Arm[]) {
    setArm(arm);
    for (const scene of scenes) {
      const r = await runScene(scene);
      out[arm].push(r);
      if (arm === 'C') deterministic[scene.id] = stable(r) === stable(await runScene(scene));
      say(`${arm} ${scene.id}: ${r.measurements.passed ? 'PASS' : 'FAIL'}`);
    }
  }
  setArm('A');
  const rows = { A: out.A.map(rowOf), B: out.B.map(rowOf), C: out.C.map(rowOf) };
  const identity = identityVsBaseline(out.A, resolve(REPO, 'out/placement-bench/f0-baseline-20261110/results.json'));
  const rated = JSON.parse(readFileSync(resolve(REPO, 'docs/tasks/ai/AI-28-F0-ratings-owner.json'), 'utf8')) as { ratings?: Record<string, string> } & Record<string, string>;
  const ratings = (rated.ratings ?? rated) as Record<string, string>;
  const refFile = arg('--ref') ? resolve(REPO, 'out/placement-bench', arg('--ref')!, 'results-C-full.json') : null;
  const ref = refFile && existsSync(refFile) ? (JSON.parse(readFileSync(refFile, 'utf8')) as { results: BenchResult[] }).results : null;
  const seatingOf = (r: BenchResult) => (r as { seating?: { outcome: string; fallbackReason?: string; reasons: string[]; archetype?: string } }).seating;
  const outcome = (r: BenchResult) => { const s = seatingOf(r); return s ? `${s.outcome}${s.fallbackReason && s.fallbackReason !== s.outcome ? ` ${s.fallbackReason}` : ''}` : '-'; };
  const idx = (id: string) => scenes.findIndex((s) => s.id === id);
  const vsA = (i: number) => (items(out.A[i]!) === items(out.C[i]!) ? 'same' : 'CHANGED');
  const vsB = (i: number) => (items(out.B[i]!) === items(out.C[i]!) ? 'same' : 'diff');
  const vsRef = (i: number) => { const old = ref?.find((x) => x.id === scenes[i]!.id); return old ? (items(old) === items(out.C[i]!) ? 'same' : 'CHANGED') : 'n/a'; };
  const line = (i: number) => {
    const s = scenes[i]!, r = rows.C[i]!, a = rows.A[i]!;
    return `| ${s.id} | ${s.flow} | ${s.roomType} | ${ratings[s.id] ?? '-'} | ${outcome(out.C[i]!)} | ${a.mandatoryPass ? 'PASS' : 'FAIL'} -> ${r.mandatoryPass ? 'PASS' : 'FAIL'}${r.failedMandatory.length ? ` (${r.failedMandatory.join(',')})` : ''} | ${r.blocks.join(',') || '-'} | ${f(r.placedRatio)} | ${f(r.pathM, 1)} | ${r.windowBlockedSeats.length} | ${vsA(i)} | ${vsB(i)} | ${vsRef(i)} |`;
  };
  const direct = scenes.map((s) => s.id).filter((id) => ratings[id] === 'direct-use');
  const changedDirect = direct.filter((id) => vsA(idx(id)) === 'CHANGED');
  const changedDirectRef = ref ? direct.filter((id) => vsRef(idx(id)) === 'CHANGED') : [];
  const md = `Run \`${runId}\` (ref ${arg('--ref') ?? 'none'}), HEAD ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()}.

| Scene | Flow | Room | Rated | Arm C outcome | Mandatory A -> C | BLOCK | Placed | Path m | Window-blocked seats | C vs A | C vs B | C vs ref |
|---|---|---|---|---|---|---|---:|---:|---:|---|---|---|
${scenes.map((_, i) => line(i)).join('\n')}

- Mandatory pass: A ${rows.A.filter((r) => r.mandatoryPass).length}/${scenes.length}, B ${rows.B.filter((r) => r.mandatoryPass).length}/${scenes.length}, C ${rows.C.filter((r) => r.mandatoryPass).length}/${scenes.length}. New BLOCKs: A ${rows.A.reduce((n, r) => n + r.newBlocks, 0)}, B ${rows.B.reduce((n, r) => n + r.newBlocks, 0)}, C ${rows.C.reduce((n, r) => n + r.newBlocks, 0)}.
- Window-blocked seats (sum over scenes): A ${rows.A.reduce((n, r) => n + r.windowBlockedSeats.length, 0)}, C ${rows.C.reduce((n, r) => n + r.windowBlockedSeats.length, 0)}.
- Owner-rated direct-use scenes (${direct.length}) changed C vs A: ${changedDirect.join(', ') || 'none'}; vs ref: ${ref ? changedDirectRef.join(', ') || 'none' : 'n/a'}.
- Scenes changed C vs ref: ${ref ? scenes.filter((_, i) => vsRef(i) === 'CHANGED').map((s) => s.id).join(', ') || 'none' : 'n/a'}.
- Flag off vs stored F0 baseline: ${identity ? `${identity.compared} compared, ${identity.differing.length ? `DIFFERENT ${identity.differing.map((d) => `${d.id}[${d.fields.join(',')}]`).join('; ')}` : 'all identical'}` : 'baseline not found'}.
- Determinism (arm C): ${Object.values(deterministic).every(Boolean) ? 'all scenes replay identically' : `NOT deterministic: ${Object.entries(deterministic).filter(([, v]) => !v).map(([k]) => k).join(', ')}`}.
`;
  type U = { itemId?: string | null; category?: string; reason: string; fitReason?: string; explanation?: { code: string; en: string; tr: string } };
  const claims = (r: BenchResult) => (r.unplaced as U[]).filter((u) => u.fitReason);
  const explained = (r: BenchResult) => (r.unplaced as U[]).filter((u) => u.explanation);
  const claimScenes = scenes.map((s, i) => ({ s, c: claims(out.C[i]!) })).filter((x) => x.c.length > 0);
  const claimTable = `
### NO_FIT claims (arm C)

| Scene | Flow | Unfit item | Fit reason | Kept as | Placed | Mandatory A -> C |
|---|---|---|---|---|---:|---|
${claimScenes.map(({ s, c }) => { const i = idx(s.id); return c.map((u) => `| ${s.id} | ${s.flow} | ${u.category} | ${u.fitReason} | ${u.reason} | ${f(rows.C[i]!.placedRatio)} | ${rows.A[i]!.mandatoryPass ? 'PASS' : 'FAIL'} -> ${rows.C[i]!.mandatoryPass ? 'PASS' : 'FAIL'} |`).join('\n'); }).join('\n') || '| none | | | | | | |'}

- Owner rule (system placed what fits, every unplaced item has a reason and an explanation, no new BLOCK, proposal produced): ${claimScenes.map(({ s, c }) => { const r = out.C[idx(s.id)]!; const ok = r.completed && !r.failure && r.measurements.newBlocks.length === 0 && (r.unplaced as U[]).every((u) => !!u.explanation && !!u.reason) && r.finalScene.items.length - s.fixed.length === s.items.length - c.length; return `${s.id} ${ok ? 'MET' : 'NOT MET'}`; }).join('; ') || 'n/a'}.
- Scenes with a NO_FIT claim: ${claimScenes.map((x) => x.s.id).join(', ') || 'none'}.
- Arm A / B (flag off / ghost fix only) scenes with any explanation or fit reason: ${scenes.filter((_, i) => explained(out.A[i]!).length + claims(out.A[i]!).length > 0).map((s) => s.id).join(', ') || 'none'} (flag off must be none).
- Scenes with a plain explanation but no claim (solver left an item out, no impossibility proven): ${scenes.filter((_, i) => explained(out.C[i]!).length > 0 && claims(out.C[i]!).length === 0).map((s) => s.id).join(', ') || 'none'}.
- Explanation text (arm C):
${claimScenes.map(({ s, c }) => c.map((u) => `  - ${s.id} / ${u.category} (${u.fitReason}): EN "${u.explanation!.en}" TR "${u.explanation!.tr}"`).join('\n')).join('\n') || '  - none'}
`;
  const dir = resolve(REPO, 'out/placement-bench', runId);
  mkdirSync(dir, { recursive: true });
  const meta = { runId, ref: arg('--ref') ?? null, gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(), capturedAt: new Date().toISOString(),
    arms: { A: 'flag off', B: 'AI_SEATING_GROUPS=1 AI_SEATING_GENERATOR=0', C: 'AI_SEATING_GROUPS=1' }, scenes: scenes.length };
  writeFileSync(resolve(dir, 'results.json'), JSON.stringify({ meta, identity, rows, deterministic, seatingTraces: out.C.map((r) => ({ id: r.id, seating: (r as { seating?: unknown }).seating ?? null })) }, null, 2));
  writeFileSync(resolve(dir, 'results-C-full.json'), JSON.stringify({ meta, results: out.C }, null, 2));
  writeFileSync(resolve(dir, 'results-A-full.json'), JSON.stringify({ meta, results: out.A }, null, 2));
  writeFileSync(resolve(dir, 'results-B-full.json'), JSON.stringify({ meta, results: out.B }, null, 2));
  writeFileSync(resolve(dir, 'fixtures.json'), JSON.stringify(captureSafe({ scenes }), null, 2));
  writeFileSync(resolve(dir, 'index.html'), renderSheet(runId, out.C));
  writeFileSync(resolve(dir, 'report.md'), md + claimTable);
  say(md + claimTable);
  say(dir);
}
if (require.main === module) main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.stack : 'arms bench failed'}\n`); process.exitCode = 1; });
void ([] as Row[]);
