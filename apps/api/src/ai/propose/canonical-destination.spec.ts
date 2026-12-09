import { describe, expect, it } from 'vitest';
import { destinationInconsistency, type CanonicalDestination } from '@keyif/scene-engine';
import { openingRef, canonicalOpeningIds, DestinationSlotClauseSchema, turningConflict, type SlotResolver, canonicalFromSlots, canonicalNeedsHeading, canonicalOfHint, canonicalReferenceIds, canonicalVeto, type DestinationSlotClause } from './targeted-move';

const refs = ['sofa', 'tv'];
const ok = (clauses: DestinationSlotClause[], r: readonly string[] = refs) => { const result = canonicalFromSlots(clauses, r); if (!result.ok) throw new Error(`${result.error}: ${result.reason}`); return result.destination; };
const fails = (clauses: DestinationSlotClause[], r: readonly string[] = refs) => { const result = canonicalFromSlots(clauses, r); return result.ok ? undefined : result.error; };

describe('S1.4 canonicalFromSlots: slot clauses to engine clauses', () => {
  it('maps every kind, resolving ref1 / ref2 to the given ids and always producing an engine-consistent clause', () => {
    expect(ok([{ kind: 'closer', ref: 'ref1', amount: 'little' }])).toEqual([{ kind: 'closer', referenceId: 'sofa', amount: 'little' }]);
    expect(ok([{ kind: 'farther', ref: 'ref2' }])).toEqual([{ kind: 'farther', referenceId: 'tv' }]);
    expect(ok([{ kind: 'near', ref: 'ref2' }])).toEqual([{ kind: 'near', referenceId: 'tv' }]);
    expect(ok([{ kind: 'distance', ref: 'ref1', distanceM: 0.5 }])).toEqual([{ kind: 'distance', referenceId: 'sofa', distanceM: 0.5 }]);
    expect(ok([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }])).toEqual([{ kind: 'between', referenceId: 'sofa', otherReferenceId: 'tv' }]);
    expect(ok([{ kind: 'displacement', direction: 'left', amount: 'little' }])).toEqual([{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }]);
    expect(ok([{ kind: 'displacement', direction: 'north', distanceM: 0.3 }])).toEqual([{ kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.3 }]);
    expect(ok([{ kind: 'displacement', direction: 'toward', ref: 'ref2', amount: 'slight' }])).toEqual([{ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'tv', amount: 'slight' }]);
    for (const clause of ok([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }, { kind: 'closer', ref: 'ref2', amount: 'slight' }])) expect(destinationInconsistency(clause)).toBeUndefined();
  });
  it('closer / farther with a metric distance is the displacement toward / away, spelled exactly like a follow-up', () => {
    expect(ok([{ kind: 'closer', ref: 'ref1', distanceM: 0.1 }])).toEqual([{ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'sofa', distanceM: 0.1 }]);
    expect(ok([{ kind: 'farther', ref: 'ref1', distanceM: 0.25 }])).toEqual([{ kind: 'displacement', direction: 'away', frame: 'reference', referenceId: 'sofa', distanceM: 0.25 }]);
    expect(canonicalOfHint({ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'sofa', distanceM: 0.1 })).toEqual(ok([{ kind: 'closer', ref: 'ref1', distanceM: 0.1 }]));
    expect(canonicalOfHint({ kind: 'closer', referenceId: 'sofa', amount: 'little' })).toEqual(ok([{ kind: 'closer', ref: 'ref1', amount: 'little' }]));
  });
  it('refuses, never repairs: unresolved slots, missing members, members a kind does not take, same-item between, contradictions, wrong clause counts', () => {
    expect(fails([{ kind: 'closer', ref: 'ref2' }], ['sofa'])).toBe('DESTINATION_SLOT_UNRESOLVED');
    expect(fails([{ kind: 'closer', ref: 'ref1' }], [])).toBe('DESTINATION_SLOT_UNRESOLVED');
    expect(fails([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], ['sofa'])).toBe('DESTINATION_SLOT_UNRESOLVED');
    expect(fails([{ kind: 'closer' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'between', ref: 'ref1' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], ['sofa', 'sofa'])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'distance', ref: 'ref1' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'near', ref: 'ref1', distanceM: 0.1 }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'closer', ref: 'ref1', amount: 'little', distanceM: 0.1 }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'between', ref: 'ref1', otherRef: 'ref2', amount: 'little' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'displacement' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'displacement', direction: 'left' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'displacement', direction: 'left', amount: 'little', distanceM: 0.1 }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'displacement', direction: 'toward', amount: 'little' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'displacement', direction: 'left', frame: 'world', amount: 'little' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'closer', ref: 'ref1' }, { kind: 'farther', ref: 'ref1' }])).toBe('DESTINATION_CONTRADICTORY');
    expect(fails([])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'near', ref: 'ref1' }, { kind: 'near', ref: 'ref2' }, { kind: 'closer', ref: 'ref1' }])).toBe('DESTINATION_INVALID');
  });
  it('lists the items a destination names and tells when a view clause needs the camera heading', () => {
    expect(canonicalReferenceIds(ok([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }, { kind: 'closer', ref: 'ref2' }]))).toEqual(['sofa', 'tv']);
    expect(canonicalReferenceIds(ok([{ kind: 'displacement', direction: 'left', amount: 'little' }]))).toEqual([]);
    expect(canonicalNeedsHeading(ok([{ kind: 'displacement', direction: 'left', amount: 'little' }]))).toBe(true);
    expect(canonicalNeedsHeading(ok([{ kind: 'displacement', direction: 'north', amount: 'little' }]))).toBe(false);
    expect(canonicalNeedsHeading(ok([{ kind: 'closer', ref: 'ref1' }]))).toBe(false);
  });
});

