import { describe, expect, it } from 'vitest';
import {
  betweenAnswerCheck, betweenBrief, betweenBriefNote, betweenReferenceCheck, canonicalQuantityCheck, numericMovementCheck, quantitiesOfBrief, recoveryOutcomeOf, semanticReportOf,
} from './semantic-contract';
import { amountOfBrief, AMOUNT_GUIDANCE, AMOUNT_VOCABULARY } from './intent-vocabulary';

describe('quantitiesOfBrief: number + unit, TR and EN, decimal comma', () => {
  it.each([
    ['Move the coffee table 10 cm toward the TV unit.', [0.1]],
    ['Sehpayı TV ünitesine doğru 10 cm kaydır.', [0.1]],
    ['Sehpayı TV\'den 1,5 metre uzağa koy.', [1.5]],
    ['Put it 1.5 metres away', [1.5]],
    ['20 santim sola kaydır', [0.2]],
    ['2,5 santimetre sağa', [0.025]],
    ['Slide it 150 mm to the left', [0.15]],
    ['Lambaderi 0,3 m kuzeye kaydır', [0.3]],
    ['2 meters back and 30 cm left', [2, 0.3]],
  ])('%s', (brief, metres) => {
    const got = quantitiesOfBrief(brief).map((q) => q.metres);
    expect(got).toHaveLength(metres.length);
    metres.forEach((m, i) => expect(got[i]).toBeCloseTo(m, 9));
  });

  it('ignores areas, plain numbers and dimensions that describe a thing', () => {
    expect(quantitiesOfBrief('Move the sofa to the 12 m2 corner')).toEqual([]);
    expect(quantitiesOfBrief('Put the 2 seater sofa next to the TV')).toEqual([]);
    expect(quantitiesOfBrief('Place the table against the 4 m long wall')).toEqual([]);
    expect(quantitiesOfBrief('4 m uzunluğundaki duvara dayat')).toEqual([]);
    expect(quantitiesOfBrief('Sehpayı biraz kaydır')).toEqual([]);
  });
});

describe('numericMovementCheck: the answer must say the brief\'s quantity (never invented)', () => {
  const brief = 'Move the coffee table 10 cm toward the TV unit.';
  const ok = { kind: 'displacement', direction: 'toward', referenceId: 'e1', distanceM: 0.1 };
  it('passes a matching clause (unit converted, tolerance 1e-6 m) and a brief without a number', () => {
    expect(numericMovementCheck(brief, [[ok]])).toBeUndefined();
    expect(numericMovementCheck(brief, [[{ ...ok, distanceM: 0.1 + 5e-7 }]])).toBeUndefined();
    expect(numericMovementCheck('Move 15 cm', [[{ kind: 'displacement', distanceM: 0.15 }]])).toBeUndefined();
    expect(numericMovementCheck('Sehpayı biraz yaklaştır', [[]])).toBeUndefined();
  });
  it('no clause at all -> MISSING_DESTINATION', () => {
    expect(numericMovementCheck(brief, [undefined])?.reason).toBe('MISSING_DESTINATION');
    expect(numericMovementCheck(brief, [[]])?.reason).toBe('MISSING_DESTINATION');
  });
  it('a clause without a distance, or with another distance or unit -> MISSING_QUANTITY', () => {
    expect(numericMovementCheck(brief, [[{ kind: 'closer', referenceId: 'e1' }]])?.reason).toBe('MISSING_QUANTITY');
    expect(numericMovementCheck(brief, [[{ ...ok, distanceM: 0.25 }]])?.reason).toBe('MISSING_QUANTITY');
    expect(numericMovementCheck(brief, [[{ ...ok, distanceM: 0.1 + 2e-6 }]])?.reason).toBe('MISSING_QUANTITY');
    expect(numericMovementCheck('2 santim sola', [[{ kind: 'displacement', distanceM: 2 }]])?.reason).toBe('MISSING_QUANTITY');
  });
  it('a gap distance (kind distance) carries the number too', () => {
    expect(numericMovementCheck('Put it 1,5 metre from the sofa', [[{ kind: 'distance', referenceId: 'e2', distanceM: 1.5 }]])).toBeUndefined();
  });
});

