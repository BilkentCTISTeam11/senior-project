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
