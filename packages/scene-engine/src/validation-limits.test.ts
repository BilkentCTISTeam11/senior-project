import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { validateScene } from './validation';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  name: 'Salon',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  ceilingHeight: 2.8,
  floorPolygon: [
    [0, 0],
    [20, 0],
    [20, 20],
    [0, 20],
  ],
  openings: [
    {
      id: 'door-1',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 0.5,
      swing: 'INWARD_LEFT',
    },
  ],
});

const dims = new Map([
  [
    '00000000-0000-4000-8000-000000000001',
    { width: 0.4, depth: 0.4, height: 0.8, anchorType: 'FLOOR' as const, categorySlug: 'koltuk', name: 'Koltuk' },
  ],
]);

describe('validateScene clearances size limit (Prod-A9)', () => {
  it('caps per-item clearance neighbours so 400 non-overlapping items stay well under 1 MB', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 1 + (i % 20) * 0.9, y: 0, z: 1 + Math.floor(i / 20) * 0.9 },
      rotationY: 0,
    }));
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items });
    const result = validateScene(room, scene, dims, { skipWalkway: true });

    expect(result.clearances).toHaveLength(400);
    for (const c of result.clearances) {
      expect(c.neighbours.length).toBeLessThanOrEqual(4);
      for (let k = 1; k < c.neighbours.length; k++) {
        expect(c.neighbours[k]!.distance).toBeGreaterThanOrEqual(c.neighbours[k - 1]!.distance);
      }
    }
    const bytes = Buffer.byteLength(JSON.stringify(result));
    expect(bytes).toBeLessThan(1024 * 1024);
  });
});

describe('validateScene ITEM_OVERLAP output cap and CPU guard (Issue B)', () => {
  it('caps ITEM_OVERLAP issues for 400 stacked floor items, reports overlapSummary, and stays under 512 KB', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 10, y: 0, z: 10 },
      rotationY: 0,
    }));
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items });
    const t0 = performance.now();
    const result = validateScene(room, scene, dims, { skipWalkway: true });
    const elapsedMs = performance.now() - t0;

    const overlaps = result.issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlaps.length).toBeLessThanOrEqual(50);
    expect(overlaps.length).toBe(50);
    expect(result.overlapSummary).toEqual({
      shown: 50,
      total: (400 * 399) / 2,
      truncated: true,
    });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(512 * 1024);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('finds a real overlapping pair at the end of 200 spaced-out items (sweep-and-prune does not miss late pairs)', () => {
    const spaced = Array.from({ length: 200 }, (_, i) => ({
      id: `spaced-${i}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 0.5 + (i % 20) * 0.9, y: 0, z: 0.5 + Math.floor(i / 20) * 0.9 },
      rotationY: 0,
    }));
    const overlappingPair = [
      {
        id: 'late-a',
        productId: '00000000-0000-4000-8000-000000000001',
        assetVersion: 1,
        anchor: 'FLOOR' as const,
        position: { x: 19, y: 0, z: 19 },
        rotationY: 0,
      },
      {
        id: 'late-b',
        productId: '00000000-0000-4000-8000-000000000001',
        assetVersion: 1,
        anchor: 'FLOOR' as const,
        position: { x: 19.1, y: 0, z: 19 },
        rotationY: 0,
      },
    ];
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items: [...spaced, ...overlappingPair] });
    const result = validateScene(room, scene, dims, { skipWalkway: true });

    const overlaps = result.issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]!.itemIds).toEqual(['late-a', 'late-b']);
    expect(result.overlapSummary).toBeUndefined();
  });

  it('keeps normal scenes with few overlaps unchanged without overlapSummary', () => {
    const items = Array.from({ length: 3 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 10, y: 0, z: 10 },
      rotationY: 0,
    }));
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items });
    const result = validateScene(room, scene, dims, { skipWalkway: true });

    const overlaps = result.issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlaps).toHaveLength(3);
    expect(result.overlapSummary).toBeUndefined();
  });

  it('never lets capped floor WARNING overlaps suppress a wall ITEM_OVERLAP BLOCK', () => {
    const wallDims = new Map([
      ...dims,
      [
        '00000000-0000-4000-8000-000000000002',
        { width: 1.0, depth: 0.1, height: 0.8, anchorType: 'WALL' as const, categorySlug: 'tablo', name: 'Tablo' },
      ],
    ]);
    const floorItems = Array.from({ length: 60 }, (_, i) => ({
      id: `f-${i}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 10, y: 0, z: 10 },
      rotationY: 0,
    }));
    const wallItems = [
      {
        id: 'w-1',
        productId: '00000000-0000-4000-8000-000000000002',
        assetVersion: 1,
        anchor: 'WALL' as const,
        position: { x: 5, y: 1.2, z: 0.05 },
        rotationY: 0,
      },
      {
        id: 'w-2',
        productId: '00000000-0000-4000-8000-000000000002',
        assetVersion: 1,
        anchor: 'WALL' as const,
        position: { x: 5.1, y: 1.2, z: 0.05 },
        rotationY: 0,
      },
    ];
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items: [...floorItems, ...wallItems] });
    const result = validateScene(room, scene, wallDims, { skipWalkway: true });

    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.code === 'ITEM_OVERLAP' && i.severity === 'BLOCK')).toBe(true);
  });

  it('guards against O(n^2) CPU blowup on huge direct stacked inputs', () => {
    const items = Array.from({ length: 600 }, (_, i) => ({
      id: `item-${i}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 10, y: 0, z: 10 },
      rotationY: 0,
    }));
    const scene = SceneDocumentSchema.parse({ ...emptyScene('r1'), items });
    const t0 = performance.now();
    const result = validateScene(room, scene, dims, { skipWalkway: true });
    const elapsedMs = performance.now() - t0;

    expect(result.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toHaveLength(50);
    expect(result.overlapSummary?.truncated).toBe(true);
    expect(elapsedMs).toBeLessThan(1500);
  });
});
