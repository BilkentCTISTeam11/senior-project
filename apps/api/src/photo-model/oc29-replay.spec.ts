import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decisions, earlierTurnEdits, OC29_REPLAY_ENV, readRecordedRun, reprice, repriceLean, type RecordedRun } from '../../scripts/lib/oc29-replay';
import type { StoredMessage } from './agent-transcript';

/**
 * OC-29 §5.2: the cost rules replayed. A synthetic run always (the shape of paid run b608402b: two non-manifold failures, a
 * pruned conversation, two reviews); the recorded runs when OC29_REPLAY_RUNS names their folders (kept outside git: the
 * transcripts hold the model's text), as the re-finish pack is (`refinish-pack.spec.ts`).
 */
const use = (id: string, name: string, input: Record<string, unknown> = {}): StoredMessage => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
const result = (id: string, text: string, error = false): StoredMessage => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(error ? { is_error: true } : {}) }] });
const STRICT = 'forma strict check failed (exit 3): | line 6: invariant violation on \'apron\': non-manifold result (WT=false); extend cutter/overlap by +1.000';
const review = (j: number, differences: number) => `Independent review #${j} (verify each point yourself with zoom before acting; apply only what the photos confirm):\n${JSON.stringify({
  parts: [], missing: [], invented: [], differences: Array.from({ length: differences }, (_v, i) => ({ part: `p${i}`, photos: '0', evidence: 'photo 0', model: 'x', fix: 'y' })),
})}`;

function synthetic(): RecordedRun {
  const opening: StoredMessage = { role: 'user', content: [{ type: 'text', text: 'Photo 0:' }, { type: 'image', ref: { kind: 'photo', i: 0 } }, { type: 'text', text: 'Begin.' }] };
  const messages: StoredMessage[] = [
    opening, use('b1', 'build'), result('b1', STRICT, true), use('b2', 'build'), result('b2', STRICT, true), use('b3', 'build'), result('b3', 'forma OK. Clay renders (one light tone per material, edges drawn): front, left, iso.'),
    use('c1', 'check'), result('c1', review(1, 2)), use('b4', 'build'), result('b4', 'forma OK. Clay renders.'), use('c2', 'check'), result('c2', review(2, 1)), use('f1', 'finish'),
  ];
  const snapshots = messages.map((_m, i) => ({ seq: i, messages: messages.slice(0, i + 1) })).filter((_s, i) => i % 2 === 0 || i === messages.length - 1);
  // Pruned at seq 8: an earlier result rewritten (what `pruneImages` does to a zoom or a preview), and kept so in every later snapshot.
  const prunedResult = result('b3', '[preview front of build 3 removed to save space; build again to see it] forma OK.');
  for (const [at, snapshot] of snapshots.entries()) {
    if (snapshot.seq >= 8) snapshots[at] = { seq: snapshot.seq, messages: snapshot.messages.map((message, i) => (i === 6 ? prunedResult : message)) };
  }
  const agent = (read: number, write: number, output = 1000) => ({ feature: 'capture-build', model: 'claude-sonnet-5-5', input: 2, output, read, write });
  const reviewer = (read: number, write: number) => ({ feature: 'capture-review', model: 'claude-opus-5-5', input: 2, output: 2000, read, write });
  return {
    name: 'synthetic', tier: 'MODERATE', size: { W: 800, D: 300, H: 500 },
    calls: [
      { feature: 'capture-precheck', model: 'claude-haiku-5-5', input: 6000, output: 100, read: 0, write: 600 },
      agent(0, 20_000), agent(20_000, 3000), agent(0, 60_000, 2000), agent(60_000, 31_000), reviewer(0, 12_000), reviewer(12_000, 5000),
      agent(70_000, 3000), agent(73_000, 3000), reviewer(0, 12_000), reviewer(12_000, 4000), agent(76_000, 2000),
    ],
    snapshots, reviews: [[], []],
    builds: [{ status: 'STRICT_FAILED', errorClass: 'NON_MANIFOLD', passed: false }, { status: 'STRICT_FAILED', errorClass: 'NON_MANIFOLD', passed: false }, { status: 'BUILT', passed: true }, { status: 'BUILT', passed: true }],
  };
}

