import { describe, expect, it } from 'vitest';
import {
  CompositionSchema,
  FREE_MODULE_KINDS,
  MODULE_TYPES_BY_KIND,
  ModularConnectorSchema,
  ModularModuleTypeSchema,
  ModularSystemKindSchema,
  ModularSystemRevPayloadSchema,
  PlacedItemSchema,
  SceneDocumentSchema,
  emptyScene,
} from './index';

const id40 = 'a'.repeat(40);
const connector = (extra: object = {}) => ({ key: 'r', x: 0.5, z: -0.5, side: 'RIGHT', profile: 'seat', ...extra });
const module = (extra: object = {}) => ({
  key: 'seat', moduleType: 'ARMLESS', labelTr: 'Koltuk', labelEn: 'Seat', footprint: { w: 1, d: 1 },
  connectors: [connector({ key: 'l', x: -0.5, side: 'LEFT' }), connector()], ...extra,
});
const payload = (extra: object = {}) => ({
  payloadVersion: 1,
  modules: [module()],
  finishes: [{ key: 'dove', labelTr: 'Gri', labelEn: 'Dove', colourHex: '#a0a0a0' }],
  presets: [{ key: 'one', labelTr: 'Tek', shape: 'STRAIGHT', chain: ['seat'] }],
  rules: { maxModules: 8, openEnd: 'WARN' },
  ...extra,
});
const composition = (extra: object = {}) => ({
  id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'i1',
  position: { x: 1, z: 2 }, rotationY: 0, modules: [{ itemId: 'i1', moduleKey: 'seat' }], ...extra,
});
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe('MOD-1a ModularSystemRevPayloadSchema', () => {
  it('accepts a payload at the documented shape and the 40-character option id', () => {
    expect(ok(ModularSystemRevPayloadSchema, payload())).toBe(true);
    expect(ok(ModularSystemRevPayloadSchema, payload({ finishes: [{ key: id40, labelTr: 'x', labelEn: 'x' }] }))).toBe(true);
    expect(ok(ModularSystemRevPayloadSchema, payload({ finishes: [{ key: `${id40}b`, labelTr: 'x', labelEn: 'x' }] }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ finishes: [{ key: 'Dove', labelTr: 'x', labelEn: 'x' }] }))).toBe(false);
  });

  it('enforces the limits', () => {
    const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: many(16, (i) => module({ key: `m${i}` })) }))).toBe(true);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: many(17, (i) => module({ key: `m${i}` })) }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [] }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ finishes: many(49, (i) => ({ key: `f${i}`, labelTr: 'x', labelEn: 'x' })) }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ presets: many(17, (i) => ({ key: `p${i}`, labelTr: 'x', shape: 'STRAIGHT', chain: ['seat'] })) }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ connectors: [connector(), connector(), connector()] })] }))).toBe(false);
    for (const maxModules of [0, 9, 1.5]) expect(ok(ModularSystemRevPayloadSchema, payload({ rules: { maxModules, openEnd: 'WARN' } }))).toBe(false);
    for (const footprint of [{ w: 0, d: 1 }, { w: 3.01, d: 1 }, { w: 1, d: -1 }]) expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ footprint })] }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ footprint: { w: 3, d: 3 } })] }))).toBe(true);
    for (const x of [2.01, Number.NaN, Number.POSITIVE_INFINITY]) expect(ok(ModularConnectorSchema, connector({ x }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ payloadVersion: 2 }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ rules: { maxModules: 8, openEnd: 'NEVER' } }))).toBe(false);
  });

  it('is strict at every level', () => {
    expect(ok(ModularSystemRevPayloadSchema, payload({ extra: 1 }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ price: 1 })] }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ footprint: { w: 1, d: 1, h: 1 } })] }))).toBe(false);
    expect(ok(ModularConnectorSchema, connector({ y: 0 }))).toBe(false);
    expect(ok(ModularSystemRevPayloadSchema, payload({ rules: { maxModules: 8, openEnd: 'WARN', more: true } }))).toBe(false);
  });

  it('FRONT requires `mates`; LEFT and RIGHT forbid it', () => {
    expect(ok(ModularConnectorSchema, connector({ side: 'FRONT', z: 0.5, mates: 'LEFT' }))).toBe(true);
    expect(ok(ModularConnectorSchema, connector({ side: 'FRONT', z: 0.5 }))).toBe(false);
    expect(ok(ModularConnectorSchema, connector({ mates: 'LEFT' }))).toBe(false);
    expect(ok(ModularConnectorSchema, connector({ side: 'FRONT', mates: 'FRONT' }))).toBe(false);
  });
});

