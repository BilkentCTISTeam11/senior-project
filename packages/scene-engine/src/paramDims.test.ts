import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type ProductParamSpec,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { effectiveProduct, itemDims } from './itemDims';
import { lightBudget, resolveFixtureLights, type FixtureDims } from './lighting';
import { paramDimsOfProduct, quantiseParam } from './paramQuant';
import { itemParamsBaselineOf, paramSpecIssues } from './paramValidation';
import { productDimsOf } from './productDims';
import { validateScene, type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const kit = {
  capStartLen: 0.05, sliceLen: 0.08, capEndLen: 0.05,
  nodes: ['CapStart', 'Middle', 'CapEnd'] as ('CapStart' | 'Middle' | 'CapEnd')[],
  triangles: { capStart: 10, middle: 30, capEnd: 10 }, uniformCrossSection: false,
};
const scaleSpec: ProductParamSpec = {
  axes: [{ axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' }],
  openEnabled: false, priceUnit: 'METRE', basePrice: 0, minBillable: 0, maxSlices: 64, hostKinds: ['WALL'], kit: null, revision: 1,
};
// Radiator: caps 0.10 + n * 0.08, n in 4..12 (0.42 .. 1.06), default n = 8 (0.74).
const repeatSpec: ProductParamSpec = {
  axes: [{ axis: 'width', min: 0.42, max: 1.06, step: 0.08, default: 0.74, mode: 'REPEAT' }],
  openEnabled: true, priceUnit: 'SLICE', basePrice: 120, minBillable: 0, maxSlices: 10, hostKinds: ['OPENING'], kit, revision: 2,
};
const source = (id: string, spec: ProductParamSpec | null, extra: object = {}) => ({
  id, width: spec?.axes[0]?.default ?? 0.6, depth: 0.05, height: 0.6, anchorType: 'WALL' as const, paramSpec: spec, ...extra,
});
const strip = productDimsOf(source('strip', scaleSpec, { fixtureType: 'LINEAR', anchorType: 'CEILING', depth: 0.03, height: 0.03 }));
const radiator = productDimsOf(source('rad', repeatSpec));
const plain = productDimsOf(source('plain', null));
const dims = new Map<string, ProductDims>([['strip', strip], ['rad', radiator], ['plain', plain]]);
const item = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 3, y: 1, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('room'), items });

describe('CV2-16e0b productDimsOf carries the spec', () => {
  it('an ordinary product has no param keys at all', () => {
    expect(Object.keys(plain).some((k) => k === 'paramAxes' || k === 'kit' || k === 'paramMeta')).toBe(false);
    expect(productDimsOf({ ...source('plain', null), paramSpec: undefined })).toEqual(plain);
  });
  it('a product with a spec carries axes, kit and meta', () => {
    expect(radiator.paramAxes).toEqual(repeatSpec.axes);
    expect(radiator.kit).toEqual(kit);
    expect(radiator.paramMeta).toEqual({ openEnabled: true, hostKinds: ['OPENING'], maxSlices: 10, revision: 2 });
    expect(paramDimsOfProduct({ paramSpec: repeatSpec })).toEqual(paramDimsOfProduct(radiator));
  });
});

describe('CV2-16e0b quantiseParam', () => {
  const [sAxis] = scaleSpec.axes;
  const [rAxis] = repeatSpec.axes;
  it('SCALE snaps to the step grid and clamps to the range', () => {
    expect(quantiseParam(sAxis!, null, 64, 1.234)).toMatchObject({ value: 1.23, snapped: true, clamped: false, n: null });
    expect(quantiseParam(sAxis!, null, 64, 2)).toMatchObject({ value: 2, snapped: false, clamped: false });
    expect(quantiseParam(sAxis!, null, 64, 0.2)).toMatchObject({ value: 0.5, clamped: true });
    expect(quantiseParam(sAxis!, null, 64, 9)).toMatchObject({ value: 5, clamped: true });
  });
  it('REPEAT counts whole slices: min, default and max', () => {
    expect(quantiseParam(rAxis!, kit, 10, 0.42)).toMatchObject({ n: 4, value: 0.42, clamped: false, snapped: false });
    expect(quantiseParam(rAxis!, kit, 10, 0.74)).toMatchObject({ n: 8, value: 0.74 });
  });
  it('REPEAT is capped by the product slice cap and the range', () => {
    expect(quantiseParam(rAxis!, kit, 10, 1.06)).toMatchObject({ n: 10, value: 0.9, clamped: true });
    expect(quantiseParam(rAxis!, kit, 64, 1.06)).toMatchObject({ n: 12, value: 1.06, clamped: false });
    expect(quantiseParam(rAxis!, kit, 64, 0.1)).toMatchObject({ n: 4, value: 0.42, clamped: true });
    expect(quantiseParam(rAxis!, kit, 64, 0.78)).toMatchObject({ n: 9, value: 0.82, snapped: true });
  });
  it('REPEAT with a slice cap below the minimum count pins to the cap, clamped', () => {
    for (const asked of [0.2, 0.42, 0.74, 1.06])
      expect(quantiseParam(rAxis!, kit, 3, asked)).toMatchObject({ n: 3, value: 0.34, clamped: true });
  });
  it('REPEAT without a kit falls back to the step grid', () => {
    expect(quantiseParam(rAxis!, null, 64, 0.5)).toMatchObject({ value: 0.5, n: null, snapped: false });
  });
});

describe('CV2-16e0b itemDims / effectiveProduct params branch', () => {
  it('no params or no stretch value: the very same object (byte-identical)', () => {
    expect(itemDims(item('a', 'strip'), dims)).toBe(strip);
    expect(itemDims(item('a', 'strip', { params: {} }), dims)).toBe(strip);
    expect(itemDims(item('a', 'rad', { params: { open: 0.5 } }), dims)).toBe(radiator);
    expect(itemDims(item('a', 'plain', { params: { width: 2 } }), dims)).toBe(plain);
  });
  it('substitutes the stretched length, keeps the other axes, nulls the height map', () => {
    const d = itemDims(item('a', 'strip', { params: { width: 3.004 } }), dims)!;
    expect(d).toMatchObject({ width: 3, depth: 0.03, height: 0.03, heightMap: null });
    const r = itemDims(item('a', 'rad', { params: { width: 0.9 } }), dims)!;
    expect(r.width).toBeCloseTo(0.9);
  });
  it('clamps to the range', () => {
    expect(itemDims(item('a', 'strip', { params: { width: 99 } }), dims)!.width).toBe(5);
    expect(itemDims(item('a', 'strip', { params: { width: 0.01 } }), dims)!.width).toBe(0.5);
  });
  it('config wins (they are exclusive; the config size is used)', () => {
    const cfg = { templateRev: 1, width: 0.6, height: 0.7, depth: 0.5, options: {} };
    expect(itemDims(item('a', 'strip', { params: { width: 3 }, config: cfg }), dims)).toMatchObject({ width: 0.6, depth: 0.5, height: 0.7 });
  });
  it('effectiveProduct: same object without a stretch; stretched copy for an editor product', () => {
    const editorProduct = { ...source('strip', scaleSpec), asset: { glbUrl: 'x.glb', boundsWidth: 1, boundsDepth: 0.03, boundsHeight: 0.03 } };
    expect(effectiveProduct(item('a', 'strip'), editorProduct)).toBe(editorProduct);
    const eff = effectiveProduct(item('a', 'strip', { params: { width: 2.5 } }), editorProduct);
    expect(eff).toMatchObject({ width: 2.5, depth: 0.03, height: 0.03, asset: { boundsWidth: null, boundsDepth: null, boundsHeight: null } });
    expect(effectiveProduct(item('a', 'plain', { params: { width: 2.5 } }), source('plain', null))).toMatchObject({ width: 0.6 });
  });
});

describe('CV2-16e0b paramSpecIssues', () => {
  const codes = (items: PlacedItem[], baseline?: Parameters<typeof paramSpecIssues>[2]) =>
    paramSpecIssues(scene(items), dims, baseline).map((i) => `${i.code}:${i.severity}`);
  it('nothing for an old scene', () => {
    expect(codes([item('a', 'plain'), item('b', 'strip')])).toEqual([]);
  });
  it('PARAM_NOT_ALLOWED: no spec, other axis, open without openEnabled', () => {
    expect(codes([item('a', 'plain', { params: { width: 1 } })])).toEqual(['PARAM_NOT_ALLOWED:BLOCK']);
    expect(codes([item('a', 'plain', { host: { kind: 'WALL', wallIndex: 0, from: 0, to: 1 } })])).toEqual(['PARAM_NOT_ALLOWED:BLOCK']);
    expect(codes([item('a', 'strip', { params: { depth: 0.1 } })])).toEqual(['PARAM_NOT_ALLOWED:BLOCK']);
    expect(codes([item('a', 'strip', { params: { open: 0.5 } })])).toEqual(['PARAM_NOT_ALLOWED:BLOCK']);
    expect(codes([item('a', 'rad', { params: { open: 0.5 } })])).toEqual([]);
  });
  it('PARAM_NOT_ALLOWED kept as stored only warns (the catalogue moved under a saved design)', () => {
    const kept = item('a', 'plain', { params: { width: 1 } });
    expect(codes([kept], itemParamsBaselineOf(scene([kept])))).toEqual(['PARAM_NOT_ALLOWED:WARNING']);
    const keptHost = item('a', 'plain', { host: { kind: 'WALL', wallIndex: 0, from: 0, to: 1 } });
    expect(codes([keptHost], itemParamsBaselineOf(scene([keptHost])))).toEqual(['PARAM_NOT_ALLOWED:WARNING']);
    const open = item('a', 'strip', { params: { open: 1 } });
    expect(codes([open], itemParamsBaselineOf(scene([open])))).toEqual(['PARAM_NOT_ALLOWED:WARNING']);
  });
  it('PARAM_OUT_OF_RANGE is a BLOCK when new or changed, a WARNING when kept as stored', () => {
    const over = item('a', 'strip', { params: { width: 9 } });
    expect(codes([over])).toEqual(['PARAM_OUT_OF_RANGE:BLOCK']);
    expect(codes([over], itemParamsBaselineOf(scene([over])))).toEqual(['PARAM_OUT_OF_RANGE:WARNING']);
    expect(codes([over], itemParamsBaselineOf(scene([item('a', 'strip', { params: { width: 8 } })])))).toEqual(['PARAM_OUT_OF_RANGE:BLOCK']);
  });
  it('PARAM_OFF_STEP is a WARNING; a REPEAT slice cap overflow is out of range', () => {
    expect(codes([item('a', 'strip', { params: { width: 1.234 } })])).toEqual(['PARAM_OFF_STEP:WARNING']);
    expect(codes([item('a', 'rad', { params: { width: 0.78 } })])).toEqual(['PARAM_OFF_STEP:WARNING']);
    expect(codes([item('a', 'rad', { params: { width: 1.06 } })])).toEqual(['PARAM_OUT_OF_RANGE:BLOCK']);
  });
  it('HOST_KIND_NOT_ALLOWED follows the spec host kinds', () => {
    expect(codes([item('a', 'strip', { host: { kind: 'WALL', wallIndex: 0, from: 0, to: 1 } })])).toEqual([]);
    expect(codes([item('a', 'strip', { host: { kind: 'RAIL', railId: 'r' } })])).toEqual(['HOST_KIND_NOT_ALLOWED:BLOCK']);
    const stale = item('a', 'strip', { host: { kind: 'RAIL', railId: 'r' } });
    expect(codes([stale], itemParamsBaselineOf(scene([stale])))).toEqual(['HOST_KIND_NOT_ALLOWED:WARNING']);
  });
  it('validateScene reports them and leaves old scenes untouched', () => {
    const bad = validateScene(room, scene([item('a', 'strip', { params: { width: 9 }, anchor: 'FLOOR' })]), dims, { skipWalkway: true });
    expect(bad.issues.map((i) => i.code)).toContain('PARAM_OUT_OF_RANGE');
    const old = validateScene(room, scene([item('a', 'plain')]), dims, { skipWalkway: true });
    expect(old.issues.map((i) => i.code).filter((c) => /PARAM|HOST/.test(c))).toEqual([]);
  });
  it('the stretched size reaches the footprint check (a long strip leaves the room)', () => {
    const wide = item('a', 'strip', { params: { width: 5 }, position: { x: 5.5, y: 0, z: 3 } });
    const issues = validateScene(room, scene([wide]), dims, { skipWalkway: true }).issues.map((i) => i.code);
    expect(issues).toContain('ROOM_BOUNDARY');
    expect(validateScene(room, scene([{ ...wide, params: { width: 1 } }]), dims, { skipWalkway: true }).issues.map((i) => i.code)).not.toContain('ROOM_BOUNDARY');
  });
});

describe('CV2-16e0b lighting: a stretched LINEAR strip changes its light count (spec 3.5, 5)', () => {
  const fixtureMap = new Map<string, FixtureDims>([
    ['strip', {
      productId: 'strip', fixtureType: 'LINEAR', width: strip.width, depth: strip.depth, height: strip.height, anchorType: 'CEILING',
      paramAxes: strip.paramAxes, kit: strip.kit ?? null, paramMeta: strip.paramMeta,
    }],
    ['led', { productId: 'led', fixtureType: 'LED_STRIP', width: 1, depth: 0.03, height: 0.03, anchorType: 'CEILING' }],
  ]);
  const lightsFor = (items: PlacedItem[]) =>
    resolveFixtureLights({
      room,
      scene: { ...scene(items), lighting: { preset: 'DAYLIGHT', fixtureItemId: null } as SceneDocument['lighting'] },
      fixtures: fixtureMap,
      defaults: { color: '#fff2d6', intensity: 10 },
      budget: lightBudget('desktop'),
    });
  const ceil = (id: string, productId: string, params?: PlacedItem['params']): PlacedItem =>
    item(id, productId, { anchor: 'CEILING', position: { x: 3, y: 2.68, z: 3 }, ...(params ? { params } : {}) });
  it('0.5 m gives one light, 3 m gives two; the default (1 m) gives one', () => {
    expect(lightsFor([ceil('s', 'strip', { width: 0.5 })]).filter((l) => l.itemId === 's')).toHaveLength(1);
    expect(lightsFor([ceil('s', 'strip', { width: 3 })]).filter((l) => l.itemId === 's')).toHaveLength(2);
    expect(lightsFor([ceil('s', 'strip')]).filter((l) => l.itemId === 's')).toHaveLength(1);
  });
  it('LED_STRIP lighting is unchanged by params (not split)', () => {
    expect(lightsFor([ceil('l', 'led', { width: 3 })]).filter((l) => l.itemId === 'l').length).toBe(1);
  });
});
