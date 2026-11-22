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
