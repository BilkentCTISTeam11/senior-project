import { describe, expect, it } from 'vitest';
import { applyBuildEdits, BUILD_EDITS_MAX } from './agent-build-edits';

describe('OC-39: a build given as edits', () => {
  const source = 'leg(1)\nleg(2)\nmat("brown")\n';
  it('applies them in order, each on what the ones before left; $ signs are plain text', () => {
    expect(applyBuildEdits(source, [{ find: 'mat("brown")', replace: 'mat("$& yellow")' }, { find: 'yellow', replace: 'gold' }])).toEqual({ code: 'leg(1)\nleg(2)\nmat("$& gold")\n' });
  });
  it('all or none: what is missing or stands twice is named, and nothing is applied', () => {
    const out = applyBuildEdits(source, [{ find: 'leg(', replace: 'arm(' }, { find: 'seat', replace: '' }, { find: 'leg(1)', replace: 'leg(9)' }]);
    expect(out).toMatchObject({ error: expect.stringMatching(/edit 1: .*more than once.*edit 2: .*not in the program/) });
  });
  it.each([[undefined], [[]], [[{ find: '', replace: 'x' }]], [[{ find: 'leg(1)' }]], [[{ find: 'leg(1)', replace: 'leg(1)' }]], [Array.from({ length: BUILD_EDITS_MAX + 1 }, () => ({ find: 'a', replace: 'b' }))]])('refuses %j', (raw) => {
    expect(applyBuildEdits(source, raw)).toHaveProperty('error');
  });
});
