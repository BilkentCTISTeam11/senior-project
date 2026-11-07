import { describe, expect, it } from 'vitest';
import { assertProductSpecs, openingSpecProblem, surfaceUpdateData } from './surface-spec';

const outer = { width: 1.04, height: 2.17 };
const door = { openingType: 'DOOR' as const, operation: 'SINGLE_LEAF' as const };
const problem = (spec: Parameters<typeof openingSpecProblem>[0], o = outer) => openingSpecProblem(spec, o);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { getResponse: () => { code: string; field?: string } }).getResponse();
  }
  return null;
};

describe('openingSpecProblem (CV2-16d0a)', () => {
  it('accepts a spec with every column null, and a full hinged door', () => {
    expect(problem(door)).toBeNull();
    expect(problem({ ...door, clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0 })).toBeNull();
  });

  it('refuses a clear size over the outer size (1 mm slack for float noise)', () => {
    expect(problem({ ...door, clearWidth: 1.05 })).toEqual({ field: 'clearWidth', reason: 'CLEAR_EXCEEDS_OUTER' });
    expect(problem({ ...door, clearHeight: 2.18 })).toEqual({ field: 'clearHeight', reason: 'CLEAR_EXCEEDS_OUTER' });
    expect(problem({ ...door, clearWidth: 1.04 })).toBeNull();
  });

  it('refuses a door sill other than 0, but not a window sill', () => {
    expect(problem({ ...door, sillHeight: 0.9 })).toEqual({ field: 'sillHeight', reason: 'DOOR_SILL_ZERO' });
    expect(problem({ openingType: 'WINDOW', operation: 'FIXED', sillHeight: 0.9 })).toBeNull();
  });

  it('allows slide depth and stack hint only for SLIDING', () => {
    expect(problem({ ...door, slideDepth: 0.1 })).toEqual({ field: 'slideDepth', reason: 'SLIDING_ONLY' });
    expect(problem({ ...door, stackHint: 'LEFT' })).toEqual({ field: 'stackHint', reason: 'SLIDING_ONLY' });
    expect(problem({ ...door, operation: 'SLIDING', slideDepth: 0.1, stackHint: 'RIGHT' })).toBeNull();
  });
});

describe('opening spec in the product DTO rules (CV2-16d0a)', () => {
  const create = (over: Record<string, unknown>) =>
    ({ kind: 'OBJECT', anchorType: 'WALL', width: 1.04, height: 2.17, opening: door, ...over }) as never;

  it('returns the field of a refused spec as OPENING_SPEC_INVALID', () => {
    expect(code(() => assertProductSpecs(create({ opening: { ...door, clearWidth: 2 } })))).toMatchObject({
      code: 'OPENING_SPEC_INVALID',
      field: 'clearWidth',
    });
    expect(code(() => assertProductSpecs(create({})))).toBeNull();
  });

  it('cam-bolme stays out: a floor-anchored object or a surface cannot carry an opening spec', () => {
    expect(code(() => assertProductSpecs(create({ anchorType: 'FLOOR' })))).toMatchObject({ code: 'OPENING_SPEC_INVALID' });
    expect(code(() => assertProductSpecs(create({ kind: 'SURFACE' })))).toMatchObject({ code: 'SURFACE_SPEC_INVALID' });
  });

  it('an update is checked against the stored spec and the new size', () => {
    const product = {
      kind: 'OBJECT',
      anchorType: 'WALL',
      width: 1.04,
      height: 2.17,
      isBundle: false,
      status: 'DRAFT',
      surface: null,
      opening: { productId: 'p', ...door, operation: 'SLIDING', clearWidth: 1, clearHeight: 2.1, sillHeight: null, slideDepth: 0.1, stackHint: 'LEFT' },
    } as never;
    // changing the operation away from SLIDING while the slide columns stay stored
    expect(code(() => surfaceUpdateData(product, { opening: { ...door } } as never))).toMatchObject({ field: 'slideDepth' });
    // shrinking the product under its stored clear width
    expect(code(() => surfaceUpdateData(product, { width: 0.9 } as never))).toMatchObject({ field: 'clearWidth' });
    // clearing the spec is allowed
    expect(code(() => surfaceUpdateData(product, { opening: null } as never))).toBeNull();
  });
});
