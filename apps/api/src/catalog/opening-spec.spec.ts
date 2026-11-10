import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { OpeningSpecDto } from './dto/surface-spec.dto';
import { CreateProductDto, UpdateProductDto } from './dto/vendor-product.dto';
import { OpeningSpecResponse } from './dto/product.response';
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

describe('slide_mode is importer-only (CV2-16g1b-1a-i)', () => {
  const sliding = { ...door, operation: 'SLIDING' as const };
  it('keeps a stored slide mode inside the CHECKs: SLIDING only, SURFACE needs its hole', () => {
    expect(problem({ ...door, slideMode: 'POCKET' })).toEqual({ field: 'operation', reason: 'SLIDE_MODE_SLIDING_ONLY' });
    expect(problem({ ...sliding, slideDepth: 0.1, slideMode: 'SURFACE', clearWidth: 0.9 })).toEqual({ field: 'clearHeight', reason: 'SURFACE_NEEDS_HOLE' });
    expect(problem({ ...sliding, slideDepth: 0.1, slideMode: 'SURFACE', clearHeight: 2.1 })).toEqual({ field: 'clearWidth', reason: 'SURFACE_NEEDS_HOLE' });
    expect(problem({ ...sliding, slideDepth: 0.1, slideMode: 'SURFACE', clearWidth: 0.9, clearHeight: 2.1 })).toBeNull();
    for (const slideMode of ['POCKET', 'IN_FRAME', null] as const)
      expect(problem({ ...sliding, slideDepth: 0.1, slideMode })).toBeNull();
  });

  it('a vendor edit of an importer row answers 400 instead of tripping the CHECK', () => {
    const product = {
      kind: 'OBJECT',
      anchorType: 'WALL',
      width: 1,
      height: 2.2,
      isBundle: false,
      status: 'ACTIVE',
      surface: null,
      opening: { productId: 'p', ...sliding, clearWidth: 0.9, clearHeight: 2.1, sillHeight: null, slideDepth: 0.1, stackHint: 'LEFT', slideMode: 'SURFACE' },
    } as never;
    expect(code(() => surfaceUpdateData(product, { opening: { ...sliding, clearWidth: null } } as never))).toMatchObject({ code: 'OPENING_SPEC_INVALID', field: 'clearWidth' });
    expect(code(() => surfaceUpdateData(product, { opening: { ...door } } as never))).toMatchObject({ code: 'OPENING_SPEC_INVALID' });
    // an edit that leaves the row valid goes through and never writes slideMode
    const out = surfaceUpdateData(product, { opening: { ...sliding, clearWidth: 0.85, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' } } as never);
    expect(JSON.stringify(out.specs.opening)).not.toContain('slideMode');
  });
});

describe('the vendor DTO refuses slideMode, the response carries it (CV2-16g1b-1a-i)', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, transformOptions: { enableImplicitConversion: true } });
  const body = (opening: Record<string, unknown>) => ({
    name: 'Barn',
    description: 'd',
    categoryId: '6f1c1d0e-3c7a-4a53-9d7e-0f5b2c0a9d11',
    price: 10000,
    width: 1,
    depth: 0.075,
    height: 2.2,
    anchorType: 'WALL',
    opening,
  });
  const base = { openingType: 'DOOR', operation: 'SLIDING', clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT' };
  const refusal = (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getStatus: () => number; getResponse: () => { message?: string[] } }) => ({ status: e.getStatus(), message: (e.getResponse().message ?? []).join(' ') }));

  it('rejects a create or an update body that names slideMode (any value, null too) and accepts the same body without it', async () => {
    for (const value of ['SURFACE', 'POCKET', 'IN_FRAME', null]) {
      expect(await refusal(pipe.transform(body({ ...base, slideMode: value }), { type: 'body', metatype: CreateProductDto })), String(value)).toMatchObject({ status: 400, message: expect.stringContaining('slideMode') });
      expect(await refusal(pipe.transform({ opening: { ...base, slideMode: value } }, { type: 'body', metatype: UpdateProductDto })), String(value)).toMatchObject({ status: 400, message: expect.stringContaining('slideMode') });
    }
    expect(await refusal(pipe.transform(body(base), { type: 'body', metatype: CreateProductDto }))).toBeNull();
    expect(await refusal(pipe.transform({ opening: base }, { type: 'body', metatype: UpdateProductDto }))).toBeNull();
  });

  it('the response class declares slideMode (SURFACE | POCKET | IN_FRAME | null), the input class does not', () => {
    const declared = (cls: { prototype: object }): string[] =>
      ((Reflect.getMetadata('swagger/apiModelPropertiesArray', cls.prototype) as string[] | undefined) ?? []).map((k) => k.replace(/^:/, ''));
    expect(declared(OpeningSpecResponse)).toContain('slideMode');
    expect(declared(OpeningSpecResponse)).toContain('productId');
    expect(declared(OpeningSpecDto)).not.toContain('slideMode');
    expect(declared(OpeningSpecDto)).toContain('stackHint');
  });
});

describe('a real PATCH body through the ValidationPipe, then surfaceUpdateData (CV2-16g1b-1a-i)', () => {
  // As main.ts: the DTO instance gets own keys set to `undefined` for every omitted field.
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, transformOptions: { enableImplicitConversion: true } });
  const patch = (body: Record<string, unknown>) => pipe.transform(body, { type: 'body', metatype: UpdateProductDto }) as Promise<UpdateProductDto>;
  const stored = (opening: Record<string, unknown>) =>
    ({ kind: 'OBJECT', anchorType: 'WALL', width: 1, height: 2.2, isBundle: false, status: 'ACTIVE', surface: null, opening: { productId: 'p', ...opening } }) as never;
  const barn = { openingType: 'DOOR', operation: 'SLIDING', clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT', slideMode: 'SURFACE' };

  it('a partial PATCH of a SURFACE row keeps its stored hole (no false SURFACE_NEEDS_HOLE)', async () => {
    const dto = await patch({ opening: { openingType: 'DOOR', operation: 'SLIDING', stackHint: 'RIGHT' } });
    expect(Object.hasOwn(dto.opening as object, 'clearWidth')).toBe(true);
    expect(code(() => surfaceUpdateData(stored(barn), dto))).toBeNull();
    // and an explicit null still clears the hole and is refused
    const cleared = await patch({ opening: { openingType: 'DOOR', operation: 'SLIDING', clearWidth: null } });
    expect(code(() => surfaceUpdateData(stored(barn), cleared))).toMatchObject({ code: 'OPENING_SPEC_INVALID', field: 'clearWidth' });
  });

  it('SLIDING to SINGLE_LEAF without slideDepth/stackHint in the body answers 400 for the stored slide columns, not a CHECK 500', async () => {
    const dto = await patch({ opening: { openingType: 'DOOR', operation: 'SINGLE_LEAF' } });
    expect(code(() => surfaceUpdateData(stored({ ...barn, slideMode: null }), dto))).toMatchObject({ code: 'OPENING_SPEC_INVALID', field: 'slideDepth' });
    // an importer row with a stored mode is refused on the mode too once the slide columns are cleared explicitly
    const clearing = await patch({ opening: { openingType: 'DOOR', operation: 'SINGLE_LEAF', slideDepth: null, stackHint: null } });
    expect(code(() => surfaceUpdateData(stored(barn), clearing))).toMatchObject({ code: 'OPENING_SPEC_INVALID', field: 'operation' });
  });
});
