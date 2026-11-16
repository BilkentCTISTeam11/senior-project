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

describe('opening decisions (M9-4 P2)', () => {
  const withOpenings = {
    ...proposal,
    openings: [
      { key: 'o-d1', openingId: 'd1', candidates: [{ productId: 'door-1' }, { productId: 'door-2' }] },
      { key: 'o-w1', openingId: 'w1', candidates: [] },
      { key: 'sofa', openingId: 'x', candidates: [{ productId: 'evil' }] },
      { openingId: 'no-key' },
      'junk',
    ],
  };

  it('a door or window is decidable by its key, with its own candidates and answers; a colliding key never overrides an object', () => {
    const d = decidableObjects(withOpenings);
    expect([...d.keys()].sort()).toEqual(['ac', 'hood', 'o-d1', 'o-w1', 'sofa']);
    expect([...d.get('o-d1')!.candidates]).toEqual(['door-1', 'door-2']);
    expect(d.get('o-d1')!.answers.size).toBe(0);
    expect([...d.get('sofa')!.candidates]).toEqual(['p1', 'p_2']);
  });

  it('accepts accepted/kept/reverted and a candidate swap; refuses a product that is not that opening\'s candidate, an unknown key and any answer', () => {
    expect(patchProblem(withOpenings, [
      { capturedId: 'o-d1', state: 'accepted' },
      { capturedId: 'o-w1', state: 'kept' },
      { capturedId: 'o-d1', state: 'swapped', productId: 'door-2' },
      { capturedId: 'o-w1', state: 'reverted' },
    ])).toBeNull();
    expect(patchProblem(withOpenings, [{ capturedId: 'o-d1', state: 'swapped', productId: 'p1' }])).toMatch(/not a candidate/);
    expect(patchProblem(withOpenings, [{ capturedId: 'o-w1', state: 'swapped', productId: 'door-1' }])).toMatch(/not a candidate/);
    expect(patchProblem(withOpenings, [{ capturedId: 'o-zzz', state: 'kept' }])).toMatch(/not in the proposal/);
    expect(patchProblem(withOpenings, [{ capturedId: 'o-d1', state: 'answered', answer: 'frosted' }])).toMatch(/not an option/);
    expect(patchProblem(proposal, [{ capturedId: 'o-d1', state: 'kept' }])).toMatch(/not in the proposal/);
  });

  it('object and opening keys together stay under the per-design cap', () => {
    const keys = [...Array.from({ length: 64 }, (_, i) => `o${i}`), ...Array.from({ length: 64 }, (_, i) => `o-op${i}`)];
    const merged = mergeEntries({}, keys.map((k) => ({ capturedId: k, state: 'kept' as const })), 't');
    expect(Object.keys(merged!)).toHaveLength(128);
    expect(128).toBeLessThan(MAX_DECISION_ENTRIES);
  });
});

