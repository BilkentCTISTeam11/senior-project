import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { solveLayout, type LayoutInput, type ProductDims } from '@keyif/scene-engine';
import { arrangeSeating } from './seating-archetypes';

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../../../packages/scene-engine/src/layout/__fixtures__/ai-rearrange-living.json'), 'utf8'));
function inputOf(): LayoutInput {
  const scene = SceneDocumentSchema.parse(fixture.scene);
  return {
    room: RoomDocumentSchema.parse(fixture.room), scene,
    products: new Map((fixture.products as ProductDims[]).map((d) => [d.productId, d])), fixtures: new Map(),
    requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor, essential: true, priority: 5 })),
    relations: { items: scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) },
    allowMoveManual: true,
  };
}
const solve = async (solverInput: LayoutInput) => ({ solverInput, result: solveLayout(solverInput), solveMs: 10 });

describe('AI-27b proposal seating preplacement', () => {
  it('fixes the whole golden group including the supported TV, then merges the solver result', async () => {
    const input = inputOf(), run = vi.fn(solve);
    const out = await arrangeSeating(input, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].requests).toEqual([]);
    expect(out?.result.status).toBe('COMPLETE');
    expect(out?.result.validation.ok).toBe(true);
    expect(out?.result.placed.map((i) => i.id).sort()).toEqual(input.requests.map((r) => r.itemId).sort());
    expect(out?.solveMs).toBe(10);
  });

  it('leaves unrelated items and their fixed-group references to the existing solver', async () => {
    const input = inputOf();
    input.products = new Map([...input.products, ['extra', { productId: 'extra', width: 0.25, depth: 0.25, height: 0.3, anchorType: 'FLOOR' as const }]]);
    input.requests.push({ itemId: 'extra', productId: 'extra', variantId: null, assetVersion: 1, anchor: 'FLOOR' });
    input.relations = { items: [
      ...input.scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })),
      { item: 'extra', facing: 'sofa' },
    ] };
    const run = vi.fn(solve), out = await arrangeSeating(input, run);
    expect(run.mock.calls[0]![0].requests.map((r) => r.itemId)).toEqual(['extra']);
    expect(out?.result.placed.map((i) => i.id)).toContain('extra');
    expect(out?.result.scene.items).toHaveLength(8);
  });

  it('returns to the ordinary path without a focal or without any admissible formation', async () => {
    const input = inputOf(), run = vi.fn(solve);
    input.room.floorPolygon = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(await arrangeSeating(input, run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    const noFocal = inputOf();
    noFocal.scene.items = noFocal.scene.items.filter((i) => !['tv', 'tvstand'].includes(i.id));
    noFocal.requests = noFocal.requests.filter((r) => !['tv', 'tvstand'].includes(r.itemId));
    noFocal.relations = { items: noFocal.requests.map((r) => ({ item: r.itemId })) };
    expect(await arrangeSeating(noFocal, run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('does not hide an invalid model reference by removing the rigid group relations', async () => {
    const input = inputOf(), run = vi.fn(solve);
    input.relations = { items: input.requests.map((r) => ({ item: r.itemId, facing: 'unknown' })) };
    expect(await arrangeSeating(input, run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('a failed remaining solve does not bypass the old fallback', async () => {
    const input = inputOf();
    expect(await arrangeSeating(input, async (seeded) => {
      const out = await solve(seeded);
      return { ...out, result: { ...out.result, status: 'INVALID_INPUT' } };
    })).toBeNull();
  });
});
