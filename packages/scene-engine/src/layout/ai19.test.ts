import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import type { ProductDims } from '../validation';
import { groupCohesion } from './cohesion';
import { PAIR_OFFSETS, preferredFacingAngle } from './effective';
import type { LayoutRelations } from './relations';
import { angleError } from './scoring';
import { reseatedSeats, solveLayout } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-19: square, architect-like layouts. Synthetic rooms. */

const roomOf = (width: number, depth: number): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings: [],
    floorPolygon: [[0, 0], [width, 0], [width, depth], [0, depth]],
  });
const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims => ({
  productId, categorySlug, width, depth, height, anchorType: 'FLOOR',
});
const request = (itemId: string, productId: string): LayoutRequest => ({ itemId, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
const PRODUCTS = [
  product('sofa', 'kanepe', 2.2, 0.9, 0.8),
  product('tv', 'tv-unitesi', 1.8, 0.45, 0.5),
  product('dt', 'yemek-masasi', 1.6, 0.9, 0.75),
  product('ct', 'sehpa', 1.0, 0.6, 0.4),
  product('arm', 'berjer', 0.8, 0.8, 0.9),
  product('chair', 'sandalye', 0.45, 0.5, 0.9),
  product('stool', 'bar-taburesi', 0.4, 0.4, 0.75),
  product('lamp', 'lambader', 0.35, 0.35, 1.6),
];
/** `ids`: item id, or `id:productId`. */
const inputOf = (room: RoomDocument, ids: string[], items: LayoutRelations['items'], zones: LayoutRelations['zones'] = []): LayoutInput => ({
  room,
  scene: emptyScene('ai19'),
  products: new Map(PRODUCTS.map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: ids.map((id) => {
    const [itemId, productId] = id.split(':');
    return request(itemId!, productId ?? itemId!);
  }),
  relations: { items, zones },
});
const at = (r: LayoutResult, id: string) => r.scene.items.find((i) => i.id === id)!;
const deg = (rad: number) => (rad * 180) / Math.PI;
/** Degrees an item is off the nearest quarter turn of `reference` (0 = square to it). */
const offSquare = (input: LayoutInput, item: PlacedItem, reference = 0) => {
  const a = placedItemRotationY(item, input.room.floorPolygon) - reference;
  return deg(Math.abs(Math.atan2(Math.sin(a * 4), Math.cos(a * 4))) / 4);
};

describe('AI-19 A: preferredFacingAngle', () => {
  const table: PlacedItem = { id: 'dt', productId: 'dt', variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x: 3, y: 0, z: 3 }, rotationY: 0 };
  const base = inputOf(roomOf(6, 6), [], []);
  const scene = { ...emptyScene('ai19'), items: [table] };
  const chair = PRODUCTS.find((p) => p.productId === 'chair')!;
  const pair = { rule: 'seat' as const, target: 'dt', offsetM: PAIR_OFFSETS.tuck };

  it('a seat on a long side looks across the table, an end seat along it, whatever its offset along the side', () => {
    // Front long side (+Z) at x offsets 0, 0.3 (half pitch), 0.6: always facing -Z (rotation π), never the centre diagonal.
    for (const dx of [0, 0.3, 0.6]) {
      const angle = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3 + dx, 3 + 0.45 + 0.1])!;
      expect(angleError(angle, Math.PI)).toBeLessThan(1e-9);
    }
    const back = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3.3, 3 - 0.55])!;
    expect(angleError(back, 0)).toBeLessThan(1e-9);
    const end = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3 + 0.9, 3.1])!;
    expect(angleError(end, -Math.PI / 2)).toBeLessThan(1e-9);
  });

  it('turns with a rotated table, and is the exact centre angle without a seat/ring pair or for another target', () => {
    const rotated = { ...scene, items: [{ ...table, rotationY: Math.PI / 6 }] };
    const front: [number, number] = [3 + Math.sin(Math.PI / 6) * 0.55, 3 + Math.cos(Math.PI / 6) * 0.55];
    expect(angleError(preferredFacingAngle(base, rotated, { facing: 'dt', pair }, chair, front)!, Math.PI / 6 + Math.PI)).toBeLessThan(1e-9);
    const point: [number, number] = [3.6, 3.55];
    const exact = Math.atan2(3 - point[0], 3 - point[1]);
    expect(preferredFacingAngle(base, scene, { facing: 'dt' }, chair, point)).toBeCloseTo(exact, 12);
    expect(preferredFacingAngle(base, scene, { facing: 'dt', pair: { ...pair, rule: 'front' } }, chair, point)).toBeCloseTo(exact, 12);
    expect(preferredFacingAngle(base, scene, { facing: 'missing', pair }, chair, point)).toBeUndefined();
  });

  it('a corner tie goes to the long side', () => {
    // Equidistant from the front side's end and the right end's corner region: the long (front) side wins.
    const corner: [number, number] = [3 + 0.8 + 0.3, 3 + 0.45 + 0.3];
    expect(angleError(preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, corner)!, Math.PI)).toBeLessThan(1e-9);
  });
});

describe('AI-19 A: dining chairs are square to the table', () => {
  const chairs = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'];
  const dining = () =>
    inputOf(
      roomOf(6, 5),
      ['dt', ...chairs.map((c) => `${c}:chair`)],
      [{ item: 'dt' }, ...chairs.map((c) => ({ item: c, facing: 'dt' }))],
    );

  it('every placed chair is within 5° of square to the table, and cohesion counts them all', () => {
    const input = dining();
    const result = solveLayout(input);
    const table = at(result, 'dt');
    const tableRot = placedItemRotationY(table, input.room.floorPolygon);
    const placed = chairs.filter((c) => result.scene.items.some((i) => i.id === c));
    expect(placed.length).toBeGreaterThanOrEqual(6);
    for (const c of placed) expect(offSquare(input, at(result, c), tableRot)).toBeLessThanOrEqual(5);
    const cohesion = groupCohesion(input, result.scene, (input.relations as LayoutRelations).items);
    expect(cohesion.satisfied).toBe(cohesion.predicates);
  });
});

describe('AI-19 A: the reseat fallback is not vetoed by the re-seated seats\' own drift', () => {
  it('c34|3 (e10e-hs capture, every request essential): square re-seated chairs no longer cost the wardrobe', () => {
    // Before the exemption: the re-seated winner's square chairs drifted less from their model `beside` points than the
    // fallback's chair row, so `pinnedDrift` vetoed the fallback and the essential wardrobe was lost (5 -> 4 placed).
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'ai19-c34-e10e.json'), 'utf8'));
    const input: LayoutInput = { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
    expect(reseatedSeats(input)).toBe(2);
    const result = solveLayout(input);
    const wardrobe = input.requests.find((r) => input.products.get(r.productId)?.categorySlug === 'gardirop')!.itemId;
    expect(result.placed.some((i) => i.id === wardrobe)).toBe(true);
    expect(result.search.reseatFallback).toBe('kept');
    expect(result.validation.ok).toBe(true);
  });
});
