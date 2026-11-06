import {
  groupCohesion,
  LayoutRelationsSchema,
  solveLayout,
  type CohesionTrace,
} from '@keyif/scene-engine';
import { loadCorpus, deserialiseLayoutInput } from './layout-capture';
import { runDir } from './out-dir';

/**
 * Diagnostic, $0 and offline: re-solves a captured corpus with the working-tree solver and prints every `groupCohesion` predicate
 * (group, member, verdict, measured values), so a low mean can be traced to the rule that fails.
 *
 *   pnpm --filter @keyif/api exec tsx test/live/eval/seating-diagnose.ts <runId> [--failed]
 */
const [runId, ...rest] = process.argv.slice(2);
if (!runId) throw new Error('usage: seating-diagnose.ts <runId> [--failed]');
const onlyFailed = rest.includes('--failed');
const corpus = loadCorpus([{ runId, dir: runDir(runId) }]);
const tally = new Map<string, { ok: number; total: number }>();
for (const entry of corpus.entries) {
  const input = deserialiseLayoutInput(entry.capture.input);
  const result = solveLayout(input);
  const parsed = LayoutRelationsSchema.safeParse(input.relations);
  const relations = parsed.success ? parsed.data.items : [];
  const rows: CohesionTrace[] = [];
  groupCohesion(input, result.scene, relations, (t) => rows.push(t));
  const shown = rows.filter((r) => !onlyFailed || !r.ok);
  for (const r of rows) {
    const key = `${r.group}/${r.predicate}`;
    const t = tally.get(key) ?? { ok: 0, total: 0 };
    t.total++;
    if (r.ok) t.ok++;
    tally.set(key, t);
  }
  if (!shown.length) continue;
  console.log(`\n${entry.capture.cellKey}`);
  for (const r of shown) {
    const m = Object.entries(r.measured)
      .map(([k, v]) => `${k}=${v.toFixed(2)}`)
      .join(' ');
    console.log(
      `  ${r.ok ? 'ok  ' : 'FAIL'} ${r.group}/${r.predicate} ${r.member ?? r.anchor} ${m}`,
    );
  }
}
console.log('\nper predicate (ok/total)');
for (const [k, t] of [...tally].sort()) console.log(`  ${k.padEnd(24)} ${t.ok}/${t.total}`);
