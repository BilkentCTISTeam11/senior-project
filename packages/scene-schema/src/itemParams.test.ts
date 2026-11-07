import { describe, expect, it } from 'vitest';
import { PARAM_MAX_M, PlacedItemSchema, SceneDocumentSchema, emptyScene } from './index';

const base = { id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' };

describe('CV2-16e0a PlacedItem.params / host', () => {
  it('an old item parses without the new keys and serialises byte-identically', () => {
    const parsed = PlacedItemSchema.parse(base);
    expect('params' in parsed).toBe(false);
    expect('host' in parsed).toBe(false);
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), items: [base] });
    expect(JSON.stringify(SceneDocumentSchema.parse(scene))).toBe(JSON.stringify(scene));
    expect(JSON.stringify(scene)).not.toMatch(/params|host/);
  });

  it('params is strict, positive and capped', () => {
    expect(PlacedItemSchema.parse({ ...base, params: { width: 1.5, open: 0.5 } }).params).toEqual({ width: 1.5, open: 0.5 });
    expect(PlacedItemSchema.parse({ ...base, params: {} }).params).toEqual({});
    for (const params of [
      { length: 1 },
      { width: 0 },
      { width: -1 },
      { width: PARAM_MAX_M.width + 0.01 },
      { depth: PARAM_MAX_M.depth + 0.01 },
      { height: PARAM_MAX_M.height + 0.01 },
      { open: 1.01 },
      { open: -0.01 },
      { width: Number.POSITIVE_INFINITY },
    ])
      expect(PlacedItemSchema.safeParse({ ...base, params }).success, JSON.stringify(params)).toBe(false);
  });

  it('host is a strict discriminated union', () => {
    const ok = [
      { kind: 'RAIL', railId: 'r1' },
      { kind: 'OPENING', openingId: 'o1', place: 'BELOW' },
      { kind: 'WALL', wallIndex: 2, from: 0.1, to: 1.4 },
    ];
    for (const host of ok) expect(PlacedItemSchema.parse({ ...base, host }).host).toEqual(host);
    const bad = [
      { kind: 'RAIL' },
      { kind: 'RAIL', railId: '' },
      { kind: 'RAIL', railId: 'r1', extra: 1 },
      { kind: 'OPENING', openingId: 'o1', place: 'LEFT' },
      { kind: 'WALL', wallIndex: -1, from: 0, to: 1 },
      { kind: 'WALL', wallIndex: 0, from: -1, to: 1 },
      { kind: 'WALL', wallIndex: 0, from: 1, to: 1 },
      { kind: 'WALL', wallIndex: 0, from: 2, to: 1 },
      { kind: 'ITEM', itemId: 'i2' },
      { kind: 'NOPE' },
    ];
    for (const host of bad) expect(PlacedItemSchema.safeParse({ ...base, host }).success, JSON.stringify(host)).toBe(false);
  });

  it('round-trips through the scene document', () => {
    const items = [{ ...base, params: { width: 2 }, host: { kind: 'RAIL', railId: 'r1' } }];
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), items });
    expect(SceneDocumentSchema.parse(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
    expect(scene.items[0]!.params).toEqual({ width: 2 });
  });
});
