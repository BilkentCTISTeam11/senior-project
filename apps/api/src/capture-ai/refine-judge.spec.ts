import { describe, expect, it } from 'vitest';
import { isRefineRenderKey, isReviewObjectKey, reviewKeySha256 } from '../storage/review-keys';
import { childOf, rootLineage } from './__fixtures__/judge';
import { judgeTarget } from './judge-rules';
import { vendorRefinement } from './refine-projection';

/** OC-11 slice 2a: the judge and the score gate judge the final model (R7.4), the refine keys, the vendor's coded state. */
const on = { reviewStorage: true };

describe('OC-11 slice 2a: the judge waits for a refining lineage (R7.4)', () => {
  // `refineWaiting` is the database's answer (the run not DONE and its deadline + 10 minutes not passed, against now()).
  const refining = { ...rootLineage([childOf('CONVERTING')]), refineWaiting: true };
  it('a root whose refined child is still running waits, even after the 20 minutes of a repair child', () => {
    expect(judgeTarget(refining, { ...on, childWaitOver: true })).toEqual({ kind: 'wait' });
    expect(judgeTarget(refining, on)).toEqual({ kind: 'wait' });
  });
  it('after the run\'s deadline + 10 minutes the root is judged alone, as before', () => {
    expect(judgeTarget({ ...refining, refineWaiting: false }, { ...on, childWaitOver: true })).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
  });
  it('without an active run nothing changes: the 20-minute wait still holds and then ends', () => {
    const plain = rootLineage([childOf('CONVERTING')]);
    expect(judgeTarget(plain, on)).toEqual({ kind: 'wait' });
    expect(judgeTarget(plain, { ...on, childWaitOver: true })).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
  });
  it('the refined child in review supersedes the root; a refined child that ended rejected leaves the root to be judged', () => {
    expect(judgeTarget({ ...rootLineage([childOf('ADMIN_REVIEW')]), refineWaiting: false }, on)).toEqual({ kind: 'skip', reason: 'SUPERSEDED' });
    expect(judgeTarget({ ...rootLineage([childOf('REJECTED', false)]), refineWaiting: false }, on)).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
  });
  it('R7.4.3: a refined child in review without its after views is still the final model: the root is not judged as if it were', () => {
    const refined = { ...childOf('ADMIN_REVIEW', false), repairMetadata: { ...childOf('ADMIN_REVIEW', false).repairMetadata, refine: { state: 'REFINED' } } };
    expect(judgeTarget(rootLineage([refined]), on)).toEqual({ kind: 'skip', reason: 'SUPERSEDED' });
    // A repair child of v2 without after views keeps today's rule (the root is judged).
    expect(judgeTarget(rootLineage([childOf('ADMIN_REVIEW', false)]), on)).toMatchObject({ kind: 'judge', judgeKind: 'ROOT' });
  });
});

describe('OC-11 slice 2a: refine candidate views in the review bucket', () => {
  const sha = 'a'.repeat(64);
  it('a refine view is a review key of its own layout, with its sha', () => {
    const key = `review/refine/0192f3a4-5b6c-7d8e-9f01-000000000002/${sha}-front.png`;
    expect([isReviewObjectKey(key), isRefineRenderKey(key), reviewKeySha256(key)]).toEqual([true, true, sha]);
  });
  it.each([
    `review/refine/x/${sha}.glb`, `review/refine/../${sha}-front.png`, `review/refine/x/${sha}-side.png`, `review/other/x/${sha}-front.png`,
  ])('refuses %s', (key) => {
    expect([isReviewObjectKey(key), isRefineRenderKey(key), reviewKeySha256(key)]).toEqual([false, false, null]);
  });
  it('the scan-repair layout is unchanged', () => {
    const key = `review/scan-repair/x/before/${sha}-top.png`;
    expect([isReviewObjectKey(key), isRefineRenderKey(key), reviewKeySha256(key)]).toEqual([true, false, sha]);
  });
});

describe('OC-11 slice 2a: the vendor\'s refinement state (codes only)', () => {
  it.each([
    ['a version of another kind', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'heuristic-v2' }, null],
    ['a root scan', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: null }, null],
    ['running', { status: 'CONVERTING', repairAlgorithmVersion: 'refine-v1' }, { state: 'RUNNING' }],
    ['refined, in review (no mode: clean-up only)', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED' } } }, { state: 'REFINED', by: 'CLEANUP' }],
    ['refined by accepted AI steps', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'DEADLINE', stepsApplied: 2 } } }, { state: 'REFINED', by: 'AI' }],
    ['refined: the AI looked and found nothing more', { status: 'VALIDATED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX', stepsApplied: 0 } } }, { state: 'REFINED', by: 'AI' }],
    ['refined: enforced, but no look (no frames)', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'EVIDENCE_MISSING', stepsApplied: 0 } } }, { state: 'REFINED', by: 'CLEANUP' }],
    ['refined in watch mode: only the clean-up is shown', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'WATCH', reason: 'NOTHING_TO_FIX', stepsApplied: 0 } } }, { state: 'REFINED', by: 'CLEANUP' }],
    ['refined, then rejected by an admin: still refined (2b), not "nothing changed"', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX', stepsApplied: 1 } } }, { state: 'REFINED', by: 'AI' }],
    ['nothing changed', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'RAW', reason: 'NOTHING_TO_FIX' } } }, { state: 'RAW', reason: 'NOTHING_TO_FIX' }],
    ['nothing changed in watch mode: not "nothing to fix" (the AI\'s steps were not shown)', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'RAW', mode: 'WATCH', reason: 'NOTHING_TO_FIX' } } }, { state: 'RAW', reason: 'WATCH' }],
    ['every step turned down', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'RAW', mode: 'ENFORCED', reason: 'MAX_STEPS' } } }, { state: 'RAW', reason: 'MAX_STEPS' }],
    // E (2026-11-26, the owner's partial scan, run 9d47ef80): five faults named, none fixable; not "no fault was found".
    ['found faults, none fixable: NOT_FIXED', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'RAW', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX',
      unfixed: [{ findingId: 'f1', reason: 'ALREADY_TRIED' }, { findingId: 'f2', reason: 'LOW_CONFIDENCE' }] } } }, { state: 'RAW', reason: 'NOT_FIXED' }],
    ['found nothing (empty unfixed): still NOTHING_TO_FIX', { status: 'REJECTED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'RAW', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX', unfixed: [] } } }, { state: 'RAW', reason: 'NOTHING_TO_FIX' }],
    ['refined by the clean-up only, the AI\'s faults unfixed: CLEANUP (no "fixed" sentence)', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX', stepsApplied: 0,
      unfixed: [{ findingId: 'f2', reason: 'NO_OP_FOR_FINDING' }] } } }, { state: 'REFINED', by: 'CLEANUP' }],
    ['refined by an accepted step, other faults unfixed: AI', { status: 'ADMIN_REVIEW', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { state: 'REFINED', mode: 'ENFORCED', reason: 'NOTHING_TO_FIX', stepsApplied: 1,
      unfixed: [{ findingId: 'f4', reason: 'NO_OP_FOR_FINDING' }] } } }, { state: 'REFINED', by: 'AI' }],
    ['failed, reason unknown', { status: 'FAILED', repairAlgorithmVersion: 'refine-v1', repairMetadata: { refine: { reason: 'free text' } } }, { state: 'RAW', reason: 'WORKER_FAILED' }],
  ])('%s', (_name, asset, expected) => {
    expect(vendorRefinement(asset)).toEqual(expected);
  });
});
