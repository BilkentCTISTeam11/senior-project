import { describe, expect, it } from 'vitest';
import { canonicalJson, proposalInputHash, type ProposalHashInput } from './input-hash';

const base: ProposalHashInput = {
  designId: 'd1', baseVersion: 3, scene: null, brief: 'salon', priceBand: { min: 1, max: 100 }, mode: 'FULL_ROOM', allowMoveManual: false, pinned: ['b', 'a'],
};

describe('proposalInputHash', () => {
  it('is 64 hex and independent of key order and pinned order', () => {
    const h = proposalInputHash(base);
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(proposalInputHash({ ...base, pinned: ['a', 'b'], priceBand: { max: 100, min: 1 } })).toBe(h);
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  });
  it('every input changes the hash', () => {
    const h = proposalInputHash(base);
    const variants: Partial<ProposalHashInput>[] = [
      { designId: 'd2' }, { baseVersion: 4 }, { scene: { items: [] } }, { brief: 'yatak odası' }, { priceBand: { min: 1, max: 101 } },
      { priceBand: { min: 2, max: 100 } }, { mode: 'PICK_ONLY' }, { allowMoveManual: true }, { pinned: ['a'] },
    ];
    for (const v of variants) expect(proposalInputHash({ ...base, ...v })).not.toBe(h);
    expect(new Set(variants.map((v) => proposalInputHash({ ...base, ...v }))).size).toBe(variants.length);
  });
  it('does not take the stored design version: it has no such input', () => {
    // AI-14 F8: "no budget" is its own input.
    expect(proposalInputHash({ ...base, priceBand: null })).not.toBe(proposalInputHash(base));
    expect(proposalInputHash({ ...base, priceBand: null })).toBe(proposalInputHash({ ...base, priceBand: null }));
    expect(Object.keys(base)).not.toContain('version');
    expect(proposalInputHash({ ...base, scene: { a: 1 } })).toBe(proposalInputHash({ ...base, scene: { a: 1 } }));
  });
});

describe('AI-15 locale in the input hash', () => {
  it('tr (the default) hashes exactly as before; en is its own request', () => {
    const h = proposalInputHash(base);
    expect(proposalInputHash({ ...base, locale: 'tr' })).toBe(h);
    expect(proposalInputHash({ ...base, locale: 'en' })).not.toBe(h);
  });
});

describe('AI-20a existingSuggestions in the input hash', () => {
  it('on or absent (the default) hashes exactly as before, so earlier receipts still replay; off is its own request', () => {
    const h = proposalInputHash(base);
    expect(proposalInputHash({ ...base, existingSuggestions: true })).toBe(h);
    expect(proposalInputHash({ ...base, existingSuggestions: false })).not.toBe(h);
  });
});

describe('AI-29 seatingIntent in the input hash', () => {
  it('absent and auto hash exactly as before; tv and conversation are their own requests', () => {
    const rearrange = { ...base, mode: 'PLACE_ONLY' as const, allowMoveManual: true };
    const h = proposalInputHash(rearrange);
    expect(proposalInputHash({ ...rearrange, seatingIntent: 'auto' })).toBe(h);
    const tv = proposalInputHash({ ...rearrange, seatingIntent: 'tv' });
    const conversation = proposalInputHash({ ...rearrange, seatingIntent: 'conversation' });
    expect(tv).not.toBe(h); expect(conversation).not.toBe(h); expect(tv).not.toBe(conversation);
  });
});

describe('AI-29 moveItemIds in the input hash', () => {
  it('absent or empty hashes exactly as before; a targeted move is its own request, independent of id order', () => {
    const h = proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true });
    expect(proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: [] })).toBe(h);
    const one = proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['a'] });
    expect(one).not.toBe(h);
    expect(proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['b', 'a'] })).toBe(proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['a', 'b'] }));
    expect(proposalInputHash({ ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['b'] })).not.toBe(one);
  });
});

describe('AI-29 moveReferenceItemId in the input hash', () => {
  it('absent hashes as before; a different destination is a different request; it is ignored without moveItemIds', () => {
    const t = { ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['a'] };
    expect(proposalInputHash({ ...t, moveReferenceItemId: undefined })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, moveReferenceItemId: 'b' })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, moveReferenceItemId: 'b' })).not.toBe(proposalInputHash({ ...t, moveReferenceItemId: 'c' }));
    const whole = { ...base, mode: 'PLACE_ONLY', allowMoveManual: true };
    expect(proposalInputHash({ ...whole, moveReferenceItemId: 'b' })).toBe(proposalInputHash(whole));
  });
});

describe('S1.2.1 moveReferenceItemIds (between) in the input hash', () => {
  it('absent hashes as before; the pair is order-insensitive, a different pair is a different request; ignored without moveItemIds', () => {
    const t = { ...base, mode: 'PLACE_ONLY', allowMoveManual: true, moveItemIds: ['a'] };
    expect(proposalInputHash({ ...t, moveReferenceItemIds: undefined })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, moveReferenceItemIds: ['b', 'c'] })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, moveReferenceItemIds: ['b', 'c'] })).toBe(proposalInputHash({ ...t, moveReferenceItemIds: ['c', 'b'] }));
    expect(proposalInputHash({ ...t, moveReferenceItemIds: ['b', 'c'] })).not.toBe(proposalInputHash({ ...t, moveReferenceItemIds: ['b', 'd'] }));
    expect(proposalInputHash({ ...t, moveReferenceItemIds: ['b', 'c'] })).not.toBe(proposalInputHash({ ...t, moveReferenceItemId: 'b' }));
    const whole = { ...base, mode: 'PLACE_ONLY', allowMoveManual: true };
    expect(proposalInputHash({ ...whole, moveReferenceItemIds: ['b', 'c'] })).toBe(proposalInputHash(whole));
  });
});

