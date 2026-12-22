// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, type InstancedMesh, type Light, type Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three';
import { fixtureOn, renderLights } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useBakeStore } from '../bake/bake.store';
import { appliedTestBake } from '../bake/bakeTestKit';
import { useEditorStore } from '../editor.store';
import { loadScene, product, room, sceneOf, state } from '../recessTestKit';
import { fixtureDimsOf, fixtureProps } from './fixtureLights';
import { LightingContext, lightingModeFor } from './lampGlowGate';
import { FixtureHalos } from './FixtureHalos';
import { HALO_OPACITY } from './fixtureHalo';
import { Lights } from './Lights';
import { PlacedItemMesh } from './PlacedItemMesh';

/** LV-10: real R3F scene graph with a stub renderer. Exercise placement, live and baked transitions. */
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial } = await import('three');
  const cache = new Map<string, { scene: InstanceType<typeof Group> }>();
  return {
    Edges: () => null,
    useGLTF: (url: string) => {
      const hit = cache.get(url);
      if (hit) return hit;
      const scene = new Group();
      scene.add(new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial({ color: '#dddddd' })));
      if (url.includes('spot') || url.includes('strip')) {
        const glow = new Mesh(new BoxGeometry(0.08, 0.01, 0.08), new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff' }));
        glow.name = 'Glow';
        scene.add(glow);
      }
      cache.set(url, { scene });
      return { scene };
    },
  };
});
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;

const PRODUCTS: EditorProduct[] = [
  product('spot', { anchorType: 'CEILING', fixtureType: 'SPOT', width: 0.09, depth: 0.09, height: 0.06, categorySlug: 'spot' }),
  product('pendant', { anchorType: 'CEILING', fixtureType: 'PENDANT', width: 0.38, depth: 0.38, height: 0.72, categorySlug: 'avize-sarkit' }),
  product('chandelier', { anchorType: 'CEILING', fixtureType: 'CHANDELIER', width: 0.76, depth: 0.42, height: 0.65, categorySlug: 'avize-sarkit' }),
  product('floor', { anchorType: 'FLOOR', fixtureType: 'FLOOR_LAMP', width: 0.52, depth: 0.52, height: 1.72, categorySlug: 'lambader' }),
  product('table', { anchorType: 'FLOOR', fixtureType: 'TABLE_LAMP', width: 0.28, depth: 0.28, height: 0.46, categorySlug: 'masa-lambasi' }),
  product('sconce', { anchorType: 'WALL', fixtureType: 'SCONCE', width: 0.18, depth: 0.24, height: 0.42, categorySlug: 'duvar-aplik' }),
  product('strip', { anchorType: 'CEILING', fixtureType: 'LED_STRIP', width: 1.5, depth: 0.02, height: 0.02, categorySlug: 'led-serit' }),
  product('panel', { anchorType: 'CEILING', fixtureType: 'PANEL', width: 0.6, depth: 0.6, height: 0.04 }),
  product('sofa', { anchorType: 'FLOOR', width: 1.8, depth: 0.9, height: 0.85 }),
];
const at = (id: string, productId: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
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
/**
 * A 6 × 6 × 3 living room with 20 fixtures of every kind (9 spots, a flush panel, 2 pendants, a chandelier, 2 floor and 2 table lamps,
 * 2 sconces, a strip) and a sofa. The panel (no Glow mesh, flush) is the one fixture with a light disc.
 */
const ITEMS: PlacedItem[] = [
  ...Array.from({ length: 9 }, (_, i) => at(`spot-${i}`, 'spot', 'CEILING', 0.8 + (i % 5) * 1.1, 2.94, i < 5 ? 1.2 : 4.8)),
  at('panel-0', 'panel', 'CEILING', 5.2, 2.96, 4.8),
  at('pendant-0', 'pendant', 'CEILING', 2.2, 2.1, 3),
  at('pendant-1', 'pendant', 'CEILING', 3.8, 2.1, 3),
  at('chandelier-0', 'chandelier', 'CEILING', 3, 2.2, 2),
  at('floor-0', 'floor', 'FLOOR', 0.5, 0, 0.5),
  at('floor-1', 'floor', 'FLOOR', 5.5, 0, 5.5),
  at('table-0', 'table', 'FLOOR', 0.5, 0, 5.5),
  at('table-1', 'table', 'FLOOR', 5.5, 0, 0.5),
  at('sconce-0', 'sconce', 'WALL', 2, 1.6, 0.12, { wallIndex: 0 }),
  at('sconce-1', 'sconce', 'WALL', 4, 1.6, 0.12, { wallIndex: 0 }),
  at('strip-0', 'strip', 'CEILING', 3, 2.98, 3),
  at('sofa-0', 'sofa', 'FLOOR', 3, 0, 4),
];
const FIXTURES = ITEMS.filter((item) => item.productId !== 'sofa');

/** The Viewport's own wiring of the rig, the items and the halos. */
function LiveRig() {
  const scene = useEditorStore((s) => s.scene);
  const roomDoc = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const camera = useEditorStore((s) => s.cameraMode);
  const mode = useBakeStore((s) => lightingModeFor(s, camera));
  if (!scene || !roomDoc) return null;
  const overrides = new Map(scene.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]));
  return (
    <LightingContext.Provider value={mode}>
      <Lights room={roomDoc} scene={scene} tier="desktop" inventory={renderLights({ room: roomDoc, scene, fixtures: fixtureDimsOf(products) })} />
      {scene.items.map((item) => (
        <PlacedItemMesh
          key={item.id}
          item={item}
          product={products[item.productId]!}
          selected={false}
          blocked={false}
          warned={false}
          editable
          {...fixtureProps(products[item.productId]!, { ...overrides.get(item.id), on: fixtureOn(scene, item) })}
        />
      ))}
      <FixtureHalos room={roomDoc} scene={scene} products={products} />
    </LightingContext.Provider>
  );
}

