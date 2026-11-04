import { describe, expect, it } from 'vitest';
import { classifyCapturedObjects, overlapRatio, CLASSIFY_THRESHOLDS as T, type ClassifyContext, type ClassifyObject } from './captureClassify';
import { footprintCorners } from './geometry';
import { CAPTURED_FLOOR_TOUCH } from './validation';

const ctx: ClassifyContext = { floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]], ceilingHeight: 2.7, sections: [] };
const box = (rawCategory = 'storage', patch: Partial<ClassifyObject> = {}): ClassifyObject => ({
  category: rawCategory, rawCategory, width: 1, depth: 0.6, height: 0.9,
  position: { x: 3, y: 0, z: 3 }, rotationY: 0, ...patch,
});
const at = (x = 3, y = 0, z = 3) => ({ x, y, z });
const section = (label: ClassifyContext['sections'][number]['label']): ClassifyContext => ({ ...ctx, sections: [{ label, center: [3, 3] }] });
const classify = (object: ClassifyObject, context = ctx, neighbours: ClassifyObject[] = []) => classifyCapturedObjects([object, ...neighbours], context)[0]!;
const rule = (object: ClassifyObject, context = ctx, neighbours: ClassifyObject[] = []) => classify(object, context, neighbours).ruleId;

describe('non-storage refinements and boundaries', () => {
  it.each([
    ['chair', { width: 0.651, attributes: { chairArmType: 'existing' } }, 'R-chair-lounge', { width: 0.65 }],
    ['chair', { height: 0.6, attributes: { chairType: 'stool' } }, 'R-stool-bar', { height: 0.599 }],
    ['table', { height: 0.549, width: 0.6 }, 'R-table-coffee', { height: 0.55 }],
    ['table', { width: 0.599, depth: 0.4, height: 0.75 }, 'R-table-side', { width: 0.6 }],
    ['table', { depth: 0.449, position: at(3, 0, 0.2) }, 'R-table-console', { depth: 0.45 }],
    ['table', { height: 0.95 }, 'R-table-bar', { height: 0.949 }],
    ['table', { height: 0.7, width: 0.8 }, 'R-table-dining', { height: 0.699 }],
    ['bed', { height: 1.3 }, 'R-bed-bunk', { height: 1.299 }],
    ['bed', { width: 0.799, depth: 0.7 }, 'R-bed-crib', { width: 0.8 }],
    ['stove', { height: 0.8 }, 'R-stove-range', { height: 0.799 }],
    ['bathtub', { height: 0.199 }, 'R-bathtub-tray', { height: 0.2 }],
    ['stairs', { height: 0.599 }, 'R-stairs-step', { height: 0.6 }],
  ] as [string, Partial<ClassifyObject>, string, Partial<ClassifyObject>][])('%s: %s -> %s', (raw, patch, expected, outside) => {
    expect(rule(box(raw, patch))).toBe(expected);
    expect(rule(box(raw, { ...patch, ...outside }))).not.toBe(expected);
  });
  it('uses max/min dimensions for table, bed and television, but raw storage dimensions', () => {
    expect(rule(box('table', { width: 0.3, depth: 1, height: 0.7 }))).toBe('R-table-dining');
    expect(rule(box('bed', { width: 0.7, depth: 1.8 }))).toBeNull();
    expect(rule(box('storage', { width: 0.6, depth: 1.8, height: 2 }))).toBe('S9');
  });
  it('table first-match order, attribute base keys, arm and floor guards', () => {
    expect(rule(box('table', { height: 0.5 }), ctx, [box('chair', { attributes: { chairType: 'swivel' } })])).toBe('R-table-coffee');
    expect(rule(box('table', { height: 0.4, attributes: { tableType: 'dining' } }))).toBeNull();
    expect(rule(box('chair', { attributes: { chairArmType: 'missing' } }))).toBeNull();
    expect(rule(box('stove', { position: at(3, 0.151) }))).toBeNull();
    expect(rule(box('stove', { position: at(3, 0.15) }))).toBe('R-stove-range');
    expect(T.floorStanding).toBe(CAPTURED_FLOOR_TOUCH);
    expect(rule(box('oven', { position: at(3, 0.4) }))).toBeNull();
  });
  it('desk uses footprint distance to the start office.chair key', () => {
    const table = box('table');
    expect(rule(table, ctx, [box('chair', { attributes: { chairLegType: 'star' }, position: at(4.6) })])).toBe('R-table-desk');
    expect(rule(table, ctx, [box('chair', { attributes: { chairLegType: 'star' }, position: at(4.601) })])).toBeNull();
  });
  it('stacked washer uses actual clipped area, only the upper one, with gap limits', () => {
    const lower = box('washerdryer', { width: 1, depth: 1, height: 1 });
    const upper = box('washerdryer', { width: 1, depth: 1, position: at(3.5, 1.15) });
    expect(classifyCapturedObjects([lower, upper], ctx).map((r) => r.key)).toEqual(['appliances.washing_machine', 'appliances.dryer']);
    expect(rule({ ...upper, position: at(3.501, 1.15) }, ctx, [lower])).toBeNull();
    expect(rule({ ...upper, position: at(3.5, 1.151) }, ctx, [lower])).toBeNull();
    expect(rule({ ...upper, position: at(3.5, 0.849) }, ctx, [lower])).toBeNull();
    // Equal centred squares rotated 45° overlap by 2*sqrt(2)-2 (> .5).
    expect(rule({ ...upper, rotationY: Math.PI / 4, position: at(3, 1) }, ctx, [lower])).toBe('R-washer-stacked');
    // SAT overlap alone would accept this small triangular intersection.
    expect(rule({ ...upper, rotationY: Math.PI / 4, position: at(4, 1) }, ctx, [lower])).toBeNull();
  });
  it('sink uses bathroom section or a toilet within 2m, with section radius', () => {
    expect(rule(box('sink'), section('bathroom'))).toBe('R-sink-bath');
    expect(rule(box('sink'), { ...ctx, sections: [{ label: 'bathroom', center: [7, 3] }] })).toBe('R-sink-bath');
    expect(rule(box('sink'), { ...ctx, sections: [{ label: 'bathroom', center: [7.001, 3] }] })).toBeNull();
    expect(rule(box('sink'), ctx, [box('toilet', { position: at(6) })])).toBe('R-sink-bath');
    expect(rule(box('sink'), ctx, [box('toilet', { position: at(6.001) })])).toBeNull();
  });
});

