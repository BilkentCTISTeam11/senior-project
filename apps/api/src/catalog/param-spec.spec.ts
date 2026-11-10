import { describe, expect, it } from 'vitest';
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { productDimsOf } from '@keyif/scene-engine';
import { assertParamSpec, assertParamsWritable, paramSpecData, paramSpecOf } from './param-spec';
import { assertProductSpecs, surfaceUpdateData } from './surface-spec';
import type { CreateProductDto, UpdateProductDto } from './dto/vendor-product.dto';
import type { Product } from '../generated/prisma/client';

const axis = { axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' };
const spec = { axes: [axis], priceUnit: 'METRE', basePrice: 0, hostKinds: ['WALL'] };

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
  return null;
};

describe('CV2-16e0b assertParamSpec', () => {
  it('passes undefined through and fills the defaults', () => {
    expect(assertParamSpec('OBJECT', false, undefined)).toBeUndefined();
    expect(assertParamSpec('OBJECT', false, spec)).toMatchObject({ openEnabled: false, minBillable: 0, maxSlices: 64 });
  });
  it('only a plain OBJECT listing can be resizable', () => {
    expect(codeOf(() => assertParamSpec('SURFACE', false, spec))).toBe('PARAM_SPEC_INVALID');
    expect(codeOf(() => assertParamSpec('OBJECT', true, spec))).toBe('PARAM_SPEC_INVALID');
  });
  it('reports the shared-schema issues with paths', () => {
    try {
      assertParamSpec('OBJECT', false, { ...spec, axes: [{ ...axis, min: 2 }] });
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      const body = (e as BadRequestException).getResponse() as { code: string; issues: { path: string }[] };
      expect(body.code).toBe('PARAM_SPEC_INVALID');
      expect(body.issues.map((i) => i.path)).toContain('axes.0.default');
    }
  });
  it('rejects a client-sent kit or revision (worker / database own them)', () => {
    expect(codeOf(() => assertParamSpec('OBJECT', false, { ...spec, revision: 9 }))).toBe('PARAM_SPEC_INVALID');
    expect(codeOf(() => assertParamSpec('OBJECT', false, { ...spec, kit: null }))).toBe('PARAM_SPEC_INVALID');
  });
  it('paramSpecData carries exactly the vendor-controlled columns', () => {
    expect(Object.keys(paramSpecData(assertParamSpec('OBJECT', false, spec)!)).sort()).toEqual(
      ['axes', 'basePrice', 'hostKinds', 'maxSlices', 'minBillable', 'openEnabled', 'priceUnit'].sort(),
    );
  });
});

describe('CV2-16e0b slice cap vs minimum length', () => {
  const kit = { capStartLen: 0.05, sliceLen: 0.08, capEndLen: 0.05, nodes: ['Middle'], triangles: { capStart: 0, middle: 1, capEnd: 0 }, uniformCrossSection: false };
  const rep = { axes: [{ axis: 'width', min: 0.42, max: 1.06, step: 0.08, default: 0.74, mode: 'REPEAT' }], priceUnit: 'SLICE' };
  it('refuses a maxSlices below what the minimum needs (4 slices) once the kit is known', () => {
    expect(codeOf(() => assertParamSpec('OBJECT', false, { ...rep, maxSlices: 3 }, kit))).toBe('PARAM_SPEC_INVALID');
    expect(assertParamSpec('OBJECT', false, { ...rep, maxSlices: 4 }, kit)).toBeDefined();
    expect(assertParamSpec('OBJECT', false, { ...rep, maxSlices: 3 })).toBeDefined(); // no kit yet: checked at import (16e0f)
  });
});