describe('AI-24 image hash boundary', () => {
  it('hashes ordered final-image digests only; absent/empty photos retain text-only receipt identity', () => {
    const a = 'a'.repeat(64), b = 'b'.repeat(64);
    const expected = proposalInputHash({ ...base, imageDigests: [a, b] });
    expect(proposalInputHash({ ...base, imageDigests: [] })).toBe(proposalInputHash(base));
    expect(proposalInputHash({ ...base, imageDigests: [b, a] })).not.toBe(expected);
    expect(proposalInputHash({ ...base, imageDigests: [a] })).not.toBe(expected);
    const untrusted = { ...base, imageDigests: [a, b] };
    Object.defineProperty(untrusted, 'images', { get: () => { throw new Error('Image bytes must never be read by the hash'); } });
    expect(proposalInputHash(untrusted)).toBe(expected);
    expect(() => proposalInputHash({ ...base, imageDigests: ['RAW_PHOTO_BASE64'] })).toThrow('Invalid image digest');
  });
});

describe('S1.2 viewHeadingRad in the input hash', () => {
  const t = { ...base, moveItemIds: ['a'] };
  it('changes the hash of a targeted move, is rounded to a millimetre of radian, and is ignored without moveItemIds', () => {
    expect(proposalInputHash({ ...t, viewHeadingRad: undefined })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, viewHeadingRad: 3.142 })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, viewHeadingRad: 3.1420004 })).toBe(proposalInputHash({ ...t, viewHeadingRad: 3.142 }));
    expect(proposalInputHash({ ...base, viewHeadingRad: 3.142 })).toBe(proposalInputHash(base));
  });
});

describe('S1.3 destinationHint and keepItemIds in the input hash', () => {
  const t = { ...base, moveItemIds: ['a'] };
  const hint = { kind: 'closer', referenceId: 'b', amount: 'little' };
  it('absent (or empty) hashes exactly as before; a hint or a keep list is its own request', () => {
    expect(proposalInputHash({ ...t, destinationHint: undefined, keepItemIds: undefined })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, keepItemIds: [] })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, destinationHint: hint })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, destinationHint: { ...hint, amount: 'slight' } })).not.toBe(proposalInputHash({ ...t, destinationHint: hint }));
    expect(proposalInputHash({ ...t, destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.1 } })).not.toBe(proposalInputHash({ ...t, destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' } }));
    expect(proposalInputHash({ ...t, keepItemIds: ['c'] })).not.toBe(proposalInputHash(t));
  });
  it('key order and the order of the keep list do not matter; both are ignored without moveItemIds', () => {
    expect(proposalInputHash({ ...t, destinationHint: { amount: 'little', referenceId: 'b', kind: 'closer' } })).toBe(proposalInputHash({ ...t, destinationHint: hint }));
    expect(proposalInputHash({ ...t, keepItemIds: ['d', 'c'] })).toBe(proposalInputHash({ ...t, keepItemIds: ['c', 'd'] }));
    expect(proposalInputHash({ ...base, destinationHint: hint, keepItemIds: ['c'] })).toBe(proposalInputHash(base));
  });
});

describe('S1.4 canonicalDestination, userRequest and extraConstraints in the input hash', () => {
  const t = { ...base, moveItemIds: ['a'] };
  const clause = { kind: 'closer', referenceId: 'b', amount: 'little' };
  it('absent (or empty) hashes exactly as before; each is its own request', () => {
    expect(proposalInputHash({ ...t, canonicalDestination: undefined, userRequest: undefined, extraConstraints: undefined })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, canonicalDestination: [], extraConstraints: [] })).toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, canonicalDestination: [clause] })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, canonicalDestination: [{ ...clause, amount: 'slight' }] })).not.toBe(proposalInputHash({ ...t, canonicalDestination: [clause] }));
    expect(proposalInputHash({ ...t, userRequest: 'tv yi biraz yaklastir' })).not.toBe(proposalInputHash(t));
    expect(proposalInputHash({ ...t, userRequest: 'a' })).not.toBe(proposalInputHash({ ...t, userRequest: 'b' }));
    expect(proposalInputHash({ ...t, canonicalDestination: [clause], extraConstraints: ['in the corner'] })).not.toBe(proposalInputHash({ ...t, canonicalDestination: [clause] }));
  });
  it('key order does not matter; all three are ignored without moveItemIds', () => {
    expect(proposalInputHash({ ...t, canonicalDestination: [{ amount: 'little', referenceId: 'b', kind: 'closer' }] })).toBe(proposalInputHash({ ...t, canonicalDestination: [clause] }));
    expect(proposalInputHash({ ...base, canonicalDestination: [clause], userRequest: 'x', extraConstraints: ['y'] })).toBe(proposalInputHash(base));
  });
});

describe('RD-3 variation in the input hash', () => {
  it('absent (or empty) hashes exactly as before; a nonce is its own request; two nonces differ', () => {
    const h = proposalInputHash(base);
    expect(proposalInputHash({ ...base, variation: undefined })).toBe(h);
    expect(proposalInputHash({ ...base, variation: '' })).toBe(h);
    expect(proposalInputHash({ ...base, variation: 'v1' })).not.toBe(h);
    expect(proposalInputHash({ ...base, variation: 'v1' })).not.toBe(proposalInputHash({ ...base, variation: 'v2' }));
    expect(proposalInputHash({ ...base, variation: 'v1' })).toBe(proposalInputHash({ ...base, variation: 'v1' }));
  });
});
