import { describe, expect, it } from 'vitest';
import {
  finalShaOf, findingKey, judgeReserveMicroUsd, judgeWorstCaseMicroUsd, needsTwoVotes, pendingSecondVote, refineCap, refinePlan, refineWorstCaseMicroUsd,
  replacedParts, runModeOf, stepVerdict, t3StepAffordable, triedKeys,
  type PlannedOp,
} from './refine-plan';
import type { RefineAnswer, RefineFinding } from './refine-schema';

const finding = (change: Partial<RefineFinding> = {}): RefineFinding => ({
  id: 'f1', code: 'HOLE', severity: 'major', part: 'BACK', shape: 'FLAT', material: 'UNKNOWN', regions: [{ view: 'front', x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 }],
  frames: [3], action: 'CLOSE_OPENING', confidence: 'HIGH', ...change,
});
const answer = (findings: RefineFinding[], change: Partial<RefineAnswer> = {}): RefineAnswer =>
  ({ score: 60, productKind: 'FOUR_LEG_CHAIR', findings: findings.map((f, i) => ({ ...f, id: `f${i + 1}` })), previous: [], ...change });
const input = { tiers: ['T1'], tried: new Set<string>(), closedSide: null };

describe('OC-11 slice 2a refinePlan (plan-v1)', () => {
  it.each([
    [{ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS' }, 'remove_floor'],
    [{ code: 'SURROUNDINGS_FUSED', part: 'WALL', action: 'REMOVE_SURROUNDINGS', regions: [{ view: 'back', x0: 0, y0: 0, x1: 1, y1: 1 }] }, 'remove_wall_slab'],
    [{ code: 'LEFTOVER_PIECE', part: 'DEBRIS', action: 'REMOVE_PIECE' }, 'remove_piece'],
    [{ code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING' }, 'close_hole'],
    [{ code: 'HOLE', part: 'LEG', shape: 'ROUND_TUBE', action: 'CAP_TUBE_END' }, 'cap_tube_end'],
    [{ code: 'MISSING_PART', part: 'LEG', action: 'CAP_TUBE_END' }, 'cap_tube_end'],
  ] as const)('%j becomes %s', (change, op) => {
    const { plan } = refinePlan(answer([finding(change as Partial<RefineFinding>)]), input);
    expect(plan!.ops).toHaveLength(1);
    expect(plan!.ops[0]).toMatchObject({ id: 'o1', op, findingId: 'f1', code: change.code, part: change.part, action: change.action });
    if (op === 'remove_wall_slab') expect(plan!.ops[0]!.side).toBe('back');
    if (op === 'remove_floor') expect(plan!.ops[0]!.regions).toEqual([]);
  });

  it.each([
    ['a part replacement while T3 is off', finding({ code: 'MELTED_SURFACE', action: 'REPLACE_PART' }), 'TIER_OFF'],
    ['no row (a melted seat asks to be smoothed)', finding({ code: 'MELTED_SURFACE', action: 'SMOOTH' }), 'NO_OP_FOR_FINDING'],
    ['a texture fault', finding({ code: 'BLURRY_TEXTURE', action: 'NONE' }), 'NO_OP_FOR_FINDING'],
    ['LOW confidence', finding({ confidence: 'LOW' }), 'LOW_CONFIDENCE'],
    ['no frame cited', finding({ frames: [] }), 'NO_FRAME'],
    ['a wall slab seen from above', finding({ code: 'SURROUNDINGS_FUSED', part: 'WALL', action: 'REMOVE_SURROUNDINGS', regions: [{ view: 'top', x0: 0, y0: 0, x1: 1, y1: 1 }] }), 'NOT_A_SIDE'],
  ])('refuses %s', (_name, f, reason) => {
    const { plan, refused } = refinePlan(answer([f]), input);
    expect(plan).toBeNull();
    expect(refused).toEqual([{ findingId: 'f1', reason }]);
  });

  it('a floor needs no frame (geometry alone decides); MEDIUM confidence is enough for T1', () => {
    const { plan } = refinePlan(answer([finding({ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS', frames: [], confidence: 'MEDIUM' })]), input);
    expect(plan!.ops[0]!.op).toBe('remove_floor');
  });

  it('never acts on the suspected closed side, and on nothing with a region when PREPARE turned the scan (the floor still may)', () => {
    expect(refinePlan(answer([finding()]), { ...input, closedSide: 'front' }).refused).toEqual([{ findingId: 'f1', reason: 'ON_SUSPECT_SIDE' }]);
    expect(refinePlan(answer([finding({ regions: [{ view: 'left', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }] })]), { ...input, closedSide: 'front' }).plan).not.toBeNull();
    expect(refinePlan(answer([finding()]), { ...input, closedSide: 'TURNED' }).plan).toBeNull();
    expect(refinePlan(answer([finding({ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS' })]), { ...input, closedSide: 'TURNED' }).plan).not.toBeNull();
  });

  it('does not propose again what was tried and rejected for the same finding', () => {
    const f = finding();
    expect(refinePlan(answer([f]), { ...input, tried: new Set([findingKey(f)]) }).refused).toEqual([{ findingId: 'f1', reason: 'ALREADY_TRIED' }]);
  });

  it('at most four operations a step, in the answer\'s order; a floor or wall slab goes alone', () => {
    const many = refinePlan(answer(Array.from({ length: 6 }, () => finding())), input);
    expect(many.plan!.ops.map((o) => o.id)).toEqual(['o1', 'o2', 'o3', 'o4']);
    expect(many.refused).toEqual([{ findingId: 'f5', reason: 'STEP_FULL' }, { findingId: 'f6', reason: 'STEP_FULL' }]);
    const floorFirst = refinePlan(answer([finding({ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS' }), finding()]), input);
    expect(floorFirst.plan!.ops.map((o) => o.op)).toEqual(['remove_floor']);
    const floorLater = refinePlan(answer([finding(), finding({ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', action: 'REMOVE_SURROUNDINGS' })]), input);
    expect(floorLater.plan!.ops.map((o) => o.op)).toEqual(['close_hole']);
    expect(floorLater.refused).toEqual([{ findingId: 'f2', reason: 'STEP_FULL' }]);
  });

  it('no tier: nothing', () => {
    expect(refinePlan(answer([finding()]), { ...input, tiers: [] }).plan).toBeNull();
  });

  it('the tried keys come from the rejected steps\' own plans', () => {
    const op: PlannedOp = { id: 'o1', op: 'close_hole', findingId: 'f2', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [1], regions: [] };
    expect([...triedKeys([
      { kind: 'APPLY', verdict: 'REJECTED', plan: { ops: [op] } },
      { kind: 'APPLY', verdict: 'ACCEPTED', plan: { ops: [{ ...op, code: 'LEFTOVER_PIECE' }] } },
      { kind: 'INSPECT', verdict: 'NONE', plan: null },
    ])]).toEqual(['HOLE:BACK:CLOSE_OPENING']);
  });
});

describe('OC-11 slice 2a stepVerdict (R6.3)', () => {
  const op: PlannedOp = { id: 'o1', op: 'close_hole', findingId: 'f1', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [1],
    regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] };
  it('accepts when every applied op is FIXED, nothing major is new in its region and the score held', () => {
    expect(stepVerdict({ appliedOps: [op], answer: answer([], { score: 55, previous: [{ op: 'o1', verdict: 'FIXED' }] }), previousScore: 60, madeCandidate: true }))
      .toEqual({ accepted: true });
  });
  it.each([
    ['no candidate', { madeCandidate: false }, 'CHECKS_FAILED'],
    ['not FIXED', { answer: answer([], { previous: [{ op: 'o1', verdict: 'NOT_FIXED' }] }) }, 'NOT_FIXED'],
    ['no verdict', { answer: answer([]) }, 'NOT_FIXED'],
    ['a new major fault in the region', { answer: answer([finding({ regions: [{ view: 'front', x0: 0.5, y0: 0.5, x1: 0.7, y1: 0.7 }] })], { previous: [{ op: 'o1', verdict: 'FIXED' }] }) }, 'NEW_FAULT_IN_REGION'],
    ['a score drop over 10', { answer: answer([], { score: 49, previous: [{ op: 'o1', verdict: 'FIXED' }] }) }, 'SCORE_DROP'],
  ])('rejects: %s', (_name, change, code) => {
    expect(stepVerdict({ appliedOps: [op], answer: answer([], { previous: [{ op: 'o1', verdict: 'FIXED' }] }), previousScore: 60, madeCandidate: true, ...change }))
      .toEqual({ accepted: false, code });
  });
  it('a minor fault in the region, or a major one elsewhere, does not reject', () => {
    const elsewhere = answer([finding({ regions: [{ view: 'back', x0: 0.5, y0: 0.5, x1: 0.7, y1: 0.7 }] }), finding({ severity: 'minor' })],
      { previous: [{ op: 'o1', verdict: 'FIXED' }] });
    expect(stepVerdict({ appliedOps: [op], answer: elsewhere, previousScore: 60, madeCandidate: true })).toEqual({ accepted: true });
  });
});

describe('OC-11 slice 2a caps (rule 33 a) and the end', () => {
  const settings = { scanCapMicroUsd: 1_000_000n, vendorDaily: 10, monthlyBudgetMicroUsd: 120_000_000n };
  const base = { settings, worstCase: 360_000n, spent: 0n, monthSpent: 0n, captureCeiling: 200_000_000n, vendorRunsToday: 0, calledBefore: false };
  it('the worst case of one call on Opus 5.5 is 0.36 USD (40k written to the cache, 8k out)', () => {
    expect(refineWorstCaseMicroUsd('claude-opus-5-5')).toBe(360_000n);
  });
  it.each([
    ['nothing reached', {}, null],
    ['the scan cap (spent + worst case over 1 USD)', { spent: 700_000n }, 'SCAN_CAP'],
    ['the vendor\'s 10 refined scans today, for a run that has not called yet', { vendorRunsToday: 10 }, 'VENDOR_DAILY_CAP'],
    ['a run that already called goes on past the daily count', { vendorRunsToday: 10, calledBefore: true }, null],
    ['the layer\'s month', { monthSpent: 119_800_000n }, 'LAYER_MONTHLY_CAP'],
    ['the capture ceiling when it is smaller than the layer\'s', { captureCeiling: 5_000_000n, monthSpent: 4_700_000n }, 'LAYER_MONTHLY_CAP'],
  ])('%s', (_name, change, expected) => {
    expect(refineCap({ ...base, ...change })).toBe(expected);
  });
  it('FINALISE: ENFORCED takes the accepted candidate, WATCH and OFF c0', () => {
    const run = { baseSha256: 'c0', acceptedSha256: 'c2' };
    expect([finalShaOf('ENFORCED', run), finalShaOf('WATCH', run), finalShaOf('OFF', run)]).toEqual(['c2', 'c0', 'c0']);
    expect([runModeOf('on'), runModeOf('watch'), runModeOf('off')]).toEqual(['ENFORCED', 'WATCH', 'OFF']);
  });
});

describe('OC-11 slice 3 refinePlan: T3 part replacement (plan-v2)', () => {
  const t3 = { ...input, tiers: ['T1', 'T3'] };
  const tube = (change: Partial<RefineFinding> = {}) => finding({
    code: 'MELTED_SURFACE', part: 'SLED_RUNNER', shape: 'ROUND_TUBE', material: 'CHROME', action: 'REPLACE_PART',
    regions: [{ view: 'left', x0: 0.2, y0: 0.85, x1: 0.8, y1: 0.95 }, { view: 'bottom', x0: 0.7, y0: 0.2, x1: 0.85, y1: 0.8 }], ...change,
  });
  const chair = { productKind: 'CANTILEVER_CHAIR' as const };

  it('a melted chrome runner becomes replace_tube with metal_chrome; another material takes the scan\'s colour', () => {
    const { plan } = refinePlan(answer([tube(), tube({ code: 'MISSING_PART', part: 'LEG', material: 'PAINTED_METAL' })], chair), t3);
    expect(plan).toMatchObject({ version: 'plan-v2', tier: 'T3', ops: [
      { id: 'o1', op: 'replace_tube', part: 'SLED_RUNNER', material: 'metal_chrome', frames: [3] },
      { id: 'o2', op: 'replace_tube', part: 'LEG', material: 'scan' }] });
    expect(plan!.ops[0]!.regions).toHaveLength(2);
  });

  it('an answer stored before the material field (refine-inspect-v1) reads as the scan\'s colour', () => {
    const old = tube();
    delete (old as { material?: string }).material;
    expect(refinePlan(answer([old], chair), t3).plan!.ops[0]!.material).toBe('scan');
  });

  it('the owner\'s partial scan of 2026-11-26: the MEDIUM chrome tubes become replace_tube once the floor is tried', () => {
    // The INSPECT answer of run 9d47ef80 (regions and frames as stored): the floor first (T1), the tubes waiting; after the
    // floor's rejected try both tubes are planned (they were refused LOW_CONFIDENCE before); the seat and arm have no op yet (T2).
    const scan = answer([
      finding({ code: 'SURROUNDINGS_FUSED', part: 'FLOOR', shape: 'FLAT', action: 'REMOVE_SURROUNDINGS', frames: [1, 8, 9], regions: [
        { view: 'left', x0: 0.06, x1: 0.95, y0: 0.82, y1: 0.89 }, { view: 'top', x0: 0.28, x1: 0.68, y0: 0.06, y1: 0.94 }, { view: 'bottom', x0: 0.25, x1: 0.76, y0: 0.06, y1: 0.94 }] }),
      tube({ part: 'CANTILEVER_TUBE', confidence: 'MEDIUM', frames: [2, 9], regions: [
        { view: 'left', x0: 0.6, x1: 0.76, y0: 0.52, y1: 0.86 }, { view: 'back', x0: 0.25, x1: 0.34, y0: 0.52, y1: 0.88 }] }),
      tube({ part: 'CANTILEVER_TUBE', confidence: 'MEDIUM', frames: [4, 6], regions: [
        { view: 'right', x0: 0.25, x1: 0.36, y0: 0.54, y1: 0.86 }, { view: 'back', x0: 0.66, x1: 0.75, y0: 0.52, y1: 0.88 }] }),
      finding({ code: 'MELTED_SURFACE', part: 'SEAT', shape: 'SOFT', material: 'FABRIC', action: 'SMOOTH', confidence: 'MEDIUM', frames: [1, 4] }),
      finding({ code: 'MELTED_SURFACE', part: 'ARM', shape: 'FLAT', material: 'BRUSHED_METAL', action: 'SMOOTH', confidence: 'MEDIUM', frames: [5, 6] }),
    ], chair);
    const first = refinePlan(scan, t3);
    expect(first.plan).toMatchObject({ tier: 'T1', ops: [{ op: 'remove_floor', findingId: 'f1' }] });
    expect(first.refused).toEqual(expect.arrayContaining([{ findingId: 'f2', reason: 'LATER_TIER' }, { findingId: 'f3', reason: 'LATER_TIER' },
      { findingId: 'f4', reason: 'NO_OP_FOR_FINDING' }, { findingId: 'f5', reason: 'NO_OP_FOR_FINDING' }]));
    const tried = triedKeys([{ kind: 'APPLY', verdict: 'REJECTED', plan: first.plan }]);
    const second = refinePlan(scan, { ...t3, tried });
    expect(second.plan).toMatchObject({ tier: 'T3', ops: [
      { op: 'replace_tube', findingId: 'f2', part: 'CANTILEVER_TUBE', material: 'metal_chrome' },
      { op: 'replace_tube', findingId: 'f3', part: 'CANTILEVER_TUBE', material: 'metal_chrome' }] });
    expect(second.refused).toEqual(expect.arrayContaining([{ findingId: 'f1', reason: 'ALREADY_TRIED' }]));
  });

  it('T1 first: a replacement waits while a clean-up is planned (one tier per step)', () => {
    const { plan, refused } = refinePlan(answer([tube(), finding()], chair), t3);
    expect(plan).toMatchObject({ tier: 'T1', ops: [{ op: 'close_hole', findingId: 'f2' }] });
    expect(refused).toEqual([{ findingId: 'f1', reason: 'LATER_TIER' }]);
  });

  it.each([
    ['LOW confidence', tube({ confidence: 'LOW' }), chair, 'LOW_CONFIDENCE'],
    ['no frame', tube({ frames: [] }), chair, 'NO_FRAME'],
    ['a sofa (not a T3 product)', tube(), { productKind: 'OTHER' as const }, 'NOT_T3_CLASS'],
    ['a seat (not a tubular part)', tube({ part: 'SEAT' }), chair, 'NOT_T3_CLASS'],
    ['a square tube', tube({ shape: 'SQUARE_TUBE' }), chair, 'NOT_ROUND'],
    ['two views along one axis', tube({ regions: [{ view: 'left', x0: 0.2, y0: 0.8, x1: 0.8, y1: 0.95 }, { view: 'right', x0: 0.2, y0: 0.8, x1: 0.8, y1: 0.95 }] }), chair, 'NEEDS_TWO_VIEWS'],
    ['one view only', tube({ regions: [{ view: 'left', x0: 0.2, y0: 0.8, x1: 0.8, y1: 0.95 }] }), chair, 'NEEDS_TWO_VIEWS'],
  ])('refuses %s', (_name, f, change, reason) => {
    const { plan, refused } = refinePlan(answer([f], change), t3);
    expect(plan).toBeNull();
    expect(refused).toEqual([{ findingId: 'f1', reason }]);
  });

  it('never on the suspected closed side, never past 6 parts in a run, never again after a rejected try', () => {
    expect(refinePlan(answer([tube()], chair), { ...t3, closedSide: 'bottom' }).refused).toEqual([{ findingId: 'f1', reason: 'ON_SUSPECT_SIDE' }]);
    expect(refinePlan(answer([tube(), tube()], chair), { ...t3, replaced: 5 }).refused).toEqual([{ findingId: 'f2', reason: 'PART_CAP' }]);
    expect(refinePlan(answer([tube()], chair), { ...t3, tried: new Set([findingKey(tube())]) }).refused).toEqual([{ findingId: 'f1', reason: 'ALREADY_TRIED' }]);
  });

  it('a rejected left runner does not block the right one: the tried key names the instance', () => {
    const left = tube();
    const right = tube({ regions: [{ view: 'left', x0: 0.2, y0: 0.85, x1: 0.8, y1: 0.95 }, { view: 'bottom', x0: 0.15, y0: 0.2, x1: 0.3, y1: 0.8 }] });
    const tried = triedKeys([{ kind: 'APPLY', verdict: 'REJECTED', plan: refinePlan(answer([left], chair), t3).plan }]);
    expect(refinePlan(answer([left], chair), { ...t3, tried }).refused).toEqual([{ findingId: 'f1', reason: 'ALREADY_TRIED' }]);
    expect(refinePlan(answer([right], chair), { ...t3, tried }).plan!.ops).toHaveLength(1);
    // The same tube boxed a little differently by a later look is still the same instance.
    const nudged = tube({ regions: [{ view: 'left', x0: 0.22, y0: 0.86, x1: 0.78, y1: 0.95 }, { view: 'bottom', x0: 0.71, y0: 0.22, x1: 0.84, y1: 0.79 }] });
    expect(refinePlan(answer([nudged], chair), { ...t3, tried }).refused).toEqual([{ findingId: 'f1', reason: 'ALREADY_TRIED' }]);
    // T1 keys are unchanged.
    expect(findingKey(finding())).toBe('HOLE:BACK:CLOSE_OPENING');
  });

  it('the judgement\'s reserve and a T3 step\'s two looks under the scan\'s cap (rule 33 a)', () => {
    const judge = judgeWorstCaseMicroUsd('claude-opus-5-5');
    const worst = refineWorstCaseMicroUsd('claude-opus-5-5');
    expect(judge).toBe(320_000n);
    expect(worst).toBe(360_000n);
    // Before any look the worst case is reserved; after, the run's dearest look.
    expect(judgeReserveMicroUsd([], judge)).toBe(judge);
    expect(judgeReserveMicroUsd([{ kind: 'INSPECT', costMicroUsd: 110_000n }, { kind: 'INSPECT', costMicroUsd: 140_000n }, { kind: 'APPLY', costMicroUsd: null }], judge)).toBe(140_000n);
    expect(t3StepAffordable({ spent: 120_000n, worstCase: worst, reserve: 120_000n, scanCapMicroUsd: 1_000_000n })).toBe(true);
    expect(t3StepAffordable({ spent: 240_000n, worstCase: worst, reserve: 120_000n, scanCapMicroUsd: 1_000_000n })).toBe(false);
    const settings = { scanCapMicroUsd: 1_000_000n, vendorDaily: 10, monthlyBudgetMicroUsd: 120_000_000n };
    const base = { settings, worstCase: worst, monthSpent: 0n, captureCeiling: 200_000_000n, vendorRunsToday: 0, calledBefore: true };
    expect(refineCap({ ...base, spent: 400_000n, reserve: 120_000n })).toBeNull();
    expect(refineCap({ ...base, spent: 600_000n, reserve: 120_000n })).toBe('SCAN_CAP');
  });

  it('counts the replaced parts of accepted T3 steps and finds a step waiting for its second vote', () => {
    const apply = { kind: 'APPLY', n: 2, verdict: 'ACCEPTED', outSha256: 'c1', plan: { tier: 'T3' }, result: { operations: [{ op: 'replace_tube', status: 'APPLIED' }, { op: 'replace_tube', status: 'REFUSED' }] } };
    expect(replacedParts([apply, { ...apply, verdict: 'REJECTED' }])).toBe(1);
    const firstLook = { kind: 'INSPECT', n: 3, verdict: 'NONE', outSha256: null, plan: null, result: { vote: 1, confirms: 2 } };
    expect(pendingSecondVote([{ ...apply, verdict: 'NONE' }, firstLook])?.n).toBe(2);
    expect(pendingSecondVote([{ ...apply, verdict: 'NONE' }, { ...firstLook, result: { vote: 2, confirms: 2 } }])).toBeNull();
    expect(pendingSecondVote([{ ...apply, verdict: 'NONE', plan: { tier: 'T1' } }, firstLook])).toBeNull();
    expect(needsTwoVotes({ tier: 'T3' })).toBe(true);
    expect(needsTwoVotes({ tier: 'T1' })).toBe(false);
  });
});
