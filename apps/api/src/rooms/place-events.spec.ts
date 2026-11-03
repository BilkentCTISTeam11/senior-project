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

  it('skips listed default spots and logs everything else', () => {
    const scene = { lighting, items: [spot('s1'), spot('s2'), item('x', 'a')] };
    expect(placeEventItems([], scene, knownWithSpot)).toEqual([item('x', 'a')]);
  });

  it('logs a default-product item that is not listed, and a listed id swapped to another product', () => {
    const scene = { lighting, items: [spot('s3'), item('s1', 'b')] };
    expect(placeEventItems([spot('s1')], scene, knownWithSpot)).toEqual([spot('s3'), item('s1', 'b')]);
  });
});
