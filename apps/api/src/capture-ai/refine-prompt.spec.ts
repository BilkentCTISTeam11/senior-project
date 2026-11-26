import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REFINE_PROMPT_VERSION, REFINE_SYSTEM, REFINE_SYSTEM_T1 } from './refine-prompt';
import { refinePlan } from './refine-plan';
import type { RefineFinding } from './refine-schema';

/** OC-11 slice 3 review: with only T1 on, the INSPECT prompt is slice 2a's, byte for byte. */
describe('the INSPECT prompt variants', () => {
  it('T1 only: exactly the text of refine-inspect-v1 (sha256 of the slice 2a prompt at 40d9d9fe)', () => {
    expect(createHash('sha256').update(REFINE_SYSTEM_T1).digest('hex')).toBe('d1d636083cfa0947d43ec92b8caf24b4165674cc8d1783dc23a900f61fd1882f');
    expect(REFINE_SYSTEM_T1).not.toContain('material');
    expect(REFINE_SYSTEM_T1).toContain('SMOOTH, FLATTEN, REMOVE_MEMBRANE, REPLACE_PART: corrections that are not available yet');
  });
  it('T1 and T3: part replacement, the material of findings and verdicts', () => {
    expect(REFINE_SYSTEM).toContain('- REPLACE_PART: replace one damaged round tube');
    expect(REFINE_SYSTEM).toContain('- material: what the cited photos show the part is made of');
    expect(REFINE_SYSTEM).toContain('Each verdict also has a material');
  });
  it('v3: a part is replaced on HIGH or MEDIUM, as the planner takes it (never "only on HIGH"); LOW is never acted on', () => {
    expect(REFINE_PROMPT_VERSION).toBe('refine-inspect-v3');
    expect(REFINE_SYSTEM).not.toContain('replaced only on HIGH');
    expect(REFINE_SYSTEM).toContain('Only HIGH and MEDIUM findings are acted on, a part replacement included; a LOW finding is recorded but never acted on.');
    // The planner agrees: a MEDIUM round-tube finding becomes replace_tube, a LOW one is refused.
    const tube: Omit<RefineFinding, 'confidence'> = { id: 'f1', code: 'MELTED_SURFACE', severity: 'major', part: 'CANTILEVER_TUBE', shape: 'ROUND_TUBE', material: 'CHROME', frames: [2, 9],
      regions: [{ view: 'left', x0: 0.6, y0: 0.52, x1: 0.76, y1: 0.86 }, { view: 'back', x0: 0.25, y0: 0.52, x1: 0.34, y1: 0.88 }], action: 'REPLACE_PART' };
    const plan = (confidence: 'MEDIUM' | 'LOW') => refinePlan({ score: 38, productKind: 'CANTILEVER_CHAIR', previous: [], findings: [{ ...tube, confidence }] },
      { tiers: ['T1', 'T3'], tried: new Set(), closedSide: null });
    expect(plan('MEDIUM').plan).toMatchObject({ tier: 'T3', ops: [{ op: 'replace_tube', findingId: 'f1' }] });
    expect(plan('LOW').refused).toEqual([{ findingId: 'f1', reason: 'LOW_CONFIDENCE' }]);
  });
});
