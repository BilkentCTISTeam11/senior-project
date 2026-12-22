import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { seatingArchetypesWithReasons } from './seatingArchetypes';
import type { LayoutInput } from './types';

/*
 * AI-31 T6: a FORCED TV wall move (no feasible candidate on the current wall, here a windowless room whose TV wall is taken by a fixed
 * cabinet) is not a glare decision. It must carry no `tvWallMoved` marker, so the planner keeps falling back with TV_WALL_MOVED.
 */
const fixture = JSON.parse(readFileSync(join(__dirname, '__fixtures__/ai-rearrange-living.json'), 'utf8'));
function forcedMoveInput(): LayoutInput {
  const scene = SceneDocumentSchema.parse(fixture.scene), room = RoomDocumentSchema.parse(fixture.room);
  const door = room.openings.find((o) => o.type === 'DOOR')!;
  const cabinet = { id: 'cabinet', productId: 'cabinet', position: { x: 3.15, y: 0, z: 0.4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 } as unknown as PlacedItem;
  const products = new Map<string, ProductDims>((fixture.products as ProductDims[]).map((d) => [d.productId, d]));
  products.set('cabinet', { productId: 'cabinet', categorySlug: 'dolap', width: 3.3, depth: 0.8, height: 1.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as unknown as ProductDims);
  return {
    room: { ...room, openings: [door] }, scene: { ...scene, items: [...scene.items, cabinet] }, products, fixtures: new Map(),
    requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
    relations: { items: scene.items.map((i) => ({ item: i.id, ...(i.parentItemId ? { onSurface: i.parentItemId } : {}) })) }, allowMoveManual: true,
  };
}

describe('T6: a forced TV wall move is not marked as a glare move', () => {
  it('windowless room, current TV wall taken: TV_WALL_MOVED, moved, never tvWallMoved (option off and on)', () => {
    for (const options of [{}, { designRules: { screenGlare: false } }, { designRules: { screenGlare: true } }]) {
      const r = seatingArchetypesWithReasons(forcedMoveInput(), options);
      expect(r.reasons, JSON.stringify(options)).toEqual(['TV_WALL_MOVED']);
      expect(r.candidates.length).toBeGreaterThan(0);
      expect(r.candidates.every((c) => c.moved && c.metrics!.tvWallMoved === undefined), JSON.stringify(options)).toBe(true);
    }
  });
  it('the option off is unchanged by the option being absent', () => {
    const plain = seatingArchetypesWithReasons(forcedMoveInput());
    expect(JSON.stringify(seatingArchetypesWithReasons(forcedMoveInput(), { designRules: { screenGlare: false } }))).toBe(JSON.stringify(plain));
    expect(plain.candidates.every((c) => !('tvWallChange' in c.costs))).toBe(true);
  });
});