describe('S1.4 canonicalVeto: the user\'s own words against the structured clause', () => {
  const closer = ok([{ kind: 'closer', ref: 'ref1', amount: 'little' }]);
  it('without a request there is nothing to veto; a plain request passes', () => {
    expect(canonicalVeto({ userRequest: undefined, destination: closer })).toBeUndefined();
    expect(canonicalVeto({ userRequest: '  ', destination: closer })).toBeUndefined();
    expect(canonicalVeto({ userRequest: 'move the lamp a little closer to the sofa', destination: closer })).toBeUndefined();
  });
  it('prohibition wins over quantity; each veto is the right reason', () => {
    const metric = ok([{ kind: 'closer', ref: 'ref1', distanceM: 0.2 }]);
    expect(canonicalVeto({ userRequest: "don't move it 10 cm closer", destination: metric })?.reason).toBe('PROHIBITED_BY_USER');
    expect(canonicalVeto({ userRequest: '10 cm closer', destination: metric })?.reason).toBe('CONTRADICTORY');
    expect(canonicalVeto({ userRequest: '10 cm closer', destination: closer })?.reason).toBe('MISSING_QUANTITY');
    expect(canonicalVeto({ userRequest: "don't move the chair, move the lamp closer", destination: closer, keepItemIds: ['chair'] })).toBeUndefined();
  });
});

