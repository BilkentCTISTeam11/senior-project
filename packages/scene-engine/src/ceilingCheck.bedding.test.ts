/** Task 66-D (review fix): the load-time guest re-support keeps the bedding layer lift; every other guest re-seats as before. */
import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { resupportGuests } from './ceilingCheck';
import { relevelUnderZoneChange } from './designZoneEdit';
import { beddingSpot, beddingStackCap } from './bedding';
import { type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6), ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const LEAVES = ['yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye'];
const dims = new Map<string, ProductDims>([
  ['bed', { productId: 'bed', width: 1.64, depth: 2.05, height: 1.1, anchorType: 'FLOOR', categorySlug: 'yatak', softHostGuests: LEAVES, softHostSeatFraction: 0.45 }],
  ['spread', { productId: 'spread', width: 1.65, depth: 1.9, height: 0.012, anchorType: 'SURFACE', categorySlug: 'yatak-ortusu' }],
  ['duvet', { productId: 'duvet', width: 1.65, depth: 1.32, height: 0.05, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim' }],
  ['pillow', { productId: 'pillow', width: 0.7, depth: 0.5, height: 0.13, anchorType: 'SURFACE', categorySlug: 'yastik' }],
  ['throw', { productId: 'throw', width: 0.65, depth: 0.45, height: 0.05, anchorType: 'SURFACE', categorySlug: 'battaniye' }],
  ['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.85, anchorType: 'FLOOR', categorySlug: 'kanepe', softHostGuests: ['kirlent'], softHostSeatFraction: 0.45 }],
  ['cushion', { productId: 'cushion', width: 0.4, depth: 0.15, height: 0.4, anchorType: 'SURFACE', categorySlug: 'kirlent' }],
  ['table', { productId: 'table', width: 1, depth: 1, height: 0.75, anchorType: 'FLOOR', carriesItems: true }],
  ['vase', { productId: 'vase', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
]);
const item = (id: string, productId: string, x: number, y: number, z: number, parentItemId?: string): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: dims.get(productId)!.anchorType, origin: 'MANUAL', ...(parentItemId ? { parentItemId } : {}) }) as PlacedItem;
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
const yOf = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position.y;

const SEAT = 1.1 * 0.45;
/** A bed with a spread, a pillow lifted over the spread, a duvet-covered second bed with a throw over it. */
const dressed = () =>
  scene([
    item('bed', 'bed', 3, 0, 3),
    item('spread', 'spread', 3, SEAT, 3.0, 'bed'),
    item('pillow', 'pillow', 3, SEAT + 0.012, 2.3, 'bed'),
    item('bed2', 'bed', 1, 0, 1),
    item('duvet', 'duvet', 1, SEAT, 1.0, 'bed2'),
    item('throw', 'throw', 1, SEAT + 0.05, 1.0, 'bed2'),
  ]);

describe('resupportGuests keeps the bedding layer lift (66-D)', () => {
  it('a saved scene with a pillow over a bedspread and a throw over a duvet comes back unchanged (same object)', () => {
    const s = dressed();
    expect(resupportGuests(room, s, dims)).toBe(s);
  });

  it('a pillow over a throw over a duvet stacks and keeps its y', () => {
    const s = scene([
      item('bed', 'bed', 3, 0, 3), item('duvet', 'duvet', 3, SEAT, 3, 'bed'),
      item('throw', 'throw', 3, SEAT + 0.05, 3, 'bed'), item('pillow', 'pillow', 3, SEAT + 0.1, 3, 'bed'),
    ]);
    expect(resupportGuests(room, s, dims)).toBe(s);
  });

  it('a flat guest off the seat by more than the tolerance is still re-seated', () => {
    const s = scene([item('bed', 'bed', 3, 0, 3), item('pillow', 'pillow', 3, 0.9, 3, 'bed'), item('spread', 'spread', 3, 0.1, 3, 'bed')]);
    const out = resupportGuests(room, s, dims);
    expect(yOf(out, 'spread')).toBeCloseTo(SEAT, 6);
    expect(yOf(out, 'pillow')).toBeCloseTo(SEAT + 0.012, 6); // off the seat AND over the spread: the layered seat, not the flat one
  });

  it('a pillow with no lower layer under it sinks to the seat plane as before', () => {
    const s = scene([item('bed', 'bed', 3, 0, 3), item('pillow', 'pillow', 3, 0.9, 3, 'bed')]);
    expect(yOf(resupportGuests(room, s, dims), 'pillow')).toBeCloseTo(SEAT, 6);
  });

  it('non-bedding guests re-seat exactly as before (kirlent on a sofa, a vase on a table)', () => {
    const s = scene([
      item('sofa', 'sofa', 2, 0, 2), item('cushion', 'cushion', 2, 0.1, 2, 'sofa'),
      item('table', 'table', 4, 0, 4), item('vase', 'vase', 4, 0.2, 4, 'table'),
    ]);
    const out = resupportGuests(room, s, dims);
    expect(yOf(out, 'cushion')).toBeCloseTo(0.85 * 0.45, 6);
    expect(yOf(out, 'vase')).toBeCloseTo(0.75, 6);
    const fitting = scene([s.items[0]!, { ...s.items[1]!, position: { x: 2, y: 0.85 * 0.45, z: 2 } }]);
    expect(resupportGuests(room, fitting, dims)).toBe(fitting);
  });
});

describe('relevelUnderZoneChange keeps the bedding layer lift (66-D)', () => {
  it('the pillow follows its bed onto a new rise and stays on the bedspread', () => {
    const before: SceneDocument = { ...dressed() };
    const rise = { id: 'r', kind: 'FLOOR_ZONE', polygon: [[2, 2], [4.5, 2], [4.5, 4.5], [2, 4.5]], elevation: 0.15, finish: { key: 'floor/x' } };
    const after = { ...before, designZones: [rise] } as unknown as SceneDocument;
    const out = relevelUnderZoneChange(room, before, after, { dims });
    expect(yOf(out.scene, 'bed')).toBeCloseTo(0.15, 6);
    expect(yOf(out.scene, 'spread')).toBeCloseTo(0.15 + SEAT, 6);
    expect(yOf(out.scene, 'pillow')).toBeCloseTo(0.15 + SEAT + 0.012, 6);
    expect(yOf(out.scene, 'throw')).toBe(SEAT + 0.05); // the other bed did not move
  });
});

describe('resupportGuests over a draped duvet on a low bed (66-E review: same cap as the editor)', () => {
  const low = new Map<string, ProductDims>([
    ['bed', { productId: 'bed', width: 1.65, depth: 2.04, height: 0.46, anchorType: 'FLOOR', categorySlug: 'yatak', softHostGuests: LEAVES, softHostSeatFraction: 0.45 }],
    ['duvet', {
      productId: 'duvet', width: 2.029, depth: 1.625, height: 0.226, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim',
      drape: { version: 4, side: 0.202, foot: 0.167, down: 0.0966, refW: 1.6, refL: 2.0 },
    }],
    ['pillow', { productId: 'pillow', width: 0.7, depth: 0.5, height: 0.13, anchorType: 'SURFACE', categorySlug: 'yastik' }],
  ]);
  const seat = 0.9 * 0.46;
  const host = { id: 'bed', productId: 'bed', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' } as PlacedItem;
  const probe = { id: 'duvet', productId: 'duvet', variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'SURFACE', parentItemId: 'bed', origin: 'MANUAL' } as PlacedItem;
  it('seats a pillow on the top of the draped duvet (seat + height - down), above the plain seat range, as the editor does', () => {
    const spot = beddingSpot(host, low.get('bed')!, probe, low.get('duvet')!, room.floorPolygon)!;
    const duvet = { ...probe, position: spot.position, rotationY: spot.rotationY };
    const pillow = { ...duvet, id: 'pillow', productId: 'pillow', position: { x: spot.position.x, y: 0.9, z: spot.position.z } } as PlacedItem;
    const s = scene([host, duvet, pillow]);
    const out = resupportGuests(room, s, low);
    const top = seat - 0.0966 + 0.226;
    expect(top).toBeGreaterThan(0.95 * 0.46); // above the seat range: the allowance is what admits it
    expect(yOf(out, 'pillow')).toBeCloseTo(top, 6);
    expect(beddingStackCap({ range: { max: 0.95 * 0.46 } }, [{ item: duvet, dims: low.get('duvet')! }])).toBeCloseTo(0.95 * 0.46 + 0.25, 12);
  });
});