describe('OC-29 §5.2: the cost rules on a run shaped as the recorded ones', () => {
  it('finds the recorded earlier-turn edit; under sc-4c nothing is pruned, two failures of one kind do not escalate, and one review is allowed', () => {
    const run = synthetic();
    const { edits, unpruned } = earlierTurnEdits(run.snapshots);
    expect(edits).toEqual([8]);
    // The history without the edit is the full conversation as sent.
    expect(JSON.stringify(unpruned)).not.toContain('removed to save space');
    const decided = decisions(run);
    expect(decided.context.some((entry) => entry.before === 'prune')).toBe(true);
    expect(decided.context.some((entry) => entry.sc4c === 'prune')).toBe(false);
    expect(decided.escalation.before).toEqual({ trigger: 'BUILD_FAILURES', atCall: 2 });
    expect(decided.escalation.sc4c).toBeNull();
    expect(decided.reviews).toMatchObject({ asked: 2, allowedSc4c: 1, reviewerCapSc4c: 4 });
  });

  it('the reprice drops the second review and its turns, and never costs more than the recording', () => {
    const run = synthetic();
    const priced = reprice(run);
    expect(priced.steps.map((step) => step.rule)).toEqual(['A1 no pruning', 'A2 escalation', 'B rework', 'C one review']);
    expect(priced.steps.at(-1)!.usd).toBeLessThan(priced.recordedUsd);
    // The second check and its two reviewer calls (the finish after it stays; the build before it answered review 1).
    expect(priced.steps.at(-1)!.dropped).toBe(3);
    expect(priced.notes.some((note) => note.startsWith('C: review 2'))).toBe(true);
  });
});

describe('OC-29 review G: a run pruned more than once', () => {
  it('the removals add up in the projected prompts, and the reprice reads back every pruning, not only the first', () => {
    const agent = (read: number, write: number) => ({ feature: 'capture-build', model: 'claude-opus-5-5', input: 0, output: 1000, read, write });
    const run: RecordedRun = {
      name: 'pruned twice', tier: 'COMPLEX', size: { W: 800, D: 300, H: 500 }, reviews: [], builds: [],
      snapshots: [{ seq: 0, messages: [{ role: 'user', content: [{ type: 'text', text: 'Begin.' }] }] }],
      // Prompts 50k, 90k, then 60k (pruned), 95k, then 70k (pruned again).
      calls: [agent(0, 50_000), agent(50_000, 40_000), agent(40_000, 20_000), agent(60_000, 35_000), agent(50_000, 20_000)],
    };
    const decided = decisions(run);
    const first = 90_000 + 1000 + 300 - 60_000;
    const second = 95_000 + 1000 + 300 - 70_000;
    expect(decided.context.map((entry) => entry.projected)).toEqual([50_000, 90_000, 60_000 + first, 95_000 + first, 70_000 + first + second]);
    const priced = reprice(run, decided);
    expect(priced.notes.filter((note) => note.startsWith('A1:'))).toEqual([
      `A1: agent call 2 read the ${first} pruned tokens and its own prefix instead of re-writing them; every later call reads ${first} more.`,
      `A1: agent call 4 read the ${second} pruned tokens and its own prefix instead of re-writing them; every later call reads ${second} more.`,
    ]);
    // The last call reads everything the two prunings took out, and writes only its new turn.
    const last = priced.calls.find((call) => call.agentK === 4)!;
    expect(last.write).toBe(1000 + 300);
    expect(last.read).toBe(50_000 + 20_000 - 1300 + first + second);
  });
});

