import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import frozen from './__fixtures__/carsaf-frozen.json';
import { beddingFitMode, beddingLayerY, beddingSpot, beddingStackCap } from './bedding';
import { DRAPE_RULES_BY_VERSION, drapeDescribesBounds, drapedBeddingItemIds, type DrapeMeta } from './drape';
import { productDimsOf, type CurrentValidatedSource, type ProductDimsSource } from './productDims';
import {
  BEDDING_EXCLUSIVE_SLOTS,
  BEDDING_SLOTS,
  beddingLayerOf,
  beddingLayersDiffer,
  beddingSlotOf,
  beddingSlotsConflict,
} from './softHost';
import { validateScene, type Issue, type ProductDims } from './validation';

// 66-E E6b: slot kinds, the fitted sheet in the layer table, zero lift, pair exemption, rule row. The frozen data is a read-only copy
// (see the header of __fixtures__/carsaf-frozen.json).
const seed = frozen.carsafSeed;
const params = frozen.params24i;

describe('E6b: slot kinds (parity with the frozen carsaf data)', () => {
  it('matches the frozen slotKinds, except the blanket which 66-E section 9 turns into a throw', () => {
    const { battaniye, ...rest } = seed.slotKinds as Record<string, string>;
    for (const [leaf, kind] of Object.entries(rest)) expect(BEDDING_SLOTS[leaf], leaf).toBe(kind);
    expect(battaniye).toBe('top'); // the frozen file predates the catalogue correction
    expect(BEDDING_SLOTS.battaniye).toBe('throw');
  });
  it('lists pillows, the sheet, the two top covers and the throw; kirlent is a pillow', () => {
    expect(BEDDING_SLOTS).toEqual({
      yastik: 'pillow', kirlent: 'pillow', carsaf: 'sheet', 'yorgan-nevresim': 'top', 'yatak-ortusu': 'top', battaniye: 'throw',
    });
    expect(BEDDING_EXCLUSIVE_SLOTS).toEqual(['sheet', 'top']);
    expect(beddingSlotOf('kanepe')).toBeNull();
    expect(beddingSlotOf(undefined)).toBeNull();
    expect(beddingSlotOf('constructor')).toBeNull();
  });
  it('the frozen guest rule agrees: carsaf is a layer-0 sheet, matched by bed width, all its soft hosts list it', () => {
    const rule = seed.guestRules.carsaf;
    expect(rule.slotKind).toBe(BEDDING_SLOTS.carsaf);
    expect(rule.layer).toBe(beddingLayerOf('carsaf'));
    expect(rule.lift).toBe(false);
    expect(beddingFitMode('carsaf')).toBe('match');
    for (const host of Object.values(seed.softHosts)) expect(host.to.guests).toContain('carsaf');
  });
  it('slots conflict only inside an exclusive slot', () => {
    const c = (a: string, b: string) => beddingSlotsConflict({ categorySlug: a }, { categorySlug: b });
    expect(c('yorgan-nevresim', 'yatak-ortusu')).toBe(true);
    expect(c('yatak-ortusu', 'yorgan-nevresim')).toBe(true);
    expect(c('yorgan-nevresim', 'yorgan-nevresim')).toBe(true);
    expect(c('carsaf', 'carsaf')).toBe(true);
    expect(c('carsaf', 'yorgan-nevresim')).toBe(false);
    expect(c('yastik', 'yastik')).toBe(false);
    expect(c('kirlent', 'yastik')).toBe(false);
    expect(c('battaniye', 'battaniye')).toBe(false);
    expect(c('battaniye', 'yorgan-nevresim')).toBe(false);
    expect(c('kanepe', 'kanepe')).toBe(false);
  });
});

