import { expect, it } from 'vitest';
import { CapturedObjectSchema, effectiveAnchor, retypeCapturedObject } from './index';
const object = CapturedObjectSchema.parse({
  id: 'scan',
  category: 'sofa',
  rawCategory: 'storage',
  source: 'ROOMPLAN',
  anchor: 'FLOOR',
  colorHex: '#123456',
  width: 1,
  depth: 1,
  height: 1,
  position: { x: 1, y: 0, z: 1 },
  rotationY: 0.2,
});
it('canonicalizes a legacy label, preserving the scan and compatible anchor; exact no-op retains reference', () => {
  const next = retypeCapturedObject(object, 'seating.sofa');
  expect(next).toEqual({ ...object, category: 'seating.sofa', userCorrected: true });
  expect(retypeCapturedObject(next, next.category)).toBe(next);
});
it('clears only incompatible scanned anchors and rejects incompatible MANUAL anchors', () => {
  expect(retypeCapturedObject(object, 'structure.bulkhead')).toEqual({
    ...object,
    anchor: undefined,
    category: 'structure.bulkhead',
    userCorrected: true,
  });
  expect(() => retypeCapturedObject({ ...object, source: 'MANUAL' }, 'structure.bulkhead')).toThrow(
    'placed object anchor',
  );
  expect(object.anchor).toBe('FLOOR');
});
it.each([
  'unknown',
  'sofa',
  'tv_unit',
  'structure.partition',
  'seating.sofa ',
  'SEATING.SOFA',
  'not.a.key',
  'openings.door',
  'surfaces.wall',
])('rejects non-pickable key %s', (key) => {
  expect(() => retypeCapturedObject(object, key)).toThrow('live canonical');
});

it.each(['openings.door', 'surfaces.wall', 'surfaces.floor'])(
  'rejects retyping a source %s',
  (category) => {
    expect(() => retypeCapturedObject({ ...object, category }, 'seating.sofa')).toThrow(
      'live canonical',
    );
  },
);
it('keeps a compatible implicit effective anchor explicitly, otherwise uses the new default', () => {
  const implicit = { ...object, category: 'seating.sofa', anchor: undefined };
  const next = retypeCapturedObject(implicit, 'climate.air_conditioner');
  expect(next.anchor).toBe('FLOOR');
  expect(effectiveAnchor(next)).toBe('FLOOR');
  const ceiling = retypeCapturedObject(implicit, 'structure.bulkhead');
  expect(effectiveAnchor(ceiling)).toBe('CEILING');
  expect(implicit.anchor).toBeUndefined();
  expect(
    retypeCapturedObject({ ...implicit, source: 'MANUAL' }, 'climate.air_conditioner').anchor,
  ).toBe('FLOOR');
  expect(() =>
    retypeCapturedObject({ ...implicit, source: 'MANUAL' }, 'structure.bulkhead'),
  ).toThrow('placed object anchor');
});

it('treats DETECTOR like MANUAL: a compatible anchor is kept, an incompatible one is refused', () => {
  const detected = { ...object, source: 'DETECTOR' as const, rawCategory: undefined, category: 'seating.armchair' };
  expect(retypeCapturedObject(detected, 'seating.sofa')).toEqual({
    ...detected,
    category: 'seating.sofa',
    userCorrected: true,
  });
  expect(() => retypeCapturedObject(detected, 'structure.bulkhead')).toThrow('placed object anchor');
  expect(() =>
    retypeCapturedObject({ ...detected, anchor: undefined }, 'structure.bulkhead'),
  ).toThrow('placed object anchor');
});
it('keeps the scan rule for a legacy object without source: an incompatible anchor is cleared, not refused', () => {
  const { source: _source, ...legacy } = object;
  expect(retypeCapturedObject(legacy, 'structure.bulkhead')).toEqual({
    ...legacy,
    anchor: undefined,
    category: 'structure.bulkhead',
    userCorrected: true,
  });
});
it('M9-1c: a category change drops generatedModel; the no-op keeps the object (and the field) as is', () => {
  const generated = CapturedObjectSchema.parse({
    ...object,
    category: 'seating.sofa',
    generatedModel: { key: 'gen/0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002.glb', source: 'SAM3D', fit: 'UNIFORM' },
  });
  expect(retypeCapturedObject(generated, 'seating.chair')).not.toHaveProperty('generatedModel');
  expect(retypeCapturedObject(generated, 'seating.sofa')).toBe(generated);
});
