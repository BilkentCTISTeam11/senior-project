import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { clauseLabel, describeDone, describePartial, describeReduced, formatDistance, isViewUnsupported, moveFacts, recoveryKey, verbOf } from './intentOutcome';

/** A small translator over the real locale files (key lookup + {{value}} interpolation), so the sentences are checked as users read them. */
const translator = (locale: unknown) => (key: string, values?: Record<string, string | number>) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
  if (typeof text !== 'string') throw new Error(`missing i18n key ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(values?.[name]));
};
const T = translator(tr);
const E = translator(en);

describe('formatDistance', () => {
  it('cm below 1 m (never a rounded-away 0), m otherwise, with the locale decimal separator', () => {
    expect(formatDistance(0.08, 'tr')).toBe('8 cm');
    expect(formatDistance(0.004, 'en')).toBe('1 cm');
    expect(formatDistance(0, 'en')).toBe('0 cm');
    expect(formatDistance(0.999, 'en')).toBe('1 m');
    expect(formatDistance(1.5, 'tr')).toBe('1,5 m');
    expect(formatDistance(1.5, 'en')).toBe('1.5 m');
    expect(formatDistance(2, 'tr')).toBe('2 m');
  });
});

describe('sentences', () => {
  const facts = [{ name: 'Masa', verb: 'closer' as const, achievedM: 0.08, targetM: 1.5 }];
  it('partial: what was done, what was missed, then the question (TR and EN)', () => {
    expect(describePartial(T, 'tr', facts)).toBe('Masa 8 cm yaklaştırılabildi; istenen 1,5 m mesafeye ulaşılamadı. Önizlemeyi uygulamak ister misin?');
    expect(describePartial(E, 'en', facts)).toBe('Masa could only be moved 8 cm closer; the requested 1.5 m could not be reached. Do you want to apply the preview?');
    expect(describePartial(T, 'tr', [{ ...facts[0]!, targetM: undefined }])).toBe('Masa 8 cm yaklaştırılabildi. Önizlemeyi uygulamak ister misin?');
    expect(describePartial(T, 'tr', [])).toContain('Önizlemeyi uygulamak ister misin?');
  });
  it('reduced: no more safe space, how far it went and the target', () => {
    const reduced = [{ name: 'TV', verb: 'closer' as const, achievedM: 0.06, targetM: 0.2 }];
    expect(describeReduced(T, 'tr', reduced)).toBe('Daha fazla güvenli alan yoktu; TV 6 cm yaklaştırıldı (hedef ~20 cm).');
    expect(describeReduced(E, 'en', reduced)).toBe('There was no more safe space; TV was moved 6 cm closer (target ~20 cm).');
  });
  it('done: a short achieved movement', () => {
    expect(describeDone(T, 'tr', [{ name: 'TV', verb: 'closer', achievedM: 0.2 }])).toBe('20 cm yaklaştırıldı');
    expect(describeDone(E, 'en', [{ name: 'TV', verb: 'farther', achievedM: 0.3 }])).toBe('Moved 30 cm farther away');
  });
  it('every new key exists in both languages', () => {
    expect(() => [describePartial, describeReduced, describeDone].forEach((fn) => ['closer', 'farther', 'other'].forEach((verb) => { fn(T, 'tr', [{ name: 'x', verb: verb as 'closer', achievedM: 1, targetM: 2 }]); fn(E, 'en', [{ name: 'x', verb: verb as 'closer', achievedM: 1, targetM: 2 }]); }))).not.toThrow();
    expect(tr.assistant.design.intentViewUnsupported).toBe('Yön, kameranın baktığı yöne göre belirlenemedi; lütfen bir eşyaya veya duvara göre tarif et.');
    expect(en.assistant.design.intentViewUnsupported).toContain('relative to an item or a wall');
  });
});

describe('S1.2.1 recovery questions', () => {
  const reasons = ['MISSING_DESTINATION', 'MISSING_REFERENCE', 'MISSING_QUANTITY', 'CONTRADICTORY', 'AMBIGUOUS_INSTRUCTION', 'PROHIBITED_BY_USER'];
  it('maps a reason to its key; an absent or unknown reason is the generic question', () => {
    for (const r of reasons) expect(recoveryKey(r)).toBe(`assistant.design.intentRecovery.${r}`);
    expect(recoveryKey(undefined)).toBe('assistant.design.intentRecovery.GENERIC');
    expect(recoveryKey('SOMETHING_NEW')).toBe('assistant.design.intentRecovery.GENERIC');
  });
  it('every reason (and the generic one) has a Turkish and an English question that says the furniture stayed', () => {
    for (const r of [...reasons, 'GENERIC']) {
      const key = r as keyof typeof tr.assistant.design.intentRecovery;
      expect(tr.assistant.design.intentRecovery[key], r).toBeTruthy();
      expect(en.assistant.design.intentRecovery[key], r).toBeTruthy();
    }
    expect(tr.assistant.design.intentRecovery.MISSING_REFERENCE).toBe('Hangi iki eşyanın arasına koyacağımı anlayamadım; ikisini de belirtir misin? Eşyalar yerinde kaldı.');
    expect(en.assistant.design.intentRecovery.MISSING_REFERENCE).toContain('name both');
  });
});

describe('facts', () => {
  it('names items from the scene, falls back otherwise, and reads the target from requestedM then preferredM', () => {
    const scene = { items: [{ id: 'i1', productId: 'p1' }] } as never;
    const products = { p1: { name: 'Masa' } } as never;
    const outcome = { status: 'partial', items: [{ itemId: 'i1', operation: 'closer', preferredM: 1.2, achievedM: 0.08 }, { itemId: 'gone', operation: 'farther', requestedM: 0, achievedM: 0 }] } as const;
    expect(moveFacts(outcome as never, scene, products, 'Eşya')).toEqual([
      { name: 'Masa', verb: 'closer', achievedM: 0.08, targetM: 1.2 },
      { name: 'Eşya', verb: 'farther', achievedM: 0 },
    ]);
    expect(moveFacts(undefined, scene, products, 'x')).toEqual([]);
  });
  it('carries the degrees a facing / rotate request turned the item (FIX-01 Part 5), and nothing for a plain move', () => {
    const scene = { items: [{ id: 'i1', productId: 'p1' }] } as never;
    const products = { p1: { name: 'Koltuk' } } as never;
    const outcome = { status: 'satisfied', items: [{ itemId: 'i1', operation: 'rotate', achievedM: 0, turnedDeg: -90 }, { itemId: 'i1', operation: 'closer', achievedM: 0.2 }] } as const;
    expect(moveFacts(outcome as never, scene, products, 'Eşya')).toEqual([
      { name: 'Koltuk', verb: 'other', achievedM: 0, turnedDeg: -90 },
      { name: 'Koltuk', verb: 'closer', achievedM: 0.2 },
    ]);
  });
  it('recognises the operation direction and a view-relative unsupported outcome', () => {
    expect([verbOf('move_closer'), verbOf('farther'), verbOf('slide')]).toEqual(['closer', 'farther', 'other']);
    expect(isViewUnsupported({ intentOutcome: { status: 'unsupported', items: [{ itemId: 'a', operation: 'move', frame: 'view', achievedM: 0 }] } })).toBe(true);
    expect(isViewUnsupported({ intentOutcome: { status: 'unsupported', items: [{ itemId: 'a', operation: 'move', frame: 'world', achievedM: 0 }] } })).toBe(false);
    expect(isViewUnsupported(null)).toBe(false);
  });
});

describe('FIX-01 Part 6: a turn is told in plain words', () => {
  const turned = { name: 'Koltuk', verb: 'other', achievedM: 0, turnedDeg: -90 } as const;
  it('a turn-only result says "90° döndürüldü" / "Turned 90°" (the sign is not told, whole degrees)', () => {
    expect(describeDone(T, 'tr', [turned])).toBe('90° döndürüldü');
    expect(describeDone(E, 'en', [{ ...turned, turnedDeg: 89.6 }])).toBe('Turned 90°');
  });
  it('a result that moved AND turned tells both; a plain move and a sub-degree turn tell only the move', () => {
    expect(describeDone(T, 'tr', [{ name: 'Koltuk', verb: 'closer', achievedM: 0.2, turnedDeg: 45 }])).toBe('20 cm yaklaştırıldı, 45° döndürüldü');
    expect(describeDone(T, 'tr', [{ name: 'Koltuk', verb: 'closer', achievedM: 0.2 }])).toBe('20 cm yaklaştırıldı');
    expect(describeDone(T, 'tr', [{ name: 'Koltuk', verb: 'closer', achievedM: 0.2, turnedDeg: 0.4 }])).toBe('20 cm yaklaştırıldı');
  });
  it('partial and reduced results of a turn use the turn sentence, not "0 cm"', () => {
    expect(describePartial(T, 'tr', [turned])).toContain('Koltuk yalnızca 90° döndürülebildi');
    expect(describeReduced(E, 'en', [turned])).toContain('Koltuk was turned 90°');
    expect(describePartial(T, 'tr', [turned])).not.toContain('0 cm');
  });
  it('clauseLabel: one line for each new kind (both locales), nothing for the plan kinds', () => {
    expect(clauseLabel(T, { kind: 'rotate', deg: -90 })).toBe('90° döndürülecek');
    expect(clauseLabel(E, { kind: 'rotate', deg: 45 })).toBe('It will be turned 45°');
    expect(clauseLabel(T, { kind: 'facing' })).toContain('bakacak');
    expect(clauseLabel(T, { kind: 'beside', side: 'left' })).toContain('soluna');
    expect(clauseLabel(T, { kind: 'beside', side: 'right' })).toContain('sağına');
    expect(clauseLabel(E, { kind: 'beside' })).toContain('next to');
    expect(clauseLabel(T, { kind: 'against_wall', wallIndex: 2 })).toBe('Arkası 3. duvara yaslanacak');
    expect(clauseLabel(E, { kind: 'against_wall' })).toContain('nearest wall');
    expect(clauseLabel(T, { kind: 'closer' })).toBeUndefined();
    expect(clauseLabel(T, { kind: 'rotate' })).toBeUndefined();
  });
  it('FIX-01 Part 7 clauseLabel: a door or window reference says so, in both locales; an item reference of the same kind still has no label', () => {
    expect(clauseLabel(T, { kind: 'near', openingId: 'w' })).toContain('kapı ya da pencerenin');
    expect(clauseLabel(T, { kind: 'beside', side: 'left', openingId: 'w' })).toContain('solunda');
    expect(clauseLabel(T, { kind: 'beside', side: 'right', openingId: 'w' })).toContain('sağında');
    expect(clauseLabel(T, { kind: 'farther', openingId: 'w' })).toContain('uzaklaştırılacak');
    expect(clauseLabel(E, { kind: 'closer', openingId: 'w' })).toContain('closer to the door or window');
    expect(clauseLabel(E, { kind: 'displacement', openingId: 'w' })).toContain('door or window');
    expect(clauseLabel(T, { kind: 'closer' })).toBeUndefined();
  });
  it('FIX-01 Part 9 clauseLabel: in front of, corner, opposite, beside both (item and opening), in both locales', () => {
    expect(clauseLabel(T, { kind: 'in_front_of' })).toContain('önüne');
    expect(clauseLabel(T, { kind: 'corner' })).toContain('köşesine');
    expect(clauseLabel(T, { kind: 'opposite' })).toContain('karşısına');
    expect(clauseLabel(T, { kind: 'beside', side: 'both' })).toContain('iki yanına');
    expect(clauseLabel(T, { kind: 'beside', side: 'both', openingId: 'w' })).toContain('iki yanına');
    expect(clauseLabel(T, { kind: 'in_front_of', openingId: 'w' })).toContain('pencerenin önüne');
    expect(clauseLabel(E, { kind: 'in_front_of' })).toContain('in front of');
    expect(clauseLabel(E, { kind: 'corner' })).toContain('corner');
    expect(clauseLabel(E, { kind: 'opposite' })).toContain('opposite');
    expect(clauseLabel(E, { kind: 'beside', side: 'both' })).toContain('each side');
  });
});
