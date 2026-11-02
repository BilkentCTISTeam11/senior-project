// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Object3D, PerspectiveCamera, PointLight, RectAreaLight, SpotLight } from 'three';
import { INTERIOR_SLOTS, PANEL_PENUMBRA, SPOT_PENUMBRA } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, product, room, sceneOf } from '../recessTestKit';
import { Lights } from './Lights';

// CV2-16a: the viewport lights of PANEL / LINEAR fixtures, asserted on the three.js light objects in a real R3F tree with a stubbed
// renderer (never on pixels; the screenshots are in CV2-16a-validation.md).
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
const stubRenderer = (target: HTMLCanvasElement) => ({
  domElement: target,
  xr: {
    enabled: false,
    isPresenting: false,
    setAnimationLoop: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  shadowMap: { enabled: false, type: 0, needsUpdate: false },
  render: () => {},
  setSize: () => {},
  setPixelRatio: () => {},
  getPixelRatio: () => 1,
  dispose: () => {},
});
const ceilingItem = (
  id: string,
  productId: string,
  x: number,
  z: number,
  rotationY = 0,
): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.95, z },
  rotationY,
  anchor: 'CEILING',
  origin: 'MANUAL',
});
const panel = product('panel', {
  anchorType: 'CEILING',
  fixtureType: 'PANEL',
  width: 0.6,
  depth: 0.6,
  height: 0.04,
});
const spot = product('spot', {
  anchorType: 'CEILING',
  fixtureType: 'SPOT',
  width: 0.09,
  depth: 0.09,
  height: 0.05,
});
const chandelier = product('chandelier', {
  anchorType: 'CEILING',
  fixtureType: 'CHANDELIER',
  width: 0.6,
  depth: 0.6,
  height: 0.6,
});
const wallPanel = product('wall-panel', {
  anchorType: 'WALL',
  fixtureType: 'PANEL',
  width: 0.6,
  depth: 0.05,
  height: 0.6,
});

