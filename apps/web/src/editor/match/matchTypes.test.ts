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
