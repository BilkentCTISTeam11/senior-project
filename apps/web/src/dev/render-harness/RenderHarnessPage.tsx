import { Canvas, useFrame, useThree } from '@react-three/fiber';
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
import { RENDER_SIZES, renderBudget, type RenderSizeChoice } from '../../editor/render/renderChoices';
import { prepareRender } from '../../editor/render/renderPrepare';
import { startRender } from '../../editor/render/renderSession';
import type { Camera } from 'three';

/**
 * LV-8i-1d dev harness (`/dev/render-harness`, only with `vite dev`): the REAL editor three components (RoomShell with a window and a door,
 * PlacedItemMesh items, the live Lights) inside a real R3F Canvas, with the REAL render bridge, button and view. No API, no login: the store is
 * loaded locally and the products have no model files (box placeholders), so nothing is fetched. `window.__renderHarness` exposes the live
 * frame counter for the end-to-end script (it must keep counting after a render).
 * PRO-V1-7b: `renderOnce` runs one whole session from one of four poses, as a batch would (e2e/render-memory.spec.ts measures many in a
 * row). `?triangles=<n>` adds one mesh of about that many triangles, so what a session copies is not negligible.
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

const POSES: { eye: [number, number, number]; target: [number, number, number] }[] = [
  { eye: [2.5, 1.5, 3.7], target: [2.5, 1.1, 0] },
  { eye: [0.6, 1.5, 3.5], target: [4, 1, 0.5] },
  { eye: [4.4, 1.5, 3.5], target: [1, 1, 0.5] },
  { eye: [0.6, 1.5, 0.6], target: [4, 1, 3.5] },
];
let liveCamera: Camera | null = null;
function CameraProbe() {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    liveCamera = camera;
  }, [camera]);
  return null;
}

/** The pictures of a batch stay in memory as JPEG (PRO-V1-7b D4); the HDR handle does not. */
const pictures: Blob[] = [];
let samples = 0;
async function renderOnce(index: number, size: RenderSizeChoice) {
  const pose = POSES[index % POSES.length]!;
  if (!liveCamera) throw new Error('no live camera');
  liveCamera.position.set(...pose.eye);
  liveCamera.lookAt(...pose.target);
  liveCamera.updateMatrixWorld();
  samples = 0;
  const from = frames.count;
  while (frames.count < from + 3) await new Promise((resolve) => setTimeout(resolve, 20));
  const started = performance.now();
  const prepared = await prepareRender(RENDER_SIZES[size]);
  if (!prepared.ok) throw new Error(prepared.reason);
  const { width, height } = prepared;
  const budget = renderBudget('fast', width, height);
  const handle = startRender(
    {
      scene: prepared.scene, camera: prepared.camera, width, height, release: prepared.release, illuminant: prepared.report.illuminantRgb,
      night: prepared.night, skyOnly: prepared.skyOnly, timeCapSeconds: budget.timeCapSeconds, denoiseTimeoutMs: budget.denoiseTimeoutMs,
      onProgress: (progress) => {
        samples = progress.samples;
      },
    },
    // Dynamic, as in the app: a static import would be a second door to the tracer chunk (`renderImports.test.ts`).
    (await import('../../editor/render/renderDefaults')).defaultRenderDeps(prepared.frameLoop),
  );
  const outcome = await handle.done;
  const base = { outcome, width, height, wallSeconds: (performance.now() - started) / 1000, jpegBytes: 0, mean: 0 };
  const picture = outcome.status === 'done' ? handle.rgba(0) : null;
  if (!picture) return base;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
  if (!jpeg) throw new Error('no jpeg');
  pictures.push(jpeg);
  let sum = 0;
  for (let i = 1; i < picture.data.length; i += 4) sum += picture.data[i]!;
  return { ...base, jpegBytes: jpeg.size, mean: sum / (picture.data.length / 4) };
}

function Contents() {
  const room = useEditorStore((s) => s.room)!;
  const scene = useEditorStore((s) => s.scene)!;
  const products = useEditorStore((s) => s.products);
  const triangles = Number(new URLSearchParams(window.location.search).get('triangles') ?? 0);
  return (
    <>
      <color attach="background" args={['#cfd6dd']} />
      <Lights room={room} scene={scene} />
      <RoomShell room={room} scene={scene} />
      {triangles > 0 && (
        <mesh position={[2.5, 1.3, 1.6]}>
          <torusKnotGeometry args={[0.35, 0.1, Math.max(3, Math.round(triangles / 200)), 100]} />
          <meshStandardMaterial color="#8a6d4b" roughness={0.6} />
        </mesh>
      )}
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
            {...fixtureProps(p, { on: true })}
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
      renderOnce,
      samples: () => samples,
      picture: async (index: number) => [...new Uint8Array(await pictures[index]!.arrayBuffer())],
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
        <CameraProbe />
        <RenderBridge />
      </Canvas>
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center">
        <RenderWalkButton />
      </div>
      <RenderHost />
    </div>
  );
}
