import { describe, expect, it } from 'vitest';
import {
  finalShaOf, findingKey, refineCap, refinePlan, refineWorstCaseMicroUsd, runModeOf, stepVerdict, triedKeys, type PlannedOp,
} from './refine-plan';
import type { RefineAnswer, RefineFinding } from './refine-schema';

const finding = (change: Partial<RefineFinding> = {}): RefineFinding => ({
  id: 'f1', code: 'HOLE', severity: 'major', part: 'BACK', shape: 'FLAT', regions: [{ view: 'front', x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 }],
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
    ['no T1 row (a melted leg asks for a part replacement)', finding({ code: 'MELTED_SURFACE', action: 'REPLACE_PART' }), 'NO_OP_FOR_FINDING'],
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