describe('E6b: carsaf in the layer table', () => {
  it('is layer 0 and exempt from overlap with duvet, bedspread, pillow and throw, but not with another sheet or a non-bedding item', () => {
    const d = (categorySlug: string) => ({ categorySlug });
    expect(beddingLayerOf('carsaf')).toBe(0);
    for (const other of ['yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye']) {
      expect(beddingLayersDiffer(d('carsaf'), d(other)), other).toBe(true);
      expect(beddingLayersDiffer(d(other), d('carsaf')), other).toBe(true);
    }
    expect(beddingLayersDiffer(d('carsaf'), d('carsaf'))).toBe(false);
    expect(beddingLayersDiffer(d('carsaf'), d('kanepe'))).toBe(false);
    // The 66-D pairs keep their answers.
    expect(beddingLayersDiffer(d('yorgan-nevresim'), d('yatak-ortusu'))).toBe(false);
    expect(beddingLayersDiffer(d('yorgan-nevresim'), d('yastik'))).toBe(true);
  });
  it('lifts nothing: a pillow or throw over a sheet rests at the seat plane; over a duvet it still lifts', () => {
    const fp = { cx: 0, cz: 0, width: 0.5, depth: 0.4, rotationY: 0 };
    const sheet = { footprint: { ...fp, width: 1.6, depth: 2.0 }, categorySlug: 'carsaf', height: 0.007, y: 0.4 };
    const duvet = { footprint: { ...fp, width: 1.6, depth: 1.5 }, categorySlug: 'yorgan-nevresim', height: 0.13, y: 0.4 };
    expect(beddingLayerY(0.4, { footprint: fp, categorySlug: 'yastik' }, [sheet])).toBe(0.4);
    expect(beddingLayerY(0.4, { footprint: fp, categorySlug: 'battaniye' }, [sheet])).toBe(0.4);
    expect(beddingLayerY(0.4, { footprint: fp, categorySlug: 'battaniye' }, [sheet, duvet])).toBeCloseTo(0.53, 12);
  });
  it('a sheet alone gives no stack allowance', () => {
    const sheetDims = { productId: 's', categorySlug: 'carsaf', anchorType: 'SURFACE', width: 1.614, depth: 2.014, height: 0.24, drape: { version: 4, side: 0, foot: 0, down: 0.233, refW: 1.6, refL: 2 } } as ProductDims;
    const item = { id: 's', anchor: 'SURFACE' } as PlacedItem;
    expect(beddingStackCap({ range: { max: 0.4 } }, [{ item, dims: sheetDims }])).toBe(0.4);
    expect(beddingStackCap({ range: { max: 0.4 } }, [{ item, dims: { ...sheetDims, categorySlug: 'yorgan-nevresim' } }])).toBeGreaterThan(0.4);
  });
});

describe('E6b: the carsaf rule row (params-24i.json: skin 0.007, down 0.233, margin 0.014, built to 0.235, bounds height 0.240)', () => {
  const rule = DRAPE_RULES_BY_VERSION[4]!['carsaf']!;
  const skin = 0.007, down = 0.233, height = 0.24;
  const bounds = (refW: number, refL: number) => ({ width: refW + params.supportMarginM, depth: refL + params.supportMarginM, height });
  const meta = (refW: number, refL: number, extra: Partial<DrapeMeta> = {}): DrapeMeta => ({ version: 4, side: 0, foot: 0, down, refW, refL, ...extra });
  it('mirrors the frozen numbers', () => {
    expect(params.builtForMattressM).toBe(0.235);
    expect(seed.guestRules.carsaf.skinM).toBe(skin);
    expect(rule).toEqual({ headOffsetM: seed.guestRules.carsaf.headOffsetM, supportMarginW: seed.guestRules.carsaf.supportMarginM.w, supportMarginL: seed.guestRules.carsaf.supportMarginM.l, zeroOverhang: true, heightAboveRest: { min: 0.005, max: 0.009 } });
  });
  it('accepts every width and rejects an overhang, a wrong size or a wrong skin', () => {
    for (const [w, l] of [[0.9, 1.9], [1.0, 2.0], [1.2, 2.0], [1.4, 1.9], [1.6, 2.0], [1.8, 2.0]] as const) {
      expect(drapeDescribesBounds(rule, bounds(w, l), meta(w, l)), String(w)).toBe(true);
      expect(drapeDescribesBounds(rule, bounds(w, l), meta(w, l, { side: 0.01 })), String(w)).toBe(false);
      expect(drapeDescribesBounds(rule, bounds(w, l), meta(w, l, { foot: 0.01 })), String(w)).toBe(false);
      expect(drapeDescribesBounds(rule, { ...bounds(w, l), width: w + 0.03 }, meta(w, l)), String(w)).toBe(false);
      expect(drapeDescribesBounds(rule, bounds(w, l), meta(w, l, { down: down - 0.004 })), String(w)).toBe(false); // 11 mm skin
      expect(drapeDescribesBounds(rule, bounds(w, l), meta(w, l, { down: down + 0.004 })), String(w)).toBe(false); // 3 mm skin
    }
    expect(drapeDescribesBounds(rule, bounds(1.6, 2.0), meta(1.6, 2.0, { down: down - 0.002 }))).toBe(true); // 9 mm, the edge
  });
  it('productDimsOf: draped with the flag on, a flat product with the flag off, flat for the wrong skin', () => {
    const b = bounds(1.6, 2.0);
    const cur = (d: DrapeMeta): CurrentValidatedSource => ({ id: 'a', version: 1, glbUrl: 'x', boundsWidth: b.width, boundsDepth: b.depth, boundsHeight: b.height, drape: d, fold: null });
    const src = (d: DrapeMeta, on: boolean): ProductDimsSource => ({ id: 'sheet', width: 1.6, depth: 2, height: 0.3, anchorType: 'SURFACE', categorySlug: 'carsaf', asset: cur(d), currentValidatedAsset: cur(d), drapeEnabled: on });
    expect(productDimsOf(src(meta(1.6, 2.0), true)).drape).toEqual(meta(1.6, 2.0));
    const off = productDimsOf(src(meta(1.6, 2.0), false));
    expect(off).not.toHaveProperty('drape');
    expect(off.width).toBe(b.width);
    expect(productDimsOf(src(meta(1.6, 2.0, { down: 0.2 }), true))).not.toHaveProperty('drape');
  });
});

