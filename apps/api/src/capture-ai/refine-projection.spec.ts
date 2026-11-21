import { describe, expect, it } from 'vitest';
import { adminRefine } from './refine-projection';
import type { RefineStep } from './refine-store';

/** OC-11 slice 3: the admin's view of a T3 step (the replaced part, both looks' verdicts, the fit numbers). */
const step = (change: Partial<RefineStep>): RefineStep => ({
  id: 's', n: 0, kind: 'PREPARE', inSha256: 'r', outSha256: 'c0', answer: null, plan: null, result: null, renders: null, verdict: 'ACCEPTED',
  rejectCode: null, operationId: null, model: null, costMicroUsd: null, createdAt: new Date(0), finishedAt: null, ...change,
});
const storage = { presignReviewGet: async (key: string) => `https://signed/${key}` };

describe('OC-11 slice 3: adminRefine on a T3 step', () => {
  it('shows the replaced tube, its material, both verdicts and the fit numbers only', async () => {
    const plan = { version: 'plan-v2', tier: 'T3', ops: [{ id: 'o1', op: 'replace_tube', findingId: 'f1', code: 'MELTED_SURFACE', part: 'CANTILEVER_TUBE', action: 'REPLACE_PART',
      frames: [4], regions: [], material: 'metal_chrome' }] };
    const fit = { radius: 0.0093, rmsKept: 0.0012, coverage: 0.99, envelopeShare: 0.999, kept: 49, slices: 49, joins: [{ step: 0.0005, max: 0.001, vertices: 14 }],
      centreline: [[0, 0, 0]], note: 'never shown', radiusSpread: Number.NaN };
    const steps = [
      step({}),
      step({ n: 1, kind: 'INSPECT', outSha256: null, answer: { score: 60, findings: [], previous: [] } }),
      step({ n: 2, kind: 'APPLY', inSha256: 'c0', outSha256: 'c1', plan, verdict: 'ACCEPTED',
        result: { operations: [{ id: 'o1', op: 'replace_tube', status: 'APPLIED', code: null, fit }] } }),
      step({ n: 3, kind: 'INSPECT', outSha256: null, answer: { score: 70, findings: [], previous: [{ op: 'o1', verdict: 'FIXED' }] }, result: { vote: 1, confirms: 2 } }),
      step({ n: 4, kind: 'INSPECT', outSha256: null, answer: { score: 72, findings: [], previous: [{ op: 'o1', verdict: 'FIXED' }] }, result: { vote: 2, confirms: 2 } }),
    ];
    const run = { id: 'run', status: 'DONE', mode: 'ENFORCED', end_reason: 'NOTHING_TO_FIX', apply_steps: 1, steps_applied: 1, spent_micro_usd: 360000n,
      final_sha256: 'c1', root_sha256: 'r', deadline_at: new Date(0), created_at: new Date(0), finished_at: null };
    const projected = await adminRefine({ run, steps, child: { id: 'child', repairSourceAssetId: 'root', repairMetadata: {} } }, storage);
    const rule38 = { ...steps[2]!, result: { operations: [{ id: 'o1', op: 'replace_tube', status: 'APPLIED', code: null,
      fit: { radius: 0.0093, mode: 'SOUND_PART', soundPart: { radius: 0.0093, sections: 51, distance: 0.042, at: [-0.2845, 0.2021, 0.2341], rms: 0.001, spread: 0.0009 } } }] } };
    const fromSound = await adminRefine({ run, steps: [steps[0]!, steps[1]!, rule38, steps[3]!, steps[4]!], child: { id: 'child', repairSourceAssetId: 'root', repairMetadata: {} } }, storage);
    expect(fromSound.steps[2]!.ops[0]!.fit).toEqual({ radius: 0.0093, mode: 'SOUND_PART', radiusFrom: { radius: 0.0093, sections: 51, distance: 0.042, at: [-0.2845, 0.2021, 0.2341] } });
    expect(projected.steps[2]!.ops).toEqual([{ id: 'o1', op: 'replace_tube', findingId: 'f1', code: 'MELTED_SURFACE', part: 'CANTILEVER_TUBE', frames: [4],
      status: 'APPLIED', refusal: null, verdict: 'FIXED', material: 'metal_chrome', secondVerdict: 'FIXED',
      fit: { radius: 0.0093, rmsKept: 0.0012, coverage: 0.99, envelopeShare: 0.999, kept: 49, slices: 49, joinSteps: [0.0005] } }]);
  });
});
