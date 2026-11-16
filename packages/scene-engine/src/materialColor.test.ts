import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { changedMaterialColor, normalizeColorHex } from './materialColor';
import { surfaceProductIds, surfaceReferences } from './surfaces';

describe('normalizeColorHex', () => {
  it.each([
    ['#ABC', '#aabbcc'],
    ['abc', '#aabbcc'],
    ['#A1B2C3', '#a1b2c3'],
    ['a1b2c3', '#a1b2c3'],
    ['  #FfEe00 \n', '#ffee00'],
  ])('%j gives %j', (input, expected) => expect(normalizeColorHex(input)).toBe(expected));
  it.each(['', '#', '#12', '#1234', '#12345', '#1234567', '#11223344', '#abcd', 'red', 'rgb(1,2,3)', '#ggg', '##abc', '# abc'])(
    '%j is rejected',
    (input) => expect(normalizeColorHex(input)).toBeNull(),
  );
});

const parse = (extra: object = {}): SceneDocument => SceneDocumentSchema.parse({ schemaVersion: 1, roomId: 'r', ...extra });
const PID = '11111111-1111-4111-8111-111111111111';

describe('MaterialRef colorHex schema', () => {
  it('old documents parse unchanged', () => {
    const scene = parse({ floor: { key: 'floor/oak-light' }, walls: [{ wallIndex: 0, material: { key: 'wall/paint-white', productId: PID } }] });
    expect(scene.floor).toEqual({ key: 'floor/oak-light' });
    expect(scene.walls[0]!.material).toEqual({ key: 'wall/paint-white', productId: PID });
    expect(parse().floor).toEqual({ key: 'floor/oak-light' });
  });
  it('colorHex with key is accepted on floor, defaultWall, walls, ceiling and structure finishes', () => {
    const scene = parse({
      floor: { key: 'floor/oak-light', colorHex: '#aabbcc' },
      defaultWall: { key: 'wall/paint-white', colorHex: '#ffeedd' },
      walls: [{ wallIndex: 1, material: { key: 'wall/paint-white', colorHex: '#102030' } }],
      ceiling: { key: 'ceiling/white', colorHex: '#ffffff' },
      structureFinishes: [{ structureId: 's', material: { key: 'wall/paint-white', colorHex: '#000000' } }],
    });
    expect(scene.floor.colorHex).toBe('#aabbcc');
    expect(scene.ceiling?.colorHex).toBe('#ffffff');
    expect(scene.structureFinishes?.[0]?.material.colorHex).toBe('#000000');
  });
  it('colorHex is exclusive with productId and variantId (MATERIAL_COLOR_WITH_PRODUCT)', () => {
    for (const bad of [{ productId: PID }, { variantId: PID }, { productId: PID, variantId: PID }]) {
      const result = SceneDocumentSchema.safeParse({ schemaVersion: 1, roomId: 'r', floor: { key: 'k', colorHex: '#aabbcc', ...bad } });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues.map((i) => i.message)).toContain('MATERIAL_COLOR_WITH_PRODUCT');
    }
  });
  it('colorHex stays strict: uppercase, short and alpha forms fail', () => {
    for (const hex of ['#AABBCC', '#abc', '#aabbccdd', 'aabbcc', 'red'])
      expect(SceneDocumentSchema.safeParse({ schemaVersion: 1, roomId: 'r', floor: { key: 'k', colorHex: hex } }).success).toBe(false);
  });
  it('key stays required', () => {
    expect(SceneDocumentSchema.safeParse({ schemaVersion: 1, roomId: 'r', floor: { colorHex: '#aabbcc' } }).success).toBe(false);
  });
});

describe('readers treat a colorHex ref as unpriced', () => {
  const scene = parse({
    floor: { key: 'floor/oak-light', colorHex: '#aabbcc' },
    ceiling: { key: 'ceiling/white', colorHex: '#ffffff' },
    walls: [{ wallIndex: 0, material: { key: 'wall/paint-white', colorHex: '#102030' } }],
    structureFinishes: [{ structureId: 's', material: { key: 'wall/paint-white', colorHex: '#000000' } }],
  });
  it('surfaceReferences lists them and surfaceProductIds yields no product', () => {
    expect(surfaceReferences(scene).map((r) => r.material.colorHex)).toContain('#aabbcc');
    expect(surfaceProductIds(scene)).toEqual([]);
  });
});

describe('changedMaterialColor', () => {
  const plain = parse();
  const coloured = parse({ floor: { key: 'floor/oak-light', colorHex: '#aabbcc' } });
  it('a new or different colour is a change; unchanged or removed is not', () => {
    expect(changedMaterialColor(plain, coloured)).toBe(true);
    expect(changedMaterialColor(coloured, coloured)).toBe(false);
    expect(changedMaterialColor(coloured, plain)).toBe(false);
    expect(changedMaterialColor(coloured, parse({ floor: { key: 'floor/oak-light', colorHex: '#aabbcd' } }))).toBe(true);
  });
  it('walks walls and structures', () => {
    const wall = parse({ walls: [{ wallIndex: 2, material: { key: 'k', colorHex: '#010203' } }] });
    const structure = parse({ structureFinishes: [{ structureId: 's', material: { key: 'k', colorHex: '#010203' } }] });
    for (const scene of [wall, structure]) {
      expect(changedMaterialColor(plain, scene)).toBe(true);
      expect(changedMaterialColor(scene, scene)).toBe(false);
    }
  });
});
