// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadGroup, storedGroup } from '../modularStore.fixtures';
import { recordClickForTest } from './clickGesture';
import { Viewport } from './Viewport';

/**
 * INS-00 INS-3 review follow-up (D3): a tap on empty space, `onPointerMissed` of the Canvas, must neither clear the selection
 * nor end inspect while inspect mode runs. The Canvas is a stand-in that only hands over its props: the handler is the real one.
 */
const mocks = vi.hoisted(() => ({ missed: null as null | ((event: unknown) => void) }));
vi.mock('@react-three/fiber', () => ({
  Canvas: (props: { onPointerMissed?: (event: unknown) => void; children?: ReactNode }) => {
    mocks.missed = props.onPointerMissed ?? null;
    return null;
  },
  useThree: () => ({ invalidate: () => undefined }),
  useFrame: () => undefined,
}));
vi.mock('../useEditorHomeStairs', () => ({ useEditorHomeStairs: () => null }));
vi.mock('./PlacedItemMesh', () => ({ PlacedItemMesh: () => null, SelectedItemToolbar: () => null }));
vi.mock('../ShellSelectionToolbar', () => ({ ShellSelectionToolbar: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const loose = (id: string): PlacedItem => ({
  id, productId: 'chair', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const store = () => useEditorStore.getState();
const miss = () => {
  recordClickForTest({ x: 10, y: 10 });
  act(() => mocks.missed!({ button: 0, altKey: false, delta: 0, clientX: 10, clientY: 10 }));
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  const stored = storedGroup();
  loadGroup({ ...stored.scene, items: [...stored.scene.items, loose('c0')] });
  useEditorStore.setState({ inspect: null, sheet: null, pendingCameraPose: null });
  store().select('c0');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Viewport />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  recordClickForTest(null);
  useEditorStore.setState({ inspect: null, cameraMode: 'ORBIT', pendingCameraPose: null });
});

describe('Viewport onPointerMissed and inspect mode', () => {
  it('control: outside inspect a still tap on empty space clears the selection', () => {
    expect(mocks.missed).not.toBeNull();
    miss();
    expect(store().selectedId).toBeNull();
  });

  it('with inspect set and an item selected the same tap changes neither the selection nor inspect', () => {
    expect(store().enterInspect('c0')).toBe(true);
    const inspect = store().inspect;
    expect(inspect).not.toBeNull();
    miss();
    expect(store().selectedId).toBe('c0');
    expect(store().inspect).toBe(inspect);
  });
});
