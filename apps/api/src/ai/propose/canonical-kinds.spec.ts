import 'reflect-metadata';
import type { CanonicalDestination } from '@keyif/scene-engine';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { InteractionContextSchema, followUpDestinationOf, type InteractionOperation } from './interaction-context';
import { proposalInputHash, type ProposalHashInput } from './input-hash';
import { canonicalProhibitionVeto } from './intent-safety';
import { DesignProposeDto } from './propose.dto';
import { canonicalQuantityCheck } from './semantic-contract';

/** FIX-01 Part 5: the new canonical kinds through every API schema / check that enumerates clause kinds. */
const NEW: CanonicalDestination[] = [
  { kind: 'facing', referenceId: 'tv' }, { kind: 'beside', referenceId: 'sofa', side: 'left', gapM: 0.1 }, { kind: 'against_wall', wallIndex: 2 }, { kind: 'rotate', deg: 90 },
];
const base = { requestKey: 'k1', baseVersion: 1, brief: 'turn it', mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['a'] };
const errors = async (over: Record<string, unknown>) => (await validate(plainToInstance(DesignProposeDto, { ...base, ...over }))).map(e => e.property);
const op = (canonicalDestination: CanonicalDestination[]): InteractionOperation => ({ id: 'o1', status: 'applied', targetIds: ['lamp'], referenceIds: [], canonicalDestination });

describe('DesignProposeDto.canonicalDestination accepts the canonical kinds only through the canonical schema', () => {
  it.each(NEW)('accepts $kind', async clause => { expect(await errors({ canonicalDestination: [clause] })).toEqual([]); });
  it('refuses a malformed new clause (no side, no wall, zero or oversized turn)', async () => {
    for (const bad of [{ kind: 'beside', referenceId: 'b' }, { kind: 'against_wall' }, { kind: 'rotate', deg: 0 }, { kind: 'rotate', deg: 400 }, { kind: 'facing' }])
      expect(await errors({ canonicalDestination: [bad] }), JSON.stringify(bad)).toContain('canonicalDestination');
  });
});

describe('InteractionContext carries the new kinds and refuses their follow-ups explicitly', () => {
  it('the schema accepts an applied operation with any new kind', () => {
    for (const clause of NEW) expect(InteractionContextSchema.safeParse({ designId: 'd', designVersion: 1, selectedItemIds: [], operations: [op([clause])] }).success, clause.kind).toBe(true);
  });
  it.each(['more', 'less', 'reverse', 'repeat'] as const)('facing / beside / against_wall: %s is FOLLOW_UP_UNSUPPORTED', mode => {
    for (const clause of NEW.filter(c => c.kind !== 'rotate')) expect(followUpDestinationOf(op([clause]), mode), `${clause.kind}/${mode}`).toMatchObject({ ok: false, error: 'FOLLOW_UP_UNSUPPORTED' });
    expect(followUpDestinationOf(op([{ kind: 'closer', referenceId: 'tv' }, { kind: 'facing', referenceId: 'tv' }]), 'repeat')).toMatchObject({ ok: false, error: 'FOLLOW_UP_UNSUPPORTED' });
  });
  it('rotate repeats and reverses, and nothing else', () => {
    expect(followUpDestinationOf(op([{ kind: 'rotate', deg: 90 }]), 'repeat')).toEqual({ ok: true, destination: [{ kind: 'rotate', deg: 90 }] });
    expect(followUpDestinationOf(op([{ kind: 'rotate', deg: 90 }]), 'reverse')).toEqual({ ok: true, destination: [{ kind: 'rotate', deg: -90 }] });
    expect(followUpDestinationOf(op([{ kind: 'rotate', deg: -180 }]), 'reverse')).toEqual({ ok: true, destination: [{ kind: 'rotate', deg: 180 }] });
    for (const mode of ['more', 'less'] as const) expect(followUpDestinationOf(op([{ kind: 'rotate', deg: 90 }]), mode)).toMatchObject({ ok: false, error: 'FOLLOW_UP_UNSUPPORTED' });
    expect(followUpDestinationOf(op([{ kind: 'rotate', deg: 90 }]), 'repeat', 'little')).toMatchObject({ ok: false });
    expect(followUpDestinationOf(op([{ kind: 'rotate', deg: 90 }, { kind: 'closer', referenceId: 'tv' }]), 'repeat')).toMatchObject({ ok: false });
  });
});

describe('input hash and checks', () => {
  const hashBase: ProposalHashInput = { designId: 'd1', baseVersion: 3, scene: null, brief: 'x', priceBand: null, mode: 'PLACE_ONLY', allowMoveManual: true, pinned: [], moveItemIds: ['a'] };
  it('the hash covers every new clause field', () => {
    const h = (c: CanonicalDestination) => proposalInputHash({ ...hashBase, canonicalDestination: [c] });
    expect(new Set(NEW.map(h)).size).toBe(NEW.length);
    expect(h({ kind: 'rotate', deg: 90 })).not.toBe(h({ kind: 'rotate', deg: -90 }));
    expect(h({ kind: 'beside', referenceId: 's', side: 'left' })).not.toBe(h({ kind: 'beside', referenceId: 's', side: 'right' }));
    expect(h({ kind: 'against_wall', wallIndex: 1 })).not.toBe(h({ kind: 'against_wall', wallIndex: 2 }));
    expect(h({ kind: 'rotate', deg: 90 })).toBe(h({ kind: 'rotate', deg: 90 }));
  });
  it('"not closer" vetoes a beside clause (it puts the item next to the reference) but not facing / rotate / against_wall', () => {
    const text = "don't move it closer to the sofa";
    expect(canonicalProhibitionVeto(text, [{ kind: 'beside', referenceId: 'sofa', side: 'left' }])).toMatchObject({ reason: 'PROHIBITED_BY_USER' });
    for (const clause of NEW.filter(c => c.kind !== 'beside')) expect(canonicalProhibitionVeto(text, [clause]), clause.kind).toBeUndefined();
    expect(canonicalProhibitionVeto('leave it where it is', [{ kind: 'rotate', deg: 90 }])).toMatchObject({ reason: 'PROHIBITED_BY_USER' });
  });
  it('a beside gap states a quantity: "10 cm" is carried by gapM 0.1, contradicted by 0.3, missing without it', () => {
    expect(canonicalQuantityCheck('put it 10 cm beside the sofa', [{ kind: 'beside', referenceId: 's', gapM: 0.1 }])).toBeUndefined();
    expect(canonicalQuantityCheck('put it 10 cm beside the sofa', [{ kind: 'beside', referenceId: 's', gapM: 0.3 }])).toMatchObject({ reason: 'CONTRADICTORY' });
    expect(canonicalQuantityCheck('put it 10 cm beside the sofa', [{ kind: 'beside', referenceId: 's' }])).toMatchObject({ reason: 'MISSING_QUANTITY' });
    const turn: CanonicalDestination[] = [{ kind: 'rotate', deg: 90 }];
    expect(canonicalQuantityCheck('turn it 90 degrees', turn)).toBeUndefined();
  });
});
