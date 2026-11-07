import { describe, expect, it } from 'vitest';
import {
  isRecessShape,
  isValidRecessDefault,
  isValidRecessDepth,
  ORDINARY_RECESS,
  pickCurrentValidated,
  RECESS_MIN_DEPTH,
  RECESS_PLACEMENT_REASONS,
  recessAdmission,
  recessMetadataIssue,
  resolveRecessMetadata,
  type RecessAssetInput,
} from './recessMetadata';

const ORDINARY = { resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: null };
const ok = (depth: number) => ({
  resolvedRecessDepth: depth,
  recessEligible: true,
  recessPlacementReason: null,
});
const bad = (reason: 'recess-depth' | 'recess-shape') => ({
  resolvedRecessDepth: 0,
  recessEligible: false,
  recessPlacementReason: reason,
});
const asset = (extra: RecessAssetInput = {}): RecessAssetInput => ({
  recessDepth: null,
  recessShape: 'RECTANGLE',
  boundsHeight: 0.3,
  ...extra,
});
const rule = (defaultRecessDepth: number | null) => ({ defaultRecessDepth });

describe('pickCurrentValidated', () => {
  const row = (id: string, isCurrent: boolean, status: string) => ({ id, isCurrent, status });
  it('returns only the isCurrent && VALIDATED row', () => {
    const rows = [
      row('newest', false, 'VALIDATED'),
      row('review', true, 'ADMIN_REVIEW'),
      row('current', true, 'VALIDATED'),
    ];
    expect(pickCurrentValidated(rows)?.id).toBe('current');
  });
  it('never falls back to a newest validated non-current row, nor to rows[0]', () => {
    expect(pickCurrentValidated([row('newest', false, 'VALIDATED')])).toBeNull();
    expect(pickCurrentValidated([row('failed', true, 'FAILED'), row('old', false, 'REJECTED')])).toBeNull();
  });
  it.each([[[]], [null], [undefined]])('is null for %j', (rows) => {
    expect(pickCurrentValidated(rows)).toBeNull();
  });
});

describe('admission predicates', () => {
  it('accepts raw depth only when finite and within 0..1.5 inclusive', () => {
    for (const v of [0, 0.005, 0.01, 1.5]) expect(isValidRecessDepth(v)).toBe(true);
    for (const v of [-0.01, 0.0049999, 1e-9, 1e-300, 1.5000001, NaN, Infinity, -Infinity, '0.2', null, undefined, true])
      expect(isValidRecessDepth(v)).toBe(false);
  });
  it('accepts a category fallback only when 0 < d <= 1.5', () => {
    for (const v of [0.005, 0.01, 0.2, 1.5]) expect(isValidRecessDefault(v)).toBe(true);
    for (const v of [0, 0.004, -1, 1.6, NaN, Infinity, null]) expect(isValidRecessDefault(v)).toBe(false);
  });
  it('knows only the authored RECTANGLE and CIRCLE shapes (CV2-04g)', () => {
    expect(isRecessShape('RECTANGLE')).toBe(true);
    expect(isRecessShape('CIRCLE')).toBe(true);
    for (const v of ['rectangle', 'OVAL', 'ROUND', '', null, undefined]) expect(isRecessShape(v)).toBe(false);
  });
  it('requires RECTANGLE and measured finite bounds above the depth', () => {
    expect(recessAdmission(0.2, { recessShape: 'RECTANGLE', boundsHeight: 0.3 })).toBeNull();
    expect(recessAdmission(0.2, { recessShape: null, boundsHeight: 0.3 })).toBe('recess-shape');
    expect(recessAdmission(0.2, { recessShape: 'OVAL', boundsHeight: 0.3 })).toBe('recess-shape');
    expect(recessAdmission(0.2, { recessShape: 'RECTANGLE', boundsHeight: 0.2 })).toBe('recess-depth');
    expect(recessAdmission(0.2, { recessShape: 'RECTANGLE', boundsHeight: 0.1 })).toBe('recess-depth');
    for (const boundsHeight of [null, undefined, NaN, Infinity])
      expect(recessAdmission(0.2, { recessShape: 'RECTANGLE', boundsHeight })).toBe('recess-depth');
  });
});

