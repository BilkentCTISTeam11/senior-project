// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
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
    act(() => useEditorStore.setState({ selectedId: 'i', inspect: { itemId: 'i', compositionId: null, returnMode: 'ORBIT', returnPose: null, switched: true, retargetedFrom: null } }));
    expect(host.textContent).toBe('60 × 50 × 90 cm');
    act(() => root.unmount());
  });
});