describe('surface decisions (M9-4 P3)', () => {
  const withSurface = {
    ...proposal,
    openings: [{ key: 'o-d1', openingId: 'd1', candidates: [{ productId: 'door-1' }] }],
    surface: [
      { key: 's-0198f1a2-0000-4000-8000-000000000001', itemId: '0198f1a2-0000-4000-8000-000000000001', candidates: [{ productId: 'lamp-1' }, { productId: 'lamp-2' }] },
      { key: 's-0198f1a2-0000-4000-8000-000000000002', candidates: [] },
      { key: 'sofa', candidates: [{ productId: 'evil' }] },
      { key: 'o-d1', candidates: [{ productId: 'evil' }] },
      { itemId: 'no-key' },
      'junk',
    ],
  };
  const A = 's-0198f1a2-0000-4000-8000-000000000001';
  const B = 's-0198f1a2-0000-4000-8000-000000000002';

  it('lists each surface key with its candidate ids and no answers; an existing object or opening key is never overridden', () => {
    const d = decidableObjects(withSurface);
    expect([...d.keys()].sort()).toEqual(['ac', 'hood', 'o-d1', 's-0198f1a2-0000-4000-8000-000000000001', 's-0198f1a2-0000-4000-8000-000000000002', 'sofa']);
    expect([...d.get(A)!.candidates]).toEqual(['lamp-1', 'lamp-2']);
    expect(d.get(A)!.answers.size).toBe(0);
    expect([...d.get('sofa')!.candidates]).toEqual(['p1', 'p_2']);
    expect([...d.get('o-d1')!.candidates]).toEqual(['door-1']);
  });

  it('accepted, kept and reverted need no product; swapped takes one of that item\'s candidates only; answered is refused', () => {
    expect(patchProblem(withSurface, [
      { capturedId: A, state: 'accepted' }, { capturedId: B, state: 'kept' }, { capturedId: B, state: 'reverted' }, { capturedId: A, state: 'swapped', productId: 'lamp-2' },
    ])).toBeNull();
    expect(patchProblem(withSurface, [{ capturedId: A, state: 'swapped', productId: 'door-1' }])).toMatch(/not a candidate/);
    expect(patchProblem(withSurface, [{ capturedId: B, state: 'swapped', productId: 'lamp-1' }])).toMatch(/not a candidate/);
    expect(patchProblem(withSurface, [{ capturedId: A, state: 'accepted', productId: 'lamp-1' }])).toMatch(/swapped only/);
    expect(patchProblem(withSurface, [{ capturedId: A, state: 'answered', answer: 'x' }])).toMatch(/not an option/);
    expect(patchProblem(withSurface, [{ capturedId: 's-unknown', state: 'kept' }])).toMatch(/not in the proposal/);
    expect(patchProblem(proposal, [{ capturedId: A, state: 'kept' }])).toMatch(/not in the proposal/); // an old proposal has no surface keys
  });

  it('a proposal without surface[] or with a malformed one decides exactly as before', () => {
    expect([...decidableObjects({ ...proposal, surface: 'x' }).keys()].sort()).toEqual(['ac', 'hood', 'sofa']);
    expect([...decidableObjects(proposal).keys()].sort()).toEqual(['ac', 'hood', 'sofa']);
  });

  it('an s- key (s- + 36 characters) fits the PATCH id pattern and the 256 cap merges 64 objects, 64 openings and 30 items (and refuses 257)', () => {
    expect(A).toMatch(/^[\w-]{1,64}$/);
    expect(A.length).toBe(38);
    // 64 objects + 64 openings + 30 surface items = 158 real keys merge; one more than the cap does not.
    const key = (i: number, prefix: string) => `${prefix}${`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`}`;
    const keys158 = [...Array.from({ length: 64 }, (_, i) => key(i, 'o')), ...Array.from({ length: 64 }, (_, i) => key(i + 100, 'p')), ...Array.from({ length: 30 }, (_, i) => key(i + 200, 's-'))];
    expect(keys158).toHaveLength(158);
    const patch = (ids: string[]) => ids.map((capturedId) => ({ capturedId, state: 'kept' as const }));
    expect(mergeEntries({}, patch(keys158), 't')).not.toBeNull();
    const over = Array.from({ length: MAX_DECISION_ENTRIES + 1 }, (_, i) => key(i, 's-'));
    expect(mergeEntries({}, patch(over.slice(0, MAX_DECISION_ENTRIES)), 't')).not.toBeNull();
    expect(mergeEntries({}, patch(over), 't')).toBeNull();
  });
});

describe('M9-7b S1c: the curtain question (answers validated against its options, candidates kept)', () => {
  const curtains = { entries: [{ capturedId: 'k1', kind: 'question', candidates: [{ productId: 'perde1' }], question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] } }, { capturedId: 'k2', mergedInto: 'k1', candidates: [{ productId: 'perde1' }], question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] } }] };
  it('accepts each option as an answer and only those', () => {
    for (const answer of ['window', 'balcony-door', 'none']) expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'answered', answer }]), answer).toBeNull();
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'answered', answer: 'maybe' }])).toMatch(/not an option/);
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'answered' }])).toMatch(/answer goes with answered only/);
  });
  it('LV-8f-4: accepted / swapped may keep the "Evet" answer (an undo of the placement must not lose it); kept and reverted may not; a wrong answer is still refused', () => {
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'accepted', answer: 'window' }])).toBeNull();
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'swapped', productId: 'perde1', answer: 'balcony-door' }])).toBeNull();
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'accepted', answer: 'maybe' }])).toMatch(/not an option/);
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'reverted', answer: 'window' }])).toMatch(/answer goes with answered only/);
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'kept', answer: 'window' }])).toMatch(/answer goes with answered only/);
  });
  it('the kept candidate can be accepted or swapped after a "yes" (it backs the placed item), and a foreign product cannot', () => {
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'accepted' }])).toBeNull();
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'swapped', productId: 'perde1' }])).toBeNull();
    expect(patchProblem(curtains, [{ capturedId: 'k1', state: 'swapped', productId: 'other' }])).toMatch(/not a candidate/);
  });
  it('is stored per design like every other decision (the merge keeps the answer, the later entry of one body wins)', () => {
    const merged = mergeEntries({}, [{ capturedId: 'k1', state: 'answered', answer: 'window' }, { capturedId: 'k1', state: 'answered', answer: 'none' }], 't');
    expect(merged!.k1).toEqual({ state: 'answered', answer: 'none', at: 't' });
  });
});