async function mount() {
  loadScene(sceneOf(ITEMS), PRODUCTS, room);
  useEditorStore.setState({ selectedId: null, measurements: { room: false, dimensions: false, spacing: false, person: false } });
  root = createRoot(canvas);
  const camera = new PerspectiveCamera(60, 1, 0.05, 100);
  camera.position.set(5, 1.6, 5);
  camera.lookAt(2, 1.4, 1);
  camera.updateMatrixWorld(true);
  await root.configure({
    gl: {
      domElement: canvas,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: true, type: 1, needsUpdate: false },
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
  await act(async () => root!.render(<LiveRig />));
  await frames(3);
}
let clock = 1000;
async function frames(n: number) {
  for (let i = 0; i < n; i++) {
    clock += 16;
    await act(async () => advance(clock));
  }
}

const sceneRoot = () => _roots.get(canvas)!.store.getState().scene;
function facts() {
  const lights: Light[] = [];
  const byType: Record<string, number> = {};
  const halos: InstancedMesh[] = [];
  const drawnDiscs: Mesh[] = [];
  sceneRoot().traverse((o) => {
    if ((o as Light).isLight) {
      lights.push(o as Light);
      byType[o.type] = (byType[o.type] ?? 0) + 1;
    }
    if ((o as InstancedMesh).isInstancedMesh && o.name === 'fixture-halos') halos.push(o as InstancedMesh);
    const material = (o as Mesh).material as MeshBasicMaterial | undefined;
    if ((o as Mesh).isMesh && o.name === 'fixture-disc' && material instanceof MeshBasicMaterial && material.colorWrite)
      drawnDiscs.push(o as Mesh);
  });
  return {
    lights,
    byType,
    casters: lights.filter((light) => light.castShadow).map((light) => light.type),
    halos,
    drawnDiscs: drawnDiscs.length,
  };
}
/** The lamps' model bodies (the mock's 0.2 m box; not the suspension rod, pick box or disc) that cast a shadow. */
const castingFixtureMeshes = () => {
  let count = 0;
  for (const item of FIXTURES)
    (sceneRoot().getObjectByName(`placed-item-${item.id}`) as Group | undefined)?.traverse((o) => {
      const geometry = (o as Mesh).geometry as THREE.BoxGeometry | undefined;
      if ((o as Mesh).isMesh && geometry?.type === 'BoxGeometry' && geometry.parameters.width === 0.2 && o.castShadow) count++;
    });
  return count;
};

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  useBakeStore.getState().reset();
});
/** S7-07d: lighting is shown only in the bake; this opens the lamp-glow gate as an applied bake does (the rig dims, the key casts none). */
const applyBakeGate = async () => {
  await act(async () => useBakeStore.setState(appliedTestBake()));
  await frames(3);
};

