/**
 * OC-30 step 5 (`sc-5b`), offline gate: the blind answers of `<step5 dir>/answers/p<nn>.json` against the finished builds of a
 * recorded batch (see `lib/oc30-step5.ts` for the labels). No AI call, no database. The answers are sub-agents', not a person's.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc30-step5-gate.ts <batch dir> <step5 dir>
 *
 * Exit 0 when the gate holds, else 1.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReadings, compareAnswers, type Comparison } from '../src/photo-model/agent-readings';
import { glbPartMeshes } from '../src/photo-model/agent-thickness';
import { parseReviewAnswers, REVIEW_QUESTIONS } from '../src/photo-model/review-questions';
import { CLEAN, MAJOR_LABELS, OTHER_LABELS } from './lib/oc30-step5';

function main(): number {
  const [batch, step5] = process.argv.slice(2);
  if (!batch || !step5) { console.error('usage: oc30-step5-gate.ts <batch dir> <step5 dir>'); return 2; }
  const key = JSON.parse(readFileSync(join(step5, 'key.json'), 'utf8')) as Record<string, string>;
  let cannot = 0, none = 0, unparsed = 0, caught = 0, major = 0, falseAll = 0, falseClean = 0, agreeClean = 0, unreadClean = 0;
  const falseBy: Record<string, number> = {}, tally: Record<string, Record<string, number>> = {};
  for (const [id, run] of Object.entries(key).sort((a, b) => a[1].localeCompare(b[1]))) {
    const answers = parseReviewAnswers(readFileSync(join(step5, 'answers', `${id}.json`), 'utf8')) ?? [];
    const build = buildReadings(glbPartMeshes(readFileSync(join(batch, run, 'evidence/build.glb'))) ?? []);
    if (!build) { console.error(`${run}: not read`); return 1; }
    const compared = compareAnswers(answers, build);
    unparsed += REVIEW_QUESTIONS.length - answers.length;
    const of = (verdict: Comparison['verdict']): Comparison[] => compared.filter((each) => each.verdict === verdict);
    cannot += of('cannot_tell').length; none += compared.filter((each) => each.answer === 'none').length;
    for (const each of compared) { tally[each.q] ??= {}; tally[each.q]![each.verdict] = (tally[each.q]![each.verdict] ?? 0) + 1; }
    const labels = MAJOR_LABELS[run] ?? {};
    const known = new Set([...Object.values(labels).flat(), ...(OTHER_LABELS[run] ?? [])]);
    const falses = of('contradict').filter((each) => !known.has(each.q));
    falseAll += falses.length;
    for (const each of falses) falseBy[each.q] = (falseBy[each.q] ?? 0) + 1;
    if (CLEAN.includes(run)) { falseClean += of('contradict').length; agreeClean += of('agree').length; unreadClean += of('unread').length; }
    console.log(`\n== ${run} (${id}): ${of('agree').length} agree, ${of('contradict').length} contradict, ${of('unread').length} unread, ${of('cannot_tell').length} cannot tell, ${of('none').length} none`);
    for (const each of of('contradict')) console.log(`  ${known.has(each.q) ? '     ' : 'FALSE'} ${each.q}: photos ${each.photos.join(',')} say ${each.answer}; ${each.reading}`);
    if (CLEAN.includes(run)) console.log(`   agree: ${of('agree').map((each) => `${each.q}=${each.answer}`).join('; ')}\n   unread: ${of('unread').map((each) => `${each.q}=${each.answer}`).join('; ')}`);
    for (const [index, questions] of Object.entries(labels)) {
      major += 1;
      const hits = of('contradict').filter((each) => questions.includes(each.q));
      if (hits.length > 0) caught += 1;
      console.log(`  defect ${index}: ${hits.length > 0 ? `CAUGHT by ${hits.map((hit) => hit.q).join(', ')}` : questions.length === 0 ? 'missed (no question names it)' : `missed (${questions.map((q) => { const each = compared.find((entry) => entry.q === q); return `${q}: ${each ? `${each.answer}, ${each.verdict}` : 'not answered'}`; }).join('; ')})`}`);
    }
  }
  const all = Object.keys(key).length * REVIEW_QUESTIONS.length;
  console.log('\n== per question', JSON.stringify(tally, null, 0));
  console.log('== false by question', JSON.stringify(falseBy));
  const share = caught / major, cannotShare = (cannot + unparsed) / (all - none);
  const holds = { caught: share >= 0.6, cannotTell: cannotShare < 0.3, clean: falseClean === 0, falseFindings: falseAll <= Object.keys(key).length };
  console.log(`\ncaught ${caught} of ${major} (${(100 * share).toFixed(0)} %, gate 60 %)\ncannot tell ${cannot} + ${unparsed} unparsed of ${all - none} not "none" (${(100 * cannotShare).toFixed(0)} %, gate < 30 %); of all ${all}: ${((100 * (cannot + unparsed)) / all).toFixed(0)} %`);
  console.log(`clean three: ${agreeClean} agree, ${falseClean} contradict, ${unreadClean} unread\nfalse findings ${falseAll} on ${Object.keys(key).length} products (${(falseAll / Object.keys(key).length).toFixed(1)} each; limit set by the architect review: 1.0)`);
  console.log(`GATE ${JSON.stringify(holds)}`);
  return Object.values(holds).every(Boolean) ? 0 : 1;
}
process.exitCode = main();
