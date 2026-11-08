import { describe, expect, it } from 'vitest';
import { CAPTURE_REGISTRY, CapturedObjectSchema, CapturedObjectSourceSchema, RoomDocumentSchema, effectiveAnchor, getCaptureKeyDef, resolveCaptureKey, roomPlanBaseKey, toCaptureKey, type RoomPlanAttributes } from './index';

const object = { id: 'old', category: 'sofa', width: 2, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
const room = { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7, openings: [], capturedObjects: [object], raisedAreas: [], ceilingAreas: [] };

describe('captured object additive v1 contract', () => {
  it('parses a legacy room unchanged and round-trips new optional fields', () => {
    expect(RoomDocumentSchema.parse(room)).toEqual(room);
    // Pre-PR #19 documents have no ceilingAreas; main's schema defaults it to [].
    const { ceilingAreas: _ceilingAreas, ...legacy } = room;
    expect(RoomDocumentSchema.parse(legacy)).toEqual(room);
    const next = { ...room, capturedObjects: [{ ...object, category: 'seating.corner_sofa', rawCategory: 'sofa', anchor: 'WALL', source: 'ROOMPLAN' }] };
    const parsed = RoomDocumentSchema.parse(next);
    expect(parsed).toEqual(next);
    expect(RoomDocumentSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(next);
    expect(CapturedObjectSchema.parse({ ...object, attributes: { sofaType: 'lShaped' } })).not.toHaveProperty('attributes');
    // Existing categories were unbounded: never tighten stored-room limits.
    expect(CapturedObjectSchema.safeParse({ ...object, category: 'a'.repeat(100) }).success).toBe(true);
  });
  it('validates new fields and shares the source enum', () => {
    for (const rawCategory of ['', 'a'.repeat(41), 12, null]) expect(CapturedObjectSchema.safeParse({ ...object, rawCategory }).success).toBe(false);
    expect(CapturedObjectSchema.safeParse({ ...object, rawCategory: 'a'.repeat(40) }).success).toBe(true);
    for (const source of CapturedObjectSourceSchema.options) expect(CapturedObjectSchema.safeParse({ ...object, source }).success).toBe(true);
    expect(CapturedObjectSchema.safeParse({ ...object, source: 'CAMERA' }).success).toBe(false);
    expect(CapturedObjectSchema.safeParse({ ...object, anchor: 'TABLE' }).success).toBe(false);
  });
  it.each([
    ['sofa', 'seating.sofa'], ['chair', 'seating.chair'], ['table', 'tables'], ['storage', 'storage'],
    ['bed', 'beds.bed'], ['stove', 'appliances.hob'], ['oven', 'appliances.oven'], ['refrigerator', 'appliances.refrigerator'],
    ['dishwasher', 'appliances.dishwasher'], ['washerdryer', 'appliances.washing_machine'], ['sink', 'kitchen.sink'],
    ['toilet', 'bathroom.toilet'], ['bathtub', 'bathroom.bathtub'], ['fireplace', 'climate.fireplace'],
    ['television', 'electronics.television'], ['stairs', 'structure.stairs'], ['unknown', 'unknown'], ['garbage', 'unknown'],
  ])('maps legacy %s', (label, key) => { expect(toCaptureKey(` ${label.toUpperCase()} `)).toBe(key); });
  it('resolves every key, alias and future child; keys fit the capture DTO', () => {
    for (const def of CAPTURE_REGISTRY) {
      expect(def.key.length).toBeLessThanOrEqual(40);
      expect(toCaptureKey(def.key)).toBe(resolveCaptureKey(def.key));
      for (const alias of def.aliases) expect(toCaptureKey(` ${alias.toUpperCase()} `)).toBe(def.key);
    }
    expect(toCaptureKey(' SEATING.FUTURE ')).toBe('seating');
    expect(toCaptureKey('foo.bar')).toBe('unknown');
  });
  it('distinguishes legacy storage attributes from a new key and ignores stale attributes', () => {
    expect(toCaptureKey('storage', { storageType: 'shelf' })).toBe('storage.shelf');
    expect(toCaptureKey('storage', { storageType: 'shelf' }, 'storage')).toBe('storage');
    expect(toCaptureKey('unknown', { sofaType: 'lShaped' }, 'sofa')).toBe('unknown');
    expect(toCaptureKey('seating.sofa', { sofaType: 'lShaped' }, 'sofa')).toBe('seating.sofa');
    expect(toCaptureKey('sofa', { sofaType: 'lShaped' })).toBe('seating.corner_sofa');
    expect(toCaptureKey('chair', { chairType: 'swivel' })).toBe('office.chair');
  });
  it('derives anchors on read and respects explicit anchors', () => {
    expect(effectiveAnchor(object)).toBe('FLOOR');
    expect(effectiveAnchor({ category: 'television' })).toBe('WALL');
    expect(effectiveAnchor({ category: 'television', anchor: 'FLOOR' })).toBe('FLOOR');
    expect(effectiveAnchor({ category: 'seating.future', rawCategory: 'chair' })).toBe('FLOOR');
    expect(effectiveAnchor({ category: 'foo.bar', rawCategory: 'future_label' })).toBe('FLOOR');
    expect(effectiveAnchor({ category: 'garbage' })).toBe('FLOOR');
  });
  it('keeps every possible RoomPlan base mapping output live and non-deprecated', () => {
    const labels = ['sofa', 'chair', 'table', 'storage', 'bed', 'stove', 'oven', 'refrigerator', 'dishwasher', 'washerdryer', 'sink', 'toilet', 'bathtub', 'fireplace', 'television', 'stairs', 'unknown', 'garbage'];
    const attributes: (RoomPlanAttributes | undefined)[] = [
      undefined, {}, { sofaType: 'lShaped' }, { sofaType: 'lShapedExtension' }, { sofaType: 'singleSeat' },
      { chairType: 'stool' }, { chairType: 'swivel' }, { chairLegType: 'star' },
      { tableType: 'coffee' }, { tableType: 'dining' }, { storageType: 'cabinet' }, { storageType: 'shelf' },
    ];
    const outputs = new Set(labels.flatMap((label) => attributes.map((attrs) => roomPlanBaseKey(label, attrs))));
    expect(outputs.size).toBe(25);
    for (const key of outputs) {
      const definition = CAPTURE_REGISTRY.find((def) => def.key === key);
      expect(definition, key).toBeDefined();
      expect(definition?.deprecated, key).not.toBe(true);
      expect(getCaptureKeyDef(key)?.key).toBe(key);
    }
  });
});

describe('generatedModel (M9-1c)', () => {
  const key = 'gen/0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002.glb';
  const generatedModel = { key, source: 'SAM3D', fit: 'UNIFORM' } as const;
  it('is optional and round-trips through the room document', () => {
    const next = { ...room, capturedObjects: [{ ...object, generatedModel }] };
    expect(RoomDocumentSchema.parse(next)).toEqual(next);
    expect(CapturedObjectSchema.parse(object)).not.toHaveProperty('generatedModel');
  });
  it('rejects a bad key, source or fit', () => {
    for (const bad of [
      { ...generatedModel, key: 'https://x/y.glb' }, { ...generatedModel, key: 'gen/a/b.glb' }, { ...generatedModel, key: `/${key}` },
      { ...generatedModel, key: key.replace('.glb', '.obj') }, { ...generatedModel, source: 'FAL' }, { ...generatedModel, fit: 'STRETCH' },
    ]) expect(CapturedObjectSchema.safeParse({ ...object, generatedModel: bad }).success).toBe(false);
  });
});