describe('CV2-16e0b flag-off write refusal', () => {
  it('422 FEATURE_DISABLED only when a spec is sent and the flag is off', () => {
    expect(() => assertParamsWritable(false, undefined)).not.toThrow();
    expect(() => assertParamsWritable(true, spec)).not.toThrow();
    expect(() => assertParamsWritable(false, spec)).toThrow(UnprocessableEntityException);
    try {
      assertParamsWritable(false, spec);
    } catch (e) {
      expect((e as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'item-params-v1', flag: 'ITEM_PARAMS_ENABLED' } });
    }
  });
});

describe('CV2-16e0b create/update paths', () => {
  const base = { name: 'Strip', categoryId: 'c', price: 10, width: 1, depth: 0.03, height: 0.03 } as unknown as CreateProductDto;
  it('create: a SURFACE or bundle with a paramSpec is refused, an OBJECT passes', () => {
    expect(() => assertProductSpecs({ ...base, paramSpec: spec } as unknown as CreateProductDto)).not.toThrow();
    expect(() => assertProductSpecs({ ...base, kind: 'SURFACE', paramSpec: spec } as unknown as CreateProductDto)).toThrow(BadRequestException);
    expect(codeOf(() => assertParamSpec('SURFACE', false, spec))).toBe('PARAM_SPEC_INVALID');
    expect(codeOf(() => assertProductSpecs({ ...base, isBundle: true, paramSpec: spec } as unknown as CreateProductDto))).toBe('PARAM_SPEC_INVALID');
  });
  const product = { kind: 'OBJECT', isBundle: false, anchorType: 'FLOOR', status: 'DRAFT', surface: null, opening: null, paramSpec: null } as unknown as Product & { surface: null; opening: null };
  it('update: a paramSpec becomes an upsert and never leaks into the scalar fields', () => {
    const { fields, specs } = surfaceUpdateData(product, { name: 'x', paramSpec: spec } as unknown as UpdateProductDto);
    expect('paramSpec' in fields).toBe(false);
    expect(specs.paramSpec).toMatchObject({ upsert: { create: { priceUnit: 'METRE' }, update: { priceUnit: 'METRE' } } });
    expect(surfaceUpdateData(product, { name: 'x' } as unknown as UpdateProductDto).specs.paramSpec).toBeUndefined();
  });
  it('update: a resizable listing cannot become a bundle', () => {
    const resizable = { ...product, paramSpec: { productId: 'p' } } as never;
    expect(codeOf(() => surfaceUpdateData(resizable, { isBundle: true } as unknown as UpdateProductDto))).toBe('PARAM_SPEC_INVALID');
  });
});

describe('CV2-16e0b paramSpecOf (row -> API shape) and engine dims', () => {
  const row = (over: object = {}) =>
    ({ productId: 'p', axes: [axis], openEnabled: false, priceUnit: 'METRE', basePrice: { toString: () => '12.50', valueOf: () => 12.5 }, minBillable: 0, hostKinds: ['WALL'], kit: null, maxSlices: 64, revision: 3, ...over }) as never;
  it('maps decimals to numbers and keeps the revision', () => {
    expect(paramSpecOf(null)).toBeNull();
    expect(paramSpecOf(row())).toMatchObject({ basePrice: 12.5, revision: 3, kit: null, hostKinds: ['WALL'] });
  });
  it('hides a row that no longer satisfies the schema', () => {
    expect(paramSpecOf(row({ axes: [{ ...axis, min: 9 }] }))).toBeNull();
  });
  it('the server dims carry the axes through productDimsOf (parity with the web mapper input)', () => {
    const dims = productDimsOf({ id: 'p', width: 1, depth: 0.03, height: 0.03, anchorType: 'FLOOR', paramSpec: paramSpecOf(row()) });
    expect(dims.paramAxes).toEqual([axis]);
    expect(dims.paramMeta).toEqual({ openEnabled: false, hostKinds: ['WALL'], maxSlices: 64, revision: 3 });
    expect('paramAxes' in productDimsOf({ id: 'q', width: 1, depth: 1, height: 1, anchorType: 'FLOOR' })).toBe(false);
  });
});
