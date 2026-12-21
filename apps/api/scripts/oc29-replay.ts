/**
 * OC-29 §5.2: the cost rules replayed on recorded DETAILED runs (see `lib/oc29-replay.ts`). No AI call, no database, no storage.
 *
 *   pnpm --filter @keyif/api exec tsx scripts/oc29-replay.ts <run dir> [<run dir> ...]
 *   (or OC29_REPLAY_RUNS=<dir>,<dir> instead of the arguments)
 *
 * Prints, per run, the loop's decisions under the rules before OC-29 and under sc-4c's (earlier-turn edits, escalation,
 * reviews, measures, the context decision of each agent call) and the reprice: an estimate, with its assumptions. Exit 0 when
 * every OC-29 property holds (no earlier-turn edit under sc-4c, no escalation on same-kind failures, one review), else 1.
 * Keep the run folders outside git: their transcripts hold the model's text.
 */
import { decisions, LEAN_ASSUMPTIONS, OC29_REPLAY_ENV, readRecordedRun, reprice, repriceLean } from './lib/oc29-replay';

function main(): number {
  const dirs = process.argv.slice(2).length > 0 ? process.argv.slice(2) : (process.env[OC29_REPLAY_ENV] ?? '').split(',').filter((dir) => dir.trim() !== '');
  if (dirs.length === 0) {
    console.error(`usage: oc29-replay.ts <run dir> ... (or ${OC29_REPLAY_ENV}=<dir>,<dir>)`);
    return 2;
  }
  let ok = true;
  for (const dir of dirs) {
    const run = readRecordedRun(dir);
    const decided = decisions(run);
    const priced = reprice(run, decided);
    const prunes = decided.context.filter((entry) => entry.sc4c === 'prune').length;
    const sameKind = decided.escalation.sc4c?.trigger === 'BUILD_FAILURES';
    const properties = { noEditsSc4c: prunes === 0, noSameKindEscalation: !sameKind, oneReview: decided.reviews.allowedSc4c === 1 };
    ok &&= Object.values(properties).every(Boolean);
    console.log(`\n== ${run.name} (${run.tier}, ${run.calls.length} calls)`);
    console.log(`recorded earlier-turn edits at seq: ${decided.edits.join(', ') || 'none'}; sc-4c prune decisions: ${prunes}`);
    console.log(`context (agent call: prompt -> projected without pruning, images, before / sc-4c): ${decided.context.map((entry) => `${entry.k}:${entry.prompt}->${entry.projected},${entry.images},${entry.before}/${entry.sc4c}`).join(' ')}`);
    console.log(`escalation before: ${JSON.stringify(decided.escalation.before)}; sc-4c: ${JSON.stringify(decided.escalation.sc4c)}`);
    console.log(`reviews asked ${decided.reviews.asked}, reviewer calls ${JSON.stringify(decided.reviews.calls)}; sc-4c allows ${decided.reviews.allowedSc4c}, reviewer cap ${decided.reviews.reviewerCapSc4c}`);
    console.log(`measures (agent call, update, accepted before / with the draft): ${decided.measures.map((m) => `${m.k}${m.update ? 'u' : ''}:${m.before}/${m.sc4c}`).join(' ')}`);
    console.log(`reprice: recorded ${priced.recordedUsd} USD -> ${priced.steps.map((entry) => `${entry.rule} ${entry.usd} (${entry.dropped} dropped)`).join(' -> ')}`);
    const b = priced.budgetLine;
    console.log(`budget line (75 % of ${b.budgetUsd} USD, or the escalated row's): recorded at agent call ${b.recorded ?? 'never'}, repriced at ${b.repriced ?? 'never'}; `
      + `repriced spend before the last agent call ${b.lastSpendUsd} against the line ${b.lineUsd}; before the first reviewer call ${b.reviewSpendUsd ?? '-'} against the reserve rule's ${b.reviewLimitUsd}`);
    console.log(`repriced breakdown (USD): ${JSON.stringify(priced.breakdown)}`);
    for (const note of priced.notes) console.log(`  - ${note}`);
    if (decided.escalation.sc4c?.trigger === 'REVIEW_DIFFERENCES') {
      const variant = reprice(run, decided, { reviewEscalation: false });
      const v = variant.budgetLine;
      console.log(`variant without the escalation after the one review: ${variant.steps.at(-1)!.usd} USD; budget line at agent call ${v.repriced ?? 'never'} (spend before the last agent call `
        + `${v.lastSpendUsd} against ${v.lineUsd}; before the first reviewer call ${v.reviewSpendUsd ?? '-'} against ${v.reviewLimitUsd}); breakdown ${JSON.stringify(variant.breakdown)}`);
    }
    // OC-29 lean (PHOTO_MODEL_COST_MODE=lean), an estimate whose steps say what kind of number they are.
    const lean = repriceLean(run, decided);
    console.log(`lean: escalation ${JSON.stringify(decided.escalation.lean)}, build phase from agent call ${decided.handoff ?? '-'}, review counts ${JSON.stringify(decided.reviewCounts)}`);
    console.log(`lean reprice: sc-4c ${lean.standardUsd} USD -> ${lean.steps.map((entry) => `${entry.rule} ${entry.usd} [${entry.kind}]`).join(' -> ')}`);
    console.log(`lean with the effort cut at 0 % / 50 %: ${lean.effortRange.none} / ${lean.effortRange.half} USD; if Sonnet wrote 30 % more: ${lean.sonnetMoreUsd ?? '-'} USD; `
      + `seed ${lean.seedTokens ?? '-'} tokens (${decided.seed ? `${decided.seed.zooms} zooms, ${decided.seed.textChars} characters` : '-'}); the build phase alone ${lean.buildPhaseUsd ?? '-'} USD`);
    if (lean.withoutBackUsd) console.log(`lean if the build phase did not go back to Opus: ${lean.withoutBackUsd.total} USD, the build phase alone ${lean.withoutBackUsd.buildPhase ?? '-'} USD`);
    console.log(`lean breakdown (USD): ${JSON.stringify(lean.breakdown)}; assumptions ${JSON.stringify(LEAN_ASSUMPTIONS)}`);
    for (const note of lean.notes) console.log(`  - ${note}`);
    console.log(`properties: ${JSON.stringify(properties)}`);
  }
  return ok ? 0 : 1;
}

process.exitCode = main();
