import { describe, expect, it } from 'vitest';
import { CapturedEditSchema, SceneDocumentSchema, emptyScene } from './index';

describe('captured edits contract', () => {
  it('keeps legacy scenes unchanged and the scene schema a plain object', () => {
    const scene = emptyScene('room');
    expect(SceneDocumentSchema.parse(scene)).toEqual(scene);
    expect(scene).not.toHaveProperty('capturedEdits');
    expect(SceneDocumentSchema.shape.items).toBeDefined();
  });
  it('accepts all additive fields', () => {
    const edit = {
      capturedId: 'scan',
      hidden: true,
      colorHex: '#abcdef',
      move: { dx: 1, dz: -2, dRotationY: Math.PI },
      replacedByItemId: 'item',
    };
    expect(CapturedEditSchema.parse(edit)).toEqual(edit);
  });
  it.each([
    { capturedId: '' },
    { capturedId: 'a', colorHex: '#ABCDEF' },
    { capturedId: 'a', colorHex: '#12345g' },
    { capturedId: 'a', move: { dx: Infinity, dz: 0, dRotationY: 0 } },
    { capturedId: 'a', move: { dx: 0, dz: NaN, dRotationY: 0 } },
    { capturedId: 'a', move: { dx: 0, dz: 0, dRotationY: Infinity } },
  ])('rejects invalid edits %j', (edit) => {
    expect(CapturedEditSchema.safeParse(edit).success).toBe(false);
  });
  it('limits edits to 150 and rejects both duplicate ids', () => {
    const scene = emptyScene('room');
    const edits = Array.from({ length: 150 }, (_, i) => ({ capturedId: String(i), hidden: true }));
    expect(SceneDocumentSchema.safeParse({ ...scene, capturedEdits: edits }).success).toBe(true);
    expect(
      SceneDocumentSchema.safeParse({
        ...scene,
        capturedEdits: [...edits, { capturedId: 'extra' }],
      }).success,
    ).toBe(false);
    expect(
      SceneDocumentSchema.safeParse({
        ...scene,
        capturedEdits: [{ capturedId: 'a' }, { capturedId: 'a' }],
      }).success,
    ).toBe(false);
    expect(
      SceneDocumentSchema.safeParse({
        ...scene,
        capturedEdits: [
          { capturedId: 'a', replacedByItemId: 'same' },
          { capturedId: 'b', replacedByItemId: 'same' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('lighting.capturedLightsOn (M9-1c2-c)', () => {
  it('stays absent on a round trip of a legacy scene and parses false/true', () => {
    const scene = emptyScene('room');
    const parsed = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(scene)));
    expect(parsed.lighting).not.toHaveProperty('capturedLightsOn');
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(scene));
    for (const value of [true, false]) {
      const next = SceneDocumentSchema.parse({ ...scene, lighting: { ...scene.lighting, capturedLightsOn: value } });
      expect(next.lighting.capturedLightsOn).toBe(value);
    }
    expect(SceneDocumentSchema.safeParse({ ...scene, lighting: { ...scene.lighting, capturedLightsOn: 'no' } }).success).toBe(false);
  });
});
