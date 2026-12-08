import { Canvas, useFrame } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { emptyScene, rectangularRoomPolygon, SceneDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../../editor/editor.api';
import { useEditorStore } from '../../editor/editor.store';
import { product } from '../../editor/recessTestKit';
import { RenderBridge } from '../../editor/render/RenderBridge';
import { DISPLAY_GL, DISPLAY_SHADOWS } from '../../editor/three/displayRig';
import { RenderHost, RenderWalkButton } from '../../editor/render/RenderEntry';
import { useRenderUi } from '../../editor/render/renderUi.store';
import { fixtureProps } from '../../editor/three/fixtureLights';
import { Lights } from '../../editor/three/Lights';
import { PlacedItemMesh } from '../../editor/three/PlacedItemMesh';
import { RoomShell } from '../../editor/three/RoomShell';

/**
 * LV-8i-1d dev harness (`/dev/render-harness`, only with `vite dev`): the REAL editor three components (RoomShell with a window and a door,
 * PlacedItemMesh items, the live Lights) inside a real R3F Canvas, with the REAL render bridge, button and view. No API, no login: the store is
 * loaded locally and the products have no model files (box placeholders), so nothing is fetched. `window.__renderHarness` exposes the live
 * frame counter for the end-to-end script (it must keep counting after a render).
 */
const ROOM = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [
    { id: 'window-1', wallIndex: 0, type: 'WINDOW', width: 1.6, height: 1.3, sillHeight: 0.9, offset: 1.7, swing: 'NONE' },
    { id: 'door-1', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.2, swing: 'INWARD_LEFT' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [],
  structureOpenings: [],
} as unknown as RoomDocument;

const bare = { asset: null, currentValidatedAsset: null, assetVersions: [] } as Partial<EditorProduct>;
const PRODUCTS = [
  product('sofa', { anchorType: 'FLOOR', width: 2, depth: 0.9, height: 0.8, name: 'Sofa', ...bare }),
  product('table', { anchorType: 'FLOOR', width: 1.1, depth: 0.7, height: 0.45, name: 'Coffee table', ...bare }),
  product('spot', { anchorType: 'CEILING', fixtureType: 'SPOT', width: 0.09, depth: 0.09, height: 0.05, name: 'Spot', ...bare }),
  product('lamp', { anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP', width: 0.4, depth: 0.4, height: 1.6, name: 'Floor lamp', ...bare }),
  product('shelf', { anchorType: 'WALL', allowedAnchors: ['WALL'], width: 0.8, depth: 0.25, height: 0.3, name: 'Shelf', ...bare }),
];

const item = (id: string, productId: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y, z },
  rotationY: 0,
  anchor,
  origin: 'MANUAL',
  ...extra,
});
const ITEMS: PlacedItem[] = [
  item('sofa-1', 'sofa', 'FLOOR', 3.6, 0, 3.4, { rotationY: Math.PI }),
  item('table-1', 'table', 'FLOOR', 2.4, 0, 2.2),
  item('spot-1', 'spot', 'CEILING', 1.5, 2.7, 1.5),
  item('spot-2', 'spot', 'CEILING', 2.5, 2.7, 2.5),
  item('spot-3', 'spot', 'CEILING', 3.5, 2.7, 1.5),
  item('lamp-1', 'lamp', 'FLOOR', 4.5, 0, 0.7),
  item('shelf-1', 'shelf', 'WALL', 3.9, 1.5, 0.13, { wallIndex: 0 }),
];

function loadHarnessStore() {
  const base = emptyScene('r');
  // ?daylight=off: no sun (the room is lit by its lamps only), to see the lamps' own light.
  const daylightOff = new URLSearchParams(window.location.search).get('daylight') === 'off';
  const lighting = daylightOff ? { ...base.lighting, exterior: { azimuth: 200, elevation: 30, intensity: 0 } } : base.lighting;
  const scene = SceneDocumentSchema.parse({ ...base, items: ITEMS, lighting });
  useEditorStore.setState({ cameraMode: 'ORBIT' });
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'Render harness', version: 1, room: ROOM, scene, products: PRODUCTS });
  useEditorStore.setState({ selectedId: null });
}

const frames = { count: 0 };
function FrameCounter() {
  useFrame(() => {
    frames.count++;
  });
  return null;
}

function Contents() {
  const room = useEditorStore((s) => s.room)!;
  const scene = useEditorStore((s) => s.scene)!;
  const products = useEditorStore((s) => s.products);
  return (
    <>
      <color attach="background" args={['#cfd6dd']} />
      <Lights room={room} scene={scene} products={products} />
      <RoomShell room={room} scene={scene} />
      {scene.items.map((placed) => {
        const p = products[placed.productId];
        if (!p) return null;
        return (
          <PlacedItemMesh
            key={placed.id}
            item={placed}
            product={p}
            selected={false}
            groupSelected={false}
            blocked={false}
            warned={false}
            editable={false}
            interactive={false}
            {...fixtureProps(p, { on: true }, true)}
          />
        );
      })}
    </>
  );
}

export function RenderHarnessPage() {
  const [loaded] = useState(() => {
    loadHarnessStore();
    return true;
  });
  const loopPaused = useRenderUi((s) => s.liveLoopPaused);
  useEffect(() => {
    (window as unknown as { __renderHarness?: unknown }).__renderHarness = {
      frames: () => frames.count,
      loopPaused: () => useRenderUi.getState().liveLoopPaused,
    };
  }, []);
  if (!loaded) return null;
  // ?camera=outside: the camera looks at the room from outside (Render must refuse with its plain text).
  const outside = new URLSearchParams(window.location.search).get('camera') === 'outside';
  return (
    <div className="fixed inset-0 bg-ink-100" data-testid="render-harness">
      <Canvas
        frameloop={loopPaused ? 'never' : 'always'}
        shadows={DISPLAY_SHADOWS}
        gl={DISPLAY_GL}
        dpr={[1, 1.75]}
        camera={{ fov: 60, position: outside ? [9, 5, 10] : [2.5, 1.5, 3.7], near: 0.05, far: 200 }}
        onCreated={({ camera }) => camera.lookAt(2.5, outside ? 0.5 : 1.1, outside ? 2 : 0)}
      >
        <Contents />
        <FrameCounter />
        <RenderBridge />
      </Canvas>
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center">
        <RenderWalkButton />
      </div>
      <RenderHost />
    </div>
  );
}