describe('FIX-01 Part 6: facing / beside / against_wall / rotate slots', () => {
  const resolver = (over: Partial<SlotResolver> = {}): SlotResolver => ({ wallCount: 4, side: () => 'left', wall: (which) => (which === 'nearest' ? 2 : 0), ...over });
  it('maps each kind to a concrete canonical clause', () => {
    expect(ok([{ kind: 'facing', ref: 'ref2' }])).toEqual([{ kind: 'facing', referenceId: 'tv' }]);
    expect(ok([{ kind: 'beside', ref: 'ref1', arg: 'right' }])).toEqual([{ kind: 'beside', referenceId: 'sofa', side: 'right' }]);
    expect(ok([{ kind: 'rotate', arg: '90' }])).toEqual([{ kind: 'rotate', deg: 90 }]);
    expect(ok([{ kind: 'rotate', arg: '-45.5' }])).toEqual([{ kind: 'rotate', deg: -45.5 }]);
  });
  it('beside without a side is resolved by the server, with a side it never asks the resolver', () => {
    const calls: unknown[] = [];
    const r = resolver({ side: (id, named) => { calls.push([id, named]); return 'right'; } });
    const out = canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], refs, r);
    expect(out.ok && out.destination).toEqual([{ kind: 'beside', referenceId: 'sofa', side: 'right' }]);
    expect(calls).toEqual([['sofa', undefined]]);
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1', arg: 'left' }], refs, r)).toMatchObject({ ok: true, destination: [{ kind: 'beside', side: 'left' }] });
    expect(calls).toHaveLength(1);
  });
  it('against_wall: a wall NUMBER is 1-based and range-checked, nearest / behind / omitted go through the resolver', () => {
    expect(canonicalFromSlots([{ kind: 'against_wall', arg: '3' }], refs, resolver())).toMatchObject({ ok: true, destination: [{ kind: 'against_wall', wallIndex: 2 }] });
    expect(canonicalFromSlots([{ kind: 'against_wall', arg: '5' }], refs, resolver())).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    expect(canonicalFromSlots([{ kind: 'against_wall', arg: 'behind' }], refs, resolver())).toMatchObject({ ok: true, destination: [{ kind: 'against_wall', wallIndex: 0 }] });
    expect(canonicalFromSlots([{ kind: 'against_wall' }], refs, resolver())).toMatchObject({ ok: true, destination: [{ kind: 'against_wall', wallIndex: 2 }] });
  });
  it('refuses, never guesses: nothing fits, no resolver for a deferred value, missing / out-of-range members, members a kind does not take', () => {
    expect(fails([{ kind: 'beside', ref: 'ref1' }])).toBe('DESTINATION_SLOT_UNRESOLVED');
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], refs, resolver({ side: () => undefined }))).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    expect(canonicalFromSlots([{ kind: 'against_wall' }], refs, resolver({ wall: () => undefined }))).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    expect(fails([{ kind: 'against_wall', arg: 'nearest' }])).toBe('DESTINATION_SLOT_UNRESOLVED');
    expect(fails([{ kind: 'facing' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'facing', ref: 'ref1', arg: 'left' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'rotate' }])).toBe('DESTINATION_INVALID');
    for (const arg of ['0', '0.5', '360', '-360', '400', 'abc', '90deg', '1e2', '']) expect(fails([{ kind: 'rotate', arg }]), arg).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'rotate', arg: '90', ref: 'ref1' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'against_wall', arg: '0' }], refs)).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'against_wall', arg: 'left' }], refs)).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'beside', ref: 'ref1', arg: 'front' }])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'beside', ref: 'ref1', arg: 'front' }], refs)).toBe('DESTINATION_INVALID');
  });
  it('the tool schema takes the new members strictly', () => {
    const parse = (v: unknown) => DestinationSlotClauseSchema.safeParse(v).success;
    expect(parse({ kind: 'rotate', arg: '90' })).toBe(true);
    expect(parse({ kind: 'against_wall', arg: 'behind' })).toBe(true);
    expect(parse({ kind: 'beside', ref: 'ref1', arg: 'left' })).toBe(true);
    expect(parse({ kind: 'rotate', arg: 90 })).toBe(false); // a number is not the text the server parses
    expect(parse({ kind: 'rotate', arg: '' })).toBe(false);
    expect(parse({ kind: 'rotate', deg: 90 })).toBe(false); // strict: side / wall / deg are not members (one shared optional `arg`)
    expect(parse({ kind: 'against_wall', wallIndex: 1 })).toBe(false);
    // `frame` is not a model-facing member (the provider caps optional parameters): its ONE legal value is accepted and dropped, any other refused
    const parsed = (v: unknown) => { const r = DestinationSlotClauseSchema.safeParse(v); return r.success ? r.data : undefined; };
    expect(parsed({ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' })).toEqual({ kind: 'displacement', direction: 'left', amount: 'little' });
    expect(parsed({ kind: 'displacement', direction: 'toward', frame: 'reference', ref: 'ref1', distanceM: 0.1 })).toEqual({ kind: 'displacement', direction: 'toward', ref: 'ref1', distanceM: 0.1 });
    expect(parse({ kind: 'displacement', direction: 'left', frame: 'world', amount: 'little' })).toBe(false);
    expect(parsed({ kind: 'between', ref: 'ref1', otherRef: 'ref2' })).toEqual({ kind: 'between', ref: 'ref1', otherRef: 'ref2' }); // otherRef stays a member
    expect(parse({ kind: 'between', ref: 'ref1', otherRef: 'ref1' })).toBe(false);
  });
  it('at most one clause fixes the rotation (rotate, facing, against_wall, beside)', () => {
    const c = (...x: CanonicalDestination[]) => turningConflict(x);
    expect(c({ kind: 'rotate', deg: 90 }, { kind: 'facing', referenceId: 'a' })).toBe(true);
    expect(c({ kind: 'rotate', deg: 90 }, { kind: 'against_wall', wallIndex: 0 })).toBe(true);
    expect(c({ kind: 'rotate', deg: 90 }, { kind: 'rotate', deg: 10 })).toBe(true);
    expect(c({ kind: 'rotate', deg: 90 }, { kind: 'beside', referenceId: 'a', side: 'left' })).toBe(true);
    expect(c({ kind: 'facing', referenceId: 'a' }, { kind: 'against_wall', wallIndex: 0 })).toBe(true);
    expect(c({ kind: 'facing', referenceId: 'a' }, { kind: 'facing', referenceId: 'b' })).toBe(true);
    expect(c({ kind: 'beside', referenceId: 'a', side: 'left' }, { kind: 'facing', referenceId: 'b' })).toBe(true);
    expect(c({ kind: 'beside', referenceId: 'a', side: 'left' }, { kind: 'closer', referenceId: 'b' })).toBe(false);
    expect(c({ kind: 'rotate', deg: 90 }, { kind: 'closer', referenceId: 'a' })).toBe(false);
    expect(c({ kind: 'facing', referenceId: 'a' })).toBe(false);
  });
});

describe('FIX-01 Part 7: a wall opening as the slot reference', () => {
  const win = [openingRef('win')];
  const resolver: SlotResolver = { side: () => 'right', openingSide: (_id, named) => named ?? 'left', wall: () => 0, wallCount: 4 };
  it('near / closer / farther / beside / displacement toward-away name the opening, never an item', () => {
    expect(ok([{ kind: 'near', ref: 'ref1' }], win)).toEqual([{ kind: 'near', openingId: 'win' }]);
    expect(ok([{ kind: 'closer', ref: 'ref1', amount: 'little' }], win)).toEqual([{ kind: 'closer', openingId: 'win', amount: 'little' }]);
    expect(ok([{ kind: 'farther', ref: 'ref1' }], win)).toEqual([{ kind: 'farther', openingId: 'win' }]);
    expect(ok([{ kind: 'closer', ref: 'ref1', distanceM: 0.5 }], win)).toEqual([{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'win', distanceM: 0.5 }]);
    expect(ok([{ kind: 'displacement', direction: 'away', ref: 'ref1', distanceM: 0.3 }], win)).toEqual([{ kind: 'displacement', direction: 'away', frame: 'reference', openingId: 'win', distanceM: 0.3 }]);
    const built = canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], win, resolver);
    expect(built).toEqual({ ok: true, destination: [{ kind: 'beside', openingId: 'win', side: 'left' }] });
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1', arg: 'right' }], win, resolver)).toEqual({ ok: true, destination: [{ kind: 'beside', openingId: 'win', side: 'right' }] });
    for (const clause of ok([{ kind: 'near', ref: 'ref1' }], win)) expect(destinationInconsistency(clause)).toBeUndefined();
    expect(canonicalReferenceIds(ok([{ kind: 'near', ref: 'ref1' }], win))).toEqual([]);
    expect(canonicalOpeningIds(ok([{ kind: 'near', ref: 'ref1' }], win))).toEqual(['win']);
  });
  it('kinds with no opening form refuse it; an unresolvable side is refused, not guessed', () => {
    for (const clause of [{ kind: 'distance', ref: 'ref1', distanceM: 1 }] as DestinationSlotClause[]) expect(fails([clause], win), clause.kind).toBe('DESTINATION_INVALID');
    expect(canonicalFromSlots([{ kind: 'facing', ref: 'ref1' }], win)).toMatchObject({ ok: true, destination: [{ kind: 'facing', openingId: expect.any(String) }] }); // FIX-02: facing an opening is allowed
    expect(fails([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], [openingRef('win'), 'tv'])).toBe('DESTINATION_INVALID');
    expect(fails([{ kind: 'between', ref: 'ref1', otherRef: 'ref2' }], ['tv', openingRef('win')])).toBe('DESTINATION_INVALID');
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], win, { ...resolver, openingSide: () => undefined })).toMatchObject({ ok: false, error: 'DESTINATION_INVALID' });
    expect(canonicalFromSlots([{ kind: 'beside', ref: 'ref1' }], win)).toMatchObject({ ok: false, error: 'DESTINATION_SLOT_UNRESOLVED' });
  });
  it('closer and farther of the same opening contradict, like items', () => {
    expect(fails([{ kind: 'closer', ref: 'ref1' }, { kind: 'farther', ref: 'ref1' }], win)).toBe('DESTINATION_CONTRADICTORY');
  });
});