describe('storage precedence and operational geometry', () => {
  it('S1 stacked TV checks overlap, both gap ends, rotation and a distant TV', () => {
    const storage = box();
    const tv = box('television', { width: 1, depth: 0.6, position: at(3.5, 0.9) });
    expect(rule(storage, ctx, [tv])).toBe('S1');
    expect(rule(storage, ctx, [{ ...tv, position: at(3.501, 0.9) }])).toBe('S15');
    expect(rule(storage, ctx, [{ ...tv, position: at(3, 0.85) }])).toBe('S1');
    expect(rule(storage, ctx, [{ ...tv, position: at(3, 0.849) }])).toBe('S15');
    expect(rule(storage, ctx, [{ ...tv, position: at(3, 1.05) }])).toBe('S15');
    expect(rule(storage, ctx, [{ ...tv, position: at(3, 1.049) }])).toBe('S1');
    expect(rule(storage, ctx, [{ ...tv, position: at(5, 0.9) }])).toBe('S15');
    expect(rule(box('storage', { width: 1, depth: 1 }), ctx, [{ ...tv, depth: 1, rotationY: Math.PI / 4, position: at(3, 0.9) }])).toBe('S1');
  });
  it('S1 mounted TV requires same wall, centre inside extent, thin depth and gap', () => {
    const storage = box('storage', { position: at(3, 0, 0.3) });
    const tv = box('television', { depth: 0.1, position: at(3, 1.9, 0.05) });
    expect(rule(storage, ctx, [tv])).toBe('S1');
    for (const invalid of [{ position: at(3, 1.901, 0.05) }, { depth: 0.12 }, { position: at(3.501, 1.5, 0.05) }, { position: at(3, 1.5, 5.95) }])
      expect(rule(storage, ctx, [{ ...tv, ...invalid }])).toBe('S15');
    // Mounted check uses min(width, depth).
    expect(rule(storage, ctx, [{ ...tv, width: 0.1, depth: 1, rotationY: Math.PI / 2 }])).toBe('S1');
  });
  it('S2 requires ceiling, high bottom, thin height and aligned wall contact', () => {
    const bulkhead = box('storage', { height: 0.6, position: at(3, 2, 0.3) });
    expect(rule(bulkhead)).toBe('S2');
    expect(rule({ ...bulkhead, position: at(3, 1.999, 0.3) })).toBe('S15');
    expect(rule({ ...bulkhead, height: 0.601 })).toBe('S15');
    expect(rule({ ...bulkhead, position: at(3, 2, 0.401) })).toBe('S15');
    const rotated = { ...bulkhead, rotationY: Math.PI / 4, position: at(3, 2, 0.55) };
    expect(rule(rotated)).toBe('S15');
    expect(rule({ ...bulkhead, position: at(3, 2, 0.25), rotationY: Math.PI / 12 })).toBe('S2');
    expect(rule({ ...bulkhead, position: at(3, 2, 0.25), rotationY: Math.PI / 12 + 0.001 })).toBe('S15');
    expect(rule({ ...bulkhead, position: at(3, 1.6, 0.3) }, { ...ctx, ceilingHeight: 2.2 })).toBe('S2');
    expect(rule({ ...bulkhead, position: at(3, 1.599, 0.3) }, { ...ctx, ceilingHeight: 2.2 })).toBe('S15');
  });
  describe('P3-2g-h A1: upper kitchen cabinets before S2', () => {
    // The 2026-11-03 oven upper: 0.38 m deep, bottom 2.27 m, top at the ceiling, against the wall (S2 before A1).
    const upper = box('storage', { width: 0.66, depth: 0.38, height: 0.43, position: at(3, 2.27, 0.19) });
    const oven = box('oven', { width: 0.6, depth: 0.6, height: 0.86, position: at(3, 0.33, 0.3) });
    // A hung upper (bottom ≤ 1.90 m, top below the ceiling): the distance route applies.
    const hung = box('storage', { width: 0.8, depth: 0.35, height: 0.7, position: at(3, 1.5, 0.175) });
    it('a ceiling-height upper over a raised-floor oven is a wall cabinet; alone it stays a bulkhead', () => {
      expect(rule(upper)).toBe('S2');
      expect(classify(upper, ctx, [oven])).toEqual({ key: 'kitchen.wall_cabinet', ruleId: 'S7', confidence: 'high' });
      // No section label is needed (the kitchen floor is often an unreported platform).
      expect(classify(upper, section('livingRoom'), [oven]).key).toBe('kitchen.wall_cabinet');
    });
    it('depth 0.25–0.60 and bottom ≥ 1.30 are inclusive', () => {
      const low = { ...hung, position: at(3, 1.3, 0.175) };
      expect(rule({ ...low, depth: 0.25 }, ctx, [oven])).toBe('S7');
      expect(rule({ ...low, depth: 0.249 }, ctx, [oven])).not.toBe('S7');
      expect(rule({ ...low, depth: 0.6 }, ctx, [oven])).toBe('S7');
      expect(rule({ ...low, depth: 0.601 }, ctx, [oven])).not.toBe('S7');
      expect(rule({ ...low, position: at(3, 1.299, 0.175) }, ctx, [oven])).not.toBe('S7');
    });
    it('above 1.90 m only when the top is within 0.10 m of the ceiling', () => {
      const high = { ...upper, height: 0.3, position: at(3, 1.9, 0.19) };
      expect(rule(high, ctx, [oven])).toBe('S7');
      expect(rule({ ...high, position: at(3, 1.901, 0.19) }, ctx, [oven])).toBe('S15');
      expect(rule({ ...high, position: at(3, 2.3, 0.19), height: 0.3 }, ctx, [oven])).toBe('S7'); // top 2.60 = ceiling − 0.10
      expect(rule({ ...high, position: at(3, 2.3, 0.19), height: 0.299 }, ctx, [oven])).toBe('S15');
    });
    it('up to 1.90 m: a kitchen object within 1.0 m, standing on the floor (bottom under 0.5 m), or a sink or hob', () => {
      // hung spans x 2.6–3.4; the oven's near edge 1.0 m away.
      expect(rule(hung, ctx, [{ ...oven, position: at(4.7, 0.33, 0.3) }])).toBe('S7');
      expect(rule(hung, ctx, [{ ...oven, position: at(4.701, 0.33, 0.3) }])).toBe('S15');
      expect(rule(hung, ctx, [{ ...oven, position: at(4, 0.5, 0.3) }])).toBe('S15');
      for (const raw of ['refrigerator', 'dishwasher']) expect(rule(hung, ctx, [box(raw, { position: at(4, 0, 1) })])).toBe('S7');
      for (const raw of ['sink', 'stove']) expect(rule(hung, ctx, [box(raw, { height: 0.2, position: at(4, 1, 0.3) })])).toBe('S7');
      expect(rule(hung, ctx, [box('sofa', { position: at(4, 0, 1) })])).toBe('S15');
    });
    it('a storage base: over it by ≥ 30 %, or within 1.0 m only when 0.5–0.7 m deep', () => {
      const base = (patch: Partial<ClassifyObject>) => box('storage', { width: 1, depth: 0.6, height: 0.9, position: at(4, 0.33, 0.3), ...patch });
      expect(rule(hung, ctx, [base({})])).toBe('S7');
      expect(rule(hung, ctx, [base({ depth: 0.5 })])).toBe('S7');
      expect(rule(hung, ctx, [base({ depth: 0.7 })])).toBe('S7');
      expect(rule(hung, ctx, [base({ depth: 0.35 })])).toBe('S15');
      expect(rule(hung, ctx, [base({ depth: 0.35, position: at(3, 0.33, 0.3) })])).toBe('S7'); // overlap
      expect(rule(hung, ctx, [base({ height: 1.2, position: at(4, 0.33, 0.3) })])).toBe('S15');
      // A base scanned together with its platform: on the floor, top 1.0–1.25 m (the 2026-10-09 peninsula, 1.18 m).
      expect(rule(hung, ctx, [base({ height: 1.18, position: at(4, 0, 0.3) })])).toBe('S7');
      expect(rule(hung, ctx, [base({ height: 1.251, position: at(4, 0, 0.3) })])).toBe('S15');
    });
    it('above 1.90 m: only ≥ 30 % over a floor-standing base or appliance (no distance route, no sink or hob)', () => {
      expect(rule(upper, ctx, [{ ...oven, position: at(3.5, 0.33, 0.3) }])).toBe('S2'); // 0.16 m of 0.66 m over it
      expect(rule(upper, ctx, [{ ...oven, position: at(3.3, 0.33, 0.3) }])).toBe('S7');
      expect(rule(upper, ctx, [box('refrigerator', { width: 0.7, depth: 0.7, height: 2.3, position: at(3, 0, 0.35) })])).toBe('S7');
      expect(rule(upper, ctx, [box('sink', { height: 0.2, position: at(3, 1, 0.3) })])).toBe('S2');
      expect(rule(upper, ctx, [box('storage', { depth: 0.6, height: 0.9, position: at(3.9, 0.33, 0.3) })])).toBe('S2');
    });
    it('a kitchen soffit stacked on uppers stays a bulkhead', () => {
      const lower = box('storage', { width: 0.66, depth: 0.38, height: 0.8, position: at(3, 1.45, 0.19) });
      const soffit = { ...upper, height: 0.38, position: at(3, 2.32, 0.19) };
      expect(rule(soffit, ctx, [oven, lower])).toBe('S2');
      expect(rule(lower, ctx, [oven, soffit])).toBe('S7');
      expect(rule(soffit, ctx, [oven, { ...lower, position: at(3, 1.42, 0.19) }])).toBe('S2'); // gap 0.10
      expect(rule(soffit, ctx, [oven, { ...lower, position: at(3, 1.419, 0.19) }])).toBe('S7');
    });
    it('a corridor bulkhead next to a shoe cabinet stays a bulkhead', () => {
      const shoes = box('storage', { width: 1, depth: 0.35, height: 1, position: at(3, 0, 0.9) });
      expect(rule(upper, ctx, [shoes])).toBe('S2');
      expect(rule(upper, ctx, [box('storage', { height: 0.9, position: at(3, 0, 3) })])).toBe('S2');
    });
    it('nothing with a toilet, bathtub or shower within 2 m marks a kitchen', () => {
      const basin = box('sink', { width: 0.6, depth: 0.4, height: 0.3, position: at(3, 1, 1) });
      const vanity = box('storage', { width: 0.6, depth: 0.5, height: 0.85, position: at(3, 0, 0.25) });
      expect(rule(hung, ctx, [basin])).toBe('S7');
      expect(rule(hung, ctx, [basin, box('toilet', { width: 0.4, depth: 0.6, position: at(3, 0, 3.5) })])).toBe('S15');
      expect(rule(hung, ctx, [basin, box('toilet', { width: 0.4, depth: 0.6, position: at(3, 0, 3.501) })])).toBe('S7');
      // A bathroom: bathtub, basin and a vanity under a box at the ceiling.
      const bathtub = box('bathtub', { width: 1.7, depth: 0.7, height: 0.55, position: at(3, 0, 2) });
      expect(rule(upper, ctx, [vanity, basin, bathtub])).toBe('S2');
      expect(rule(upper, ctx, [vanity, basin])).toBe('S7');
      const shower = { ...box('storage', { width: 0.9, depth: 0.9, height: 0.1, position: at(3, 0, 2) }), category: 'bathroom.shower_tray', userCorrected: true };
      expect(rule(hung, ctx, [basin, shower])).toBe('S15');
    });
    it('only raw storage', () => {
      expect(rule({ ...upper, rawCategory: undefined, category: 'storage' }, ctx, [oven])).toBeNull();
    });
  });
  it('S3 column excludes corner and run; S4 corner duct survives that exclusion', () => {
    const column = box('storage', { width: 0.6, depth: 0.6, height: 2.5, position: at(3, 0.1) });
    expect(classify(column)).toMatchObject({ ruleId: 'S3', confidence: 'low' });
    expect(rule({ ...column, position: at(3, 0.101) })).not.toBe('S3');
    expect(rule({ ...column, width: 0.601 })).not.toBe('S3');
    expect(rule({ ...column, depth: 0.601 })).not.toBe('S3');
    expect(rule(column, ctx, [box('storage', { width: 0.6, position: at(3.65) })])).not.toBe('S3');
    expect(rule(column, ctx, [box('storage', { width: 0.6, position: at(3.651) })])).toBe('S3');
    expect(rule(column, ctx, [box('storage', { position: at(3, 3) })])).toBe('S3');
    const duct = box('storage', { width: 0.4, depth: 0.35, height: 2.6, position: at(0.2, 0, 0.175) });
    expect(classify(duct)).toMatchObject({ ruleId: 'S4', confidence: 'low' });
    expect(rule({ ...duct, width: 0.5 })).not.toBe('S4');
    expect(rule({ ...duct, depth: 0.351 })).not.toBe('S4');
  });
  it('S5 boiler bounds and run guard', () => {
    const boiler = box('storage', { width: 0.35, depth: 0.2, height: 0.6, position: at(3, 1.2, 0.1) });
    expect(classify(boiler)).toMatchObject({ ruleId: 'S5', confidence: 'low' });
    for (const patch of [{ width: 0.349 }, { width: 0.551 }, { depth: 0.199 }, { depth: 0.401 }, { height: 0.599 }, { height: 0.851 }, { position: at(3, 1.199, 0.1) }, { position: at(3, 1.801, 0.1) }])
      expect(rule({ ...boiler, ...patch })).not.toBe('S5');
    expect(rule(boiler, ctx, [box('storage', { position: at(3, 1.2, 0.1) })])).not.toBe('S5');
  });
  it('S6 kitchen section/adjacency, island/wall, floors and dimensions', () => {
    expect(classify(box(), section('kitchen')).key).toBe('kitchen.island');
    expect(classify(box('storage', { position: at(3, 0, 0.3) }), section('kitchen')).key).toBe('kitchen.base_cabinet');
    for (const raw of ['sink', 'stove', 'dishwasher']) {
      expect(rule(box(), ctx, [box(raw, { position: at(4.1) })])).toBe('S6');
      expect(rule(box(), ctx, [box(raw, { position: at(4.101) })])).toBe('S15');
    }
    for (const patch of [{ height: 0.799 }, { height: 0.951 }, { depth: 0.499 }, { depth: 0.701 }, { position: at(3, 0.151) }])
      expect(rule(box('storage', patch), section('kitchen'))).not.toBe('S6');
    expect(rule(box('storage', { height: 0.8, depth: 0.5, position: at(3, 0.15) }), section('kitchen'))).toBe('S6');
  });
  it('S7 field wall-cabinet measurements and bounds; S8 tall kitchen', () => {
    const cabinet = box('storage', { height: 0.913, depth: 0.5, position: at(3, 1.738) });
    expect(rule(cabinet, section('kitchen'))).toBe('S7');
    expect(rule(cabinet, section('livingRoom'))).toBe('S15');
    for (const patch of [{ position: at(3, 1.299) }, { position: at(3, 1.901) }, { depth: 0.299 }, { depth: 0.551 }])
      expect(rule({ ...cabinet, ...patch }, section('kitchen'))).not.toBe('S7');
    expect(rule({ ...cabinet, depth: 0.3, position: at(3, 1.3) }, section('kitchen'))).toBe('S7');
    expect(rule({ ...cabinet, depth: 0.55, position: at(3, 1.9) }, section('kitchen'))).toBe('S7');
    expect(rule(box('storage', { height: 1.8 }), section('kitchen'))).toBe('S8');
    expect(rule(box('storage', { height: 1.799 }), section('kitchen'))).toBe('S15');
  });
  it('S9 wardrobe versus ceiling/wall-to-wall built-in, and floor guard', () => {
    expect(classify(box('storage', { height: 1.8, depth: 0.5 })).key).toBe('storage.wardrobe');
    expect(classify(box('storage', { height: 2.6 })).key).toBe('storage.built_in_wardrobe');
    expect(classify(box('storage', { height: 2.599 })).key).toBe('storage.wardrobe');
    expect(classify(box('storage', { height: 2, width: 5.8 })).key).toBe('storage.built_in_wardrobe');
    expect(classify(box('storage', { height: 2, width: 5.799 })).key).toBe('storage.wardrobe');
    for (const patch of [{ height: 1.799 }, { depth: 0.499 }, { position: at(3, 0.151) }]) expect(rule(box('storage', { height: 2, ...patch }))).not.toBe('S9');
  });
  it('S10 nightstand uses start beds.bed even if bed becomes bunk, and floor guard', () => {
    const nightstand = box('storage', { width: 0.6, height: 0.7 });
    const bed = box('bed', { height: 1.3, position: at(4.1) });
    expect(rule(nightstand, ctx, [bed])).toBe('S10');
    expect(rule(nightstand, ctx, [{ ...bed, position: at(4.101) }])).toBe('S15');
    for (const patch of [{ width: 0.7 }, { height: 0.75 }, { position: at(3, 0.151) }]) expect(rule({ ...nightstand, ...patch }, ctx, [bed])).not.toBe('S10');
  });
  it('S11 uses original sink keys for under/above basin, then tall bathroom', () => {
    const vanity = box();
    const sink = box('sink', { height: 0.2, position: at(3, 0.9) });
    expect(classify(vanity, section('bathroom'), [sink]).key).toBe('bathroom.vanity_unit');
    expect(classify(box('storage', { height: 0.3, position: at(3.5, 1.05) }), section('bathroom'), [sink]).key).toBe('bathroom.mirror_cabinet');
    expect(rule(box('storage', { height: 0.3, position: at(3.501, 1.05) }), section('bathroom'), [sink])).toBe('S15');
    expect(rule(box('storage', { height: 0.3, position: at(3.5, 1.049) }), section('bathroom'), [sink])).toBe('S15');
    expect(rule(box('storage', { height: 1.15 }), section('bathroom'), [sink])).toBe('S11');
    expect(rule(box('storage', { height: 1.151 }), section('bathroom'), [sink])).toBe('S15');
    expect(rule({ ...vanity, position: at(3.7) }, section('bathroom'), [sink])).toBe('S11');
    expect(rule({ ...vanity, position: at(3.701) }, section('bathroom'), [sink])).toBe('S15');
    expect(classify(box('storage', { height: 1.5 }), section('bathroom')).key).toBe('bathroom.tall_cabinet');
    expect(rule(box('storage', { height: 1.499 }), section('bathroom'))).toBe('S15');
  });
  it('S6 excludes bathroom context so a 0.8 x 0.5 x 0.82 vanity under a sink reaches S11', () => {
    const vanity = box('storage', { width: 0.8, depth: 0.5, height: 0.82, position: at(3, 0, 0.25) });
    const sink = box('sink', { width: 0.8, depth: 0.5, height: 0.2, position: at(3, 0.82, 0.25) });
    const toilet = box('toilet', { position: at(4, 0, 0.25) });
    expect(classify(vanity, section('bathroom'), [sink, toilet])).toEqual({ key: 'bathroom.vanity_unit', ruleId: 'S11', confidence: 'high' });
    expect(classify(vanity, section('bathroom'), [sink]).ruleId).toBe('S11');
    // The section and toilet guards each work independently, using start keys.
    expect(classify(vanity, section('kitchen'), [sink, toilet]).ruleId).toBe('S15');
    expect(classify(vanity, ctx, [sink, toilet]).ruleId).toBe('S15');
    expect(classify(vanity, ctx, [sink]).ruleId).toBe('S6');
    expect(classify(vanity, ctx, [sink, { ...toilet, position: at(6.401, 0, 0.25) }]).ruleId).toBe('S6');
    expect(classifyCapturedObjects([toilet, sink, vanity], section('bathroom'))[2]).toEqual(classify(vanity, section('bathroom'), [sink, toilet]));
  });
  it('S12 uses distance to entrance point, not object centre', () => {
    const entrance = { ...ctx, entrance: { wallIndex: 0, offset: 2.5, width: 1 } };
    const shoe = box('storage', { height: 1.2, position: at(3, 0, 1.8) });
    expect(classify(shoe, entrance)).toMatchObject({ key: 'entrance.shoe_cabinet', confidence: 'low' });
    expect(rule({ ...shoe, position: at(3, 0, 1.801) }, entrance)).toBe('S15');
    expect(rule({ ...shoe, height: 1.201 }, entrance)).toBe('S15');
    expect(rule({ ...shoe, position: at(3, 0.151, 1.8) }, entrance)).toBe('S15');
  });
  it('S13 shelf subtype only; S14 bedroom/living generic cabinet with floor guard', () => {
    const shelf = box('storage', { attributes: { storageType: 'shelf' }, height: 0.399, position: at(3, 0.501, 0.3) });
    expect(classify(shelf).key).toBe('storage.wall_shelf');
    for (const patch of [{ height: 0.4 }, { position: at(3, 0.5, 0.3) }, { attributes: undefined }]) expect(rule({ ...shelf, ...patch })).toBe('S15');
    expect(classify({ ...shelf, height: 1.2, position: at() }).key).toBe('storage.bookcase');
    expect(rule({ ...shelf, height: 1.199, position: at() })).toBe('S15');
    expect(rule({ ...shelf, height: 1.2, position: at(3, 0.151) })).toBe('S15');
    expect(classify(box(), section('bedroom')).key).toBe('storage.chest_of_drawers');
    expect(rule(box('storage', { width: 0.8 }), section('bedroom'))).toBe('S15');
    expect(rule(box('storage', { height: 1.001 }), section('bedroom'))).toBe('S15');
    expect(rule(box('storage', { height: 0.599 }), section('bedroom'))).toBe('S15');
    expect(classify(box('storage', { width: 1.2, depth: 0.5 }), section('livingRoom')).key).toBe('storage.sideboard');
    for (const patch of [{ width: 1.199 }, { depth: 0.501 }, { height: 0.599 }, { height: 0.951 }, { position: at(3, 0.151) }]) expect(rule(box('storage', { width: 1.2, depth: 0.5, ...patch }), section('livingRoom'))).toBe('S15');
    expect(rule({ ...shelf, position: at(), height: 0.9 }, section('bedroom'))).toBe('S15');
  });
  it('restricts generic cabinet rules while early rules still accept shelves', () => {
    const shelf = { storageType: 'shelf' };
    expect(rule(box('storage', { attributes: shelf }), section('kitchen'))).toBe('S15'); // S6
    expect(rule(box('storage', { attributes: shelf, position: at(3, 1.5) }), section('kitchen'))).toBe('S15'); // S7
    expect(classify(box('storage', { attributes: shelf, height: 2 }), section('kitchen')).key).toBe('storage.bookcase'); // no S8/S9
    expect(rule(box('storage', { attributes: shelf, height: 0.5 }), section('bathroom'), [box('sink')])).toBe('S15'); // no S11
    expect(rule(box('storage', { attributes: shelf, width: 1.2, depth: 0.5 }), section('livingRoom'))).toBe('S15'); // no S14
    expect(rule(box('storage', { attributes: shelf, height: 0.5 }), ctx, [box('television', { position: at(3, 0.5) })])).toBe('S1');
  });
  it('first match wins (S1 before S2; S6 before S14), S15 preserves start subtype', () => {
    const bulkhead = box('storage', { height: 0.6, position: at(3, 2, 0.3) });
    expect(rule(bulkhead, ctx, [box('television', { position: at(3, 2.6, 0.3) })])).toBe('S1');
    expect(rule(box(), section('bedroom'), [box('sink')])).toBe('S6');
    expect(classify(box('storage', { attributes: { storageType: 'cabinet' } }))).toEqual({ key: 'storage.cabinet', ruleId: 'S15', confidence: 'high' });
    // S2 and S9 cannot both match: thin/hung versus tall/floor-standing.
    expect(rule(bulkhead)).toBe('S2');
  });
});