describe('between', () => {
  it('detects TR and EN between phrasing', () => {
    for (const brief of ['Put the floor lamp between the sofa and the armchair.', 'Lambaderi kanepe ile berjerin arasına koy.', 'Lambader kanepe ile berjer arasında dursun', 'kanepeyle berjerin aralarına']) {
      expect(betweenBrief(brief), brief).toBe(true);
    }
    for (const brief of ['Move the lamp next to the sofa', 'Sehpayı TV ünitesine yaklaştır']) expect(betweenBrief(brief), brief).toBe(false);
  });
  it('one resolved reference is MISSING_REFERENCE; two, or no between wording, is fine', () => {
    const brief = 'Put the floor lamp between the sofa and the armchair.';
    expect(betweenReferenceCheck(brief, ['a'])?.reason).toBe('MISSING_REFERENCE');
    expect(betweenReferenceCheck(brief, [])?.reason).toBe('MISSING_REFERENCE');
    expect(betweenReferenceCheck(brief, ['a', 'a'])?.reason).toBe('MISSING_REFERENCE');
    expect(betweenReferenceCheck(brief, ['a', 'b'])).toBeUndefined();
    expect(betweenReferenceCheck('Move the lamp next to the sofa', ['a'])).toBeUndefined();
  });
  it('a between phrase plus a comparative the single reference can serve is not a pure between', () => {
    expect(betweenReferenceCheck('Sehpayı koltukla TV ünitesinin arasında tut ve TV ünitesine biraz daha yaklaştır.', ['tv'])).toBeUndefined();
    expect(betweenReferenceCheck('Keep the table between the sofa and the TV, a bit closer to the TV.', ['tv'])).toBeUndefined();
  });
  it('the answer must name both resolved references in a between clause (any order)', () => {
    const pair = ['e1', 'e2'] as const;
    expect(betweenAnswerCheck([{ kind: 'between', referenceId: 'e2', otherReferenceId: 'e1' }], pair)).toBeUndefined();
    expect(betweenAnswerCheck([{ kind: 'near', referenceId: 'e1' }], pair)?.reason).toBe('MISSING_DESTINATION');
    expect(betweenAnswerCheck(undefined, pair)?.reason).toBe('MISSING_DESTINATION');
    expect(betweenAnswerCheck([{ kind: 'between', referenceId: 'e1', otherReferenceId: 'e3' }], pair)?.reason).toBe('MISSING_REFERENCE');
  });
  it('the brief note names both fixed aliases', () => {
    expect(betweenBriefNote(['a1'], 'e3', 'e5')).toContain('referenceId e3, otherReferenceId e5');
  });
});

describe('recovery outcome and semantic report', () => {
  it('schema-valid and complete are separate facts', () => {
    expect(semanticReportOf(undefined)).toEqual({ schemaValid: true, complete: true, missing: [] });
    expect(semanticReportOf({ reason: 'MISSING_QUANTITY' }, ['MISSING_QUANTITY'])).toMatchObject({ schemaValid: true, complete: false, missing: ['MISSING_QUANTITY'] });
  });
  it('builds the frozen contract; the safety recovery (W1 integration point) wins over the own one', () => {
    expect(recoveryOutcomeOf(['i1'], undefined, undefined)).toBeUndefined();
    const own = recoveryOutcomeOf(['i1', 'i2'], { reason: 'MISSING_QUANTITY', detail: 'x'.repeat(300) })!;
    expect(own.outcome).toMatchObject({ status: 'recovery_needed', items: [], recovery: { reason: 'MISSING_QUANTITY' } });
    expect(own.outcome.recovery.detail).toHaveLength(160);
    expect(own.warning).toEqual({ code: 'LAYOUT_INTENT_RECOVERY_NEEDED', itemIds: ['i1', 'i2'] });
    expect(recoveryOutcomeOf(['i1'], { reason: 'MISSING_QUANTITY' }, { reason: 'PROHIBITED_BY_USER' })!.outcome.recovery.reason).toBe('PROHIBITED_BY_USER');
  });
});