function Harness({ tier }: { tier: 'desktop' | 'touch' }) {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene ? <Lights room={room} scene={scene} products={products} tier={tier} /> : null;
}
async function mount(
  items: PlacedItem[],
  quality: 'standard' | 'high',
  tier: 'desktop' | 'touch' = 'desktop',
) {
  loadScene(sceneOf(items), [panel, spot, chandelier, wallPanel]);
  useEditorStore.setState({ lightQuality: quality });
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Harness tier={tier} />));
}
const all = <T extends Object3D>(type: new (...args: never[]) => T): T[] => {
  const found: T[] = [];
  _roots
    .get(canvas)!
    .store.getState()
    .scene.traverse((o) => o instanceof type && found.push(o as T));
  return found;
};
const live = <T extends { intensity: number }>(lights: T[]) =>
  lights.filter((l) => l.intensity > 0);

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () =>
    ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('CV2-16a viewport lights', () => {
  it('standard: a PANEL is a soft downward spot (the form follows the angle, not the SPOT type); no area light is mounted', async () => {
    await mount([ceilingItem('p1', 'panel', 2, 2), ceilingItem('s1', 'spot', 4, 4)], 'standard');
    const spots = live(all(SpotLight));
    expect(spots).toHaveLength(2);
    const byX = (x: number) => spots.find((l) => Math.abs(l.position.x - x) < 1e-6)!;
    expect(byX(2).penumbra).toBe(PANEL_PENUMBRA);
    expect(byX(2).angle).toBeCloseTo(Math.PI / 3);
    expect(byX(4).penumbra).toBe(SPOT_PENUMBRA);
    expect(live(all(PointLight))).toHaveLength(0);
    expect(all(RectAreaLight)).toHaveLength(0);
  });

  it("high (desktop): a fixed parked set of INTERIOR_SLOTS area lights; the panel drives its slot's rect instead of its spot", async () => {
    await mount(
      [ceilingItem('p1', 'panel', 2, 2, Math.PI / 4), ceilingItem('s1', 'spot', 4, 4)],
      'high',
    );
    const rects = all(RectAreaLight);
    expect(rects).toHaveLength(INTERIOR_SLOTS);
    const lit = live(rects);
    expect(lit).toHaveLength(1);
    expect(lit[0]!.width).toBeCloseTo(0.6);
    expect(lit[0]!.height).toBeCloseTo(0.6);
    expect(lit[0]!.castShadow).toBe(false);
    // Facing down: its -Z axis points to -Y.
    const facing = new THREE.Vector3(0, 0, -1).applyEuler(lit[0]!.rotation);
    expect(facing.y).toBeCloseTo(-1);
    // The panel's spot is parked; the SPOT keeps its cone.
    const spots = live(all(SpotLight));
    expect(spots).toHaveLength(1);
    expect(spots[0]!.position.x).toBeCloseTo(4);
  });

  it('high: toggling lamps never adds or removes a light (no program recompiles)', async () => {
    await mount([ceilingItem('p1', 'panel', 2, 2), ceilingItem('c1', 'chandelier', 4, 4)], 'high');
    const count = () => [all(RectAreaLight).length, all(SpotLight).length, all(PointLight).length];
    const before = count();
    await act(async () => useEditorStore.getState().setFixtureLight('p1', { on: false }));
    expect(count()).toEqual(before);
    expect(live(all(RectAreaLight))).toHaveLength(0);
    await act(async () => useEditorStore.getState().setFixtureLight('p1', { on: true }));
    expect(count()).toEqual(before);
    expect(live(all(RectAreaLight))).toHaveLength(1);
  });

  it('high: an area light casts no shadow, so its shadow goes to the next real light', async () => {
    // Slots: chandelier (rank 0), the panel (rank 2, nearest the centre), the spot. Desktop has 2 shadow casters.
    const items = [
      ceilingItem('c1', 'chandelier', 1, 1),
      ceilingItem('p1', 'panel', 3, 3),
      ceilingItem('s1', 'spot', 5, 5),
    ];
    const casters = () =>
      [...live(all(SpotLight)), ...live(all(PointLight))]
        .filter((l) => l.castShadow)
        .map((l) => Math.round(l.position.x));
    await mount(items, 'standard');
    expect(casters().sort()).toEqual([1, 3]);
    await act(async () => root!.unmount());
    await mount(items, 'high');
    expect(casters().sort()).toEqual([1, 5]);
  });

  it("high: a PANEL on a wall faces the room along the wall's inward normal, upright", async () => {
    const wall = {
      ...ceilingItem('w1', 'wall-panel', 3, 0.03),
      anchor: 'WALL' as const,
      wallIndex: 0,
      position: { x: 3, y: 1.6, z: 0.03 },
    };
    await mount([wall], 'high');
    const [rect] = live(all(RectAreaLight));
    expect(rect).toBeDefined();
    const facing = new THREE.Vector3(0, 0, -1).applyEuler(rect!.rotation);
    expect(facing.y).toBeCloseTo(0);
    // Towards the room centre (3, 3) from the wall it hangs on.
    const toCentre = new THREE.Vector3(3 - rect!.position.x, 0, 3 - rect!.position.z).normalize();
    expect(facing.dot(toCentre)).toBeGreaterThan(0.9);
    expect(rect!.width).toBeCloseTo(0.6);
    expect(rect!.height).toBeCloseTo(0.6);
  });

  it('touch never mounts area lights, whatever the stored preference', async () => {
    await mount([ceilingItem('p1', 'panel', 2, 2)], 'high', 'touch');
    expect(all(RectAreaLight)).toHaveLength(0);
    expect(live(all(SpotLight))).toHaveLength(1);
  });
});

describe('CV2-16a: area lights only light standard/physical materials; every room and product material is one', () => {
  // RectAreaLight affects MeshStandardMaterial and MeshPhysicalMaterial only. This lists the material types the editor's 3D code
  // creates; the unlit ones are overlays and proxies (selection, measurements, light discs) that no light should change.
  const UNLIT_OVERLAY = new Set([
    'MeshBasicMaterial',
    'LineBasicMaterial',
    'LineDashedMaterial',
    'SpriteMaterial',
    'ShadowMaterial',
    'MeshDepthMaterial',
    'MeshDistanceMaterial',
  ]);
  const LIT = new Set(['MeshStandardMaterial', 'MeshPhysicalMaterial']);
  // Every non-test source file of the editor, as text.
  const sources = import.meta.glob(
    ['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts', '!../**/*.test.tsx'],
    {
      query: '?raw',
      import: 'default',
      eager: true,
    },
  ) as Record<string, string>;
  it('lists the material types in use', () => {
    const used = new Set<string>();
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    for (const text of Object.values(sources)) {
      for (const match of text.matchAll(/new (\w+Material)\(/g)) used.add(match[1]!);
      for (const match of text.matchAll(
        /<(mesh\w*Material|line\w*Material|sprite\w*Material|shadow\w*Material)\b/g,
      ))
        used.add(match[1]![0]!.toUpperCase() + match[1]!.slice(1));
    }
    expect(used.size).toBeGreaterThan(0);
    for (const type of used) expect(LIT.has(type) || UNLIT_OVERLAY.has(type), type).toBe(true);
    expect([...used].filter((type) => LIT.has(type)).length).toBeGreaterThan(0);
  });
});
