import { describe, expect, it } from 'vitest';
import type { ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { emptyScene } from '@keyif/scene-schema';
import { World } from './__fixtures__/world';
import { guardFloorLamps } from './lamp-guard';
import { filterBySizeEnvelope, SIZE_ENVELOPES } from './room-core';

const world = new World();
const room: RoomDocument = { ...world.room, floorPolygon: [[0, 0], [5.4, 0], [5.4, 4.2], [0, 4.2]], openings: [], structures: [] } as RoomDocument;
const dim = (id: string, slug: string, w: number, d: number, h: number, fixtureType = 'NONE'): [string, ProductDims] =>
  [id, { productId: id, categorySlug: slug, fixtureType, width: w, depth: d, height: h, anchorType: 'FLOOR' } as unknown as ProductDims];
const dims = new Map<string, ProductDims>([
  dim('sofa', 'kanepe', 2.4, 0.95, 0.85), dim('table', 'sehpa', 1.1, 0.6, 0.4), dim('tv', 'tv-unitesi', 1.6, 0.4, 0.5), dim('lamp', 'lambader', 0.4, 0.4, 1.6, 'FLOOR_LAMP'), dim('rug', 'hali', 3, 2, 0.02),
]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI',
}) as unknown as PlacedItem;
const sceneOf = (items: PlacedItem[]) => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items }) as SceneDocument;
const CREATED = new Set(['s7']);
const layout = (lamp: PlacedItem) => sceneOf([item('s1', 'sofa', 1.39, 2.1, Math.PI / 2), item('s2', 'table', 3.47, 2.1, Math.PI / 2), item('s5', 'rug', 3.37, 2.15), item('s3', 'tv', 5.17, 2.1, -Math.PI / 2), lamp]);

describe('RD-4 floor lamp guard (the traced layout: lamp at 3.78, 2.94 in the middle of the rug)', () => {
  it('moves a stranded lamp beside the sofa, clear of every other floor item', () => {
    const out = guardFloorLamps(layout(item('s7', 'lamp', 3.78, 2.94)), room, dims, CREATED);
    expect(out.moved).toBe(1);
    const lamp = out.scene.items.find((i) => i.id === 's7')!;
    expect(Math.hypot(lamp.position.x - 1.39, lamp.position.z - 2.1)).toBeLessThan(1.9);
    expect(lamp.position.x).toBeLessThan(2.4);
    expect(lamp.position.z === 2.1).toBe(false);
  });
  it('leaves a lamp beside seating or near a wall alone', () => {
    expect(guardFloorLamps(layout(item('s7', 'lamp', 1.39, 3.45)), room, dims, CREATED).moved).toBe(0);
    expect(guardFloorLamps(layout(item('s7', 'lamp', 3.8, 4.0)), room, dims, CREATED).moved).toBe(0);
  });
  it('falls back to the corner nearest the seating when both sides of the sofa are taken, and leaves the lamp when nothing fits', () => {
    const blocked = sceneOf([
      item('s1', 'sofa', 1.39, 2.1, Math.PI / 2), item('b1', 'table', 1.39, 3.45), item('b2', 'table', 1.39, 0.75), item('s7', 'lamp', 3.78, 2.94),
    ]);
    const out = guardFloorLamps(blocked, room, dims, CREATED);
    expect(out.moved).toBe(1);
    const lamp = out.scene.items.find((i) => i.id === 's7')!;
    expect([lamp.position.x < 0.5 || lamp.position.x > 4.9, lamp.position.z < 0.5 || lamp.position.z > 3.7]).toEqual([true, true]);
    const tiny = { ...room, floorPolygon: [[0, 0], [1, 0], [1, 1], [0, 1]] } as RoomDocument;
    expect(guardFloorLamps(sceneOf([item('s1', 'sofa', 0.5, 0.5), item('s7', 'lamp', 0.5, 0.9)]), tiny, dims, CREATED).moved).toBe(0);
  });
  it('ignores a scene without seating', () => {
    expect(guardFloorLamps(sceneOf([item('s7', 'lamp', 3.78, 2.94)]), room, dims, CREATED).moved).toBe(0);
  });
  it('never moves a lamp that was in the scene before the run (not in createdIds), whatever its origin', () => {
    const scene = layout(item('s7', 'lamp', 3.78, 2.94));
    expect(guardFloorLamps(scene, room, dims, new Set()).moved).toBe(0);
    expect(guardFloorLamps(scene, room, dims).moved).toBe(0);
    expect(guardFloorLamps(scene, room, dims, new Set(['s1'])).moved).toBe(0);
  });
  it('does not crash when a pre-existing floor item lacks dims in catalog.dims (Finding #9)', () => {
    const base = layout(item('s7', 'lamp', 3.78, 2.94));
    const withUnknown = { ...base, items: [...base.items, item('delisted-1', 'missing-product-id', 2.5, 2.5)] };
    const out = guardFloorLamps(withUnknown, room, dims, CREATED);
    expect(out.moved).toBe(1);
    expect(out.scene.items.find((i) => i.id === 'delisted-1')!.position).toEqual({ x: 2.5, y: 0, z: 2.5 });
  });
});

describe('RD-4 size envelopes', () => {
  const c = (w: number, d: number, h: number) => ({ kind: 'OBJECT', dimsM: [w, d, h] as [number, number, number] });
  it('drops a dining table filed under sehpa when a real coffee table remains', () => {
    const pool = [c(1.8, 0.9, 0.75), c(1.0, 0.6, 0.4), c(1.4, 0.7, 0.5)];
    expect(filterBySizeEnvelope('sehpa', pool)).toEqual([pool[1], pool[2]]);
  });
  it('applies the side-table and TV-unit heights, keeps the pool when none fits and leaves other categories alone', () => {
    expect(filterBySizeEnvelope('yan-sehpa', [c(0.5, 0.5, 0.8), c(0.5, 0.5, 0.6)])).toHaveLength(1);
    expect(filterBySizeEnvelope('tv-unitesi', [c(1.8, 0.4, 1.2), c(1.8, 0.4, 0.5)])).toHaveLength(1);
    const bad = [c(2, 1, 0.8)];
    expect(filterBySizeEnvelope('sehpa', bad)).toEqual(bad);
    expect(filterBySizeEnvelope('kanepe', bad)).toEqual(bad);
    expect(Object.keys(SIZE_ENVELOPES)).toEqual(['sehpa', 'yan-sehpa', 'tv-unitesi']);
  });
});
