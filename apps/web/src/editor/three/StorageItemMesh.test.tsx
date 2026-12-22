// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, type InstancedMesh, type Mesh, PerspectiveCamera } from 'three';
import { partAtFace, type TemplateCatalog } from '@keyif/scene-engine';
import { type SceneDocument } from '@keyif/scene-schema';
import { useBakeStore } from '../bake/bake.store';
import { appliedTestBake } from '../bake/bakeTestKit';
import { useEditorStore } from '../editor.store';
import { fixtureGlowBase } from './fixtureEmission';
import { LED_GLOW } from './ledGlow';
import { LED_LOOK } from './ledLook';
import { INTERIOR_LIFT } from './storageInteriorLight';
import { PlacedItemMesh } from './PlacedItemMesh';
import { shellFade } from './shellFade';
import { PERF_ROOM } from './cabinetTestKit';
import { STORAGE_LINE_JSON, storageCatalog, storageItem, storageProducts, storageScene } from './storageTestKit';
import { groupAtHit } from './storageMeshes';
import { useStorageView } from '../storageView.store';

// CV3-09g: storage items in a real R3F tree with a stubbed renderer (as ConfiguredItemMesh.test.tsx).
const device = vi.hoisted(() => ({ touch: false }));
vi.mock('../../lib/device', () => ({ isTouchFirst: () => device.touch, deviceTier: () => (device.touch ? 'touch' : 'desktop') }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: () => ({ scene: new THREE.Group() }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// CV3-09r-1: the stub renderer cannot prefilter an environment; one shared texture stands in for it.
const roomEnvironment = new THREE.DataTexture(new Uint8Array(4), 1, 1);
vi.mock('./editorEnvironment', () => ({ editorEnvironment: () => roomEnvironment }));
vi.mock('./MeasurementOverlay', () => ({ ItemMeasurement: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 800, height: 800, top: 0, left: 0 };
let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let clock = 0;
let reduced = false;

const stubRenderer = (target: HTMLCanvasElement) => ({
  domElement: target,
  xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
  shadowMap: { enabled: false, type: 0, needsUpdate: false },
  info: { render: { calls: 0, triangles: 0 } },
  render: () => {},
  setSize: () => {},
  setPixelRatio: () => {},
  getPixelRatio: () => 1,
  dispose: () => {},
});

function Items() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene?.items.map((item) => (
    <PlacedItemMesh key={item.id} item={item} product={products[item.productId]!} selected={false} blocked={false} warned={false} editable />
  ));
}

async function mountScene(scene: SceneDocument, templates: TemplateCatalog = storageCatalog()) {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  useEditorStore.getState().load({ designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_ROOM, scene, products: storageProducts(), templates });
  useEditorStore.setState({ selectedId: null, measurements: { room: false, dimensions: false, spacing: false, person: false } });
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
const itemGroup = (id: string) => sceneRoot().getObjectByName(`placed-item-${id}`) as Group;
const named = (object: THREE.Object3D, name: string) => object.getObjectByName(name) as Group | undefined;
const meshesOf = (object: THREE.Object3D) => {
  const found: Mesh[] = [];
  object.traverse((o) => (o as Mesh).isMesh && !(o as InstancedMesh).isInstancedMesh && found.push(o as Mesh));
  return found;
};
const instancedOf = (object: THREE.Object3D) => {
  const found: InstancedMesh[] = [];
  object.traverse((o) => (o as InstancedMesh).isInstancedMesh && found.push(o as InstancedMesh));
  return found;
};
const slotMeshes = (object: THREE.Object3D) => meshesOf(object).filter((m) => m.userData.cabinetSlot);
const tris = (mesh: Mesh) => (mesh.geometry.index?.count ?? 0) / 3;
const fillCount = (id: string) => instancedOf(itemGroup(id)).reduce((n, m) => n + m.count, 0);
/** One rendered frame `ms` later. */
const frame = (ms: number) =>
  act(async () => {
    clock += ms;
    advance(clock);
  });
const settle = async () => {
  for (let i = 0; i < 8; i++) await frame(100);
};
const view = () => useStorageView.getState();

beforeEach(() => {
  device.touch = false;
  reduced = false;
  clock = 1000;
  window.matchMedia = ((query: string) => ({ matches: reduced && query.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  shellFade.walls = [];
  vi.restoreAllMocks();
});

const wardrobe = storageItem('gardirop-kapakli', 'w1');

describe('closed and open representations', () => {
  it('draws a closed module as merged meshes within the §10 budget and registers its motion groups', async () => {
    await mountScene(storageScene(wardrobe));
    const group = itemGroup('w1');
    expect(named(group, 'storage-closed')).toBeDefined();
    expect(named(group, 'storage-open')).toBeUndefined();
    const meshes = slotMeshes(group);
    expect(meshes.length).toBeLessThanOrEqual(5);
    expect(meshes.reduce((n, m) => n + tris(m), 0)).toBeLessThanOrEqual(600);
    expect(view().motion.w1!.length).toBeGreaterThan(0);
  });

  it('CV3-09r-1: every material of a module carries the one shared room environment, in the closed and the open representation', async () => {
    await mountScene(storageScene(wardrobe));
    const envOf = () => slotMeshes(itemGroup('w1')).map((m) => (m.material as THREE.MeshStandardMaterial).envMap);
    expect(envOf().length).toBeGreaterThan(0);
    for (const env of envOf()) expect(env).toBe(roomEnvironment);
    await act(async () => view().toggleItem('w1'));
    for (const env of envOf()) expect(env).toBe(roomEnvironment);
    // Unmounting disposes the module's materials, never the shared environment.
    const disposed = vi.fn();
    roomEnvironment.addEventListener('dispose', disposed);
    await act(async () => root?.unmount());
    root = undefined;
    expect(disposed).not.toHaveBeenCalled();
  });

  it('swaps to the open representation (static mesh plus one group per motion group) only while open', async () => {
    await mountScene(storageScene(wardrobe));
    const closedTris = slotMeshes(itemGroup('w1')).reduce((n, m) => n + tris(m), 0);
    await act(async () => view().toggleItem('w1'));
    const open = named(itemGroup('w1'), 'storage-open')!;
    expect(open).toBeDefined();
    expect(named(itemGroup('w1'), 'storage-closed')).toBeUndefined();
    const keys = view().motion.w1!.map((g) => g.key);
    for (const key of keys) expect(named(open, `storage-group-${key}`)).toBeDefined();
    // Interior included: the open item draws more than the culled closed one, within the open budget.
    const openTris = slotMeshes(itemGroup('w1')).reduce((n, m) => n + tris(m), 0);
    expect(openTris).toBeGreaterThan(closedTris);
    expect(openTris).toBeLessThanOrEqual(1400 + 600);
    await settle();
    await act(async () => view().toggleItem('w1'));
    await settle();
    expect(named(itemGroup('w1'), 'storage-closed')).toBeDefined();
    expect(named(itemGroup('w1'), 'storage-open')).toBeUndefined();
  });
});

describe('open/close animation', () => {
  const hingeOf = () => {
    const g = view().motion.w1!.find((x) => x.kind === 'HINGE')!;
    return { g, holder: () => named(itemGroup('w1'), `storage-group-${g.key}`)! };
  };

  it('swings a hinged leaf about its pivot over 350 ms with ease-in-out, then holds', async () => {
    await mountScene(storageScene(wardrobe));
    const { g } = hingeOf();
    await act(async () => view().toggleItem('w1'));
    const holder = () => hingeOf().holder();
    expect(holder().position.x).toBeCloseTo(g.pivot![0] / 10_000, 6);
    expect(holder().position.z).toBeCloseTo(g.pivot![1] / 10_000, 6);
    const full = (g.sign ?? 1) * g.maxAngle!;
    await frame(0);
    expect(holder().rotation.y).toBeCloseTo(0, 6);
    await frame(175);
    // Half the time of an ease-in-out cubic is half the angle.
    expect(holder().rotation.y / full).toBeCloseTo(0.5, 2);
    await frame(100);
    const quarterToEnd = holder().rotation.y / full;
    expect(quarterToEnd).toBeGreaterThan(0.5);
    expect(quarterToEnd).toBeLessThan(1);
    await frame(200);
    expect(holder().rotation.y).toBeCloseTo(full, 6);
  });

  it('slides a drawer out along +Z by its travel and back', async () => {
    await mountScene(storageScene(wardrobe));
    const drawer = view().motion.w1!.find((x) => x.kind === 'PULL')!;
    await act(async () => view().toggleGroup('w1', drawer.key));
    await frame(0);
    await frame(400);
    expect(named(itemGroup('w1'), `storage-group-${drawer.key}`)!.position.z).toBeCloseTo(drawer.travel! / 10_000, 6);
    await act(async () => view().toggleGroup('w1', drawer.key));
    await frame(0);
    await frame(400);
    expect(named(itemGroup('w1'), 'storage-closed')).toBeDefined();
  });

  it('moves sliding panels per slidingPose: the exposed bay\'s panel by one stride', async () => {
    const sliding = storageItem('gardirop-surgulu', 's1', { x: 2, z: 0.4 });
    await mountScene(storageScene(sliding));
    const slides = view().motion.s1!.filter((g) => g.kind === 'SLIDE');
    expect(slides.length).toBeGreaterThanOrEqual(2);
    await act(async () => view().toggleItem('s1'));
    await frame(0);
    await frame(500);
    const moved = slides.map((g) => named(itemGroup('s1'), `storage-group-${g.key}`)!.position.x * 10_000);
    expect(moved.filter((x) => x !== 0).length).toBe(1);
    expect(Math.abs(moved.find((x) => x !== 0)!)).toBeGreaterThan(1000);
  });

  it('is interruptible: reversing mid-swing starts from the current angle', async () => {
    await mountScene(storageScene(wardrobe));
    const { g } = hingeOf();
    await act(async () => view().toggleItem('w1'));
    await frame(0);
    await frame(150);
    const mid = named(itemGroup('w1'), `storage-group-${g.key}`)!.rotation.y;
    expect(Math.abs(mid)).toBeGreaterThan(0);
    await act(async () => view().toggleItem('w1'));
    await frame(0);
    const after = named(itemGroup('w1'), `storage-group-${g.key}`)!.rotation.y;
    expect(after).toBeCloseTo(mid, 3);
    await frame(100);
    expect(Math.abs(named(itemGroup('w1'), `storage-group-${g.key}`)!.rotation.y)).toBeLessThan(Math.abs(mid));
  });

  it('prefers-reduced-motion: the pose changes instantly and the closed mesh returns at once', async () => {
    reduced = true;
    await mountScene(storageScene(wardrobe));
    const { g } = hingeOf();
    await act(async () => view().toggleItem('w1'));
    await frame(0);
    expect(named(itemGroup('w1'), `storage-group-${g.key}`)!.rotation.y).toBeCloseTo((g.sign ?? 1) * g.maxAngle!, 6);
    await act(async () => view().toggleItem('w1'));
    await frame(0);
    await frame(0);
    expect(named(itemGroup('w1'), 'storage-closed')).toBeDefined();
  });
});

describe('open item cap (I3)', () => {
  it('phones keep 2 items open: opening a third closes the oldest, which animates shut', async () => {
    device.touch = true;
    const items = ['a', 'b', 'c'].map((id, n) => storageItem('gardirop-kapakli', id, { x: 0.5 + n, z: 0.4 }));
    await mountScene(storageScene(...items));
    await act(async () => view().toggleItem('a'));
    await act(async () => view().toggleItem('b'));
    await act(async () => view().toggleItem('c'));
    expect(Object.keys(view().open).sort()).toEqual(['b', 'c']);
    // 'a' is still in its open representation until its leaves have swung shut.
    expect(named(itemGroup('a'), 'storage-open')).toBeDefined();
    await settle();
    expect(named(itemGroup('a'), 'storage-closed')).toBeDefined();
  });

  it('desktop keeps up to 6', async () => {
    const items = Array.from({ length: 7 }, (_, n) => storageItem('gardirop-kapakli', `d${n}`, { x: 0.5 + n * 0.9, z: 0.4 }));
    await mountScene(storageScene(...items));
    for (const item of items) await act(async () => view().toggleItem(item.id));
    expect(view().order).toHaveLength(6);
    expect(view().open.d0).toBeUndefined();
  });
});

describe('tap on a front', () => {
  const handlers = (id: string) => {
    const wrapper = named(itemGroup(id), 'storage-item') as unknown as { __r3f: { props: Record<string, (e: unknown) => void> } };
    return wrapper.__r3f.props;
  };
  /** A hit on the front of the first door set of the closed mesh, by face index. */
  const doorHit = () => {
    const mesh = slotMeshes(itemGroup('w1')).find((m) => m.userData.cabinetSlot === 'front')!;
    const pick = mesh.userData.storagePick as { ranges: { key: string; start: number; count: number }[]; groupOf: Map<string, string | undefined> };
    const range = pick.ranges.find((r) => pick.groupOf.get(r.key)?.startsWith('door-'))!;
    return { mesh, faceIndex: range.start + 1, group: pick.groupOf.get(range.key)! };
  };

  it('resolves a face index to its part and motion group', async () => {
    await mountScene(storageScene(wardrobe));
    const { mesh, faceIndex, group } = doorHit();
    expect(groupAtHit(mesh, faceIndex, partAtFace)).toBe(group);
    expect(groupAtHit(mesh, 10_000_000, partAtFace)).toBeUndefined();
    const carcass = slotMeshes(itemGroup('w1')).find((m) => m.userData.cabinetSlot === 'carcass')!;
    expect(groupAtHit(carcass, 0, partAtFace)).toBeUndefined();
  });

  it('toggles that group when the item was already selected at pointer down (read on the canvas: a finger lands on the touch hit box first)', async () => {
    await mountScene(storageScene(wardrobe));
    const { mesh, faceIndex, group } = doorHit();
    useEditorStore.setState({ selectedId: 'w1' });
    await act(async () => {
      canvas.dispatchEvent(new Event('pointerdown'));
      handlers('w1').onClick!({ object: mesh, faceIndex, delta: 0 });
    });
    expect(view().open.w1!.groups[group]).toBe(true);
  });

  it('the first tap on an unselected item only selects it; a drag never toggles', async () => {
    await mountScene(storageScene(wardrobe));
    const { mesh, faceIndex } = doorHit();
    await act(async () => {
      canvas.dispatchEvent(new Event('pointerdown'));
      useEditorStore.setState({ selectedId: 'w1' });
      handlers('w1').onClick!({ object: mesh, faceIndex, delta: 0 });
    });
    expect(view().open.w1).toBeUndefined();
    await act(async () => {
      canvas.dispatchEvent(new Event('pointerdown'));
      handlers('w1').onClick!({ object: mesh, faceIndex, delta: 30 });
    });
    expect(view().open.w1).toBeUndefined();
  });
});

describe('interior fill', () => {
  it('is at most two instanced draws; closed doors hide their zones, an open door shows them', async () => {
    const bookcase = storageItem('kitaplik', 'k1');
    await mountScene(storageScene(bookcase, wardrobe));
    expect(instancedOf(itemGroup('k1')).length).toBeLessThanOrEqual(2);
    expect(instancedOf(itemGroup('w1')).length).toBeLessThanOrEqual(2);
    // The bookcase's open shelves show books at once.
    expect(fillCount('k1')).toBeGreaterThan(0);
    const before = fillCount('k1');
    const door = view().motion.k1!.find((g) => g.kind === 'HINGE');
    if (door) {
      await act(async () => view().toggleGroup('k1', door.key));
      await frame(0);
      await frame(10);
      expect(fillCount('k1')).toBeGreaterThanOrEqual(before);
    }
  });

  it('a wardrobe door uncovers its zone from the first frame of the opening and hides it after the last of the closing', async () => {
    await mountScene(storageScene(wardrobe));
    const hang = view().motion.w1!.find((g) => g.kind === 'HINGE' && g.zones.length > 0)!;
    const closed = fillCount('w1');
    await act(async () => view().toggleGroup('w1', hang.key));
    await frame(0);
    await frame(20);
    const opening = fillCount('w1');
    expect(opening).toBeGreaterThan(closed);
    await frame(500);
    await act(async () => view().toggleGroup('w1', hang.key));
    await settle();
    expect(fillCount('w1')).toBe(closed);
  });

  it('shows one folded stack per pulled-out drawer, and none with decor none', async () => {
    await mountScene(storageScene(wardrobe));
    const drawers = view().motion.w1!.filter((g) => g.kind === 'PULL');
    expect(drawers.length).toBeGreaterThan(0);
    const closed = fillCount('w1');
    await act(async () => view().toggleGroup('w1', drawers[0]!.key));
    await frame(0);
    await frame(50);
    expect(fillCount('w1')).toBe(closed + 1);
    await act(async () => root!.unmount());
    root = undefined;
    const plain = storageItem('gardirop-kapakli', 'w2', { x: 1, z: 0.4 }, { options: { decor: 'none' } });
    await mountScene(storageScene(plain));
    expect(instancedOf(itemGroup('w2'))).toHaveLength(0);
  });

  it('is deterministic for the same item id and never raycasts', async () => {
    await mountScene(storageScene(storageItem('kitaplik', 'k1')));
    const first = instancedOf(itemGroup('k1')).map((m) => Array.from((m.instanceMatrix.array as Float32Array).slice(0, 16 * m.count)));
    await act(async () => root!.unmount());
    root = undefined;
    await mountScene(storageScene(storageItem('kitaplik', 'k1')));
    const second = instancedOf(itemGroup('k1')).map((m) => Array.from((m.instanceMatrix.array as Float32Array).slice(0, 16 * m.count)));
    expect(second).toEqual(first);
    const hits: THREE.Intersection[] = [];
    for (const m of instancedOf(itemGroup('k1'))) m.raycast(new THREE.Raycaster(), hits);
    expect(hits).toHaveLength(0);
  });
});

describe('disposal and fade', () => {
  it('releases geometries and materials of both representations and the fill on unmount', async () => {
    await mountScene(storageScene(storageItem('kitaplik', 'k1')));
    await act(async () => view().toggleItem('k1'));
    const group = itemGroup('k1');
    const disposed: string[] = [];
    const watch = (o: { addEventListener: (t: 'dispose', f: () => void) => void }, tag: string) => o.addEventListener('dispose', () => disposed.push(tag));
    meshesOf(group).forEach((m) => {
      watch(m.geometry, 'geometry');
      watch(m.material as THREE.Material, 'material');
    });
    instancedOf(group).forEach((m) => {
      watch(m.geometry, 'fill-geometry');
      watch(m.material as THREE.Material, 'fill-material');
    });
    await act(async () => root!.unmount());
    root = undefined;
    for (const tag of ['geometry', 'material', 'fill-geometry', 'fill-material']) expect(disposed).toContain(tag);
  });

  it('drops the view entry when the item leaves the scene', async () => {
    await mountScene(storageScene(wardrobe));
    await act(async () => view().toggleItem('w1'));
    expect(view().open.w1).toBeDefined();
    await act(async () => useEditorStore.setState({ scene: storageScene() }));
    expect(view().open.w1).toBeUndefined();
    expect(view().motion.w1).toBeUndefined();
  });

  it('a storage item fades with the walls like any item: the fill materials are its own', async () => {
    await mountScene(storageScene(storageItem('kitaplik', 'k1'), storageItem('kitaplik', 'k2', { x: 3, z: 0.4 })));
    const a = instancedOf(itemGroup('k1'))[0]!.material;
    const b = instancedOf(itemGroup('k2'))[0]!.material;
    expect(a).not.toBe(b);
  });

  it('opening never touches the saved scene or the undo history', async () => {
    await mountScene(storageScene(wardrobe));
    const scene = useEditorStore.getState().scene;
    const history = JSON.stringify(Object.keys(useEditorStore.getState()).filter((k) => /undo|past|history/i.test(k)).map((k) => (useEditorStore.getState() as never)[k]));
    await act(async () => view().toggleItem('w1'));
    await settle();
    expect(useEditorStore.getState().scene).toBe(scene);
    expect(JSON.stringify(scene)).not.toMatch(/exposedBay|storageView/);
    expect(JSON.stringify(Object.keys(useEditorStore.getState()).filter((k) => /undo|past|history/i.test(k)).map((k) => (useEditorStore.getState() as never)[k]))).toBe(history);
  });
});

describe('§10 per-item budgets and materials', () => {
  const draws = (id: string) => meshesOf(itemGroup(id)).length + instancedOf(itemGroup(id)).length;
  const triangles = (id: string) => meshesOf(itemGroup(id)).reduce((n, m) => n + tris(m), 0);

  it('closed presets: at most 5 storage draws (plus at most 2 fill draws) and the closed triangle budget', async () => {
    const items = [
      storageItem('gardirop-kapakli', 'a', { x: 0.5, z: 0.4 }),
      storageItem('kitaplik', 'b', { x: 1.5, z: 0.4 }),
      storageItem('tv-unitesi', 'c', { x: 2.5, z: 0.4 }),
      storageItem('gardirop-surgulu', 'd', { x: 4, z: 0.4 }),
    ];
    await mountScene(storageScene(...items));
    for (const item of items) {
      expect(meshesOf(itemGroup(item.id)).length).toBeLessThanOrEqual(5);
      expect(instancedOf(itemGroup(item.id)).length).toBeLessThanOrEqual(2);
      expect(triangles(item.id)).toBeLessThanOrEqual(item.id === 'd' ? 700 : 600);
    }
    expect(draws('a')).toBeLessThanOrEqual(7);
  });

  it('open: at most 12 motion groups, each at most 3 draws, static + groups within the open budget', async () => {
    await mountScene(storageScene(wardrobe));
    await act(async () => view().toggleItem('w1'));
    const open = named(itemGroup('w1'), 'storage-open')!;
    const groups = open.children.filter((c) => c.userData.motionKey);
    expect(groups.length).toBeLessThanOrEqual(12);
    for (const g of groups) expect(meshesOf(g).length).toBeLessThanOrEqual(3);
    expect(triangles('w1')).toBeLessThanOrEqual(1400 + 400);
  });

  it('a cane front gets its own inset mesh and material; a fluted front keeps its front mesh', async () => {
    const cane = storageItem('gardirop-kapakli', 'cane', { x: 1, z: 0.4 }, { options: { frontStyle: 'cane' } });
    await mountScene(storageScene(cane));
    const inset = meshesOf(itemGroup('cane')).find((m) => m.name === 'cabinet-inset')!;
    const front = meshesOf(itemGroup('cane')).find((m) => m.name === 'cabinet-front')!;
    expect(inset).toBeDefined();
    expect(inset.material).not.toBe(front.material);
    expect(meshesOf(itemGroup('cane')).length).toBeLessThanOrEqual(6);
    const fluted = storageItem('gardirop-kapakli', 'fl', { x: 4, z: 0.4 }, { options: { frontStyle: 'fluted' } });
    await act(async () => root!.unmount());
    root = undefined;
    await mountScene(storageScene(fluted));
    const flutedFront = meshesOf(itemGroup('fl')).find((m) => m.name === 'cabinet-front')!;
    expect(flutedFront).toBeDefined();
  });
});

describe('one frame for the closed mesh, the open groups and the fill (review 09g)', () => {
  const worldBox = (objects: THREE.Object3D[]) => {
    const box = new THREE.Box3();
    for (const o of objects) box.union(new THREE.Box3().setFromObject(o, true));
    return box;
  };
  const near = (a: THREE.Vector3, b: THREE.Vector3) => expect(a.distanceTo(b)).toBeLessThan(1e-4);

  for (const [seed, at, rotationY] of [
    ['gardirop-kapakli', { x: 1.5, z: 1.2 }, 0],
    ['gardirop-kose', { x: 2, z: 2 }, Math.PI / 2],
    ['gardirop-surgulu', { x: 2, z: 1.5 }, Math.PI],
  ] as const) {
    it(`${seed}: at rest every open group lands where the closed mesh drew it (no jump at the swap)`, async () => {
      const item = { ...storageItem(seed, 'r1', at), rotationY };
      await mountScene(storageScene(item));
      itemGroup('r1').updateWorldMatrix(true, true);
      const closedRoot = named(itemGroup('r1'), 'storage-closed')!;
      const closedAll = worldBox(slotMeshes(closedRoot));
      // Open the representation with every group still at rest (reduced motion off, no frame yet).
      const groups = view().motion.r1!;
      expect(groups.length).toBeGreaterThan(0);
      await act(async () => view().toggleItem('r1'));
      const openRoot = named(itemGroup('r1'), 'storage-open')!;
      expect(openRoot).toBeDefined();
      itemGroup('r1').updateWorldMatrix(true, true);
      const holders = groups.map((g) => named(openRoot, `storage-group-${g.key}`)!);
      for (const h of holders) expect(h.rotation.y === 0 && h.position.y === 0).toBe(true);
      // The whole open representation at rest covers exactly the closed module (interior and hidden drawer boxes sit inside it).
      const openAll = worldBox(slotMeshes(openRoot));
      near(openAll.min, closedAll.min);
      near(openAll.max, closedAll.max);
      // Each group alone stays inside the closed module.
      for (const h of holders) {
        const b = worldBox(slotMeshes(h));
        expect(closedAll.clone().expandByScalar(1e-4).containsBox(b)).toBe(true);
      }
    });
  }

  it('a fully opened corner leaf swings out in front of its leg, never into the carcass', async () => {
    await mountScene(storageScene({ ...storageItem('gardirop-kose', 'c1', { x: 2, z: 2 }) }));
    const hinges = view().motion.c1!.filter((g) => g.kind === 'HINGE');
    expect(hinges.length).toBeGreaterThan(0);
    const closedAll = worldBox(slotMeshes(named(itemGroup('c1'), 'storage-closed')!));
    await act(async () => view().toggleItem('c1'));
    await frame(0);
    await frame(800);
    itemGroup('c1').updateWorldMatrix(true, true);
    const openRoot = named(itemGroup('c1'), 'storage-open')!;
    for (const g of hinges) {
      const holder = named(openRoot, `storage-group-${g.key}`)!;
      expect(Math.abs(holder.rotation.y)).toBeCloseTo(g.maxAngle!, 6);
      const doors = slotMeshes(holder).filter((m) => m.userData.cabinetSlot === 'front');
      const b = worldBox(doors);
      const centre = b.getCenter(new THREE.Vector3());
      // The swung leaf's centre lies outside the closed carcass box (it went out to the front, not into the module).
      expect(closedAll.containsPoint(centre)).toBe(false);
    }
  });

  it('every fill instance lies inside its item (engine 0.1 mm -> metres, item transform)', async () => {
    const item = { ...storageItem('kitaplik', 'f1', { x: 1.7, z: 1.1 }), rotationY: Math.PI / 2 };
    await mountScene(storageScene(item));
    itemGroup('f1').updateWorldMatrix(true, true);
    const itemBox = worldBox(slotMeshes(named(itemGroup('f1'), 'storage-closed')!)).expandByScalar(1e-3);
    const fills = instancedOf(itemGroup('f1'));
    expect(fills.length).toBeGreaterThan(0);
    const unit = new THREE.Box3();
    const m = new THREE.Matrix4();
    let checked = 0;
    for (const mesh of fills) {
      mesh.geometry.computeBoundingBox();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        unit.copy(mesh.geometry.boundingBox!).applyMatrix4(m).applyMatrix4(mesh.matrixWorld);
        expect(itemBox.containsBox(unit)).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('a tap whose first hit is the in-run pick box still reaches the front behind it', async () => {
    await mountScene(storageScene(wardrobe));
    const props = (named(itemGroup('w1'), 'storage-item') as unknown as { __r3f: { props: Record<string, (e: unknown) => void> } }).__r3f.props;
    const mesh = slotMeshes(itemGroup('w1')).find((m) => m.userData.cabinetSlot === 'front')!;
    const pick = mesh.userData.storagePick as { ranges: { key: string; start: number }[]; groupOf: Map<string, string | undefined> };
    const range = pick.ranges.find((r) => pick.groupOf.get(r.key)?.startsWith('door-'))!;
    const pickBox = new THREE.Mesh();
    pickBox.userData.pickBox = true;
    useEditorStore.setState({ selectedId: 'w1' });
    await act(async () => {
      canvas.dispatchEvent(new Event('pointerdown'));
      props.onClick!({ object: pickBox, faceIndex: 0, delta: 0 });
      props.onClick!({ object: mesh, faceIndex: range.start + 1, delta: 0 });
    });
    expect(view().open.w1!.groups[pick.groupOf.get(range.key)!]).toBe(true);
  });

  it('a transient null plan keeps the item open (the entry goes with the item, not with the mesh)', async () => {
    const catalog = storageCatalog();
    await mountScene(storageScene(wardrobe));
    await act(async () => view().toggleItem('w1'));
    await settle();
    expect(view().open.w1).toBeDefined();
    await act(async () => useEditorStore.setState({ templates: new Map() }));
    expect(named(itemGroup('w1'), 'storage-item')).toBeUndefined();
    expect(view().open.w1).toBeDefined();
    await act(async () => useEditorStore.setState({ templates: catalog }));
    await settle();
    expect(named(itemGroup('w1'), 'storage-item')).toBeDefined();
    expect(view().open.w1).toBeDefined();
  });

  it('an item removed from the scene while its mesh is mounted drops its entry', async () => {
    await mountScene(storageScene(wardrobe));
    await act(async () => view().toggleItem('w1'));
    await act(async () => useEditorStore.setState((s) => ({ scene: { ...s.scene!, items: [] } })));
    expect(view().open.w1).toBeUndefined();
    expect(view().motion.w1).toBeUndefined();
  });
});

describe('a hinge at a room wall', () => {
  it('opens to 85° without crossing the wall, keeps the closed pose, and follows the item', async () => {
    const wallX = Math.min(...PERF_ROOM.floorPolygon.map(([x]) => x));
    const half = wardrobe.config!.width / 2;
    await mountScene(storageScene({ ...wardrobe, position: { ...wardrobe.position, x: wallX + half } }));
    const meshBox = () => new THREE.Box3().setFromObject(named(itemGroup('w1'), 'storage-open')!, true);
    const g = view().motion.w1!.find((x) => x.kind === 'HINGE' && x.sign === -1)!;
    const holder = () => named(itemGroup('w1'), `storage-group-${g.key}`)!;
    await act(async () => view().toggleGroup('w1', g.key));
    // Not yet swung: the leaf is where it is when closed, though its origin has moved inward.
    itemGroup('w1').updateWorldMatrix(true, true);
    const atRest = new THREE.Box3().setFromObject(holder(), true);
    expect(holder().position.x).toBeGreaterThan(g.pivot![0] / 10_000 + 0.01);
    await settle();
    expect(holder().rotation.y).toBeCloseTo(-(85 * Math.PI) / 180, 6);
    itemGroup('w1').updateWorldMatrix(true, true);
    expect(meshBox().min.x).toBeGreaterThanOrEqual(wallX - 1e-5);
    expect(atRest.min.x).toBeCloseTo(wallX + half + g.pivot![0] / 10_000, 2);
    // Moved away from the wall: the usual angle and pivot again.
    await act(async () => useEditorStore.setState((s) => ({ scene: { ...s.scene!, items: s.scene!.items.map((i) => ({ ...i, position: { ...i.position, x: wallX + half + 1 } })) } })));
    await settle();
    expect(holder().rotation.y).toBeCloseTo(-g.maxAngle!, 6);
    expect(holder().position.x).toBeCloseTo(g.pivot![0] / 10_000, 6);
  });
});

describe('S7-07d: the hidden LED of a storage item before a bake', () => {
  const bookcase = storageItem('kitaplik', 'k1', { x: 1, z: 0.4 }, { interior: { led: true, bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 4 }] }] } as never });
  const ledMaterial = () => {
    let found: THREE.MeshStandardMaterial | undefined;
    itemGroup('k1').traverse((o) => {
      const m = (o as Mesh).material as THREE.MeshStandardMaterial | undefined;
      if ((o as Mesh).isMesh && m?.name === 'storage-led') found = m;
    });
    return found!;
  };
  /** The carcass glow uniform (`ledGlow`): read through the material's own compile hook, which hands over its uniform objects. */
  const glowStrengthOf = (material: THREE.MeshStandardMaterial) => {
    const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms) };
    material.onBeforeCompile(shader as never, null as never);
    return (shader.uniforms as unknown as { uGlowStrength: { value: number } }).uGlowStrength.value;
  };
  const carcassMaterials = () => [...new Set(slotMeshes(itemGroup('k1')).filter((m) => m.userData.cabinetSlot === 'carcass').map((m) => m.material as THREE.MeshStandardMaterial))];
  afterEach(() => useBakeStore.getState().reset());

  it('switch on, no bake: the strip and the carcass glow are off (base recorded); the bake applied: as before, by uniforms only', async () => {
    await mountScene(storageScene(bookcase));
    const led = ledMaterial();
    expect(led.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(led)).toBe(LED_LOOK.intensity);
    const carcass = carcassMaterials();
    expect(carcass.length).toBeGreaterThan(0);
    for (const m of carcass) expect(glowStrengthOf(m)).toBe(0);
    await act(async () => useBakeStore.setState(appliedTestBake()));
    expect(ledMaterial()).toBe(led);
    expect(led.emissiveIntensity).toBe(LED_LOOK.intensity);
    for (const m of carcassMaterials()) expect(glowStrengthOf(m)).toBe(LED_GLOW.strength);
    expect(carcassMaterials()).toEqual(carcass);
  });

  it('D3: the open carcass lift takes its LED raise only with the bake applied, as an intensity update (the material is not rebuilt)', async () => {
    // A door wardrobe (the lift is built once the module opens) with its default interior plus the LED option.
    const t = STORAGE_LINE_JSON.templates.find((x) => x.seedKey === 'gardirop-kapakli')!;
    const interior = { ...(t.payload.interior as { default: object }).default, led: true };
    await mountScene(storageScene(storageItem('gardirop-kapakli', 'k1', { x: 1, z: 0.4 }, { interior: interior as never })));
    await act(async () => view().toggleItem('k1'));
    await settle();
    const lifted = () => carcassMaterials().find((m) => m.userData.interiorLift === true);
    const material = lifted();
    expect(material).toBeDefined();
    const plain = material!.emissiveIntensity;
    await act(async () => useBakeStore.setState(appliedTestBake()));
    expect(lifted()).toBe(material);
    expect(material!.emissiveIntensity).toBeCloseTo(plain + INTERIOR_LIFT.led, 9);
    await act(async () => useBakeStore.setState({ lightmapApplied: false }));
    expect(lifted()).toBe(material);
    expect(material!.emissiveIntensity).toBeCloseTo(plain, 9);
  });
});
