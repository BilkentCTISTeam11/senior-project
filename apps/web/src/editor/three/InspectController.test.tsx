// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PerspectiveCamera } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { EditorProduct } from './../editor.api';
import { useEditorStore } from '../editor.store';
import { InspectController } from './InspectController';
import { inspectedItemAlpha, inspectFade } from './shellFade';

/** INS-00 INS-4 (3.8): the controller publishes the occluders of the inspected item for the camera it is given. */
const mocks = vi.hoisted(() => ({ frame: null as null | (() => void), camera: null as unknown }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frame = callback;
  },
  useThree: () => ({ camera: mocks.camera, size: { width: 800, height: 600 } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3, floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]] });
const product = {
  id: 'p', slug: 'p', name: 'P', price: 0, currency: 'TRY', width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE',
  thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], asset: null, assetVersions: [],
} as unknown as EditorProduct;
const chair = (id: string, x: number, z: number): PlacedItem => ({
  id, productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY: 0,
});
let root: Root;
let host: HTMLDivElement;
const placeCamera = (x: number, y: number, z: number) => {
  const camera = mocks.camera as PerspectiveCamera;
  camera.position.set(x, y, z);
  camera.lookAt(3, 0.45, 3);
};
const tick = () => act(() => mocks.frame?.());

beforeEach(() => {
  mocks.camera = new PerspectiveCamera(50, 800 / 600, 0.05, 200);
  // the target chair at (3, 3); one chair in front of it for a camera at z = 6, one behind it
  useEditorStore.setState({
    room, scene: { ...emptyScene('r'), items: [chair('target', 3, 3), chair('near', 3, 4.6), chair('far', 3, 1.4)] }, products: { p: product },
    selectedId: 'target', cameraMode: 'ORBIT',
    inspect: { itemId: 'target', kind: 'item' as const, compositionId: null, returnMode: 'DOLLHOUSE', returnPose: null, switched: true, retargetedFrom: null },
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<InspectController />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useEditorStore.setState({ inspect: null });
  inspectFade.occluders = new Set();
});

describe('InspectController', () => {
  it('of two identical chairs only the one between the camera and the target fades, to min(wall alpha, 0.15)', () => {
    placeCamera(3, 1.5, 7);
    tick();
    expect([...inspectFade.occluders]).toEqual(['near']);
    expect(inspectedItemAlpha('near', 1)).toBe(0.15);
    expect(inspectedItemAlpha('near', 0.1)).toBe(0.1); // min() with the wall/ceiling fade
    expect(inspectedItemAlpha('far', 1)).toBe(1);
    expect(inspectedItemAlpha('target', 1)).toBe(1);
  });

  it('writes the set only when it changes while the camera orbits (identity stable over 100 frames)', () => {
    placeCamera(3, 1.5, 7);
    tick();
    const set = inspectFade.occluders;
    for (let i = 0; i < 100; i++) {
      placeCamera(3 + i * 0.0005, 1.5, 7);
      tick();
    }
    expect(inspectFade.occluders).toBe(set);
  });

  it('with the camera on the other side the roles swap, and leaving inspect clears the set', () => {
    placeCamera(3, 1.5, -1);
    tick();
    expect([...inspectFade.occluders]).toEqual(['far']);
    act(() => useEditorStore.setState({ inspect: null }));
    tick();
    expect(inspectFade.occluders.size).toBe(0);
  });
});
