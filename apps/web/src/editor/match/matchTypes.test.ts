import { describe, expect, it } from 'vitest';
import { parseDecisions, parseProposal } from './matchTypes';
import { entry, proposalOf } from './matchTestKit';

describe('M9-4 P1c proposal parser', () => {
  it('reads a v1 proposal and keeps what the editor needs', () => {
    const p = parseProposal({ ...proposalOf([entry('a', { approximate: true })]), extra: 1 });
    expect(p?.entries[0]).toMatchObject({ capturedId: 'a', tier: 'CHOOSE', approximate: true, candidates: [{ productId: 'p1' }] });
  });
  it('refuses another version, a malformed entry, an unknown tier, too many candidates and non-objects (never throws)', () => {
    expect(parseProposal(null)).toBeNull();
    expect(parseProposal('x')).toBeNull();
    expect(parseProposal({ ...proposalOf([]), version: 2 })).toBeNull();
    expect(parseProposal({ ...proposalOf([]), entries: 'no' })).toBeNull();
    expect(parseProposal(proposalOf([{ ...entry('a'), tier: 'SOMETHING' as never }]))).toBeNull();
    expect(parseProposal(proposalOf([{ ...entry('a'), candidates: Array(4).fill({ productId: 'p', score: 1, sizeDeltaCm: { w: 0, d: 0, h: 0 }, fits: true }) }]))).toBeNull();
    expect(parseProposal(proposalOf([{ ...entry('a'), candidates: [{ productId: 7 } as never] }]))).toBeNull();
  });
  it('M9-7b: axisMask is read when some axis was not measured; a malformed or all-measured value drops the field and never the entry', () => {
    const parse = (axisMask: unknown) => parseProposal(proposalOf([{ ...entry('a'), axisMask } as never]));
    expect(parse([true, true, false])?.entries[0]!.axisMask).toEqual([true, true, false]);
    for (const bad of [[true, true], [true, true, 'no'], 'x', null, [true, true, true], {}, [true, true, false, true]]) {
      const p = parse(bad);
      expect(p).not.toBeNull();
      expect(p!.entries).toHaveLength(1);
      expect(p!.entries[0]).not.toHaveProperty('axisMask');
    }
  });
  it('reads the review state defensively', () => {
    expect(parseDecisions(null)).toEqual({});
    const d = parseDecisions({ d1: { applied: { runId: 'r', applyId: 'a', at: 't', designVersion: 2 }, entries: { x: { state: 'kept', at: 't' }, y: { state: 'bogus' } } }, d2: 5 });
    expect(d.d1!.applied?.runId).toBe('r');
    expect(Object.keys(d.d1!.entries)).toEqual(['x']);
    expect(d.d2).toBeUndefined();
  });
});

describe('M9-4 P2 openings in the proposal', () => {
  const good = { key: 'o-d1', openingId: 'd1', type: 'DOOR', kind: 'DOOR', widthCm: 90, heightCm: 210, sillCm: 0, finish: { style: 'GLAZED', reasonCode: 'FOLDING_GLAZED', reasonTr: 'x' }, candidates: [{ productId: 'p', fit: 'FIT', dWidthCm: 2, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: ['SIZE', 'OFFSET'] }], reasonCode: 'FIT_PRODUCT', reasonTr: 'y' };
  const parse = (openings: unknown) => parseProposal({ ...proposalOf([entry('a')]), openings });

  it('an older proposal without openings parses with an empty list', () => {
    const { openings: _drop, ...old } = proposalOf([entry('a')]);
    expect(parseProposal(old)?.openings).toEqual([]);
  });
  it('reads an opening with its finish and candidates', () => {
    expect(parse([good])?.openings[0]).toMatchObject({ key: 'o-d1', type: 'DOOR', finish: { style: 'GLAZED' }, candidates: [{ productId: 'p', fit: 'FIT', edits: ['SIZE', 'OFFSET'] }] });
  });
  it('drops a malformed opening on its own and never the whole proposal', () => {
    const p = parse([good, { ...good, key: 'o-x', type: 'PASSAGE' }, { ...good, key: 'o-y', candidates: [{ productId: 'p' }] }, { ...good, key: 'o-e', candidates: [{ ...good.candidates[0], edits: ['BOGUS'] }] }, { ...good, key: 'o-z', finish: { style: 'PANEL' } }, 'junk', null]);
    expect(p?.openings.map((o) => o.key)).toEqual(['o-d1']);
    expect(p?.entries).toHaveLength(1);
    expect(parse('nope')?.openings).toEqual([]);
    expect(parse(Array(100).fill(good))?.openings).toHaveLength(64);
  });
});

