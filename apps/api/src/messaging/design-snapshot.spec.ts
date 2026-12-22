import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import type { PricedProduct } from '@keyif/scene-engine';
import { buildDesignSnapshot } from './design-snapshot';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
});

const item = (id: string, productId: string, x: number) => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});

const scene = SceneDocumentSchema.parse({
  ...emptyScene('room'),
  items: [item('a', 'ours-1', 1), item('b', 'ours-1', 2), item('c', 'ours-2', 3), item('d', 'theirs', 3.5)],
});

const priced = (productId: string, price: number, vendorId: string, currency = 'TRY'): PricedProduct => ({
  productId, name: productId, price, currency, variants: [], vendor: { id: vendorId, slug: vendorId, companyName: vendorId },
});

const catalogue = new Map<string, PricedProduct>([
  ['ours-1', priced('ours-1', 100, 'vendor')],
  ['ours-2', priced('ours-2', 25.5, 'vendor')],
  ['theirs', priced('theirs', 999, 'other')],
]);

describe('buildDesignSnapshot (S4-01 amendment 8)', () => {
  it('keeps only the recipient vendor and carries the given capture time', () => {
    const capturedAt = new Date('2026-12-01T09:12:00.000Z');
    const snapshot = buildDesignSnapshot({
      design: { name: 'Örnek – Salon', version: 3 },
      roomName: 'Salon',
      scene,
      room,
      priced: catalogue,
      recipientVendorId: 'vendor',
      capturedAt,
    });
    expect(snapshot).toMatchObject({
      designName: 'Örnek – Salon',
      roomName: 'Salon',
      version: 3,
      capturedAt: '2026-12-01T09:12:00.000Z',
      currency: 'TRY',
      total: 225.5,
      otherVendorCount: 1,
      surfaceLines: [],
    });
    expect(snapshot.vendors).toEqual([expect.objectContaining({ vendorId: 'vendor', subtotal: 225.5 })]);
    expect(snapshot.lines.map((l) => l.productId)).toEqual(['ours-1', 'ours-1', 'ours-2']);
    // Lines drop the scene item id and keep only the five snapshot fields.
    for (const line of snapshot.lines) expect(Object.keys(line).sort()).toEqual(['name', 'productId', 'unitPrice', 'variantName', 'vendorId']);
    expect(JSON.stringify(snapshot)).not.toContain('theirs');
  });

  it('is deterministic for the same input (the demo script reruns it)', () => {
    const input = { design: { name: 'D', version: 1 }, roomName: 'R', scene, room, priced: catalogue, recipientVendorId: 'vendor', capturedAt: new Date(0) };
    expect(buildDesignSnapshot(input)).toEqual(buildDesignSnapshot(input));
  });

  it('gives an empty, zero-total snapshot to a vendor with nothing in the design', () => {
    const snapshot = buildDesignSnapshot({
      design: { name: 'D', version: 1 }, roomName: 'R', scene, room, priced: catalogue, recipientVendorId: 'nobody', capturedAt: new Date(0),
    });
    expect(snapshot).toMatchObject({ total: 0, lines: [], vendors: [], otherVendorCount: 2 });
  });

  it('parses the stored room document (an invalid one throws, as in the service)', () => {
    expect(() =>
      buildDesignSnapshot({ design: { name: 'D', version: 1 }, roomName: 'R', scene, room: { nope: true }, priced: catalogue, recipientVendorId: 'vendor', capturedAt: new Date(0) }),
    ).toThrow();
  });
});