describe('MOD-9 module types by kind', () => {
  it('lists the sofa types for SOFA, the storage types for STORAGE and none for the reserved WARDROBE', () => {
    expect(ModularSystemKindSchema.options).toEqual(['SOFA', 'STORAGE', 'WARDROBE']);
    expect(MODULE_TYPES_BY_KIND.SOFA).toEqual([
      'ARM_LEFT', 'ARM_RIGHT', 'ARMLESS', 'CORNER', 'CORNER_SOFA_LEFT', 'CORNER_SOFA_RIGHT', 'CHAISE', 'CONSOLE', 'OTTOMAN',
    ]);
    expect(MODULE_TYPES_BY_KIND.STORAGE).toEqual(['UNIT', 'CORNER_UNIT']);
    expect(MODULE_TYPES_BY_KIND.WARDROBE).toEqual([]);
    expect(FREE_MODULE_KINDS).toEqual(['SOFA']);
  });

  it('every module type belongs to exactly one kind', () => {
    for (const type of ModularModuleTypeSchema.options) {
      const kinds = ModularSystemKindSchema.options.filter((k) => MODULE_TYPES_BY_KIND[k].includes(type));
      expect(kinds, type).toHaveLength(1);
    }
  });

  it('a payload parses with UNIT and CORNER_UNIT modules (the kind rule is the engine validator\'s)', () => {
    const unit = module({ key: 'cx1', moduleType: 'UNIT' });
    const corner = module({ key: 'cx3c', moduleType: 'CORNER_UNIT' });
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [unit, corner], presets: [] }))).toBe(true);
    expect(ok(ModularSystemRevPayloadSchema, payload({ modules: [module({ moduleType: 'SHELF' })] }))).toBe(false);
  });
});

describe('MOD-1a CompositionSchema and scene fields', () => {
  it('accepts a composition and enforces its limits', () => {
    expect(ok(CompositionSchema, composition())).toBe(true);
    expect(ok(CompositionSchema, composition({ systemId: 'not-a-uuid' }))).toBe(false);
    expect(ok(CompositionSchema, composition({ systemRev: 0 }))).toBe(false);
    expect(ok(CompositionSchema, composition({ systemRev: 1_000_000_000 }))).toBe(false);
    expect(ok(CompositionSchema, composition({ modules: [] }))).toBe(false);
    const modules = (n: number) => Array.from({ length: n }, (_, i) => ({ itemId: `i${i}`, moduleKey: 'seat' }));
    expect(ok(CompositionSchema, composition({ modules: modules(8) }))).toBe(true);
    expect(ok(CompositionSchema, composition({ modules: modules(9) }))).toBe(false);
    expect(ok(CompositionSchema, composition({ id: 'x'.repeat(65) }))).toBe(false);
    expect(ok(CompositionSchema, composition({ rotationY: Number.NaN }))).toBe(false);
    expect(ok(CompositionSchema, composition({ finishKey: id40 }))).toBe(true);
  });

  it('is strict, including position, modules and attach', () => {
    expect(ok(CompositionSchema, composition({ extra: 1 }))).toBe(false);
    expect(ok(CompositionSchema, composition({ position: { x: 0, y: 0, z: 0 } }))).toBe(false);
    expect(ok(CompositionSchema, composition({ modules: [{ itemId: 'i1', moduleKey: 'seat', x: 1 }] }))).toBe(false);
    const attach = { toItemId: 'i0', toConnector: 'r', connector: 'l' };
    expect(ok(CompositionSchema, composition({ modules: [{ itemId: 'i1', moduleKey: 'seat', attach }] }))).toBe(true);
    expect(ok(CompositionSchema, composition({ modules: [{ itemId: 'i1', moduleKey: 'seat', attach: { ...attach, extra: 1 } }] }))).toBe(false);
  });

  it('MOD-7 7b: a module may carry a strict pose, x/z within ±30 m, rotationY required and within ±2π', () => {
    const posed = (pose: unknown) => composition({ modules: [{ itemId: 'i0', moduleKey: 'seat' }, { itemId: 'o1', moduleKey: 'footrest', pose }] });
    expect(ok(CompositionSchema, posed({ x: -30, z: 30, rotationY: Math.PI }))).toBe(true);
    expect(ok(CompositionSchema, posed({ x: 30.001, z: 0, rotationY: 0 }))).toBe(false);
    expect(ok(CompositionSchema, posed({ x: 0, z: -30.001, rotationY: 0 }))).toBe(false);
    expect(ok(CompositionSchema, posed({ x: 0, z: 0 }))).toBe(false);
    expect(ok(CompositionSchema, posed({ x: 0, z: 0, rotationY: 7 }))).toBe(false);
    expect(ok(CompositionSchema, posed({ x: Number.NaN, z: 0, rotationY: 0 }))).toBe(false);
    expect(ok(CompositionSchema, posed({ x: 0, z: 0, rotationY: 0, y: 0 }))).toBe(false);
  });

  it('a scene holds at most 4 compositions, and stored scenes with dangling references still parse', () => {
    const item = { id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', compositionId: 'ghost' };
    const scene = { ...emptyScene('room'), items: [item, { ...item, id: 'i2', compositionId: 'c1' }], compositions: [composition({ anchorItemId: 'gone', modules: [{ itemId: 'missing', moduleKey: 'seat' }] })] };
    expect(SceneDocumentSchema.parse(scene).items[0]!.compositionId).toBe('ghost');
    expect(ok(SceneDocumentSchema, { ...scene, compositions: Array.from({ length: 4 }, (_, i) => composition({ id: `c${i}` })) })).toBe(true);
    expect(ok(SceneDocumentSchema, { ...scene, compositions: Array.from({ length: 5 }, (_, i) => composition({ id: `c${i}` })) })).toBe(false);
    expect(SceneDocumentSchema.parse(emptyScene('room'))).not.toHaveProperty('compositions');
    expect(ok(PlacedItemSchema, { ...item, compositionId: '' })).toBe(false);
    expect(ok(PlacedItemSchema, { ...item, compositionId: 'x'.repeat(65) })).toBe(false);
  });
});
