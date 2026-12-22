/**
 * OC-33's offline gate: `tsx scripts/oc33-run-control-replay.ts <smoke run folder> <batch folder>`. Reads files only. Exit code 1 when a gate fails.
 */
import { join } from 'node:path';
import { isCalculation, ZOOM_TURNS_BEFORE_MEASURE, ZOOMS_BEFORE_MEASURE } from '../src/photo-model/agent-run-control';
import { programs, readOc33Run, replayOc33, runDirs, type Oc33Result } from './lib/oc33-run-control';

const [smokeRoot, batchRoot] = process.argv.slice(2);
if (!smokeRoot || !batchRoot) throw new Error('usage: oc33-run-control-replay.ts <smoke run folder> <batch folder>');
const batch = new Map(runDirs(batchRoot).map((name) => [name, readOc33Run(join(batchRoot, name), name)]));
const smoke = runDirs(smokeRoot).map((name) => readOc33Run(join(smokeRoot, name), name));
const n = (value: number, digits = 3): string => value.toFixed(digits);
const line = (r: Oc33Result): string => `${r.name.padEnd(28)} ${r.tier.padEnd(8)} recorded ${n(r.recorded)}  counted ${n(r.counted)}  | regions/turns before measure ${r.before.regions}/${r.before.turns} -> ${r.after.regions}/${r.after.turns}`
  + `  | removed ${r.removed.zoomTurns} zoom turns, ${r.removed.reviewCalls} review calls; ${r.removed.regionsCut} regions not shown | first measure: not zoomed ${r.firstMeasure?.notZoomed.join(' -> ') ?? '-'}, parts unseen ${r.firstMeasure?.unseen.join(' -> ') ?? '-'} of ${r.firstMeasure?.parts ?? '-'}`
  + `${r.added.length > 0 ? ` | added: ${r.added.join('; ')}` : ''}`;

console.log('== the smoke on Claude 5.6 (COUNTED: at recorded tokens)');
const smokeResults = smoke.map((run) => replayOc33(run, run.finished ? null : batch.get(run.name) ?? null));
for (const result of smokeResults) console.log(line(result));
console.log('\n== batch 1 on Claude 5.5 (COUNTED: at recorded tokens)');
const batchResults = [...batch.values()].map((run) => replayOc33(run));
for (const result of batchResults) console.log(line(result));
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
console.log(`batch 1 total: recorded ${n(sum(batchResults.map((r) => r.recorded)))}, counted ${n(sum(batchResults.map((r) => r.counted)))}`);

const FACTORS = [0.4, 0.6, 0.8];
console.log(`\n== ASSUMED: the smoke's products at effort medium (factor ${FACTORS.join(' / ')} on the agent's output; the thinking of removed turns half kept; M09's rest from batch 1)`);
for (const result of smokeResults) {
  const limit = replayOc33(batch.get(result.name)!).recorded + 0.06;
  console.log(`${result.name.padEnd(28)} ${FACTORS.map((factor) => n(result.assumed(factor), 2)).join(' / ')} USD  (batch 1 + 0.06: ${n(limit, 2)})`);
}
// How much more 5.6 wrote than 5.5 in what is left after the budget, on the three finished runs: the bridge to the other products.
const finished = smokeResults.filter((_r, i) => smoke[i]!.finished);
const ratios = finished.map((r) => r.outputs.kept / batchResults.find((b) => b.name === r.name)!.outputs.kept);
console.log(`\noutput left after the budget, 5.6 high over 5.5 high: ${ratios.map((ratio) => n(ratio, 2)).join(', ')}`);
const mean = sum(ratios) / ratios.length;
console.log(`== ASSUMED: every batch-1 product on 5.6 at medium (its 5.5 output x ${n(mean, 2)} x factor)`);
for (const result of batchResults) console.log(`${result.name.padEnd(28)} ${FACTORS.map((factor) => n(result.assumed(factor * mean), 2)).join(' / ')} USD  (recorded ${n(result.recorded, 2)})`);

const all = [...smokeResults, ...batchResults];
const sources = [...programs(smokeRoot), ...programs(batchRoot)].filter((entry) => !entry.file.includes('/evidence/'));
const flagged = sources.filter((entry) => isCalculation('python', entry.code));
const gates: [string, boolean, string][] = [
  ['3. counted, additions included: no run dearer but for a verdict or a colour it did not get before', all.every((r) => r.counted <= r.recorded + 0.03 || r.added.length > 0), all.filter((r) => r.counted > r.recorded).map((r) => `${r.name} +${n(r.counted - r.recorded)}${r.added.length > 0 ? ' (added calls)' : ''}`).join(', ') || 'none dearer'],
  ['4. regions and turns before the first measure inside the budget', all.every((r) => r.after.regions <= ZOOMS_BEFORE_MEASURE && r.after.turns <= ZOOM_TURNS_BEFORE_MEASURE), `most ${Math.max(...all.map((r) => r.after.regions))} regions, ${Math.max(...all.map((r) => r.after.turns))} turns`],
  ['4b. the budget adds at most one "not zoomed" refusal to a first measure', all.every((r) => !r.firstMeasure || r.firstMeasure.notZoomed[1] <= r.firstMeasure.notZoomed[0] + 1), all.filter((r) => r.firstMeasure && r.firstMeasure.notZoomed[1] > r.firstMeasure.notZoomed[0]).map((r) => r.name).join(', ') || 'adds none'],
  ['5. calculators', flagged.length === 4 && flagged.every((entry) => entry.file.includes('M09-gri-berjer') && entry.file.startsWith(smokeRoot)), `${flagged.length} of ${sources.length} recorded Python programs flagged`],
];
console.log('');
for (const [name, ok, detail] of gates) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
process.exit(gates.every(([, ok]) => ok) ? 0 : 1);
