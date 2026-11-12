import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { captureSafe } from '../../src/ai/propose/proposal-trace';
import { loadScenes, REPO, type BenchScene } from './scenes';
import { runScene, type BenchResult } from './run';
import { renderSheet } from './render';
import { identityVsBaseline, rowOf, setArm, type Arm, type Row } from './arms';

/**
 * AI-29 step 2 bench: the 12 B-flow (FULL_ROOM) scenes. A = HEAD, flag off; C = AI_SEATING_GROUPS=1 with the generator.
 * Run: TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step2.ts --run-id ai29-step2-r1
 */
const stable = (r: BenchResult) => JSON.stringify([r.finalScene, r.unplaced, r.measurements]);
const f = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? 'n/a' : n.toFixed(d));
const sameItems = (a: BenchResult, b: BenchResult) => JSON.stringify(a.finalScene.items) === JSON.stringify(b.finalScene.items);

export async function main(args = process.argv.slice(2)): Promise<void> {
  const runId = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : 'ai29-step2-r1';
  if (!runId || !/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id');
  const scenes: BenchScene[] = loadScenes().filter((s) => s.flow === 'B');
  const say = (s: string) => process.stdout.write(`${s}\n`);
  const out: Record<'A' | 'C', BenchResult[]> = { A: [], C: [] };
  const deterministic: Record<string, boolean> = {};
  for (const arm of ['A', 'C'] as Arm[]) {
    setArm(arm);
    for (const scene of scenes) {
      const r = await runScene(scene);
      out[arm as 'A' | 'C'].push(r);
      if (arm === 'C') deterministic[scene.id] = stable(r) === stable(await runScene(scene));
      say(`${arm} ${scene.id}: ${r.measurements.passed ? 'PASS' : 'FAIL'}`);
    }
  }
  setArm('A');
  const A = out.A.map(rowOf), C = out.C.map(rowOf);
  const identity = identityVsBaseline(out.A, resolve(REPO, 'out/placement-bench/f0-baseline-20261110/results.json'));
  const rated = JSON.parse(readFileSync(resolve(REPO, 'docs/tasks/ai/AI-28-F0-ratings-owner.json'), 'utf8')) as { ratings?: Record<string, string> } & Record<string, string>;
  const ratings = (rated.ratings ?? rated) as Record<string, string>;
  const living = (r: Row) => r.roomType === 'LIVING';
  const reasonOf = (r: Row) => r.seating?.fallbackReason ?? null;
  const outcome = (r: Row) => (r.seating ? `${r.seating.outcome}${reasonOf(r) && reasonOf(r) !== r.seating.outcome ? ` ${reasonOf(r)}` : ''}${r.seating.reasons.length > 1 ? ` [${r.seating.reasons.join(',')}]` : ''}` : '-');
  const idx = (id: string) => scenes.findIndex((s) => s.id === id);
  const changed = (id: string) => !sameItems(out.A[idx(id)]!, out.C[idx(id)]!);
  const flagList = (rs: Row[], key: 'coffeeOutsideComfort' | 'noGoodFocalSeat') => rs.filter((r) => living(r) && r[key]).map((r) => r.id).join(', ') || 'none';
  const count = (rs: Row[], key: 'coffeeOutsideComfort' | 'noGoodFocalSeat') => rs.filter((r) => living(r) && r[key]).length;
  const blockedList = (rs: Row[]) => `${rs.reduce((n, r) => n + r.windowBlockedSeats.length, 0)} (${rs.filter((r) => r.windowBlockedSeats.length).map((r) => `${r.id}:${r.windowBlockedSeats.length}`).join(', ') || 'none'})`;
  const eligible = C.filter(living);
  const fallbacks = eligible.filter((r) => r.seating?.outcome === 'FALLBACK');
  const committed = eligible.filter((r) => r.seating?.outcome === 'COMMITTED');
  const already = eligible.filter((r) => r.seating?.outcome === 'ALREADY_GOOD');
  const rate = (100 * fallbacks.length) / Math.max(1, eligible.length);
  const directUse = scenes.map((s) => s.id).filter((id) => ratings[id] === 'direct-use');
  const unusable = scenes.map((s) => s.id).filter((id) => ratings[id] === 'unusable' || id === 'b-balcony');
  const header = '| Scene | Rated | Mandatory | BLOCK / WARNING | Seating outcome | Items | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |\n|---|---|---|---|---|---:|---:|---:|---|---|---|\n';
  const line = (r: Row) => `| ${r.id} | ${ratings[r.id] ?? '-'} | ${r.mandatoryPass ? 'PASS' : 'FAIL'}${r.failedMandatory.length ? ` (${r.failedMandatory.join(',')})` : ''} | ${r.blocks.join(',') || '-'} / ${r.warnings.join(',') || '-'} | ${outcome(r)} | ${out.C[idx(r.id)]!.finalScene.items.length} | ${f(r.placedRatio)} | ${f(r.pathM, 1)} | ${r.coffeeGaps.join(', ') || '-'} | ${r.seatTv.map((p) => `${p.seat}:${f(p.gapM)}m/${p.angleDeg ?? 'n/a'}°`).join(' ') || '-'} | ${r.coffeeOutsideComfort ? 'x' : ''}${r.noGoodFocalSeat ? 'F' : ''} |`;
  const summary = (name: string, rs: Row[], results: BenchResult[]) => `| ${name} | ${rs.filter((r) => r.mandatoryPass).length}/${rs.length} | ${rs.reduce((s, r) => s + r.newBlocks, 0)} | ${count(rs, 'coffeeOutsideComfort')} | ${count(rs, 'noGoodFocalSeat')} | ${results.filter((r) => r.completed).every((r) => JSON.stringify(r.finalScene.items.map((i) => i.productId).sort()) === JSON.stringify(out.A[results.indexOf(r)]!.finalScene.items.map((i) => i.productId).sort())) ? 0 : 'CHANGED'} |`;
  const md = `# AI-29 step 2 results (FULL_ROOM, bench arms A / C)

Run: \`${runId}\`. Offline scripted FakeAi, real pipeline, the ${scenes.length} B-flow (FULL_ROOM) scenes. No live calls, no DB.
Arms: **A** = HEAD, flag off. **C** = \`AI_SEATING_GROUPS=1\`, generator on (virtual members, ALREADY_GOOD gate on today's solver result only).
Reproduce: \`cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step2.ts --run-id ${runId}\`.
Sheet for the owner (arm C results, 3-way rating control): \`out/placement-bench/${runId}/index.html\`.

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product multiset vs A |
|---|---:|---:|---:|---:|---:|
${summary('A', A, out.A)}
${summary('C', C, out.C)}

- coffeeOutsideComfort, living scenes: A: ${flagList(A, 'coffeeOutsideComfort')} | C: ${flagList(C, 'coffeeOutsideComfort')}
- noGoodFocalSeat, living scenes: A: ${flagList(A, 'noGoodFocalSeat')} | C: ${flagList(C, 'noGoodFocalSeat')}
- windowBlockedSeats (seats overlapping a window span +0.1 m within 0.5 m of its wall, all scenes): A: ${blockedList(A)} | C: ${blockedList(C)}

## Fallback rate (arm C)

- Eligible FULL_ROOM living scenes: ${eligible.length}; COMMITTED ${committed.length} (${committed.map((r) => r.id).join(', ') || '-'}); ALREADY_GOOD ${already.length} (${already.map((r) => r.id).join(', ') || '-'}); FALLBACK ${fallbacks.length} = ${rate.toFixed(0)}%${rate > 30 ? ' **ABOVE the 30% STOP line**' : ''}.
- Fallback reasons: ${fallbacks.map((r) => `${r.id}=${reasonOf(r)}`).join('; ') || 'none'}.
- Non-living scenes (never eligible): ${C.filter((r) => !living(r)).map((r) => `${r.id}=${outcome(r)}`).join('; ')}.

## Per-scene, arm C

${header}${C.map(line).join('\n')}

## Per-scene, arm A (HEAD)

${header}${A.map(line).join('\n')}

## Owner-rated direct-use B scenes under arm C

${directUse.map((id) => `- ${id}: ${changed(id) ? `CHANGED (${outcome(C[idx(id)]!)}; mandatory ${C[idx(id)]!.mandatoryPass ? 'PASS' : 'FAIL'})` : 'unchanged (identical item poses)'}`).join('\n')}

Changed: ${directUse.filter(changed).join(', ') || 'none'} (${directUse.filter(changed).length}/${directUse.length}).

## Unusable (or small-fix balcony) B scenes under arm C

${unusable.map((id) => `- ${id}: ${changed(id) ? 'changed' : 'UNCHANGED'} (${outcome(C[idx(id)]!)})`).join('\n')}

## Flag off is byte-identical (arm A vs the stored F0 baseline run)

${identity ? `${identity.compared} scenes compared field by field: ${identity.differing.length ? `DIFFERENT: ${identity.differing.map((d) => `${d.id} [${d.fields.join(',')}]`).join('; ')}` : 'all identical.'}` : 'baseline file not found.'}

## Determinism (arm C, two runs per scene)

${Object.values(deterministic).every(Boolean) ? 'All scenes replay identically (finalScene, unplaced, measurements).' : `NOT deterministic: ${Object.entries(deterministic).filter(([, v]) => !v).map(([k]) => k).join(', ')}`}

Metadata:

\`\`\`json
${JSON.stringify({ runId, gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(), capturedAt: new Date().toISOString(), scenes: scenes.length }, null, 2)}
\`\`\`
`;
  const dir = resolve(REPO, 'out/placement-bench', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'results.json'), JSON.stringify({ identity, rows: { A, C }, deterministic, seatingTraces: out.C.map((r) => ({ id: r.id, seating: (r as { seating?: unknown }).seating ?? null })) }, null, 2));
  writeFileSync(resolve(dir, 'results-C-full.json'), JSON.stringify({ results: out.C }, null, 2));
  writeFileSync(resolve(dir, 'fixtures.json'), JSON.stringify(captureSafe({ scenes }), null, 2));
  writeFileSync(resolve(dir, 'index.html'), renderSheet(runId, out.C));
  writeFileSync(resolve(REPO, 'docs/tasks/ai/AI-29-step2-results.md'), md);
  say(dir);
}
if (require.main === module) main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.stack : 'step 2 bench failed'}\n`); process.exitCode = 1; });
