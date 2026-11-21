import { describe, expect, it } from 'vitest';
import { familyOf, isAutoPopulation, type AutoPopulationFields } from './room-match-population';

const row = (over: Partial<AutoPopulationFields> = {}): AutoPopulationFields => ({ matcherVersion: 'v1', rank: 1, basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', matchOnly: false, score: 0.8, ...over });

describe('familyOf', () => {
  it('is the first dotted segment, lower-cased; odd input is unknown', () => {
    expect(familyOf('seating.chair')).toBe('seating');
    expect(familyOf('Tables.Side')).toBe('tables');
    expect(familyOf('')).toBe('unknown');
    expect(familyOf('../x')).toBe('unknown');
  });
});

describe('isAutoPopulation', () => {
  it('accepts exactly what AUTO could place', () => {
    expect(isAutoPopulation(row(), 'v1')).toBe(true);
    expect(isAutoPopulation(row({ tier: 'AUTO' }), 'v1')).toBe(true);
  });
  it.each([
    ['another version', { matcherVersion: 'v0' }], ['rank 2', { rank: 2 }], ['size basis', { basis: 'size' }], ['no own appearance', { appearanceScored: false }], ['does not fit', { fits: false }],
    ['approximate', { approximate: true }], ['GENERIC tier', { tier: 'GENERIC' }], ['match-only', { matchOnly: true }], ['NaN score', { score: Number.NaN }],
  ])('refuses %s', (_name, over) => {
    expect(isAutoPopulation(row(over as Partial<AutoPopulationFields>), 'v1')).toBe(false);
  });
});

import { isAutoByThreshold, parseApprovedThresholds, resolveThresholds } from './room-match-population';

const U = '0198a000-0000-7000-8000-0000000000a1';
const params = (over: Record<string, unknown> = {}) => ({ version: 1, basis: 'photo', autoApply: true, embedder: 'siglip2-base@r1', tAuto: { seating: 0.7 }, sourceUserIds: [U], ...over });

describe('parseApprovedThresholds', () => {
  it('accepts the shape the API writes and refuses everything else', () => {
    expect(parseApprovedThresholds(params())).toMatchObject({ tAuto: { seating: 0.7 }, embedder: 'siglip2-base@r1', sourceUserIds: [U] });
    for (const bad of [null, [], params({ autoApply: false }), params({ autoApply: undefined }), params({ version: 2 }), params({ basis: 'size' }), params({ embedder: 'x' }), params({ tAuto: {} }), params({ tAuto: { seating: 0 } }),
      params({ tAuto: { seating: 1.5 } }), params({ tAuto: { 'Bad Key': 0.7 } }), params({ tAuto: { seating: 'x' } }), params({ sourceUserIds: [] }), params({ sourceUserIds: ['nope'] }), params({ sourceUserIds: undefined })]) {
      expect(parseApprovedThresholds(bad)).toBeNull();
    }
  });
});

describe('resolveThresholds', () => {
  const row = (id: string, version: string, p: unknown) => ({ id, matcher_version: version, params: p });
  it('uses the newest matching row; skips other versions, other embedders, record-only and invalid rows with a reason', () => {
    expect(resolveThresholds([], 'v1', 'siglip2-base@r1')).toEqual({ kind: 'none', reason: 'no-approved-row' });
    expect(resolveThresholds([row('a', 'v0', params())], 'v1', 'siglip2-base@r1')).toEqual({ kind: 'none', reason: 'other-version' });
    expect(resolveThresholds([row('a', 'v1', params())], 'v1', 'siglip2-base@r2')).toEqual({ kind: 'none', reason: 'other-embedder' });
    expect(resolveThresholds([row('a', 'v1', params({ autoApply: false }))], 'v1', 'siglip2-base@r1')).toEqual({ kind: 'none', reason: 'not-live' });
    expect(resolveThresholds([row('a', 'v1', { junk: 1 })], 'v1', 'siglip2-base@r1')).toEqual({ kind: 'none', reason: 'not-live' });
    expect(resolveThresholds([row('a', 'v1', params({ tAuto: {} }))], 'v1', 'siglip2-base@r1')).toEqual({ kind: 'none', reason: 'invalid' });
    const r = resolveThresholds([row('old', 'v0', params()), row('new', 'v1', params())], 'v1', 'siglip2-base@r1');
    expect(r).toMatchObject({ kind: 'use', configId: 'new' });
  });
});

describe('isAutoByThreshold', () => {
  const t = parseApprovedThresholds(params())!;
  const cand = { basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', matchOnly: false, score: 0.75 };
  it('AUTO only for the owner accounts, a family with a threshold, a score at or above it, and the population predicate', () => {
    expect(isAutoByThreshold(t, U, 'seating', cand, 'v1')).toBe(true);
    expect(isAutoByThreshold(t, U, 'seating', { ...cand, score: 0.7 }, 'v1')).toBe(true);
    expect(isAutoByThreshold(t, U, 'seating', { ...cand, score: 0.69 }, 'v1')).toBe(false);
    expect(isAutoByThreshold(t, 'another-user', 'seating', cand, 'v1')).toBe(false);
    expect(isAutoByThreshold(t, U, 'tables', cand, 'v1')).toBe(false);
    for (const over of [{ approximate: true }, { basis: 'size' }, { appearanceScored: false }, { fits: false }, { matchOnly: true }, { tier: 'GENERIC' }]) expect(isAutoByThreshold(t, U, 'seating', { ...cand, ...over }, 'v1')).toBe(false);
  });
});