describe('LV-10: fixture preview and baked binding', () => {
  const emitting = () => facts().lights.filter((l) => l.userData.fixture && l.intensity > 0);

  it('uses bounded direct samples in both perspective modes and never overlaps a bound bake', async () => {
    await mount();
    expect(FIXTURES).toHaveLength(20);
    const plain = facts();
    expect(plain.byType).toMatchObject({ PointLight: 8, SpotLight: 4 });
    expect(plain.casters.filter((l) => l === 'PointLight')).toHaveLength(3);
    expect(plain.halos[0]!.count).toBe(0);
    expect(plain.drawnDiscs).toBe(1);
    const casting = castingFixtureMeshes();
    expect(casting).toBeGreaterThan(0);
    const initial = emitting().map((l) => l.userData.fixture);
    // The four other point fixtures must keep a direct slot even if the chandelier alone would consume five.
    expect(initial.filter((id) => id === 'chandelier-0')).toHaveLength(4);
    expect(new Set(emitting().filter((l) => l.type === 'PointLight').map((l) => l.userData.fixture)).size).toBe(5);
    await act(async () => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    await frames(2);
    expect(emitting().map((l) => l.userData.fixture)).toEqual(initial);
    await applyBakeGate();
    expect(emitting()).toHaveLength(0);
    expect(facts().casters).toEqual([]);
    expect(facts().halos[0]!.count).toBe(0);
    expect(facts().drawnDiscs).toBe(1);
    await act(async () => useBakeStore.getState().holdSignature());
    await frames(1);
    expect(emitting()).toHaveLength(0);
    expect(facts().drawnDiscs).toBe(0);
    await act(async () => useBakeStore.getState().setLightmapApplied(false));
    await frames(2);
    expect(emitting().map((l) => l.userData.fixture)).toEqual(initial);
    expect(castingFixtureMeshes()).toBe(casting);
    await act(async () => useBakeStore.getState().setLightingView('placement'));
    await frames(1);
    expect(facts().lights).toHaveLength(3);
    expect(facts().drawnDiscs).toBe(0);
    expect(emitting()).toHaveLength(0);
  });

  it('the halo strength is day/night (userData.base, as ledLook), stronger at night; never pickable, no shadow, no depth write, not tone mapped', async () => {
    await mount();
    const halo = facts().halos[0]!;
    const material = halo.material as MeshBasicMaterial;
    expect(material.userData.base).toBe(HALO_OPACITY.day);
    expect(material.opacity).toBe(HALO_OPACITY.day);
    expect(material.blending).toBe(THREE.AdditiveBlending);
    expect(material.depthWrite).toBe(false);
    expect(material.toneMapped).toBe(false);
    expect(halo.castShadow).toBe(false);
    expect(halo.userData).toMatchObject({ render: 'exclude', renderReason: 'glow-halo' });
    const hits: THREE.Intersection[] = [];
    halo.raycast(new THREE.Raycaster(), hits);
    expect(hits).toHaveLength(0);
    await act(async () => state().setExteriorLight({ mode: 'MOON', intensity: 0.1, colorTemp: 6500 }, { transient: false }));
    await frames(2);
    expect(material.userData.base).toBe(HALO_OPACITY.night);
    expect(HALO_OPACITY.night).toBeGreaterThan(HALO_OPACITY.day);
  });

  it('isolates a fixture locally, respects dimming and Kelvin, and has no pivot billboard', async () => {
    await mount();
    const before = state().scene;
    await act(async () => useBakeStore.getState().setSolo('chandelier-0'));
    await frames(2);
    expect(state().scene).toBe(before);
    const lights = () => facts().lights.filter((l) => l.userData.fixture === 'chandelier-0');
    const first = lights();
    expect(first).toHaveLength(5);
    const full = first[0]!.intensity;
    expect(first[0]!.color.r).toBeGreaterThan(first[0]!.color.b);
    expect(facts().halos[0]!.count).toBe(0);
    await act(async () => state().setFixtureLight('chandelier-0', { intensity: 0.5, colorTemp: 6500 }));
    await frames(2);
    expect(lights()[0]).toBe(first[0]);
    expect(lights()[0]!.intensity).toBeCloseTo(full * 0.5, 6);
    expect(lights()[0]!.color.b / lights()[0]!.color.r).toBeGreaterThan(0.9);
    await act(async () => state().setAllFixturesOn(false));
    await frames(2);
    expect(emitting()).toHaveLength(0);
    expect(facts().drawnDiscs).toBe(0);
  });
});
