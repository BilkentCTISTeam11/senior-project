// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Draggable } from './PlacedItemMesh';
import { fadeHostsOf, shellFade } from './shellFade';

/** What stands on a wall or ceiling item fades, and takes clicks, like that item. */
const mocks = vi.hoisted(() => ({ frames: [] as ((state: unknown) => void)[], three: {} as Record<string, unknown> }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: (state: unknown) => void) => void mocks.frames.push(callback),
  useThree: (selector?: (state: typeof mocks.three) => unknown) => (selector ? selector(mocks.three) : mocks.three),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }), fetchProductsBatch: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 6], [0, 6]],
});
const product = {
  displayOnly: false, id: 'p', slug: 'p', name: 'P', price: 0, currency: 'TRY', width: 0.3, depth: 0.2, height: 0.2,
  anchorType: 'FLOOR', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [], asset: null, assetVersions: [],
} as EditorProduct;
const item = (id: string, patch: Partial<PlacedItem>): PlacedItem => ({
  id, productId: 'p', assetVersion: 1, variantId: null, anchor: 'FLOOR', origin: 'MANUAL', position: { x: 3, y: 0, z: 0.1 }, rotationY: 0, ...patch,
});
const shelf = item('shelf', { anchor: 'WALL', wallIndex: 0 });
const vase = item('vase', { anchor: 'SURFACE', parentItemId: 'shelf' });
const flower = item('flower', { anchor: 'SURFACE', parentItemId: 'vase' });
const pendant = item('pendant', { anchor: 'CEILING' });
const charm = item('charm', { anchor: 'SURFACE', parentItemId: 'pendant' });
const items = [shelf, vase, flower, pendant, charm];

let root: ReturnType<typeof createRoot>;
let mesh: Mesh;
const opacity = () => (mesh.material as MeshBasicMaterial).opacity;
const pickable = () => mesh.raycast === Mesh.prototype.raycast;

function Harness({ id, selected }: { id: string; selected: boolean }) {
  const placed = useEditorStore((s) => s.scene!.items.find((i) => i.id === id)!);
  const tree = Draggable({
    item: placed, product, selected, blocked: false, warned: false, editable: true, touch: false, cutouts: [], children: null,
  });
  useLayoutEffect(() => {
    const group = new Group();
    group.add(mesh);
    Object.assign((tree.props as { ref: object }).ref, { current: group });
  });
  return null;
}
/** One frame of the mounted item; returns its mesh's opacity. */
const frame = (id: string, selected = false) => {
  mocks.frames.length = 0;
  act(() => root.render(<Harness key={id} id={id} selected={selected} />));
  // The first `useFrame` of Draggable is the fade.
  mocks.frames[0]!({ camera: new PerspectiveCamera() });
  return opacity();
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  mocks.three = { camera: new PerspectiveCamera(), gl: { domElement: document.createElement('canvas') }, controls: null };
  act(() =>
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: { ...emptyScene('r'), items }, products: [product],
    }),
  );
  act(() => useEditorStore.setState({ selectedId: null, inspect: null }));
  mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  shellFade.walls = [0, 1, 1, 1];
  shellFade.ceiling = 0;
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  shellFade.walls = [];
  shellFade.ceiling = 1;
  vi.unstubAllGlobals();
});

describe('guests of a faded item', () => {
  it('lists the chain up to the root, once per items array', () => {
    expect(fadeHostsOf(items, 'flower').map((i) => i.id)).toEqual(['vase', 'shelf']);
    expect(fadeHostsOf(items, 'shelf')).toEqual([]);
    expect(fadeHostsOf(items, 'flower')).toBe(fadeHostsOf(items, 'flower'));
  });
  it.each(['vase', 'flower'])('%s on a wall shelf goes with the wall and takes no clicks', (id) => {
    expect(frame(id)).toBe(0);
    expect(pickable()).toBe(false);
  });
  it('a guest of a ceiling item keeps the ceiling ghost and stays clickable', () => {
    expect(frame('charm')).toBeCloseTo(0.3);
    expect(pickable()).toBe(true);
  });
  it('stays visible while it, or what it stands on, is selected', () => {
    expect(frame('vase', true)).toBeCloseTo(0.5);
    act(() => useEditorStore.getState().select('shelf'));
    expect(frame('flower')).toBeCloseTo(0.5);
    expect(pickable()).toBe(true);
  });
});
