import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { DesignProposeDto } from './propose.dto';

const base = { requestKey: 'k1', baseVersion: 1, brief: 'move the armchair next to the other armchair', mode: 'PLACE_ONLY', allowMoveManual: true };
const errors = async (over: Record<string, unknown>) => (await validate(plainToInstance(DesignProposeDto, { ...base, ...over }))).map((e) => e.property);

describe('DesignProposeDto.seatingIntent (AI-29)', () => {
  it('accepts auto, tv and conversation, is optional, and refuses anything else', async () => {
    expect(await errors({})).toEqual([]);
    for (const seatingIntent of ['auto', 'tv', 'conversation']) expect(await errors({ seatingIntent })).toEqual([]);
    for (const bad of ['', 'sofa', 1, null]) if (bad !== null) expect(await errors({ seatingIntent: bad })).toContain('seatingIntent');
  });
});

describe('DesignProposeDto.moveItemIds (AI-29 targeted move)', () => {
  it('is optional and accepts 1..8 unique non-empty ids', async () => {
    expect(await errors({})).toEqual([]);
    expect(await errors({ moveItemIds: ['chair-a'] })).toEqual([]);
    expect(await errors({ moveItemIds: Array.from({ length: 8 }, (_, n) => `i${n}`) })).toEqual([]);
  });
  it('refuses an empty list, duplicates, more than 8, empty or non-string ids and a non-array', async () => {
    for (const bad of [[], ['a', 'a'], Array.from({ length: 9 }, (_, n) => `i${n}`), [''], [1], ['x'.repeat(129)], 'chair-a']) {
      expect(await errors({ moveItemIds: bad })).toContain('moveItemIds');
    }
  });
});

describe('DesignProposeDto.moveReferenceItemId (AI-29 targeted move destination)', () => {
  it('is optional and a 1..128 char string', async () => {
    expect(await errors({ moveItemIds: ['a'], moveReferenceItemId: 'chair-b' })).toEqual([]);
    for (const bad of ['', 'x'.repeat(129), 1]) expect(await errors({ moveItemIds: ['a'], moveReferenceItemId: bad })).toContain('moveReferenceItemId');
  });
});

describe('DesignProposeDto.moveReferenceItemIds (S1.2.1 between)', () => {
  it('is optional and exactly two distinct 1..128 char strings', async () => {
    expect(await errors({ moveItemIds: ['a'], moveReferenceItemIds: ['b', 'c'] })).toEqual([]);
    for (const bad of [[], ['b'], ['b', 'b'], ['b', 'c', 'd'], ['b', ''], ['b', 'x'.repeat(129)], [1, 2], 'b']) {
      expect(await errors({ moveItemIds: ['a'], moveReferenceItemIds: bad }), JSON.stringify(bad)).toContain('moveReferenceItemIds');
    }
  });
});

describe('DesignProposeDto.viewHeadingRad (S1.2 view-relative targeted move)', () => {
  it('is optional and accepts a finite number, for PLACE_ONLY with or without allowMoveManual', async () => {
    expect(await errors({})).toEqual([]);
    for (const viewHeadingRad of [0, 3.142, -1.571, 12.5]) expect(await errors({ moveItemIds: ['a'], viewHeadingRad })).toEqual([]);
    expect(await errors({ allowMoveManual: false, viewHeadingRad: 3.142 })).toEqual([]);
  });
  it('refuses NaN, infinity, a string and an absurd magnitude', async () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '1.5', 5000]) expect(await errors({ viewHeadingRad: bad })).toContain('viewHeadingRad');
  });
});

describe('DesignProposeDto.destinationHint and keepItemIds (S1.3)', () => {
  it('accepts a structured hint and refuses anything outside the vocabulary', async () => {
    expect(await errors({ moveItemIds: ['a'], destinationHint: { kind: 'closer', referenceId: 'b', amount: 'little' } })).toEqual([]);
    expect(await errors({ moveItemIds: ['a'], destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.1 } })).toEqual([]);
    for (const bad of [{ kind: 'between' }, { kind: 'closer', amount: 'tiny' }, { kind: 'displacement', direction: 'up' }, { kind: 'displacement', frame: 'camera' }, { kind: 'displacement', distanceM: -1 }, { kind: 'displacement', distanceM: 1000 }, { kind: 'closer', referenceId: '' }, {}]) {
      expect(await errors({ moveItemIds: ['a'], destinationHint: bad }), JSON.stringify(bad)).toContain('destinationHint');
    }
  });
  it('keepItemIds is optional and takes 1..8 unique non-empty ids', async () => {
    expect(await errors({ moveItemIds: ['a'], keepItemIds: ['c'] })).toEqual([]);
    for (const bad of [[], ['c', 'c'], [''], 'c', Array.from({ length: 9 }, (_, n) => `i${n}`)]) expect(await errors({ moveItemIds: ['a'], keepItemIds: bad }), JSON.stringify(bad)).toContain('keepItemIds');
  });
});

