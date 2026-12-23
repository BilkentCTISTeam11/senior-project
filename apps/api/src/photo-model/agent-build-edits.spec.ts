import { describe, expect, it } from 'vitest';
import { applyBuildEdits, BUILD_EDITS_MAX, programSent } from './agent-build-edits';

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

describe('OC-39: the program edits apply to', () => {
  const build = (input: object) => ({ role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'tool_use', id: 't', name: 'build', input }] });
  const whole = 'units("mm")\nleg(1)\n', python = 'python' as const;
  it('is the last one sent, refused or not, with the edits since; a calculation and edits that did not apply change nothing', () => {
    const sent = [build({ language: python, code: whole }), { role: 'user', content: [{ type: 'tool_result' }] }, build({ language: python, code: 'print(1 + 1)' }), build({ language: python, edits: [{ find: 'leg(1)', replace: 'leg(2)' }] }),
      build({ language: python, edits: [{ find: 'seat', replace: 'x' }] }), build({ language: 'forma', edits: [{ find: 'leg(2)', replace: 'leg(3)' }] })];
    expect(programSent(sent, null)).toEqual({ source: 'units("mm")\nleg(2)\n', language: python });
  });
  it('starts from a correction\'s base version, and is none before any program', () => {
    expect(programSent([], null)).toBeNull();
    expect(programSent([build({ language: 'forma', edits: [{ find: 'a', replace: 'b' }] })], { source: 'a;', language: 'forma' })).toEqual({ source: 'b;', language: 'forma' });
  });
});
