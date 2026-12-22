/**
 * OC-30 step 0 (`sc-4f`): the offline gate on recorded DETAILED runs (see `lib/oc30-step0.ts`). No AI call, no database, no
 * storage. Keep the run folders outside git: their transcripts hold the model's text.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc30-step0-replay.ts <batch dir>      (every M<nn> run folder in the batch)
 *
 * Prints per run the recorded cost and sc-4f's (decisions, rates and additions; then with the assumptions), the refused-try
 * counts, the review's cap and whether it completes, the escalation, and the joint lines before and with sc-4f; then the gate.
 * Exit 0 when the gate holds, else 1.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { jointLine, jointsUnmet } from '../src/photo-model/agent-joints';
import { jointReplay, readStep0Run, step0Replay, type Step0Result } from './lib/oc30-step0';

/** The batch-1 evaluation's joint verdicts (eval-result.json `syn.joints_check_validity`): product and build of each true alarm. */
const TRUE_ALARMS = [['M05-angel-berjer', 3], ['M47-teak-garden-armchair', 1], ['M24-madrid-bed', 1]] as const;
const MUST_COMPLETE = ['M49-oak-marble-dresser', 'M60-konsol'];
const MUST_NOT_ESCALATE = ['M19-walnut-tv-unit', 'M28-serenity-coffee-table'];

function main(): number {
  const batch = process.argv[2];
  if (!batch) { console.error('usage: oc30-step0-replay.ts <batch dir>'); return 2; }
  const names = readdirSync(batch).filter((name) => /^M\d/.test(name)).sort();
  const results: Step0Result[] = [];
  const falseCases: string[] = [];
  const trueKept: string[] = [];
  const trueLost: string[] = [];
  for (const name of names) {
    const run = readStep0Run(join(batch, name), name);
    const result = step0Replay(run);
    results.push(result);
    console.log(`\n== ${name} (${result.tier}) recorded ${result.recordedUsd} -> sc-4f ${result.sc4fUsd} (with assumptions ${result.withAssumptionsUsd})`);
    console.log(`  steps: ${result.steps.map((step) => `${step.rule} ${step.usd} [${step.kind}]`).join(' -> ')}`);
    console.log(`  refused tries counted: ${result.phantom.during} in the round, ${result.phantom.after} after its last call`);
    console.log(`  review: starts at call ${result.review.startAt ?? '-'}, sc-4f cap ${result.review.cap ?? '-'}, recorded ${result.review.recordedCalls} calls, answered ${result.review.answered}, cut ${result.review.recordedCut}, completes under sc-4f ${result.review.completes}`);
    console.log(`  escalation: recorded ${result.escalation.recorded ?? 'none'}, sc-4f ${result.escalation.sc4f ?? 'none'} (structural ${JSON.stringify(result.escalation.structural)}, counts ${JSON.stringify(result.escalation.counts)})`);
    for (const note of result.notes) console.log(`  - ${note}`);
    for (const build of jointReplay(join(batch, name))) {
      const before = jointsUnmet(build.before).map(jointLine).filter((line): line is string => line !== null);
      const now = jointsUnmet(build.sc4f).map(jointLine).filter((line): line is string => line !== null);
      if (before.length === 0 && now.length === 0) continue;
      const truth = TRUE_ALARMS.some(([product, b]) => product === name && b === build.build);
      console.log(`  joints b${build.build}${truth ? ' (true alarm)' : ''}: ${before.length} line(s) before, ${now.length} with sc-4f${now.length > 0 ? `: ${now.join(' | ')}` : ''}`);
      if (truth) (now.length > 0 ? trueKept : trueLost).push(`${name} b${build.build} (${now.length} of ${before.length} lines)`);
      else if (now.length > 0) falseCases.push(`${name} b${build.build} (${now.length} lines)`);
    }
  }
  const savings = results.map((result) => Math.round((result.recordedUsd - result.sc4fUsd) * 1000) / 1000).sort((a, b) => a - b);
  const median = savings.length % 2 === 1 ? savings[(savings.length - 1) / 2]! : (savings[savings.length / 2 - 1]! + savings[savings.length / 2]!) / 2;
  const dearer = results.filter((result) => result.sc4fUsd > result.recordedUsd).map((result) => result.name);
  const notComplete = MUST_COMPLETE.filter((name) => results.find((result) => result.name === name)?.review.completes !== true);
  const escalates = MUST_NOT_ESCALATE.filter((name) => results.find((result) => result.name === name)?.escalation.sc4f !== null);
  console.log('\n== gate');
  console.log(`recorded total ${Math.round(results.reduce((sum, r) => sum + r.recordedUsd, 0) * 1000) / 1000} USD, sc-4f ${Math.round(results.reduce((sum, r) => sum + r.sc4fUsd, 0) * 1000) / 1000}, with assumptions ${Math.round(results.reduce((sum, r) => sum + r.withAssumptionsUsd, 0) * 1000) / 1000}`);
  console.log(`median saving per run (decisions, rates, additions): ${Math.round(median * 1000) / 1000} USD (need >= 0.10)`);
  console.log(`runs dearer than recorded: ${dearer.join(', ') || 'none'}`);
  console.log(`reviews that must complete and do not: ${notComplete.join(', ') || 'none'}`);
  console.log(`runs that must not escalate and do: ${escalates.join(', ') || 'none'}`);
  console.log(`true alarms kept: ${trueKept.join('; ') || 'none'}; lost: ${trueLost.join('; ') || 'none'}`);
  console.log(`false alarm cases left: ${falseCases.length} (${falseCases.join('; ') || 'none'}) (need <= 2)`);
  const ok = median >= 0.1 && dearer.length === 0 && notComplete.length === 0 && escalates.length === 0 && trueLost.length === 0 && falseCases.length <= 2;
  console.log(`gate ${ok ? 'PASSES' : 'FAILS'}`);
  return ok ? 0 : 1;
}

process.exitCode = main();
