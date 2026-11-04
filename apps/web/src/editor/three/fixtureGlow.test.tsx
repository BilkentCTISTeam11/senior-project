// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { fixtureGlow, kelvinToHex } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { loadScene, product, sceneOf, state } from '../recessTestKit';
import { fixtureProps, useLitFixtureIds } from './fixtureLights';
import { onLampShadowRefresh } from './lampShadows';
import { Model, type ModelGlass, PlacedItemMesh } from './PlacedItemMesh';

// CV2-14b: the self-glow of `on` fixtures, asserted on the material uniforms (never on pixels) in a real R3F tree with a
// stubbed renderer and procedural GLBs.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
const mapTexture = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@react-three/drei', async () => {
  const { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture } = await import('three');
  mapTexture.current = new Texture();
  return {
    Edges: () => null,
    useGLTF: (url: string) => {
      const cached = cache.get(url);
      if (cached) return cached;
      const scene = new Group();
      const map = mapTexture.current as never;
      const material = new MeshStandardMaterial({ color: '#ffffff', map });
      if (url.includes('authored')) {
        material.emissive.set('#ff0000');
        material.emissiveIntensity = 2;
      }
      const body = new Mesh(new BoxGeometry(0.3, 0.4, 0.3), material);
      body.position.y = 0.2;
      scene.add(body);
      if (url.includes('glass')) {
        // Task 57-B: a see-through part (a glass shade or pane).
        const pane = new Mesh(new BoxGeometry(0.2, 0.2, 0.01), new MeshStandardMaterial({ transparent: true, opacity: 0.35 }));
        pane.name = 'Shade';
        scene.add(pane);
      }
      if (url.includes('glowmesh')) {
        const glow = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial({ emissive: '#ffffff' }));
        glow.name = 'Glow';
        scene.add(glow);
      }
      const loaded = { scene };
      cache.set(url, loaded);
      return loaded;
    },
  };
});
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
const cache = new Map<string, { scene: Group }>();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 800, height: 800, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;

const stubRenderer = (target: HTMLCanvasElement) => ({
  domElement: target,
  xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
  shadowMap: { enabled: false, type: 0, needsUpdate: false },
  render: () => {},
  setSize: () => {},
  setPixelRatio: () => {},
  getPixelRatio: () => 1,
  dispose: () => {},
});

/** The Viewport's per-item wiring: lit set + fixture props. */
function Items() {
  const scene = useEditorStore((s) => s.scene);
  const roomDoc = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const litIds = useLitFixtureIds(roomDoc, scene, products);
  const overrides = new Map(scene?.lighting.fixtures?.map((fixture) => [fixture.itemId, fixture]));
  return scene?.items.map((item) => (
    <PlacedItemMesh
      key={item.id}
      item={item}
      product={products[item.productId]!}
      selected={false}
      blocked={false}
      warned={false}
      editable
      {...fixtureProps(products[item.productId]!, overrides.get(item.id), litIds.has(item.id))}
    />
  ));
}

const lamp = (id: string, fixtureType: string, extra: Partial<EditorProduct> = {}) =>
  product(id, { anchorType: 'FLOOR', fixtureType, width: 0.3, depth: 0.3, height: 0.4, ...extra });
const placed = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
  ...extra,
});

async function mount(products: EditorProduct[], items: PlacedItem[], lighting?: { fixtures: { itemId: string; on: boolean; intensity: number }[] }) {
  const scene = sceneOf(items);
  if (lighting) scene.lighting = { ...scene.lighting, ...lighting };
  loadScene(scene, products);
  useEditorStore.setState({ selectedId: null, measurements: { room: false, dimensions: false, spacing: false } });
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Items />));
}

