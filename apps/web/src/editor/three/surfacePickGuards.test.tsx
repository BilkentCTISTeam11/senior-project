import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type RoomOpening,
} from '@keyif/scene-schema';
import { wallsOf } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import type { EditorProduct } from '../editor.api';
import { DraggableOpening } from './DraggableOpening';
import { SunHandle } from './SunHandle';
import { PlacedItemMesh } from './PlacedItemMesh';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';

// Inspect the actual R3F JSX handlers without a browser/renderer or running hooks outside React.
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  // PlacedItemMesh is called as a plain function here, outside a React render: its CV2-15 deferred model url and the
  // recess-root preload effect need these two hooks stubbed too (the value passes through; effects never run).
  useDeferredValue: (value: unknown) => value,
  useEffect: vi.fn(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) =>
        selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {}, gl: {} }),
  useFrame: vi.fn(),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: vi.fn() }));
// S7-07d: the lamp-glow gate is a bake-store hook; PlacedItemMesh is called outside a React render here.
vi.mock('./lampGlowGate', () => ({ useLampGlowShown: () => false, lampGlowShownNow: () => false }));

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const item: PlacedItem = {
  id: 'shelf',
  productId: 'shelf-p',
  anchor: 'WALL',
  wallIndex: 0,
  position: { x: 3, y: 1, z: 0.1 },
  rotationY: 0,
  variantId: null,
  assetVersion: 1,
  origin: 'MANUAL',
};
const product: EditorProduct = {
  displayOnly: false,
  id: 'shelf-p',
  slug: 'shelf',
  name: 'Shelf',
  width: 1,
  depth: 0.2,
  height: 0.2,
  price: 1,
  currency: 'TRY',
  anchorType: 'WALL',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: null,
  assetVersions: [],
};
function find(
  node: ReactNode,
  predicate: (element: ReactElement) => boolean,
): ReactElement | undefined {
  let found: ReactElement | undefined;
  Children.forEach(node, (child) => {
    if (found || !isValidElement(child)) return;
    if (predicate(child)) found = child;
    else found = find((child.props as { children?: ReactNode }).children, predicate);
  });
  return found;
}
describe('surface-pick pointer guards', () => {
  it.each(['opening', 'height', 'sun'])(
    'ignores %s pointer-down without capturing, mutating or starting drag',
    (kind) => {
      const scene = { ...emptyScene('r'), items: [item] };
      const opening: RoomOpening = {
        id: 'opening',
        type: 'DOOR',
        wallIndex: 0,
        width: 0.9,
        height: 2.1,
        sillHeight: 0,
        offset: 1,
        swing: 'NONE',
      };
      const guest = { ...item, id: 'guest', anchor: 'SURFACE' as const };
      useEditorStore.setState({
        room,
        scene,
        dragging: false,
        dirty: false,
        past: [],
        products: { [product.id]: product },
        measurements: { room: false, dimensions: false, spacing: false, person: false },
        surfacePick: {
          guest,
          spots: [],
          hostIds: new Set(),
          index: 0,
          preview: null,
          reason: null,
          hint: null,
        },
      });
      let tree: ReactElement;
      if (kind === 'opening')
        tree = DraggableOpening({
          opening,
          wall: wallsOf(room.floorPolygon)[0]!,
          finish: { style: 'PANEL', colorKey: 'white', hex: '#fff' },
        });
      else if (kind === 'sun') tree = SunHandle({ room, scene })!; // S1-02: null only in presentation mode
      else {
        const placed = (
          PlacedItemMesh as unknown as {
            type: (props: ComponentProps<typeof PlacedItemMesh>) => ReactNode;
          }
        ).type({ item, product, selected: true, blocked: false, warned: false, editable: true });
        const height = find(
          placed,
          (element) =>
            typeof element.type === 'function' && element.type.name === 'VerticalHeightHandle',
        )!;
        tree = (height.type as (props: unknown) => ReactElement)(height.props);
      }
      const handle = find(
        tree,
        (element) =>
          typeof (element.props as { onPointerDown?: unknown }).onPointerDown === 'function',
      )!;
      const setPointerCapture = vi.fn(),
        stopPropagation = vi.fn();
      const event = { button: 0, pointerId: 1, target: { setPointerCapture }, stopPropagation };
      (handle.props as { onPointerDown: (event: unknown) => void }).onPointerDown(event);
      expect(setPointerCapture).not.toHaveBeenCalled();
      expect(stopPropagation).not.toHaveBeenCalled();
      const state = useEditorStore.getState();
      expect(state.dragging).toBe(false);
      expect(state.dirty).toBe(false);
      expect(state.scene).toBe(scene);
      expect(state.room).toBe(room);
      expect(state.past).toHaveLength(0);
    },
  );
});
