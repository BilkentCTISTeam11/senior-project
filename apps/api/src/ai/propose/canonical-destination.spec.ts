import { describe, expect, it } from 'vitest';
import { destinationInconsistency } from '@keyif/scene-engine';
import { canonicalFromSlots, canonicalNeedsHeading, canonicalOfHint, canonicalReferenceIds, canonicalVeto, type DestinationSlotClause } from './targeted-move';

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