describe('E6b: the sheet on a bed (validation, drapedBeddingItemIds)', () => {
  const H = 0.46, seat = 0.9 * H;
  const bed: ProductDims = { productId: 'bed', width: 1.65, depth: 2.04, height: H, anchorType: 'FLOOR', categorySlug: 'yatak', carriesItems: false, softHostGuests: ['carsaf', 'yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye'], softHostSeatFraction: 0.45 };
  const sheet: ProductDims = { productId: 'sheet', categorySlug: 'carsaf', anchorType: 'SURFACE', width: 1.614, depth: 2.014, height: 0.24, drape: { version: 4, side: 0, foot: 0, down: 0.233, refW: 1.6, refL: 2 } };
  const duvet: ProductDims = { productId: 'duvet', categorySlug: 'yorgan-nevresim', anchorType: 'SURFACE', width: 2.029, depth: 1.6275, height: 0.226, drape: { version: 4, side: 0.202, foot: 0.167, down: 0.0966, refW: 1.6, refL: 2 } };
  const pillow: ProductDims = { productId: 'pillow', categorySlug: 'yastik', anchorType: 'SURFACE', width: 0.5, depth: 0.3, height: 0.12 };
  const room: RoomDocument = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6), ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] } as unknown as RoomDocument;
  const scene = (items: PlacedItem[]): SceneDocument => ({ schemaVersion: 1, roomId: 'r', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null } }) as unknown as SceneDocument;
  const host: PlacedItem = { id: 'bed-1', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 }, rotationY: 0, origin: 'MANUAL' };
  const at = (id: string, productId: string, dims: ProductDims): PlacedItem => {
    const probe: PlacedItem = { id, productId, variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'bed-1', position: { x: 0, y: 0, z: 0 }, rotationY: 0, origin: 'MANUAL' };
    const spot = beddingSpot(host, bed, probe, dims, room.floorPolygon)!;
    return { ...probe, position: spot.position, rotationY: spot.rotationY };
  };
  const overlaps = (issues: readonly Issue[]) => issues.filter((i) => i.code === 'ITEM_OVERLAP').map((i) => i.severity);
  const blocks = (issues: readonly Issue[]) => issues.filter((i) => i.severity === 'BLOCK');
  const products = new Map<string, ProductDims>([['bed', bed], ['sheet', sheet], ['duvet', duvet], ['pillow', pillow]]);

  it('the sheet sits at seat - down and validates clean', () => {
    const s = at('s1', 'sheet', sheet);
    expect(s.position.y).toBeCloseTo(seat - 0.233, 12);
    expect(blocks(validateScene(room, scene([host, s]), products, {}).issues)).toEqual([]);
    expect([...drapedBeddingItemIds(scene([host, s]) as never, products)]).toEqual(['s1']);
  });
  it('sheet with duvet, and a pillow resting on the seat plane over the sheet: no overlap, no block', () => {
    const s = at('s1', 'sheet', sheet), d = at('d1', 'duvet', duvet), p = { ...at('p1', 'pillow', pillow) };
    expect(p.position.y).toBeCloseTo(seat, 12); // zero lift
    const r = validateScene(room, scene([host, s, d, p]), products, {});
    expect(overlaps(r.issues)).toEqual([]);
    expect(blocks(r.issues)).toEqual([]);
  });
  it('a second sheet on one bed is an ITEM_OVERLAP WARNING, never a BLOCK', () => {
    const r = validateScene(room, scene([host, at('s1', 'sheet', sheet), at('s2', 'sheet', sheet)]), products, {});
    expect(overlaps(r.issues)).toEqual(['WARNING']);
    expect(blocks(r.issues)).toEqual([]);
  });
});