const sceneRoot = () => _roots.get(canvas)!.store.getState().scene;
const groupOf = (x: number, z: number): Group => {
  const found = sceneRoot().children.find(
    (child) => Math.abs(child.position.x - x) < 1e-6 && Math.abs(child.position.z - z) < 1e-6,
  );
  if (!found) throw Error('no group at ' + [x, z]);
  return found as Group;
};
const meshesOf = (object: THREE.Object3D) => {
  const found: Mesh[] = [];
  object.traverse((o) => (o as Mesh).isMesh && found.push(o as Mesh));
  return found;
};
const standardMeshes = (object: THREE.Object3D) => meshesOf(object).filter((mesh) => mesh.material instanceof MeshStandardMaterial);
const bodyOf = (x: number, z: number) => standardMeshes(groupOf(x, z)).find((mesh) => mesh.name !== 'Glow')!;
const materialOf = (mesh: Mesh) => mesh.material as MeshStandardMaterial;
const proxyMeshes = (x: number, z: number) => meshesOf(groupOf(x, z)).filter((mesh) => mesh.material instanceof MeshBasicMaterial && (mesh.material as MeshBasicMaterial).toneMapped === false);
const setLight = (itemId: string, patch: Parameters<ReturnType<typeof state>['setFixtureLight']>[1]) =>
  act(async () => state().setFixtureLight(itemId, patch));

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  cache.clear();
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('fixture self-glow (CV2-14b)', () => {
  it('an on fixture glows with its own map; the toggle changes only the uniforms, never the clone or the program', async () => {
    await mount([lamp('floor', 'FLOOR_LAMP')], [placed('l1', 'floor', 2, 2)]);
    const body = bodyOf(2, 2);
    const material = materialOf(body);
    const strength = fixtureGlow('FLOOR_LAMP');
    expect(material.emissiveMap).toBe(material.map);
    expect(material.emissiveMap).toBe(mapTexture.current);
    expect(material.emissiveIntensity).toBeCloseTo(strength);
    expect(material.emissive.getHexString()).not.toBe('000000');

    const version = material.version;
    await setLight('l1', { on: false });
    expect(bodyOf(2, 2)).toBe(body);
    expect(materialOf(bodyOf(2, 2))).toBe(material);
    expect(material.emissiveIntensity).toBe(0);
    expect(material.emissiveMap).toBe(material.map);
    // No `needsUpdate`: switching never recompiles the shader program.
    expect(material.version).toBe(version);

    await setLight('l1', { on: true });
    expect(materialOf(bodyOf(2, 2))).toBe(material);
    expect(material.emissiveIntensity).toBeCloseTo(strength);
    expect(material.version).toBe(version);
  });

  it('brightness scales the glow (clamped) and the colour temperature tints it', async () => {
    await mount([lamp('floor', 'FLOOR_LAMP')], [placed('l1', 'floor', 2, 2)]);
    const material = materialOf(bodyOf(2, 2));
    await setLight('l1', { intensity: 0.5 });
    expect(material.emissiveIntensity).toBeCloseTo(fixtureGlow('FLOOR_LAMP') * 0.5);
    await setLight('l1', { intensity: 3 });
    expect(material.emissiveIntensity).toBeLessThanOrEqual(1);
    const warm = material.emissive.clone();
    await setLight('l1', { colorTemp: 2700 });
    expect(material.emissive.equals(warm)).toBe(false);
    // Colour x light colour: the white map-free base colour glows exactly in the 2700 K light colour.
    expect(`#${material.emissive.getHexString()}`).toBe(kelvinToHex(2700));
  });

  it('writes only to the per-instance clone: the cached GLTF material stays untouched', async () => {
    await mount([lamp('floor', 'FLOOR_LAMP')], [placed('l1', 'floor', 2, 2)]);
    const source = (cache.get('https://cdn/floor-asset.glb')!.scene.children[0] as Mesh).material as MeshStandardMaterial;
    const clone = materialOf(bodyOf(2, 2));
    expect(clone).not.toBe(source);
    expect(source.emissiveMap).toBeNull();
    expect(source.emissive.getHexString()).toBe('000000');
    expect(source.emissiveIntensity).toBe(1);
    await setLight('l1', { on: false });
    await setLight('l1', { on: true });
    expect(source.emissiveMap).toBeNull();
    expect(source.emissiveIntensity).toBe(1);
    expect(source.version).toBe(0);
  });

  it('disposes the instance clones on unmount (the shared texture stays)', async () => {
    await mount([lamp('floor', 'FLOOR_LAMP')], [placed('l1', 'floor', 2, 2)]);
    const clone = materialOf(bodyOf(2, 2));
    const dispose = vi.spyOn(clone, 'dispose');
    const texture = clone.map as THREE.Texture;
    const textureDispose = vi.spyOn(texture, 'dispose');
    await act(async () => root!.unmount());
    root = undefined;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).not.toHaveBeenCalled();
  });

  it('is tint-aware: a COLOUR variant glows in its own colour', async () => {
    const tinted = lamp('floor', 'FLOOR_LAMP', {
      variants: [{ id: 'v1', name: 'Red', type: 'COLOUR', value: '#ff0000', priceDelta: 0, available: true }],
    });
    await mount([tinted], [placed('l1', 'floor', 2, 2, { variantId: 'v1' })]);
    const material = materialOf(bodyOf(2, 2));
    expect(material.color.getHexString()).toBe('ff0000');
    expect(material.emissive.g).toBeCloseTo(0);
    expect(material.emissive.b).toBeCloseTo(0);
    expect(material.emissive.r).toBeGreaterThan(0);
  });

  it('never overwrites authored emission: only its intensity is switched', async () => {
    await mount([lamp('authored', 'TABLE_LAMP', { slug: 'authored', id: 'authored' })], [placed('l1', 'authored', 2, 2)]);
    const material = materialOf(bodyOf(2, 2));
    expect(material.emissive.getHexString()).toBe('ff0000');
    expect(material.emissiveMap).toBeNull();
    expect(material.emissiveIntensity).toBe(2);
    await setLight('l1', { on: false });
    expect(material.emissiveIntensity).toBe(0);
    expect(material.emissive.getHexString()).toBe('ff0000');
    await setLight('l1', { on: true });
    expect(material.emissiveIntensity).toBe(2);
  });

  it('skips models with a Glow mesh: they keep the 1/0 convention and get no map glow or disc', async () => {
    const spot = lamp('glowmesh', 'SPOT', { anchorType: 'CEILING', height: 0.05 });
    await mount([spot], [placed('l1', 'glowmesh', 2, 2, { anchor: 'CEILING', position: { x: 2, y: 2.9, z: 2 } })]);
    const meshes = standardMeshes(groupOf(2, 2));
    const glow = meshes.find((mesh) => mesh.name === 'Glow')!;
    const body = meshes.find((mesh) => mesh.name !== 'Glow')!;
    expect(materialOf(glow).emissiveIntensity).toBe(1);
    expect(materialOf(body).emissiveMap).toBeNull();
    expect(materialOf(body).emissive.getHexString()).toBe('000000');
    expect(proxyMeshes(2, 2)).toHaveLength(0);
    await setLight('l1', { on: false });
    expect(materialOf(glow).emissiveIntensity).toBe(0);
  });

  it('a Glow mesh on a product that is not a fixture stays dark', async () => {
    const strip = product('glowmesh', { anchorType: 'FLOOR', fixtureType: 'NONE', width: 0.3, depth: 0.3, height: 0.4 });
    await mount([strip], [placed('l1', 'glowmesh', 2, 2)]);
    const glow = standardMeshes(groupOf(2, 2)).find((mesh) => mesh.name === 'Glow')!;
    expect(materialOf(glow).emissiveIntensity).toBe(0);
    expect(materialOf(bodyOf(2, 2)).emissiveMap).toBeNull();
  });

  it('a ceiling fan glows less than a flush shade of the same type', async () => {
    const fan = lamp('fan', 'PENDANT', { anchorType: 'CEILING', height: 0.36, categorySlug: 'tavan-vantilatoru' });
    const flush = lamp('flush', 'PENDANT', { anchorType: 'CEILING', height: 0.12, categorySlug: 'plafonyer' });
    await mount(
      [fan, flush],
      [placed('f1', 'fan', 2, 2, { anchor: 'CEILING', position: { x: 2, y: 2.6, z: 2 } }), placed('p1', 'flush', 4, 4, { anchor: 'CEILING', position: { x: 4, y: 2.88, z: 4 } })],
    );
    expect(materialOf(bodyOf(2, 2)).emissiveIntensity).toBeCloseTo(fixtureGlow('PENDANT', 'tavan-vantilatoru'));
    expect(materialOf(bodyOf(2, 2)).emissiveIntensity).toBeLessThan(materialOf(bodyOf(4, 4)).emissiveIntensity);
  });
});