describe('shared amount vocabulary (TR + EN, prompt and code)', () => {
  it.each([
    ['çok az', 'slight'], ['azıcık yaklaştır', 'slight'], ['hafifçe kaydır', 'slight'], ['very slightly closer', 'slight'], ['a tiny bit closer', 'slight'],
    ['biraz yaklaştır', 'little'], ['az kaydır', 'little'], ['a little closer', 'little'], ['a bit left', 'little'], ['slightly', 'little'],
    ['epey uzaklaştır', 'significant'], ['çok daha yakın', 'significant'], ['belirgin şekilde', 'significant'], ['iyice', 'significant'], ['much farther', 'significant'], ['significantly', 'significant'], ['a lot', 'significant'],
    ['yaklaştır', 'default'], ['move it closer', 'default'],
  ] as const)('%s -> %s', (brief, amount) => expect(amountOfBrief(brief)).toBe(amount));

  it('the prompt text lists every word of the table', () => {
    for (const v of AMOUNT_VOCABULARY) {
      expect(AMOUNT_GUIDANCE).toContain(v.trText);
      expect(AMOUNT_GUIDANCE).toContain(v.enText);
    }
    expect(AMOUNT_GUIDANCE).toContain('"biraz" is "little"');
  });
});

describe('S1.4 canonicalQuantityCheck (veto only)', () => {
  const metric = (distanceM: number) => [{ kind: 'displacement', distanceM }];
  it('no quantity in the request: nothing to check', () => {
    expect(canonicalQuantityCheck('a little closer', [{ kind: 'closer' }])).toBeUndefined();
    expect(canonicalQuantityCheck('the 3 m long wall, a little closer', metric(0.5))).toBeUndefined();
  });
  it('a quantity needs a metric clause (MISSING_QUANTITY) that matches it (CONTRADICTORY), unit-converted at 1e-6', () => {
    expect(canonicalQuantityCheck('10 cm closer', [{ kind: 'closer' }])?.reason).toBe('MISSING_QUANTITY');
    expect(canonicalQuantityCheck('10 cm closer', [{ kind: 'between', referenceId: 'a', otherReferenceId: 'b' }])?.reason).toBe('MISSING_QUANTITY');
    expect(canonicalQuantityCheck('10 cm closer', metric(0.2))?.reason).toBe('CONTRADICTORY');
    expect(canonicalQuantityCheck('10 cm closer', metric(0.1))).toBeUndefined();
    expect(canonicalQuantityCheck('10 cm closer', metric(0.1000005))).toBeUndefined();
    expect(canonicalQuantityCheck('10 cm closer', metric(0.10001))?.reason).toBe('CONTRADICTORY');
    expect(canonicalQuantityCheck('1,5 metre sola', metric(1.5))).toBeUndefined();
    expect(canonicalQuantityCheck('50 mm toward the TV', metric(0.05))).toBeUndefined();
    expect(canonicalQuantityCheck('10 cm closer', [{ kind: 'distance', referenceId: 'a', distanceM: 0.1 }])).toBeUndefined();
  });
  it('two quantities: every metric clause must match one of them', () => {
    expect(canonicalQuantityCheck('10 cm left and 20 cm forward', [...metric(0.1), ...metric(0.2)])).toBeUndefined();
    expect(canonicalQuantityCheck('10 cm left and 20 cm forward', [...metric(0.1), ...metric(0.3)])?.reason).toBe('CONTRADICTORY');
    expect(canonicalQuantityCheck('10 cm left and 20 cm forward', metric(0.1))?.reason).toBe('MISSING_QUANTITY');
    expect(numericMovementCheck('10 cm left and 20 cm forward', [metric(0.1)])?.reason).toBe('MISSING_QUANTITY');
  });
});
