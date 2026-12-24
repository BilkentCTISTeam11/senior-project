import { describe, expect, it } from 'vitest';
import {
  EXTERNAL_ITEM_KINDS,
  externalProductId,
  externalProductUuid,
  isExternalProductId,
  PlacedItemSchema,
  requiredSceneCapabilities,
  SCENE_CAPABILITIES,
  SCENE_CAPABILITY_FLAGS,
} from './index';

const UUID = '0a8f3f0e-6a0b-7c1d-8e2f-1234567890ab';
const base = { id: 'i1', productId: externalProductId(UUID), assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' };
const block = { kind: 'GENERAL', width: 1.2, depth: 0.6, height: 0.75 };
const needs = (items: unknown[]) => requiredSceneCapabilities({ items } as never);

describe('PRO-V1-8: off-platform items', () => {
  it('names a product of a project by an `external:` id', () => {
    expect(externalProductId(UUID)).toBe(`external:${UUID}`);
    expect(isExternalProductId(`external:${UUID}`)).toBe(true);
    expect(isExternalProductId('external:anything')).toBe(true);
    expect(isExternalProductId(UUID)).toBe(false);
    expect(externalProductUuid(`external:${UUID}`)).toBe(UUID);
    expect(externalProductUuid('external:not-a-uuid')).toBeNull();
    expect(externalProductUuid(UUID)).toBeNull();
  });

  it('round-trips the size block and adds no key to an ordinary item', () => {
    expect(PlacedItemSchema.parse({ ...base, external: block }).external).toEqual(block);
    expect('external' in PlacedItemSchema.parse({ ...base, productId: 'p1' })).toBe(false);
    expect(EXTERNAL_ITEM_KINDS).toEqual(['GENERAL', 'RUG', 'TABLE', 'CHAIR']);
  });

  it.each([
    ['an unknown kind', { ...block, kind: 'LAMP' }],
    ['a zero width', { ...block, width: 0 }],
    ['a width above 10 m', { ...block, width: 10.01 }],
    ['a height above 6 m', { ...block, height: 6.01 }],
    ['an infinite depth', { ...block, depth: Infinity }],
    ['a name', { ...block, name: 'Koltuk' }],
    ['a price', { ...block, price: 10 }],
  ])('refuses %s in the block', (_, external) => {
    expect(PlacedItemSchema.safeParse({ ...base, external }).success).toBe(false);
  });

  it('still parses a wrong pairing: that is a save rule, a stored design must stay readable', () => {
    expect(PlacedItemSchema.safeParse(base).success).toBe(true);
    expect(PlacedItemSchema.safeParse({ ...base, productId: 'p1', external: block }).success).toBe(true);
  });

  it('needs external-products-v1 for the prefix or the block, either one', () => {
    expect(needs([{ ...base, external: block }])).toEqual(['external-products-v1']);
    expect(needs([base])).toEqual(['external-products-v1']);
    expect(needs([{ ...base, productId: 'p1', external: block }])).toEqual(['external-products-v1']);
    expect(needs([{ ...base, productId: 'p1' }])).toEqual([]);
    expect(SCENE_CAPABILITIES.at(-1)).toBe('external-products-v1');
    expect(SCENE_CAPABILITY_FLAGS['external-products-v1']).toBe('EXTERNAL_PRODUCTS_ENABLED');
  });
});
