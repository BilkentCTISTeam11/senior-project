import {
  detectGroups,
  groupCohesion,
  LayoutRelationsSchema,
  placedItemRotationY,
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
  const shown = () => rows.filter((r) => !onlyFailed || !r.ok);
  for (const r of rows) {
    const key = `${r.group}/${r.predicate}`;
    const t = tally.get(key) ?? { ok: 0, total: 0 };
    t.total++;
    if (r.ok) t.ok++;
    tally.set(key, t);
  }
  // Which side of the sofa the coffee table is on (groupCohesion only measures the gap): > 0 is in front of the sofa.
  for (const group of detectGroups(
    result.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })),
    input.products,
    relations,
  )) {
    const sofa = result.scene.items.find((i) => i.id === group.anchor);
    const coffee = result.scene.items.find(
      (i) => i.id === group.members.find((m) => m.role === 'coffee')?.id,
    );
    if (group.type !== 'seating' || !sofa || !coffee) continue;
    const a = placedItemRotationY(sofa, input.room.floorPolygon);
    const front =
      (coffee.position.x - sofa.position.x) * Math.sin(a) +
      (coffee.position.z - sofa.position.z) * Math.cos(a);
    const key = 'seating/coffeeInFront';
    const t = tally.get(key) ?? { ok: 0, total: 0 };
    t.total++;
    if (front > 0) t.ok++;
    tally.set(key, t);
    rows.push({
      group: 'seating',
      anchor: sofa.id,
      member: coffee.id,
      predicate: 'coffeeInFront',
      ok: front > 0,
      measured: { frontM: front },
    });
  }
  if (!shown.length && !rows.some((r) => r.predicate === 'coffeeInFront' && !r.ok)) continue;
  console.log(`\n${entry.capture.cellKey}`);
  for (const r of shown()) {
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
