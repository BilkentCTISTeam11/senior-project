import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REFINE_SYSTEM, REFINE_SYSTEM_T1 } from './refine-prompt';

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
});
