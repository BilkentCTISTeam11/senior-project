import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_REPORTED_ISSUES, parseFailureIssues } from './ai-parse-diagnostics';
import { RATIONALE_REASONS } from './propose/propose.types';
import { selectionParser } from './propose/stages/selection';

const SECRET = 'SECRET_9f3a';
const failure = (run: () => unknown): unknown => { try { run(); } catch (error) { return error; } throw new Error('expected a throw'); };

describe('parseFailureIssues (privacy-safe parse diagnostics)', () => {
  it('reports paths with array indices as *, codes and bound kinds, never values, options or messages', () => {
    const schema = z.object({
      picks: z.array(z.object({ slotId: z.string().max(4), variant: z.enum(['base', 'b']), n: z.number().min(1) }).strict()).max(1),
      style: z.literal('modern'),
      note: z.string().refine(() => false, `refine message ${SECRET}`),
    }).strict();
    const json = {
      picks: [{ slotId: `${SECRET}-long`, variant: SECRET, n: 0 }, { slotId: 'a', variant: 'b', n: 2, [SECRET]: 1 }],
      style: SECRET, note: SECRET, [`${SECRET}_top`]: SECRET,
    };
    const issues = parseFailureIssues(failure(() => schema.parse(json)));
    expect([...issues].sort()).toEqual([
      '$:unrecognized_keys', 'note:custom', 'picks.*.n:too_small:number', 'picks.*.slotId:too_big:string',
      'picks.*.variant:invalid_value', 'picks.*:unrecognized_keys', 'picks:too_big:array', 'style:invalid_value',
    ]);
    expect(JSON.stringify(issues)).not.toContain(SECRET);
    expect(JSON.stringify(issues)).not.toMatch(/modern|base/);
  });

  it('masks non-identifier keys in a path', () => {
    const schema = z.object({ 'a b': z.number() });
    expect(parseFailureIssues(failure(() => schema.parse({ 'a b': 'x' })))).toEqual(['?:invalid_type']);
  });

  it('caps the list and counts the rest', () => {
    const shape = Object.fromEntries(Array.from({ length: MAX_REPORTED_ISSUES + 3 }, (_, i) => [`k${i}`, z.number()]));
    const issues = parseFailureIssues(failure(() => z.object(shape).parse({})));
    expect(issues).toHaveLength(MAX_REPORTED_ISSUES + 1);
    expect(issues.at(-1)).toBe('+3');
  });

  it('keeps only the kind of a JSON syntax error (its message can quote the model text)', () => {
    const issues = parseFailureIssues(failure(() => JSON.parse(`{"a": ${SECRET}`)));
    expect(issues).toEqual(['$:json_syntax']);
  });

  it('passes our fixed parser messages and reduces anything else to custom', () => {
    expect(parseFailureIssues(new Error('relations unusable'))).toEqual(['$:message:relations unusable']);
    expect(parseFailureIssues(new Error(`unknown item alias ${SECRET}`))).toEqual(['$:custom']);
    expect(parseFailureIssues(SECRET)).toEqual(['$:custom']);
    expect(parseFailureIssues({ message: 'relations unusable' })).toEqual(['$:custom']);
  });

  it('recognises a real stage parser message (selection)', () => {
    const parse = selectionParser(new Map([['s1', [1]], ['s2', [1]]]));
    const pick = { slotId: 's1', choice: 'c1', variant: 'base', reason: RATIONALE_REASONS[0], note: SECRET };
    expect(parseFailureIssues(failure(() => parse({ picks: [pick] })))).toEqual(['$:message:slot set mismatch']);
  });
});
