import { describe, expect, it } from 'vitest';
import { decidableObjects, isFreshScene, MAX_DECISION_ENTRIES, mergeEntries, patchProblem, readClaim, readEntries, readState } from './room-match-decisions';

const proposal = {
  entries: [
    {
      capturedId: 'hood',
      candidates: [],
      question: { key: 'which-one', options: ['appliances.range_hood', 'climate.air_conditioner', 'none'] },
      conflict: { rule: 'R1', alternatives: ['appliances.range_hood', 'climate.air_conditioner', 'none'], members: ['hood', 'ac'] },
    },
    { capturedId: 'sofa', candidates: [{ productId: 'p1' }, { productId: 'p_2' }] },
  ],
};

describe('room-match design state (M9-4 P1c)', () => {
  it('reads malformed stored JSON as empty and drops malformed entries and claims', () => {
    expect(readState(null)).toEqual({ entries: {} });
    expect(readEntries({ a: { state: 'nope', at: 'x' }, b: { state: 'kept', at: 't' }, c: 3 })).toEqual({ b: { state: 'kept', at: 't' } });
    expect(readClaim({ runId: 1 })).toBeUndefined();
    expect(readClaim({ runId: 'r', applyId: 'a', at: 't', designVersion: 2 })).toEqual({ runId: 'r', applyId: 'a', at: 't', designVersion: 2 });
  });

  it('knows which objects, answers and candidate products a proposal accepts (conflict members are decidable)', () => {
    const d = decidableObjects(proposal);
    expect([...d.keys()].sort()).toEqual(['ac', 'hood', 'sofa']);
    expect(d.get('hood')!.answers.has('none')).toBe(true);
    expect([...d.get('sofa')!.candidates]).toEqual(['p1', 'p_2']);
  });

  it('validates a PATCH: unknown object, product only with swapped and one of the candidates, answer only with answered and from the options', () => {
    expect(patchProblem(proposal, [{ capturedId: 'x', state: 'kept' }])).toMatch(/not in the proposal/);
    expect(patchProblem(proposal, [{ capturedId: 'sofa', state: 'kept', productId: 'p1' }])).toMatch(/swapped only/);
    expect(patchProblem(proposal, [{ capturedId: 'sofa', state: 'swapped' }])).toMatch(/swapped only/);
    expect(patchProblem(proposal, [{ capturedId: 'sofa', state: 'swapped', productId: 'other' }])).toMatch(/not a candidate/);
    expect(patchProblem(proposal, [{ capturedId: 'sofa', state: 'swapped', productId: 'bad id!' }])).toMatch(/not a candidate/);
    expect(patchProblem(proposal, [{ capturedId: 'hood', state: 'answered', answer: 'toaster' }])).toMatch(/not an option/);
    expect(patchProblem(proposal, [{ capturedId: 'hood', state: 'answered' }])).toMatch(/answered only/);
    expect(patchProblem(proposal, [{ capturedId: 'hood', state: 'answered', answer: 'none' }, { capturedId: 'sofa', state: 'swapped', productId: 'p_2' }])).toBeNull();
  });

  it('merges a PATCH, stamps the time, later entries win and the per-design cap holds', () => {
    const base = { sofa: { state: 'kept' as const, at: 't0' } };
    const next = mergeEntries(base, [{ capturedId: 'sofa', state: 'accepted' }, { capturedId: 'hood', state: 'answered', answer: 'none' }], 't1')!;
    expect(next).toEqual({ sofa: { state: 'accepted', at: 't1' }, hood: { state: 'answered', answer: 'none', at: 't1' } });
    expect(base.sofa.state).toBe('kept');
    const many = Array.from({ length: MAX_DECISION_ENTRIES + 1 }, (_, i) => ({ capturedId: `o${i}`, state: 'kept' as const }));
    expect(mergeEntries({}, many, 't')).toBeNull();
  });

  it('a design is fresh when only default spots are in it and no scan is replaced', () => {
    const lighting = { defaultSpotIds: ['s1', 's2'] };
    expect(isFreshScene({ items: [], lighting })).toBe(true);
    expect(isFreshScene({ items: [{ id: 's1' }, { id: 's2' }], lighting })).toBe(true);
    expect(isFreshScene({ items: [{ id: 's1' }, { id: 'sofa' }], lighting })).toBe(false);
    expect(isFreshScene({ items: [], lighting, capturedEdits: [{ capturedId: 'a', replacedByItemId: 'x' }] })).toBe(false);
    expect(isFreshScene(null)).toBe(false);
  });

  it('the worst case (256 entries, 64-char ids, a swapped product, a time) stays under the table\'s 64 KB CHECK', () => {
    const entries = Object.fromEntries(Array.from({ length: MAX_DECISION_ENTRIES }, (_, i) => [`${'a'.repeat(60)}${String(i).padStart(4, '0')}`, { state: 'swapped', productId: 'p'.repeat(64), at: '2026-11-14T10:00:00.000Z' }]));
    // jsonb's text form adds a space after ':' and ','.
    expect(Buffer.byteLength(JSON.stringify(entries).replace(/":/g, '": ').replace(/,"/g, ', "'))).toBeLessThan(65536);
  });
});
