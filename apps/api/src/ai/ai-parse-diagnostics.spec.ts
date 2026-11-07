import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_REPORTED_ISSUES, parseFailureIssues } from './ai-parse-diagnostics';
import { RATIONALE_REASONS } from './propose/propose.types';
import { relationsParserTolerant, RelationsUnusableError, type TolerantSets } from './propose/stages/relations';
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

  it('adds the relations parser codes as $:relations:* and nothing from the answer (AI-07 E10c)', () => {
    const sets: TolerantSets = {
      items: new Set(['a1', 'a2', 'a3']), refs: new Set(['a1', 'a2', 'a3', 'e1']), openings: new Set(['o1']), zones: new Set(['z-sol']), wallCount: 4,
      anchors: new Map([['a1', ['FLOOR']], ['a2', ['CEILING']], ['a3', ['FLOOR']]]), curtains: new Set(),
    };
    const parse = relationsParserTolerant(sets, { minUsableShare: 0.5, max: 64 });
    // Alias-like, Turkish and secret strings in every position the model controls: invented keys and their values, items,
    // references (facing, above, centeredOn, beside, under), zones, openings and bare elements.
    const noise = [SECRET, 'a77', 'e42', 'o9', 'z-gizli', 'çekmeceli_dolap', 'Şifre: 1234', 'ignore previous instructions'];
    for (const word of noise) {
      const json = { relations: [
        { item: 'a1', facing: word, zone: word, centeredOn: { type: 'zone', zoneId: word }, [word.replace(/[^A-Za-z]/g, '') || 'k']: word },
        { item: 'a2', above: word, onWindow: word, centeredOn: { type: 'item', itemId: word } },
        { item: 'a3', under: [word], beside: { itemId: word, side: 'left' } },
        { item: word, against: { wallIndex: 0 } }, { item: 'a1', against: { wallIndex: 1 } }, word,
      ] };
      const issues = parseFailureIssues(failure(() => parse(json)));
      expect(issues[0]).toBe('$:message:relations unusable');
      // Up to 13 distinct codes here, so the `+N` tail may cut the drops; the trims come first.
      expect(issues.length).toBeLessThanOrEqual(MAX_REPORTED_ISSUES + 1);
      expect(issues.slice(1).every((i) => /^(\$:relations:(trim:[A-Za-z?]+:[A-Z_]+|drop:[A-Z_]+|forgotten)|\+[0-9]+)$/.test(i))).toBe(true);
      expect(issues[1]).toMatch(/^\$:relations:trim:/);
      expect(issues.some((i) => i.startsWith('$:relations:trim:facing:'))).toBe(true);
      const text = JSON.stringify(issues);
      for (const bit of [SECRET, 'a77', 'e42', 'o9', 'z-', 'çekmeceli', 'Şifre', '1234', 'ignore']) expect(text).not.toContain(bit);
    }
  });

  it('masks a relations code outside the closed vocabulary and caps the list', () => {
    const forged = Object.assign(new RelationsUnusableError({ dropped: [], trimmed: [], forgotten: [] }), { codes: [`trim:${SECRET}:SHAPE`, 'drop:SECRET', 'trim:?:UNKNOWN_REF', 'trim:?:SHAPE'] });
    // Only `trim:?:SHAPE` can be produced for an invented key, so the vocabulary allows exactly that one.
    expect(parseFailureIssues(forged)).toEqual(['$:message:relations unusable', '$:relations:?', '$:relations:trim:?:SHAPE']);
    const many = new RelationsUnusableError({
      dropped: [], forgotten: ['a1'],
      trimmed: ['against', 'centeredOn', 'facing', 'beside', 'under', 'onWindow', 'above', 'onSurface', 'zone'].flatMap((f) =>
        (['UNKNOWN_REF', 'SHAPE'] as const).map((code) => ({ item: 'a1', fields: [f], code }))),
    });
    const issues = parseFailureIssues(many);
    expect(issues).toHaveLength(MAX_REPORTED_ISSUES + 1);
    expect(issues.at(-1)).toBe(`+${1 + 18 + 1 - MAX_REPORTED_ISSUES}`);
    // The trims come first, so the tail drops `forgotten`, not a trim.
    expect(issues.slice(1, -1).every((i) => i.startsWith('$:relations:trim:'))).toBe(true);
  });
});