describe('resolveRecessMetadata truth table', () => {
  it('no current asset: ordinary unless the rule default requests a recess', () => {
    expect(resolveRecessMetadata(null, null)).toEqual(ORDINARY);
    expect(resolveRecessMetadata(rule(null), null)).toEqual(ORDINARY);
    expect(resolveRecessMetadata({}, undefined)).toEqual(ORDINARY);
    expect(resolveRecessMetadata(rule(0.2), null)).toEqual(bad('recess-depth'));
  });

  it('raw 0 wins over a positive default and stays ordinary whatever the shape', () => {
    expect(resolveRecessMetadata(rule(0.2), asset({ recessDepth: 0 }))).toEqual(ORDINARY);
    expect(resolveRecessMetadata(rule(0.2), asset({ recessDepth: 0, recessShape: null }))).toEqual(ORDINARY);
  });

  it('raw positive wins over the default when RECTANGLE and inside the measured height', () => {
    expect(resolveRecessMetadata(rule(0.1), asset({ recessDepth: 0.25 }))).toEqual(ok(0.25));
    expect(resolveRecessMetadata(null, asset({ recessDepth: 0.25 }))).toEqual(ok(0.25));
  });

  it('raw positive fails with recess-shape for a missing/unknown shape and recess-depth for bounds', () => {
    expect(resolveRecessMetadata(null, asset({ recessDepth: 0.2, recessShape: null }))).toEqual(bad('recess-shape'));
    expect(resolveRecessMetadata(null, asset({ recessDepth: 0.2, recessShape: 'OVAL' }))).toEqual(bad('recess-shape'));
    expect(resolveRecessMetadata(null, asset({ recessDepth: 0.3 }))).toEqual(bad('recess-depth'));
    expect(resolveRecessMetadata(null, asset({ recessDepth: 0.2, boundsHeight: null }))).toEqual(bad('recess-depth'));
  });

  it.each([-0.1, 0.004, 1.6, NaN, Infinity, -Infinity])('invalid raw depth %s is a failure, not a depth', (recessDepth) => {
    expect(resolveRecessMetadata(rule(0.2), asset({ recessDepth }))).toEqual(bad('recess-depth'));
  });

  it('no raw depth and no default stays ordinary', () => {
    expect(resolveRecessMetadata(rule(null), asset())).toEqual(ORDINARY);
    expect(resolveRecessMetadata(null, asset())).toEqual(ORDINARY);
  });

  it('the category fallback opts in an authored RECTANGLE asset only', () => {
    expect(resolveRecessMetadata(rule(0.2), asset())).toEqual(ok(0.2));
    expect(resolveRecessMetadata(rule(0.2), asset({ recessShape: null }))).toEqual(ORDINARY);
    expect(resolveRecessMetadata(rule(0.2), asset({ recessShape: 'OVAL' }))).toEqual(ORDINARY);
    // CV2-04g: ceiling depth is per asset, so the category fallback never opts a CIRCLE asset in.
    expect(resolveRecessMetadata(rule(0.2), asset({ recessShape: 'CIRCLE' }))).toEqual(ORDINARY);
  });

  it('a raw CIRCLE depth resolves on its own, within the measured height (CV2-04g)', () => {
    expect(resolveRecessMetadata(rule(null), asset({ recessDepth: 0.065, recessShape: 'CIRCLE', boundsHeight: 0.068 }))).toEqual(ok(0.065));
    expect(resolveRecessMetadata(rule(null), asset({ recessDepth: 0.07, recessShape: 'CIRCLE', boundsHeight: 0.068 }))).toEqual(bad('recess-depth'));
    expect(recessMetadataIssue({ recessDepth: 0.065, recessShape: 'CIRCLE', boundsHeight: 0.068 })).toBeNull();
  });

  it('a fallback that does not fit the measured height fails with recess-depth', () => {
    expect(resolveRecessMetadata(rule(0.2), asset({ boundsHeight: 0.2 }))).toEqual(bad('recess-depth'));
    expect(resolveRecessMetadata(rule(0.2), asset({ boundsHeight: null }))).toEqual(bad('recess-depth'));
  });

  it.each([-1, 0.004, 1.6, NaN, Infinity])('an invalid rule default %s is a failure', (value) => {
    expect(resolveRecessMetadata(rule(value), asset())).toEqual(bad('recess-depth'));
    expect(resolveRecessMetadata(rule(value), null)).toEqual(bad('recess-depth'));
  });

  it('treats a stored default of 0 as no fallback', () => {
    expect(resolveRecessMetadata(rule(0), asset())).toEqual(ORDINARY);
    expect(resolveRecessMetadata(rule(0), null)).toEqual(ORDINARY);
  });

  it('ORDINARY_RECESS is frozen and results are fresh objects', () => {
    expect(Object.isFrozen(ORDINARY_RECESS)).toBe(true);
    const a = resolveRecessMetadata(null, null);
    a.resolvedRecessDepth = 9;
    expect(resolveRecessMetadata(null, null).resolvedRecessDepth).toBe(0);
  });
});

describe('recessMetadataIssue (promotion / PATCH / make-current verdict)', () => {
  it('never blocks inherit (null) or explicitly ordinary (0) metadata with a valid or absent shape', () => {
    expect(recessMetadataIssue({})).toBeNull();
    expect(recessMetadataIssue({ recessDepth: null, recessShape: null })).toBeNull();
    expect(recessMetadataIssue({ recessDepth: null, recessShape: 'RECTANGLE' })).toBeNull();
    expect(recessMetadataIssue({ recessDepth: 0, recessShape: null, boundsHeight: null })).toBeNull();
  });
  it('blocks a stored shape other than RECTANGLE and an out-of-range depth', () => {
    expect(recessMetadataIssue({ recessDepth: null, recessShape: 'OVAL' })).toBe('recess-shape');
    for (const recessDepth of [-0.1, 0.004, 1.6, NaN, Infinity]) expect(recessMetadataIssue(asset({ recessDepth }))).toBe('recess-depth');
  });
  it('admits a positive depth only with RECTANGLE and a taller measured height', () => {
    expect(recessMetadataIssue(asset({ recessDepth: 0.2 }))).toBeNull();
    expect(recessMetadataIssue(asset({ recessDepth: 0.2, recessShape: null }))).toBe('recess-shape');
    expect(recessMetadataIssue(asset({ recessDepth: 0.3 }))).toBe('recess-depth');
    expect(recessMetadataIssue(asset({ recessDepth: 0.2, boundsHeight: null }))).toBe('recess-depth');
  });
});

it('exports the minimum depth and the reason list shared by the API and the web', () => {
  expect(RECESS_MIN_DEPTH).toBe(0.005);
  expect(RECESS_PLACEMENT_REASONS).toEqual(['recess-depth', 'recess-shape']);
});
