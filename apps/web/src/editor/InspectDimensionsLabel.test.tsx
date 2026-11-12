// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { itemDims, placedItemRotationY } from '@keyif/scene-engine';
import { dimsOf } from './editor.store';
import { itemBox, unionBox } from './three/inspectCamera';
import { loadGroup, storedGroup } from './modularStore.fixtures';
import { dimensionsInCm, InspectDimensionsLabel } from './InspectDimensionsLabel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const product = {
  id: 'p', slug: 'p', name: 'P', price: 0, currency: 'TRY', width: 0.604, depth: 0.5, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE',
  thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], asset: null, assetVersions: [],
} as unknown as EditorProduct;
const item: PlacedItem = { id: 'i', productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL', position: { x: 1, y: 0, z: 1 }, rotationY: 0 };

afterEach(() => useEditorStore.setState({ inspect: null }));

describe('InspectDimensionsLabel', () => {
  it('rounds metres to whole cm', () => {
    expect(dimensionsInCm({ width: 0.604, depth: 0.5, height: 0.9 })).toEqual([60, 50, 90]);
  });
  it('shows the item size in cm while inspecting and nothing otherwise', () => {
    useEditorStore.setState({ scene: { ...emptyScene('r'), items: [item] }, products: { p: product }, inspect: null });
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<InspectDimensionsLabel />));
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ selectedId: 'i', inspect: { itemId: 'i', kind: 'item' as const, compositionId: null, returnMode: 'ORBIT', returnPose: null, switched: true, retargetedFrom: null } }));
    expect(host.textContent).toBe('60 × 50 × 90 cm');
    act(() => root.unmount());
  });

  it('a composition shows the union box of its members, not the sum of their widths', () => {
    const stored = storedGroup() as ReturnType<typeof storedGroup>;
    // Move the middle module aside: an L-shaped group.
    const items = stored.scene.items.map((member) =>
      member.id === 'm1' ? { ...member, position: { ...member.position, z: member.position.z + 1.1 } } : member,
    );
    stored.scene = { ...stored.scene, items };
    loadGroup(stored.scene);
    const state = useEditorStore.getState();
    const dims = dimsOf(state.products);
    const boxes = items.map((member) =>
      itemBox({ position: member.position, rotationY: placedItemRotationY(member, state.room!.floorPolygon), size: itemDims(member, dims)! }),
    );
    const union = unionBox(boxes);
    const expected = dimensionsInCm({ width: union.max[0] - union.min[0], depth: union.max[2] - union.min[2], height: union.max[1] - union.min[1] }).join(' × ');
    // An offset group: the union is deeper than its deepest member, which the old max-depth rule would have missed.
    const deepest = Math.max(...items.map((member) => itemDims(member, dims)!.depth));
    expect(union.max[2] - union.min[2]).toBeGreaterThan(deepest + 0.5);
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<InspectDimensionsLabel />));
    act(() => useEditorStore.setState({ selectedId: 'm0', selectedCompositionId: stored.comp.id, inspect: { itemId: 'm0', kind: 'composition' as const, compositionId: stored.comp.id, returnMode: 'ORBIT', returnPose: null, switched: true, retargetedFrom: null } }));
    expect(host.textContent).toBe(`${expected} cm`);
    act(() => root.unmount());
  });
});
