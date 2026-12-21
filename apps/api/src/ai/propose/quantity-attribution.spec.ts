import { describe, expect, it } from 'vitest';
import { attributeActions } from './quantity-attribution';
import { planQuantityCheck, quantityCounts } from './semantic-contract';

const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
const act = (id: string, ...clauses: object[]) => ({ id, clauses: clauses as never[] });

describe('quantityCounts (multiset source of the request, TR and EN, cm and m)', () => {
  it('counts each distinct quantity with how often it was stated; 50 cm and 0.5 m are the same quantity', () => {
    expect(quantityCounts('Move the table 30 cm north and the chair 50 cm south, and the lamp 30 cm east.').map(q => [q.metres, q.stated])).toEqual([[0.3, 2], [0.5, 1]]);
    expect(quantityCounts('Sehpayı 0,5 m kuzeye, berjeri 50 cm güneye al.').map(q => [q.metres, q.stated])).toEqual([[0.5, 2]]);
    expect(quantityCounts('Move it a little')).toEqual([]);
  });
});

describe('planQuantityCheck (multiset, S3.1)', () => {
  const two = 'Move the coffee table 30 cm north and the armchair 50 cm south.';
  it('accepts each stated quantity used as often as stated (any pairing is the attribution layer\'s problem)', () => {
    expect(planQuantityCheck(two, [[disp('north', 0.3) as never], [disp('south', 0.5) as never]])).toBeUndefined();
    expect(planQuantityCheck(two, [[disp('north', 0.5) as never], [disp('south', 0.3) as never]])).toBeUndefined();
  });
  it('a number the user never said is CONTRADICTORY (also across units: 0.4 m is not 30 or 50 cm)', () => {
    expect(planQuantityCheck(two, [[disp('north', 0.4) as never], [disp('south', 0.5) as never]])).toMatchObject({ reason: 'CONTRADICTORY' });
    expect(planQuantityCheck('Sehpayı 30 cm kuzeye al.', [[disp('north', 0.4) as never]])).toMatchObject({ reason: 'CONTRADICTORY' });
  });
  it('a stated quantity no clause carries is MISSING_QUANTITY', () => {
    expect(planQuantityCheck(two, [[disp('north', 0.3) as never], [disp('south', 0.3) as never]])).toMatchObject({ reason: 'MISSING_QUANTITY' });
    expect(planQuantityCheck(two, [[{ kind: 'near', referenceId: 'x' }], [{ kind: 'near', referenceId: 'y' }]])).toMatchObject({ reason: 'MISSING_QUANTITY' });
  });
  it('with two or more distinct quantities each is used at most as often as stated (repeated numbers)', () => {
    const repeated = 'Table 30 cm north, chair 30 cm east, lamp 50 cm west.';
    expect(planQuantityCheck(repeated, [[disp('north', 0.3) as never], [disp('east', 0.3) as never], [disp('west', 0.5) as never]])).toBeUndefined();
    // the 50 cm used twice although stated once, the second 30 cm unused is fine but 50 cm over-used is not
    expect(planQuantityCheck(repeated, [[disp('north', 0.5) as never], [disp('east', 0.3) as never], [disp('west', 0.5) as never]])).toMatchObject({ reason: 'CONTRADICTORY', detail: expect.stringContaining('used 2 times but stated 1') });
    expect(planQuantityCheck(repeated, [[disp('north', 0.3) as never], [disp('east', 0.3) as never], [disp('west', 0.3) as never]])).toMatchObject({ reason: 'MISSING_QUANTITY' });
  });
  it('ONE distinct quantity may serve several actions ("both 30 cm east"); no quantity in the request checks nothing; exchange-only plans pass no clauses', () => {
    expect(planQuantityCheck('Move both armchairs 30 cm east.', [[disp('east', 0.3) as never], [disp('east', 0.3) as never]])).toBeUndefined();
    expect(planQuantityCheck('Move the chair a little east.', [[disp('east', 0.2) as never]])).toBeUndefined();
  });
});