describe('lit set: shadows and proxies (CV2-14b)', () => {
  const eight = Array.from({ length: 8 }, (_, i) => placed(`t${i}`, 'table', 1 + i * 0.5, 1 + (i % 2)));

  const ceilingItem = (id: string, productId: string, x: number, z: number, y: number) =>
    placed(id, productId, x, z, { anchor: 'CEILING', position: { x, y, z } });

  /** The 6 spots nearest the room centre (3, 3) (all on z = 2: only x decides). */
  const expectedLitSpots = (list: PlacedItem[]) =>
    [...list]
      .sort((x, y) => (x.position.x - 3) ** 2 - (y.position.x - 3) ** 2 || x.id.localeCompare(y.id))
      .slice(0, 6)
      .map((item) => item.id)
      .sort();
  const castersOf = (list: PlacedItem[]) => list.filter((item) => bodyOf(item.position.x, item.position.z).castShadow).map((item) => item.id);

  it('an on fixture casts no shadow, lit or glow only (measured: glow-only shadow casters cost +45 % frame time), and every on fixture glows', async () => {
    await mount([lamp('table', 'TABLE_LAMP')], eight);
    expect(castersOf(eight)).toEqual([]);
    const glowing = eight.filter((item) => materialOf(bodyOf(item.position.x, item.position.z)).emissiveIntensity > 0);
    expect(glowing).toHaveLength(8);
  });

  it('switching a lamp off gives its shadow back; the freed light slot goes to the nearest glow-only lamp (disc membership follows the lit set)', async () => {
    const spot = lamp('spot', 'SPOT', { anchorType: 'CEILING', height: 0.05 });
    // CV2-16a: 1.6 m apart, so the over-budget spots do not merge and the 6-slot cut decides.
    const items = Array.from({ length: 7 }, (_, i) => ceilingItem(`s${i}`, 'spot', 1 + i * 1.6, 2, 2.9));
    await mount([spot], items);
    const discs = () => items.filter((item) => proxyMeshes(item.position.x, item.position.z).length > 0).map((item) => item.id).sort();
    const lit = expectedLitSpots(items);
    expect(discs()).toEqual(lit);
    const refreshed = vi.fn();
    const stop = onLampShadowRefresh(refreshed);
    await setLight(lit[0]!, { on: false });
    const rest = items.filter((item) => item.id !== lit[0]);
    expect(discs()).toEqual(expectedLitSpots(rest));
    expect(discs()).not.toContain(lit[0]);
    // The off lamp casts again, nothing else changed, and the static lamp shadow maps were asked to refresh.
    expect(castersOf(items)).toEqual([lit[0]]);
    expect(refreshed).toHaveBeenCalled();
    // A brightness change alone flips no shadow flag.
    refreshed.mockClear();
    await setLight(lit[1]!, { intensity: 0.5 });
    expect(refreshed).not.toHaveBeenCalled();
    stop();
  });

  it('an off fixture neither glows nor loses its shadow, and a non-fixture is untouched', async () => {
    await mount(
      [lamp('table', 'TABLE_LAMP'), product('chair', { anchorType: 'FLOOR', fixtureType: 'NONE', width: 0.3, depth: 0.3, height: 0.4 })],
      [placed('l1', 'table', 2, 2), placed('c1', 'chair', 3, 3)],
      { fixtures: [{ itemId: 'l1', on: false, intensity: 1 }] },
    );
    expect(materialOf(bodyOf(2, 2)).emissiveIntensity).toBe(0);
    expect(bodyOf(2, 2).castShadow).toBe(true);
    const chair = materialOf(bodyOf(3, 3));
    expect(chair.emissiveMap).toBeNull();
    expect(chair.emissiveIntensity).toBe(1);
    expect(chair.emissive.getHexString()).toBe('000000');
  });

  it('only a lit FLUSH ceiling fixture gets a light disc: hung fixtures and lamps get none, and it is not pickable', async () => {
    const chandelier = lamp('chandelier', 'CHANDELIER', { anchorType: 'CEILING', height: 0.6 });
    const flush = lamp('flush', 'PENDANT', { anchorType: 'CEILING', height: 0.12 });
    const table = lamp('table', 'TABLE_LAMP');
    await mount(
      [chandelier, flush, table],
      [ceilingItem('c1', 'chandelier', 2, 2, 2.2), ceilingItem('f1', 'flush', 4, 4, 2.88), placed('t1', 'table', 1, 1)],
    );
    expect(proxyMeshes(2, 2)).toHaveLength(0); // hung: relies on the emissive glow
    const disc = proxyMeshes(4, 4);
    expect(disc).toHaveLength(1);
    expect(disc[0]!.geometry.type).toBe('CircleGeometry');
    expect(disc[0]!.position.y).toBeLessThan(0);
    expect(disc[0]!.raycast).not.toBe(Mesh.prototype.raycast);
    expect(proxyMeshes(1, 1)).toHaveLength(0);

    // The disc follows the brightness override and disappears when the flush mount is off.
    const colour = (disc[0]!.material as MeshBasicMaterial).color.clone();
    await setLight('f1', { intensity: 0.5 });
    expect(((proxyMeshes(4, 4)[0]!.material) as MeshBasicMaterial).color.r).toBeCloseTo(colour.r * 0.5);
    await setLight('f1', { intensity: 0 });
    expect(proxyMeshes(4, 4)).toHaveLength(0);
    await setLight('f1', { intensity: 1 });
    expect(proxyMeshes(4, 4)).toHaveLength(1);
    await setLight('f1', { on: false });
    expect(proxyMeshes(4, 4)).toHaveLength(0);
  });

  it('a ceiling fixture outside the 6 slots gets no proxy (it only glows)', async () => {
    const spot = lamp('spot', 'SPOT', { anchorType: 'CEILING', height: 0.05 });
    // CV2-16a: 1.6 m apart, so the over-budget spots do not merge and the 6-slot cut decides.
    const items = Array.from({ length: 7 }, (_, i) => ceilingItem(`s${i}`, 'spot', 1 + i * 1.6, 2, 2.9));
    await mount([spot], items);
    const withProxy = items.filter((item) => proxyMeshes(item.position.x, item.position.z).length > 0).map((item) => item.id);
    // The 6 spots nearest the room centre light and have a disc; the farthest one only glows.
    expect(withProxy.sort()).toEqual(expectedLitSpots(items));
  });

  it('CV2-16a: seven spots close together merge into one light, so all seven are lit and get their disc', async () => {
    const spot = lamp('spot', 'SPOT', { anchorType: 'CEILING', height: 0.05 });
    const items = Array.from({ length: 7 }, (_, i) => ceilingItem(`s${i}`, 'spot', 1 + i * 0.5, 2, 2.9));
    await mount([spot], items);
    const withProxy = items.filter((item) => proxyMeshes(item.position.x, item.position.z).length > 0);
    expect(withProxy).toHaveLength(7);
  });

  it('CV2-16a: a lit flush PANEL or LINEAR light shows its footprint rectangle, not a disc', async () => {
    const panel = lamp('panel', 'PANEL', { anchorType: 'CEILING', width: 0.6, depth: 0.6, height: 0.04 });
    const batten = lamp('batten', 'LINEAR', { anchorType: 'CEILING', width: 1.5, depth: 0.08, height: 0.05 });
    await mount([panel, batten], [ceilingItem('p1', 'panel', 2, 2, 2.9), ceilingItem('b1', 'batten', 4, 4, 2.9)]);
    for (const [x, z, w, d] of [
      [2, 2, 0.6, 0.6],
      [4, 4, 1.5, 0.08],
    ] as const) {
      const proxy = proxyMeshes(x, z);
      expect(proxy).toHaveLength(1);
      expect(proxy[0]!.geometry.type).toBe('PlaneGeometry');
      const params = (proxy[0]!.geometry as THREE.PlaneGeometry).parameters;
      expect(params.width).toBeCloseTo(0.9 * w);
      expect(params.height).toBeCloseTo(0.9 * d);
    }
  });
});

