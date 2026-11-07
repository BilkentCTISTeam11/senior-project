import { describe, expect, it } from 'vitest';
import { ParamKitSchema, ProductParamSpecSchema, ProductParamSpecWriteSchema } from './index';

const axis = { axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' } as const;
const kit = {
  capStartLen: 0.02,
  sliceLen: 0.05,
  capEndLen: 0.02,
  nodes: ['CapStart', 'Middle', 'CapEnd'],
  triangles: { capStart: 40, middle: 120, capEnd: 40 },
  uniformCrossSection: true,
};

describe('CV2-16e0b ProductParamSpec schema', () => {
  it('accepts a SCALE LED strip and applies the defaults', () => {
    const spec = ProductParamSpecWriteSchema.parse({ axes: [axis], priceUnit: 'METRE' });
    expect(spec).toMatchObject({ openEnabled: false, basePrice: 0, minBillable: 0, maxSlices: 64, hostKinds: [], priceUnit: 'METRE' });
  });

  it('accepts a REPEAT radiator priced per slice with a base', () => {
    const rep = { axis: 'width', min: 0.4, max: 1.2, step: 0.1, default: 0.8, mode: 'REPEAT' };
    expect(ProductParamSpecWriteSchema.parse({ axes: [rep], priceUnit: 'SLICE', basePrice: 120.5, hostKinds: ['OPENING'] }).basePrice).toBe(120.5);
  });

  it.each([
    ['two axes', { axes: [axis, { ...axis, axis: 'height' }] }],
    ['no axes', { axes: [] }],
    ['min above default', { axes: [{ ...axis, min: 2 }] }],
    ['default above max', { axes: [{ ...axis, default: 6 }] }],
    ['max off the step grid', { axes: [{ ...axis, max: 5.005 }] }],
    ['default off the step grid', { axes: [{ ...axis, default: 1.003 }] }],
    ['zero step', { axes: [{ ...axis, step: 0 }] }],
    ['zero min', { axes: [{ ...axis, min: 0 }] }],
    ['max over the schema ceiling', { axes: [{ ...axis, max: 13 }] }],
    ['unknown axis', { axes: [{ ...axis, axis: 'length' }] }],
    ['unknown mode', { axes: [{ ...axis, mode: 'BEND' }] }],
    ['M2 (needs two axes)', { axes: [axis], priceUnit: 'M2' }],
    ['SLICE on a SCALE axis', { axes: [axis], priceUnit: 'SLICE' }],
    ['METRE on the height axis', { axes: [{ ...axis, axis: 'height', max: 3 }], priceUnit: 'METRE' }],
    ['negative base', { axes: [axis], basePrice: -1 }],
    ['three decimals', { axes: [axis], basePrice: 1.005 }],
    ['slices over the hard ceiling', { axes: [axis], maxSlices: 129 }],
    ['ITEM host', { axes: [axis], hostKinds: ['ITEM'] }],
    ['duplicate host kind', { axes: [axis], hostKinds: ['WALL', 'WALL'] }],
    ['extra key', { axes: [axis], kit }],
  ])('rejects %s', (_name, input) => {
    expect(ProductParamSpecWriteSchema.safeParse(input).success).toBe(false);
  });

  it('the stored shape needs revision >= 1 and takes a null or valid kit', () => {
    const base = { axes: [axis], openEnabled: false, priceUnit: 'METRE', basePrice: 0, minBillable: 0, maxSlices: 64, hostKinds: [] };
    expect(ProductParamSpecSchema.safeParse({ ...base, kit: null, revision: 1 }).success).toBe(true);
    expect(ProductParamSpecSchema.safeParse({ ...base, kit, revision: 3 }).success).toBe(true);
    expect(ProductParamSpecSchema.safeParse({ ...base, kit: null, revision: 0 }).success).toBe(false);
  });

  it('the kit needs a Middle, positive slice length, unique nodes', () => {
    expect(ParamKitSchema.safeParse(kit).success).toBe(true);
    expect(ParamKitSchema.safeParse({ ...kit, nodes: ['CapStart', 'CapEnd'] }).success).toBe(false);
    expect(ParamKitSchema.safeParse({ ...kit, nodes: ['Middle', 'Middle'] }).success).toBe(false);
    expect(ParamKitSchema.safeParse({ ...kit, sliceLen: 0 }).success).toBe(false);
    expect(ParamKitSchema.safeParse({ ...kit, capEndLen: -0.1 }).success).toBe(false);
    expect(ParamKitSchema.safeParse({ ...kit, extra: 1 }).success).toBe(false);
  });
});
