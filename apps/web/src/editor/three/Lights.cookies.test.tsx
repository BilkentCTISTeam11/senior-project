// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, SpotLight } from 'three';
import { DEFAULT_SPOT_PRODUCT_ID, INTERIOR_SLOTS } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { renderCapabilities } from '../lightOptics';
import { loadScene, product, room, sceneOf } from '../recessTestKit';
import { Lights } from './Lights';
import { ovalCookie, padCookie } from './cookieTextures';
import { resetCookieSessionCap } from './useCookieSlots';

// CV2-20 20b: the spot maps of the cookie optics, asserted on the three.js light objects of a real R3F tree with a stubbed renderer.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let parallelCompile = false;
const stubRenderer = (target: HTMLCanvasElement) => ({
  extensions: { has: (name: string) => parallelCompile && name === 'KHR_parallel_shader_compile' },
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
const ceilingItem = (id: string, productId: string, x: number, z: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.95, z },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});
const spotProduct = (id: string) =>
  product(id, {
    anchorType: 'CEILING',
    fixtureType: 'SPOT',
    width: 0.09,
    depth: 0.09,
    height: 0.05,
  });

function Harness({ tier }: { tier: 'desktop' | 'touch' }) {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene ? <Lights room={room} scene={scene} products={products} tier={tier} /> : null;
}
async function mount(
  items: PlacedItem[],
  tier: 'desktop' | 'touch' = 'desktop',
  productIds = [DEFAULT_SPOT_PRODUCT_ID, 'plain-spot'],
) {
  loadScene(sceneOf(items), productIds.map(spotProduct));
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
const spots = () => {
  const found: SpotLight[] = [];
  _roots
    .get(canvas)!
    .store.getState()
    .scene.traverse((o) => o instanceof SpotLight && found.push(o));
  return found;
};
const mapped = () => spots().filter((l) => l.map);

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () =>
    ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  resetCookieSessionCap();
  parallelCompile = false;
  useEditorStore.setState({ sheet: null });
});
afterEach(async () => {
  renderCapabilities.cookieOptics = false;
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

const items = [
  ceilingItem('a', DEFAULT_SPOT_PRODUCT_ID, 1, 1),
  ceilingItem('b', DEFAULT_SPOT_PRODUCT_ID, 3, 3),
  ceilingItem('c', DEFAULT_SPOT_PRODUCT_ID, 5, 5),
];

describe('Lights with the cookie render off: nothing changes', () => {
  beforeEach(() => {
    renderCapabilities.cookieOptics = false;
  });

  it('no spot carries a map and the default near plane stays', async () => {
    await mount(items);
    expect(spots()).toHaveLength(INTERIOR_SLOTS);
    expect(mapped()).toHaveLength(0);
    for (const light of spots()) expect(light.shadow.camera.near).toBe(0.5);
  });
});

describe('Lights with the cookie render on', () => {
  beforeEach(() => {
    renderCapabilities.cookieOptics = true;
  });

  it('a scene with a spot that takes a cookie mounts the K padded maps from the first frame (desktop 3, touch 2), on the last elements', async () => {
    await mount(items);
    expect(mapped()).toHaveLength(3);
    expect(spots().map((l) => l.map === padCookie())).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it('the maps keep NoColorSpace (R3F would turn a texture assigned to a `map` prop into an sRGB one, and the GPU would decode the cookie weights)', async () => {
    await mount(items);
    await act(async () => useEditorStore.getState().setFixtureLight('a', { optic: 'OVAL' }));
    expect(mapped().length).toBeGreaterThan(0);
    for (const light of mapped()) expect(light.map!.colorSpace).toBe(THREE.NoColorSpace);
  });

  it('touch mounts 2', async () => {
    await mount(items, 'touch');
    expect(mapped()).toHaveLength(2);
  });

  it('a scene whose spots cannot wear a cookie (no light spec) mounts no map at all', async () => {
    await mount([ceilingItem('p', 'plain-spot', 2, 2)]);
    expect(mapped()).toHaveLength(0);
  });

  it('every map-carrying spot has near = 0.05 (S0: otherwise the wall point 0.25 m below a wash ignores the cookie); the others keep 0.5', async () => {
    await mount(items);
    for (const light of spots()) expect(light.shadow.camera.near).toBe(light.map ? 0.05 : 0.5);
  });

  it('picking OVAL swaps a texture on a map that already exists: the same lights carry maps, the count never changes', async () => {
    await mount(items);
    const before = spots().map((l) => !!l.map);
    await act(async () => useEditorStore.getState().setFixtureLight('a', { optic: 'OVAL' }));
    expect(spots().map((l) => !!l.map)).toEqual(before);
    expect(mapped()).toHaveLength(3);
    const oval = spots().filter((l) => l.map === ovalCookie());
    expect(oval).toHaveLength(1);
    // The light that wears it is the OVAL spot, aimed 1 mm to the side of straight down (the oval's axis offset).
    expect(oval[0]!.position.x).toBeCloseTo(1);
    expect(oval[0]!.intensity).toBeGreaterThan(0);
    // Un-picking it puts the pad back.
    await act(async () => useEditorStore.getState().setFixtureLight('a', { optic: null }));
    expect(mapped()).toHaveLength(3);
    expect(spots().filter((l) => l.map === ovalCookie())).toHaveLength(0);
  });

  it('a WASH next to a wall gets its own texture and its aim at the wall; out of reach it is a plain cone on a pad', async () => {
    await mount([
      ceilingItem('w', DEFAULT_SPOT_PRODUCT_ID, 0.5, 3),
      ceilingItem('far', DEFAULT_SPOT_PRODUCT_ID, 3, 3),
    ]);
    await act(async () => useEditorStore.getState().setFixtureLight('w', { optic: 'WASH' }));
    const wash = spots().find((l) => l.map && l.map !== padCookie());
    expect(wash).toBeDefined();
    expect(wash!.penumbra).toBe(0.05); // the near-hard edge (20b finding), the cookie softens the sides
    await act(async () => useEditorStore.getState().setFixtureLight('w', { optic: null }));
    await act(async () => useEditorStore.getState().setFixtureLight('far', { optic: 'WASH' }));
    expect(spots().filter((l) => l.map && l.map !== padCookie())).toHaveLength(0); // out of reach: no cookie
    expect(mapped()).toHaveLength(3);
  });

  it('more cookie lights than maps: the first K wear them, the rest are plain cones and the map count stays K', async () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      ceilingItem(`m${i}`, DEFAULT_SPOT_PRODUCT_ID, 1 + i, 2),
    );
    await mount(many);
    for (let i = 0; i < 5; i += 1)
      await act(async () => useEditorStore.getState().setFixtureLight(`m${i}`, { optic: 'OVAL' }));
    expect(mapped()).toHaveLength(3);
    expect(spots().filter((l) => l.map === ovalCookie())).toHaveLength(3);
  });

  it('placing the first spot that takes a cookie in a scene without one arms the maps (K appears once, at placement, not at pick time)', async () => {
    await mount([ceilingItem('p', 'plain-spot', 2, 2)]);
    expect(mapped()).toHaveLength(0);
    await act(async () =>
      useEditorStore.setState((s) => ({
        scene: {
          ...s.scene!,
          items: [...s.scene!.items, ceilingItem('n', DEFAULT_SPOT_PRODUCT_ID, 4, 4)],
        },
      })),
    );
    expect(mapped()).toHaveLength(3);
  });
});

describe('arming policy (review M5)', () => {
  beforeEach(() => {
    renderCapabilities.cookieOptics = true;
    parallelCompile = true;
  });

  it('desktop is armed from the first frame', async () => {
    await mount(items);
    expect(mapped()).toHaveLength(3);
  });

  it('touch with parallel compile: no maps until the Lighting sheet opens, then armed for the session (closing the sheet never disarms)', async () => {
    await mount(items, 'touch');
    expect(mapped()).toHaveLength(0);
    await act(async () => useEditorStore.getState().openSheet('lighting'));
    expect(mapped()).toHaveLength(2);
    await act(async () => useEditorStore.getState().openSheet(null));
    expect(mapped()).toHaveLength(2);
  });

  it('touch with an OVAL or WASH already stored is armed from the first frame', async () => {
    loadScene(
      {
        ...sceneOf(items),
        lighting: {
          preset: 'DAYLIGHT',
          fixtureItemId: null,
          fixtures: [{ itemId: 'a', on: true, intensity: 1, optic: 'OVAL' }],
        },
      },
      [spotProduct(DEFAULT_SPOT_PRODUCT_ID), spotProduct('plain-spot')],
    );
    root = createRoot(canvas);
    await root.configure({
      gl: stubRenderer(canvas) as never,
      camera: new PerspectiveCamera(50, 1, 0.05, 200),
      size: SIZE,
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    await act(async () => root!.render(<Harness tier="touch" />));
    expect(mapped()).toHaveLength(2);
  });

  it('touch without parallel compile stays always-armed (a late arming could not be hidden)', async () => {
    parallelCompile = false;
    await mount(items, 'touch');
    expect(mapped()).toHaveLength(2);
  });

  it('a touch scene with no spot that can wear a cookie is never armed, even with the Lighting sheet open', async () => {
    await mount([ceilingItem('p', 'plain-spot', 2, 2)], 'touch');
    await act(async () => useEditorStore.getState().openSheet('lighting'));
    expect(mapped()).toHaveLength(0);
  });
});