describe('OC-29 lean: the estimate (each step says what kind of number it is)', () => {
  it('MODERATE: the lean steps from the sc-4c reprice; Sonnet reviews, medium throughout and batched zooms lower it; the effort range brackets it', () => {
    const run = synthetic();
    const decided = decisions(run);
    expect(decided).toMatchObject({ handoff: null, seed: null, reviewCounts: [2, 1] });
    expect(decided.escalation.lean).toBeNull();
    const lean = repriceLean(run, decided);
    expect(lean.standardUsd).toBe(reprice(run, decided).steps.at(-1)!.usd);
    expect(lean.steps.map((step) => step.kind)).toEqual(['decision', 'rate', 'rate', 'assumption', 'assumption']);
    expect(lean.steps[1]!.rule).toBe('decision 2: Sonnet review, Opus again at 3+ differences');
    const usds = lean.steps.map((step) => step.usd);
    expect(usds[0]).toBe(lean.standardUsd);
    for (let i = 1; i < usds.length; i++) expect(usds[i]).toBeLessThanOrEqual(usds[i - 1]!);
    expect(usds.at(-1)).toBeLessThan(lean.standardUsd);
    expect(lean.effortRange.none).toBeGreaterThanOrEqual(usds.at(-1)!);
    expect(lean.effortRange.half).toBeLessThanOrEqual(usds.at(-1)!);
    expect(lean.sonnetMoreUsd).toBeNull();
    expect(lean.seedTokens).toBeNull();
    expect(lean.buildPhaseUsd).toBeNull();
    // Below three differences no Opus review is added.
    expect(lean.notes.some((note) => note.includes('no Opus review (below three differences)'))).toBe(true);
  });

  it('decision 2: a review with three differences adds an Opus review at the recorded tokens', () => {
    const run = synthetic();
    const decided = { ...decisions(run), reviewCounts: [3, 1] };
    const lean = repriceLean(run, decided);
    const without = repriceLean(run, decisions(run));
    expect(lean.steps[1]!.usd).toBeGreaterThan(without.steps[1]!.usd);
    expect(lean.breakdown.review.calls).toBe(without.breakdown.review.calls * 2);
  });

  it('a review with three differences that escalated under sc-4c is left out under lean; four still escalate', () => {
    const run = synthetic();
    const decided = decisions(run);
    const three = { ...decided, escalation: { ...decided.escalation, sc4c: { trigger: 'REVIEW_DIFFERENCES' as const, atCall: 4 }, lean: null } };
    expect(repriceLean(run, three).steps[0]!.usd).toBeLessThan(reprice(run, three).steps.at(-1)!.usd);
    const four = { ...three, escalation: { ...three.escalation, lean: three.escalation.sc4c } };
    expect(repriceLean(run, four).steps[0]!.usd).toBe(reprice(run, four).steps.at(-1)!.usd);
  });

  it('COMPLEX with a build phase: Sonnet from the handoff on, from the loop\'s own seed; going back to Opus costs more; Sonnet writing more costs more', () => {
    const run: RecordedRun = { ...synthetic(), tier: 'COMPLEX' };
    run.calls = run.calls.map((call) => (call.feature === 'capture-build' ? { ...call, model: 'claude-opus-5-5' } : call));
    const decided = { ...decisions(run), handoff: 1, seed: { zooms: 4, textChars: 3500 } };
    const lean = repriceLean(run, decided);
    expect(lean.steps.map((step) => step.kind)).toEqual(['decision', 'rate', 'rate', 'assumption', 'assumption']);
    expect(lean.steps[1]!.usd).toBeLessThan(lean.steps[0]!.usd);
    expect(lean.seedTokens).toBeGreaterThan(20_000);
    expect(lean.sonnetMoreUsd).toBeGreaterThan(lean.steps.at(-1)!.usd);
    expect(lean.buildPhaseUsd).toBeGreaterThan(0);
    expect(lean.withoutBackUsd).toBeNull();
    expect(lean.notes.some((note) => note.startsWith('E: agent calls from 1 on are the build phase\'s, on Sonnet'))).toBe(true);
    // Fix C: the build phase's review sends it back to Opus (high, a cold write): dearer than staying on Sonnet.
    const back = repriceLean(run, { ...decided, escalation: { ...decided.escalation, lean: { trigger: 'REVIEW_DIFFERENCES', atCall: 3 } } });
    expect(back.steps.at(-1)!.usd).toBeGreaterThan(lean.steps.at(-1)!.usd);
    expect(back.withoutBackUsd!.total).toBe(lean.steps.at(-1)!.usd);
  });
});

const dirs = (process.env[OC29_REPLAY_ENV] ?? '').split(',').filter((dir) => dir.trim() !== '' && existsSync(dir));
describe.skipIf(dirs.length === 0)('OC-29 §5.2: the recorded runs (OC29_REPLAY_RUNS)', () => {
  it.each(dirs)('%s: no earlier-turn edit under sc-4c, no model switch on same-kind failures, one review; the reprice is below the recording', (dir) => {
    const run = readRecordedRun(dir);
    const decided = decisions(run);
    expect(decided.context.every((entry) => entry.sc4c !== 'prune')).toBe(true);
    expect(decided.context.every((entry) => entry.projected < 200_000)).toBe(true);
    expect(decided.escalation.sc4c?.trigger).not.toBe('BUILD_FAILURES');
    expect(decided.reviews.allowedSc4c).toBe(1);
    const priced = reprice(run, decided);
    expect(priced.steps.at(-1)!.usd).toBeLessThan(priced.recordedUsd);
    // The recorded facts: the armchair's pruned conversation (5e548f91), the sehpa's escalation and its update refused for "none yet" (b608402b).
    if (decided.edits.length > 0) expect(decided.context.some((entry) => entry.before === 'prune')).toBe(true);
    if (decided.escalation.before) {
      expect(decided.escalation.before.trigger).toBe('BUILD_FAILURES');
      expect(decided.measures.some((measure) => measure.update && !measure.before && measure.sc4c)).toBe(true);
    }
    // OC-29 lean: a MODERATE round's one review (three differences) does not escalate; a COMPLEX build phase goes back to Opus
    // at two (the armchair's one review listed two); the estimate is below sc-4c's either way.
    if (run.tier === 'COMPLEX') {
      expect(decided.handoff).not.toBeNull();
      expect(decided.seed).not.toBeNull();
      if ((decided.reviewCounts[0] ?? 0) >= 2) expect(decided.escalation.lean?.trigger).toBe('REVIEW_DIFFERENCES');
    } else expect(decided.escalation.lean).toBeNull();
    const lean = repriceLean(run, decided);
    expect(lean.steps.at(-1)!.usd).toBeLessThan(lean.standardUsd);
  });
});