describe('M9-4 P3 surface items in the proposal', () => {
  const id = (n: number) => `s-0198a000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  const good = { key: id(1), itemId: id(1).slice(2), cls: 'cushion', captureKey: 'textiles.cushion', slug: 'kirlent', carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, -0.1], sizeCm: [40, 38.5], candidates: [{ productId: 'c1', score: 0.8, sizeDeltaCm: { w: 2, d: 0 }, fits: true, approximate: true }], approximate: true, reasonCode: 'SIZE_ONLY' };
  const parse = (surface: unknown) => parseProposal({ ...proposalOf([entry('a')]), surface });

  it('an older proposal without surface parses with an empty list', () => {
    const { surface: _drop, ...old } = proposalOf([entry('a')]);
    expect(parseProposal(old)?.surface).toEqual([]);
  });
  it('reads an item with its carrier, size and size-only candidates', () => {
    expect(parse([good])?.surface[0]).toMatchObject({ key: id(1), cls: 'cushion', slug: 'kirlent', sizeCm: [40, 38.5], carrier: { carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, -0.1] }, candidates: [{ productId: 'c1', sizeDeltaCm: { w: 2, d: 0 }, approximate: true }], reasonCode: 'SIZE_ONLY' });
  });
  it('a carrier needs the id, the category and a finite pair: otherwise the item has no carrier', () => {
    const { carrierId: _a, ...noId } = good;
    const { carrierCategory: _b, ...noCategory } = good;
    const items = parse([{ ...good }, noId, noCategory, { ...good, key: id(2), local: [1, Number.NaN] }, { ...good, key: id(3), local: [1] }, { ...good, key: id(4), local: undefined }])?.surface ?? [];
    // `noId` and `noCategory` carry the same key as `good`: the duplicate is dropped, so test them on their own keys.
    expect(items.map((i) => i.key)).toEqual([id(1), id(2), id(3), id(4)]);
    expect(items.slice(1).every((i) => i.carrier === null)).toBe(true);
    expect(parse([noId, { ...noCategory, key: id(5) }])?.surface.map((i) => i.carrier)).toEqual([null, null]);
  });
  it('drops a malformed item on its own (bad key, size, reason, candidate, too many candidates) and never the proposal', () => {
    const p = parse([
      good, { ...good, key: 'x-1' }, { ...good, key: 's-short' }, { ...good, key: id(2), sizeCm: [40] }, { ...good, key: id(3), sizeCm: [0, 40] },
      { ...good, key: id(4), reasonCode: 'WHAT' }, { ...good, key: id(5), candidates: [{ productId: 'c1' }] },
      { ...good, key: id(6), candidates: Array(4).fill(good.candidates[0]) }, 'junk', null,
    ]);
    expect(p?.surface.map((i) => i.key)).toEqual([id(1)]);
    expect(p?.entries).toHaveLength(1);
    expect(parse('nope')?.surface).toEqual([]);
  });
  it('keeps the first of a duplicate key and caps the list at 30', () => {
    expect(parse([good, { ...good, cls: 'decoration' }])?.surface).toHaveLength(1);
    expect(parse(Array.from({ length: 50 }, (_, n) => ({ ...good, key: id(n + 1) })))?.surface).toHaveLength(30);
  });
  it('an item with no candidates is NO_PRODUCT and not approximate', () => {
    expect(parse([{ ...good, candidates: [], approximate: undefined, reasonCode: 'NO_PRODUCT' }])?.surface[0]).toMatchObject({ candidates: [], approximate: false, reasonCode: 'NO_PRODUCT' });
  });
});