it.each([[true, false], [false, true], [true, true]])('clips clockwise input quads without mutating them: %s/%s', (reverseA, reverseB) => {
  const a = footprintCorners({ cx: 0, cz: 0, width: 2, depth: 2, rotationY: 0 });
  const b = footprintCorners({ cx: 1, cz: 0, width: 2, depth: 2, rotationY: 0 });
  if (reverseA) a.reverse();
  if (reverseB) b.reverse();
  const original = structuredClone([a, b]);
  expect(overlapRatio(a, b)).toBeCloseTo(0.5);
  expect([a, b]).toEqual(original);
});

it('authoritative corrections and missing raw labels skip; reruns start from raw base', () => {
  expect(classify(box('storage', { category: 'office.desk', userCorrected: true }), section('kitchen'))).toEqual({ key: 'office.desk', ruleId: null, confidence: 'high' });
  expect(classify(box('storage', { category: 'storage', rawCategory: undefined }), section('kitchen')).ruleId).toBeNull();
  expect(classify(box('storage', { category: 'kitchen.island' }))).toEqual({ key: 'storage', ruleId: 'S15', confidence: 'high' });
});
it('deterministic, pure and independent of object and section order, apart from alignment', () => {
  const objects = [box('storage', { width: 0.6, height: 0.7 }), box('bed', { height: 1.3 }), box('stairs', { height: 0.3 }), box('sink')];
  const copy = structuredClone(objects);
  const context = { ...ctx, sections: [{ label: 'bedroom' as const, center: [2, 3] as [number, number] }, { label: 'bathroom' as const, center: [4, 3] as [number, number] }] };
  const result = classifyCapturedObjects(objects, context);
  expect(classifyCapturedObjects(objects, context)).toEqual(result);
  expect(classifyCapturedObjects([...objects].reverse(), { ...context, sections: [...context.sections].reverse() }).reverse()).toEqual(result);
  expect(objects).toEqual(copy);
});