describe('attributeActions (never a heuristic about order or proximity)', () => {
  const two = 'Move the coffee table 30 cm north and the armchair 50 cm south.';
  it('different numbers AND directions across actions are model_attributed (the swapped-number probe)', () => {
    const swapped = attributeActions(two, [act('a1', disp('north', 0.5)), act('a2', disp('south', 0.3))]);
    expect(swapped.byAction.get('a1')).toEqual({ quantity: 'model_attributed', direction: 'model_attributed' });
    expect(swapped.modelAttributed).toBe(true);
    // the CORRECT pairing is indistinguishable from the swapped one for the server: also model_attributed
    expect(attributeActions(two, [act('a1', disp('north', 0.3)), act('a2', disp('south', 0.5))]).modelAttributed).toBe(true);
  });
  it('one distinct quantity stated ONCE but carried by two actions is model_attributed (S3.1 review fix: "both 30 cm east" cannot be told from a copied number without reading language); directions stay verified (EN and TR)', () => {
    for (const request of ['Move the table and the chair 30 cm east.', 'Sehpayı ve berjeri 30 cm doğuya al.']) {
      const r = attributeActions(request, [act('a1', disp('east', 0.3)), act('a2', disp('east', 0.3))]);
      expect([...r.byAction.values()]).toEqual([{ quantity: 'model_attributed', direction: 'source_verified' }, { quantity: 'model_attributed', direction: 'source_verified' }]);
      expect(r.modelAttributed).toBe(true);
    }
  });
  it('different units of the same quantity are one quantity (50 cm = 0.5 m)', () => {
    const r = attributeActions('Move the table 50 cm east and the chair 0.5 m east.', [act('a1', disp('east', 0.5)), act('a2', disp('east', 0.5))]);
    expect(r.modelAttributed).toBe(false);
  });
  it('an action with no quantity or no direction is none; a single displacement action is verified', () => {
    const r = attributeActions('Move the table 30 cm north and put the chair near the lamp.', [act('a1', disp('north', 0.3)), act('a2', { kind: 'near', referenceId: 'lamp-1' })]);
    expect(r.byAction.get('a1')).toEqual({ quantity: 'source_verified', direction: 'source_verified' });
    expect(r.byAction.get('a2')).toEqual({ quantity: 'none', direction: 'none' });
    expect(r.modelAttributed).toBe(false);
  });
  it('same direction but two different stated numbers: quantity model_attributed, direction verified (ambiguous attribution)', () => {
    const r = attributeActions('Move one armchair 50 cm west and the other 30 cm west.', [act('a1', disp('west', 0.5)), act('a2', disp('west', 0.3))]);
    expect(r.byAction.get('a1')).toEqual({ quantity: 'model_attributed', direction: 'source_verified' });
  });
  it('distinct directions with one shared number: quantity verified, direction model_attributed', () => {
    const r = attributeActions('Move the table 30 cm north and the chair 30 cm south.', [act('a1', disp('north', 0.3)), act('a2', disp('south', 0.3))]);
    expect(r.byAction.get('a1')).toEqual({ quantity: 'source_verified', direction: 'model_attributed' });
  });
  it('a number the request does not state at all is never source_verified', () => {
    expect(attributeActions('Move the chair a little east.', [act('a1', disp('east', 0.2))]).byAction.get('a1')!.quantity).toBe('model_attributed');
  });
  it('an exchange-only plan (no clauses given) carries none / none and is not model_attributed', () => {
    const r = attributeActions('Swap the table and the chair.', [act('a1'), act('a2')]);
    expect(r.modelAttributed).toBe(false);
    expect(r.byAction.get('a1')).toEqual({ quantity: 'none', direction: 'none' });
  });
});

describe('S3.1 review fixes (Opus)', () => {
  it('a number stated ONCE but carried by two actions is model_attributed (TR and EN): the model may have copied it onto the second action', () => {
    expect(attributeActions('Move the lamp 30 cm north and the chair east.', [act('a1', disp('north', 0.3)), act('a2', disp('east', 0.3))]).modelAttributed).toBe(true);
    expect(attributeActions('Lambayı 30 cm kuzeye, sandalyeyi doğuya al.', [act('a1', disp('north', 0.3)), act('a2', disp('east', 0.3))]).byAction.get('a2')!.quantity).toBe('model_attributed');
    // stated twice, used twice: verified
    expect(attributeActions('Move the lamp 30 cm north and the chair 30 cm north.', [act('a1', disp('north', 0.3)), act('a2', disp('north', 0.3))]).modelAttributed).toBe(false);
    // stated once, used once: verified
    expect(attributeActions('Move the lamp 30 cm north.', [act('a1', disp('north', 0.3))]).byAction.get('a1')!.quantity).toBe('source_verified');
  });
  it('a stated number no action carries (exchange-only plan) is never dropped silently: statedButUnused, approval required', () => {
    const r = attributeActions('Swap the table and the chair and move the lamp 30 cm.', [act('a1'), act('a2')]);
    expect(r).toMatchObject({ modelAttributed: true, statedButUnused: true });
    expect(attributeActions('Swap the table and the chair.', [act('a1'), act('a2')]).modelAttributed).toBe(false);
  });
});
