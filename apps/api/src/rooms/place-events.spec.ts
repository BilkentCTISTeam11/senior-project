import { describe, expect, it } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import { newlyPlacedItems, placeEventItems } from './place-events';

const item = (id: string, productId: string, extra: Record<string, unknown> = {}) => ({ id, productId, ...extra });
const known = new Set(['a', 'b', 'c']);

describe('newlyPlacedItems (FR-REC-06, CV2-05v-2c: (item id, product id) accounting)', () => {
  it('counts a brand-new item once and ignores an unknown product', () => {
    expect(newlyPlacedItems([], [item('x', 'a'), item('y', 'zzz')], known)).toEqual([item('x', 'a')]);
  });

  it('logs nothing for an identical re-save, a move or a tint change', () => {
    const before = [item('x', 'a', { position: { x: 1 }, variantId: null })];
    expect(newlyPlacedItems(before, [item('x', 'a', { position: { x: 1 }, variantId: null })], known)).toEqual([]);
    expect(newlyPlacedItems(before, [item('x', 'a', { position: { x: 3 }, variantId: null })], known)).toEqual([]);
    expect(newlyPlacedItems(before, [item('x', 'a', { position: { x: 1 }, variantId: 'tint' })], known)).toEqual([]);
  });

  it('logs the new product once when an item keeps its id and swaps to a sibling', () => {
    const swapped = newlyPlacedItems([item('x', 'a'), item('y', 'c')], [item('x', 'b'), item('y', 'c')], known);
    expect(swapped).toEqual([item('x', 'b')]);
  });

  it('counts A -> B -> A again when A comes back (accepted, documented)', () => {
    const first = newlyPlacedItems([item('x', 'a')], [item('x', 'b')], known);
    const back = newlyPlacedItems([item('x', 'b')], [item('x', 'a')], known);
    expect(first.map((i) => i.productId)).toEqual(['b']);
    expect(back.map((i) => i.productId)).toEqual(['a']);
  });

  it('does not confuse ids that look alike across the pair separator', () => {
    expect(newlyPlacedItems([item('a', 'bc')], [item('ab', 'c')], new Set(['bc', 'c']))).toEqual([item('ab', 'c')]);
  });

  it('keeps every item when one id is duplicated with different products (each pair is new)', () => {
    expect(newlyPlacedItems([], [item('x', 'a'), item('x', 'b')], known)).toHaveLength(2);
  });
});

describe('placeEventItems (CV2-16c2: default spots log no PLACE event)', () => {
  const spot = (id: string) => item(id, DEFAULT_SPOT_PRODUCT_ID);
  const lighting = { preset: 'DAYLIGHT' as const, fixtureItemId: null, defaultSpotIds: ['s1', 's2'] };
  const knownWithSpot = new Set([...known, DEFAULT_SPOT_PRODUCT_ID]);
  // 4 m² → cap ⌈4⌉ + 4 = 8; a 1 × 1 m room → cap 5.
  const room = { floorPolygon: [[0, 0], [2, 0], [2, 2], [0, 2]] as [number, number][] };
  const closet = { floorPolygon: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][] };

  it('skips listed default spots and logs everything else', () => {
    const scene = { lighting, items: [spot('s1'), spot('s2'), item('x', 'a')] };
    expect(placeEventItems([], scene, room, knownWithSpot)).toEqual([item('x', 'a')]);
  });

  it('logs a default-product item that is not listed, and a listed id swapped to another product', () => {
    const scene = { lighting, items: [spot('s3'), item('s1', 'b')] };
    expect(placeEventItems([spot('s1')], scene, room, knownWithSpot)).toEqual([spot('s3'), item('s1', 'b')]);
  });

  it('exempts only the first `cap` listed spots (scene order), as the quota does', () => {
    const ids = Array.from({ length: 7 }, (_, i) => `d${i}`);
    const scene = { lighting: { ...lighting, defaultSpotIds: ids }, items: ids.map(spot) };
    expect(placeEventItems([], scene, closet, knownWithSpot).map((i) => i.id)).toEqual(['d5', 'd6']);
  });
});

describe('M9-4 P1c: matcher placements log no PLACE event', () => {
  it('an item with origin MATCH is excluded; the user swapping it (a MANUAL item) is logged', () => {
    const lighting = { defaultSpotIds: [] as string[], fixtures: [] as never[] };
    const known = { has: () => true };
    const room = { floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] as [number, number][] };
    const scene = (items: { id: string; productId: string; origin: string }[]) => ({ lighting, items }) as never;
    expect(placeEventItems([], scene([{ id: 'a', productId: 'p', origin: 'MATCH' }]), room, known)).toEqual([]);
    expect(placeEventItems([], scene([{ id: 'b', productId: 'p', origin: 'MANUAL' }]), room, known).map((i) => i.id)).toEqual(['b']);
  });

  it('a MATCH surface guest logs no PLACE event either (owner 2026-11-15); the same guest as MANUAL is logged', () => {
    const lighting = { defaultSpotIds: [] as string[], fixtures: [] as never[] };
    const known = { has: () => true };
    const room = { floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] as [number, number][] };
    const guest = (origin: string) => ({ id: 'cup', productId: 'cup', origin, anchor: 'SURFACE', parentItemId: 'host' });
    const scene = (origin: string) => ({ lighting, items: [{ id: 'host', productId: 'p', origin: 'MATCH' }, guest(origin)] }) as never;
    expect(placeEventItems([], scene('MATCH'), room, known)).toEqual([]);
    expect(placeEventItems([], scene('MANUAL'), room, known).map((i) => i.id)).toEqual(['cup']);
  });

  it('a matcher item never takes a default spot\'s exemption slot (parity with countedPlacements)', () => {
    const lighting = { defaultSpotIds: ['m', 's1'], fixtures: [] as never[] };
    const known = { has: () => true };
    const room = { floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]] as [number, number][] };
    const items = [{ id: 'm', productId: DEFAULT_SPOT_PRODUCT_ID, origin: 'MATCH' }, { id: 's1', productId: DEFAULT_SPOT_PRODUCT_ID, origin: 'MANUAL' }];
    // The default spot s1 is exempt (no event); the matcher item logs none either.
    expect(placeEventItems([], { lighting, items } as never, room, known)).toEqual([]);
  });
});
