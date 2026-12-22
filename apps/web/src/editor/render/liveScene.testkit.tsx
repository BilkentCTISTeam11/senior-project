// @vitest-environment jsdom
/**
 * LV-8i-1b test kit: mounts as much of the REAL editor three tree as a renderer-less harness allows (R3F `createRoot` with a stubbed renderer,
 * frameloop 'never', `advance` runs the real fade loops) and hands back the three `Scene`. IMPORT THIS FILE FIRST in a test: its `vi.mock`s
 * (drei, device, proxy texture, i18n, proxy templates) are registered when it evaluates, before the editor modules load.
 *
 * Real: RoomShell (walls, floor, ceiling, openings, door arc, outlines, the real fade frame loop), PlacedItemMesh items
 * (plain, fixture, metal GLB, a wall item that fades, a placeholder box), CapturedObjectsMesh, SunHandle, RoomMeasurements, ItemMeasurement,
 * SpacingLines, selection ring / outline / height handle, the fixtures' glow halos (S1-03b `FixtureHalos`).
 * Stand-ins: drei `Line` / `Edges` / `Html` are forwarded to a plain three `Line` / `LineSegments` / `Group` carrying the same props
 * (drei itself forwards `userData`, `name`, `renderOrder`), so untagged ones are still visible to the lint; `useGLTF` returns synthetic GLBs.
 * Not mounted: Lights, camera rigs, CeilingHolePreview / PlacementHintLine / draft opening (need a drag or hint state) -- covered by element props
 * in `tagging.sources.test.tsx`.
 */
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import { emptyScene, rectangularRoomPolygon, SceneDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { product } from '../recessTestKit';
import { useEditorStore } from '../editor.store';
import { fixtureProps } from '../three/fixtureLights';
import { CapturedObjectsMesh } from '../three/CapturedObjectsMesh';
import { FixtureHalos } from '../three/FixtureHalos';
import { HumanReference } from '../three/HumanReference';
import { RoomMeasurements, SpacingLines } from '../three/MeasurementOverlay';
import { PlacedItemMesh } from '../three/PlacedItemMesh';
import { RoomShell } from '../three/RoomShell';
import { SunHandle } from '../three/SunHandle';

const device = vi.hoisted(() => ({ touch: false }));
vi.mock('../../lib/device', () => ({ isTouchFirst: () => device.touch, deviceTier: () => 'desktop' }));
vi.mock('../three/proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
// jsdom has no 2D canvas: the procedural surface textures are left out (colour only).
vi.mock('../three/surfaceTextures', async (original) => ({ ...(await original<Record<string, unknown>>()), surfaceMaps: () => ({ map: null, bumpMap: null, bumpScale: 0 }) }));
vi.mock('../editor.api', async (original) => ({ ...(await original<Record<string, unknown>>()), useProxyTemplates: () => ({ data: [] }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three');
  const cache = new Map<string, { scene: InstanceType<typeof Group> }>();
  const strip = ({ points: _p, color: _c, lineWidth: _w, segments: _s, opacity: _o, ...rest }: Record<string, unknown>) => rest;
  return {
    Line: (props: Record<string, unknown>) => <line {...(strip(props) as object)} />,
    Edges: (props: Record<string, unknown>) => <lineSegments {...(strip(props) as object)} />,
    Html: ({ children: _children, ...rest }: Record<string, unknown>) => <group {...(strip(rest) as object)} />,
    useGLTF: (url: string) => {
      const hit = cache.get(url);
      if (hit) return hit;
      const scene = new Group();
      const metal = url.includes('lamp');
      const body = new Mesh(new BoxGeometry(0.3, 0.4, 0.3), new MeshStandardMaterial({ color: '#888888', metalness: metal ? 0.9 : 0, roughness: 0.5 }));
      body.name = 'Body';
      scene.add(body);
      if (url.includes('spot')) {
        const glow = new Mesh(new BoxGeometry(0.08, 0.01, 0.08), new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff' }));
        glow.name = 'Glow';
        scene.add(glow);
      }
      const loaded = { scene };
      cache.set(url, loaded);
      return loaded;
    },
  };
});
// jsdom logs "not implemented" for a 2D context; the sky card and similar fall back to a flat colour when there is none.
HTMLCanvasElement.prototype.getContext = (() => null) as never;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

export const LIVE_ROOM: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [
    { id: 'window-1', wallIndex: 0, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
    { id: 'door-1', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
  ],
  capturedObjects: [{ id: 'cap-1', category: 'seating.sofa', width: 1, depth: 0.6, height: 0.9, position: { x: 3.5, y: 0, z: 3 }, rotationY: 0, visible: true, userCorrected: false }],
  // A platform and a dropped ceiling against the x = 0 wall: raised top / riser / wall caps and the dropped ceiling surfaces mount too.
  raisedAreas: [{ id: 'raised-1', x: 0, z: 0.5, width: 1.5, depth: 1.5, elevation: 0.2 }],
  ceilingAreas: [{ id: 'drop-1', x: 0, z: 0.5, width: 1.5, depth: 1.5, elevation: 0.3 }],
  structures: [],
  structureOpenings: [],
} as unknown as RoomDocument;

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

export const LIVE_PRODUCTS = [
  product('sofa', { anchorType: 'FLOOR', width: 2, depth: 0.9, height: 0.8 }),
  product('spot', { anchorType: 'CEILING', fixtureType: 'SPOT', width: 0.09, depth: 0.09, height: 0.05 }),
  product('lamp', { anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP', width: 0.4, depth: 0.4, height: 1.6 }),
  product('shelf', { anchorType: 'WALL', allowedAnchors: ['WALL'], width: 0.8, depth: 0.25, height: 0.3 }),
  product('pendant', { anchorType: 'CEILING', fixtureType: 'PENDANT', width: 0.4, depth: 0.4, height: 0.5 }),
  product('nomodel', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.5, asset: null, currentValidatedAsset: null, assetVersions: [] } as never),
];
export const LIVE_ITEMS: PlacedItem[] = [
  item('sofa-1', 'sofa', 'FLOOR', 2.5, 0, 2.5),
  item('spot-1', 'spot', 'CEILING', 2.5, 2.7, 2),
  item('lamp-1', 'lamp', 'FLOOR', 4.2, 0, 0.6),
  // Hangs on wall 0 (z = 0): fades with it when the camera is behind that wall.
  item('shelf-1', 'shelf', 'WALL', 3.4, 1.4, 0.13, { wallIndex: 0 }),
  item('box-1', 'nomodel', 'FLOOR', 1, 0, 3),
  // Hangs 1.9 m: a selected pendant has the height handle (and its drop readout while dragged).
  item('pendant-1', 'pendant', 'CEILING', 3.5, 1.9, 2.8),
];

export interface LiveSceneOptions {
  /** Camera position; behind wall 0 (z < 0) fades that wall, inside the room keeps all walls. Default: inside, looking at wall 0. */
  camera?: [number, number, number];
  /** Selected item (outline, ring, measurements, height handle). Default 'spot-1'. */
  selectedId?: string | null;
  /** Frames to advance after mounting (the fade damps toward its target). Default 40. */
  frames?: number;
  /** A touch-first device (touch hit boxes, the wider handle proxy). Default false. */
  touch?: boolean;
  /** Raw `scene.designZones` (parsed by the scene schema): a skylight (`CEILING_OPENING`), ceiling / floor / wall zones. */
  designZones?: unknown[];
  /** The opening being placed (drawn by `DraggableOpening`). */
  draftOpeningId?: string;
  /** Extra store state applied after the scene is loaded (e.g. `{ dragging: true }` for the hole preview and the floor marker). */
  store?: Record<string, unknown>;
}

export const SKYLIGHT_ZONE = { id: 'sky-1', kind: 'CEILING_OPENING', x: 3.5, z: 1.2, width: 1, depth: 1, wellDepth: 0.3, host: 'ROOF' };
export const CEILING_ZONE = { id: 'cz-1', kind: 'CEILING_ZONE', polygon: [[0.5, 2.2], [2.5, 2.2], [2.5, 3.5], [0.5, 3.5]], finish: { key: 'ceiling/paint-white', colorHex: '#336699' } };

export interface LiveScene {
  scene: THREE.Scene;
  camera: PerspectiveCamera;
  /** Runs `count` more frames (the real fade loops). */
  advance(count?: number): Promise<void>;
  /** Replaces the store's design scene (e.g. a new floor material: the leaving surface appears) and runs `frames` frames. */
  update(mutate: (scene: SceneDocument) => SceneDocument, frames?: number): Promise<void>;
  unmount(): Promise<void>;
}

function LiveTree({ selectedId }: { selectedId: string | null }) {
  const room = useEditorStore((s) => s.room)!;
  const scene = useEditorStore((s) => s.scene)!;
  const products = useEditorStore((s) => s.products);
  return (
    <>
      <RoomShell room={room} scene={scene} />
      <CapturedObjectsMesh objects={room.capturedObjects as never} editable />
      <SunHandle room={room} scene={scene} />
      <SpacingLines />
      <RoomMeasurements room={room} mode="ORBIT" />
      {scene.items.map((placed) => {
        const p = products[placed.productId];
        if (!p) return null;
        return (
          <PlacedItemMesh
            key={placed.id}
            item={placed}
            product={p}
            selected={placed.id === selectedId}
            groupSelected={false}
            blocked={false}
            warned={false}
            editable
            interactive
            {...fixtureProps(p, { on: true })}
          />
        );
      })}
      <FixtureHalos room={room} scene={scene} products={products} />
      <HumanReference mode="ORBIT" />
    </>
  );
}

export async function mountLiveScene(options: LiveSceneOptions = {}): Promise<LiveScene> {
  device.touch = options.touch ?? false;
  const selectedId = options.selectedId === undefined ? 'spot-1' : options.selectedId;
  const designScene = SceneDocumentSchema.parse({ ...emptyScene('r'), items: LIVE_ITEMS, ...(options.designZones ? { designZones: options.designZones } : {}) });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: 'lighting' });
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: LIVE_ROOM, scene: designScene, products: LIVE_PRODUCTS });
  useEditorStore.setState({
    selectedId,
    selectedCapturedId: 'cap-1',
    selectedShell: { kind: 'opening', id: 'door-1' },
    hoveredShell: { kind: 'wall', index: 2 },
    activeOpeningId: 'door-1',
    ...(options.draftOpeningId ? { draftOpeningId: options.draftOpeningId } : {}),
    hoveredItemId: 'sofa-1',
    measurements: { room: true, dimensions: true, spacing: true, person: true },
    validation: { clearances: [{ itemId: 'sofa-1', nearestWall: { wallIndex: 1, distance: 0.5 }, neighbours: [] }] },
  ...options.store,
  } as never);
  const SIZE = { width: 400, height: 400, top: 0, left: 0 };
  const container = document.createElement('div');
  const canvas = document.createElement('canvas');
  container.appendChild(canvas);
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: 400, bottom: 400 }) as DOMRect;
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  const camera = new PerspectiveCamera(50, 1, 0.05, 200);
  const at = options.camera ?? [2.5, 1.6, 3.8];
  camera.position.set(...at);
  camera.lookAt(2.5, 1.2, 0);
  camera.updateMatrixWorld(true);
  const root: ReconcilerRoot<HTMLCanvasElement> = createRoot(canvas);
  await root.configure({
    gl: {
      domElement: canvas,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: false, type: 0, needsUpdate: false },
      render: () => {},
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
    } as never,
    camera,
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root.render(<LiveTree selectedId={selectedId} />));
  let clock = 1000;
  const run = async (count: number) => {
    for (let i = 0; i < count; i++) {
      clock += 50;
      await act(async () => advance(clock));
    }
  };
  await run(options.frames ?? 40);
  return {
    scene: _roots.get(canvas)!.store.getState().scene,
    camera,
    advance: run,
    update: async (mutate, frames = 2) => {
      await act(async () => useEditorStore.setState((s) => ({ scene: mutate(s.scene!) })));
      await run(frames);
    },
    unmount: async () => {
      await act(async () => root.unmount());
    },
  };
}