describe('glass and fitted openings cast no sun shadow (task 57-B)', () => {
  const paneOf = (x: number, z: number) => meshesOf(groupOf(x, z)).find((mesh) => mesh.name === 'Shade')!;

  it('glass never casts a shadow, on a lamp switched on and off or on any other model', async () => {
    await mount(
      [lamp('glasslamp', 'TABLE_LAMP'), product('glasscabinet', { anchorType: 'FLOOR', fixtureType: 'NONE', width: 0.3, depth: 0.3, height: 0.4 })],
      [placed('l1', 'glasslamp', 2, 2), placed('c1', 'glasscabinet', 3, 3)],
      { fixtures: [{ itemId: 'l1', on: false, intensity: 1 }] },
    );
    expect(bodyOf(2, 2).castShadow).toBe(true);
    expect(paneOf(2, 2).castShadow).toBe(false);
    await setLight('l1', { on: true });
    expect(bodyOf(2, 2).castShadow).toBe(false);
    await setLight('l1', { on: false });
    expect(bodyOf(2, 2).castShadow).toBe(true);
    expect(paneOf(2, 2).castShadow).toBe(false);
    expect(bodyOf(3, 3).castShadow).toBe(true);
    expect(paneOf(3, 3).castShadow).toBe(false);
  });

  it('castShadows={false} turns every mesh off, and onGlass reports the glass', async () => {
    const reports: Record<string, (ModelGlass | null)[]> = { glass: [], plain: [] };
    const emission = { on: false, color: '#ffffff', strength: 0, brightness: 1 };
    root = createRoot(canvas);
    await root.configure({
      gl: stubRenderer(canvas) as never,
      camera: new PerspectiveCamera(50, 1, 0.05, 200),
      size: SIZE,
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    const tree = (castShadows: boolean) => (
      <>
        <Model url="https://cdn/window-glass.glb" variantValue={null} fixture={false} emission={emission} touch={false} cutouts={[]} castShadows={castShadows} onGlass={(g) => reports.glass!.push(g)} />
        <Model url="https://cdn/door-plain.glb" variantValue={null} fixture={false} emission={emission} touch={false} cutouts={[]} castShadows={castShadows} onGlass={(g) => reports.plain!.push(g)} />
      </>
    );
    await act(async () => root!.render(tree(false)));
    const meshes = meshesOf(sceneRoot());
    expect(meshes.length).toBe(3);
    expect(meshes.every((mesh) => !mesh.castShadow)).toBe(true);
    // The pane's x/y bounds in the model's parent frame; a model without glass reports null bounds.
    const bounds = reports.glass!.at(-1)!.bounds!;
    expect([bounds.minX, bounds.maxX, bounds.minY, bounds.maxY].map((v) => Math.round(v * 100) / 100)).toEqual([-0.1, 0.1, -0.1, 0.1]);
    expect(reports.plain!.at(-1)).toEqual({ bounds: null });
    await act(async () => root!.render(tree(true)));
    const casting = meshesOf(sceneRoot()).filter((mesh) => mesh.castShadow);
    expect(casting).toHaveLength(2);
    expect(casting.some((mesh) => mesh.name === 'Shade')).toBe(false);
    await act(async () => root!.unmount());
    root = undefined;
    expect(reports.glass!.at(-1)).toBeNull();
  });
});