describe('DesignProposeDto S1.4 canonicalDestination, userRequest, extraConstraints', () => {
  const t = { moveItemIds: ['a'] };
  it('accepts one or two engine destination clauses, a user request up to 2000 characters and up to four short constraints', async () => {
    expect(await errors({ ...t, canonicalDestination: [{ kind: 'closer', referenceId: 'b', amount: 'little' }] })).toEqual([]);
    expect(await errors({ ...t, canonicalDestination: [{ kind: 'between', referenceId: 'b', otherReferenceId: 'c' }, { kind: 'closer', referenceId: 'c' }] })).toEqual([]);
    expect(await errors({ ...t, canonicalDestination: [{ kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.1 }], userRequest: 'x'.repeat(2000), extraConstraints: ['in the corner'] })).toEqual([]);
  });
  it('refuses empty, more than two, unknown kinds or members, bad numbers, an empty or oversized request and bad constraints', async () => {
    for (const bad of [[], [{ kind: 'closer', referenceId: 'b' }, { kind: 'closer', referenceId: 'b' }, { kind: 'near', referenceId: 'b' }], [{ kind: 'centeredOn', referenceId: 'b' }], [{ kind: 'closer' }],
      [{ kind: 'closer', referenceId: 'b', extra: 1 }], [{ kind: 'distance', referenceId: 'b', distanceM: -1 }], 'closer', [null]]) {
      expect(await errors({ ...t, canonicalDestination: bad }), JSON.stringify(bad)).toContain('canonicalDestination');
    }
    for (const bad of ['', 'x'.repeat(2001), 5]) expect(await errors({ ...t, userRequest: bad })).toContain('userRequest');
    for (const bad of [[], ['a', 'b', 'c', 'd', 'e'], [''], ['x'.repeat(61)], [1]]) expect(await errors({ ...t, extraConstraints: bad })).toContain('extraConstraints');
  });
});

describe('DesignProposeDto.plan (S2.3 coordinated plan)', () => {
  const west = { kind: 'displacement', direction: 'west', frame: 'world', distanceM: 0.5 };
  const action = (id: string, extra: Record<string, unknown> = {}) => ({ id, targetId: `item-${id}`, mode: 'move', destination: [west], ...extra });
  const plan = (over: Record<string, unknown> = {}) => ({ designId: 'd1', designVersion: 3, userRequest: 'Move both west.', actions: [action('a1'), action('a2')], ...over });
  const planErrors = async (value: unknown) => (await validate(plainToInstance(DesignProposeDto, { ...base, plan: value }), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

  it('accepts a well-formed plan, with dependencies, links, keep ids and unsupported text', async () => {
    expect(await planErrors(plan())).toEqual([]);
    expect(await planErrors(plan({ actions: [action('a1'), action('a2', { dependsOn: ['a1'] }), action('a3', { jointWith: ['a2'], mode: 'maintain' })], unsupported: ['in the corner'], keepItemIds: ['lamp'] }))).toEqual([]);
    expect(await planErrors(plan({ actions: Array.from({ length: 8 }, (_, n) => action(`a${n}`)) }))).toEqual([]);
  });

  it('refuses more than 8 actions, no actions, bad modes, over-long ids and invalid destinations', async () => {
    for (const bad of [
      plan({ actions: Array.from({ length: 9 }, (_, n) => action(`a${n}`)) }), plan({ actions: [] }),
      plan({ actions: [action('a1', { mode: 'teleport' })] }), plan({ actions: [action('x'.repeat(129))] }), plan({ actions: [action('a1', { targetId: 'y'.repeat(129) })] }),
      plan({ actions: [action('a1', { destination: [{ kind: 'closer' }] })] }), plan({ actions: [action('a1', { destination: [] })] }),
      plan({ actions: [action('a1', { dependsOn: ['x'.repeat(129)] })] }), plan({ designVersion: -1 }), plan({ userRequest: '' }), 'not-an-object',
    ]) expect(await planErrors(bad), JSON.stringify(bad).slice(0, 80)).toContain('plan');
  });

  it('refuses any client-sent validation / authority / scope / binding / digest field at the plan and the action level', async () => {
    for (const key of ['validation', 'authority', 'scope', 'scopeIds', 'binding', 'digest', 'ledger', 'requirements', 'protectedIds', 'budget']) {
      expect(await planErrors(plan({ [key]: {} })), `plan.${key}`).toContain('plan');
      expect(await planErrors(plan({ actions: [action('a1', { [key]: [] })] })), `action.${key}`).toContain('plan');
    }
  });
});

describe('DesignProposeDto.variation (RD-3 "another option" nonce)', () => {
  it('is optional; 1..64 chars of A-Z a-z 0-9 _ - only', async () => {
    expect(await errors({})).not.toContain('variation');
    for (const ok of ['a', 'v-1_B', 'x'.repeat(64)]) expect(await errors({ variation: ok })).not.toContain('variation');
    for (const bad of ['', 'x'.repeat(65), 'a b', 'ü', 'a/b', 5]) expect(await errors({ variation: bad })).toContain('variation');
  });
});
