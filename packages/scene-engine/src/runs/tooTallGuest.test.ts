/**
 * Merge review (main c2d8d123 into 61-H): a SURFACE guest on a run member taller than the room inherits its host's
 * TOO_TALL_FOR_ROOM copy in the geometric baseline as it does live, so both are softened alike on unchanged content.
 */
import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { customFurnitureBaselineOf } from '../customFurniture';
import { runGeometryBaselineOf, validateScene, type ProductDims } from '../validation';
import { applyRunPoses } from './layout';
import { dims as kitDims, faced, member, rectRoom, run, sceneOf, templates } from './runs.testkit';

describe('a guest on a too-tall run member (61-H × CV3 baseline)', () => {
  it('gets the same code in the baseline and live, so it only warns like its host', () => {
    const T = templates();
    const dims = new Map<string, ProductDims>(kitDims);
    dims.set('vase', { productId: 'vase', width: 0.1, depth: 0.1, height: 0.3, anchorType: 'SURFACE' });
    dims.set('tall', { ...dims.get('tall')!, carriesItems: true });
    const room = rectRoom(4, 3, { ceilingHeight: 2.0 });
    const base = applyRunPoses(room, faced(room, sceneOf([member('t', 'r0', 0, 'tall')], [run('r0', 'w0', { kind: 'BASE' })])), dims, T);
    const t = base.items.find((i) => i.id === 't')!;
    const guest: PlacedItem = {
      id: 'g', productId: 'vase', variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 't',
      position: { x: t.position.x, y: t.position.y + t.config!.height, z: t.position.z }, rotationY: t.rotationY, origin: 'MANUAL',
    };
    const scene = { ...base, items: [...base.items, guest] };
    const geometry = runGeometryBaselineOf(room, scene, dims, T);
    const result = validateScene(room, scene, dims, {
      templates: T,
      previousCustomFurniture: { ...customFurnitureBaselineOf(scene, T), geometry },
    });
    const vertical = result.issues
      .filter((i) => i.code === 'VERTICAL_BOUNDARY' || i.code === 'TOO_TALL_FOR_ROOM')
      .map((i) => `${i.itemIds.join(',')}:${i.code}:${i.severity}`)
      .sort();
    expect(vertical).toEqual(['g:TOO_TALL_FOR_ROOM:WARNING', 't:TOO_TALL_FOR_ROOM:WARNING']);
  });
});
