// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type BufferGeometry, type Group, type Material, type Mesh, type MeshStandardMaterial, PerspectiveCamera, PlaneGeometry } from 'three';
import { carcassLayout, moduleCarcassInput, partsToMeshData, type RecessCutout, type TemplateCatalog } from '@keyif/scene-engine';
import { type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { selectRunParts, useEditorStore } from '../editor.store';
import { RunPartsLayer } from './RunPartsLayer';
import { configuredModulePlan, ConfiguredItemMesh } from './ConfiguredItemMesh';
import { PlacedItemMesh } from './PlacedItemMesh';
import { RECESS_PROGRAM_KEY } from './recessMaterials';
import { shellFade } from './shellFade';
import { lineCatalog, lineProducts, PERF_PARTITION_ROOM, PERF_ROOM, PERF_RUNS_ROOM, perfPartitionScene, perfRunsScene, perfScene, productIdOf } from './cabinetTestKit';

// CV3-02 §9/§12: configured modules in a real R3F tree with a stubbed renderer (as fixtureGlow.test.tsx).
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('./proxyTexture', () => ({ loadProxyTexture: () => new Promise(() => {}) }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, useGLTF: () => ({ scene: new THREE.Group() }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
/** Counts PlacedItemMesh renders per item (the measurement child re-renders exactly when its parent does). */
const measured = vi.hoisted(() => ({ renders: new Map<string, number>(), widths: new Map<string, number>() }));
vi.mock('./MeasurementOverlay', () => ({
  ItemMeasurement: ({ item, product }: { item: { id: string }; product: { width: number } }) => {
    measured.renders.set(item.id, (measured.renders.get(item.id) ?? 0) + 1);
    measured.widths.set(item.id, product.width);
    return null;
  },
}));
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

/** The Viewport's scene loop: the store's own product object per item (the effective size is PlacedItemMesh's job). */
function Items() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene?.items.map((item) => (
    <PlacedItemMesh key={item.id} item={item} product={products[item.productId]!} selected={false} blocked={false} warned={false} editable />
  ));
}

function load(scene: SceneDocument, templates: TemplateCatalog = lineCatalog(), room = PERF_ROOM) {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  useEditorStore.getState().load({ designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room, scene, products: lineProducts(), templates });
  useEditorStore.setState({ selectedId: null, measurements: { room: false, dimensions: false, spacing: false, person: false } });
}

async function mount(children: React.ReactNode) {
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(children));
}
const mountScene = async (scene: SceneDocument, templates?: TemplateCatalog, room?: typeof PERF_ROOM, parts = false) => {
  load(scene, templates, room);
  await mount(parts ? <><Items /><RunPartsLayer /></> : <Items />);
};
/** CV3-04 perf figures, printed once at the end (the R3F smoke numbers for the validation doc). */
const perfReport: string[] = [];
afterAll(() => {
  if (perfReport.length) console.info(`[CV3-04 perf] ${perfReport.join(' | ')}`);
});
const carcassTris = (plan: NonNullable<ReturnType<typeof configuredModulePlan>>) =>
  (partsToMeshData(carcassLayout(plan.input).parts).carcass?.indices.length ?? 0) / 3;

const sceneRoot = () => _roots.get(canvas)!.store.getState().scene;
const itemGroup = (id: string) => sceneRoot().getObjectByName(`placed-item-${id}`) as Group;
const meshesOf = (object: THREE.Object3D) => {
  const found: Mesh[] = [];
  object.traverse((o) => (o as Mesh).isMesh && found.push(o as Mesh));
  return found;
};
const slotMeshes = (object: THREE.Object3D) => meshesOf(object).filter((mesh) => mesh.userData.cabinetSlot);
const slotOf = (object: THREE.Object3D, slot: string) => slotMeshes(object).find((mesh) => mesh.userData.cabinetSlot === slot)!;
const materialOf = (mesh: Mesh) => mesh.material as MeshStandardMaterial;
const triangles = (mesh: Mesh) => (mesh.geometry.index?.count ?? 0) / 3;
const disposed = (object: { addEventListener: (type: 'dispose', listener: () => void) => void }) => {
  const seen = { value: false };
  object.addEventListener('dispose', () => (seen.value = true));
  return seen;
};
/** The same item with a changed config, the way the store replaces it. */
const replaceConfig = (id: string, patch: Partial<NonNullable<PlacedItem['config']>>) =>
  act(async () => {
    const scene = useEditorStore.getState().scene!;
    useEditorStore.setState({
      scene: { ...scene, items: scene.items.map((item) => (item.id === id ? { ...item, config: { ...item.config!, ...patch } } : item)) },
    });
  });

const PERF = perfScene();
const byKey = (seedKey: string, index = 0) => PERF.items.filter((item) => item.productId === productIdOf(seedKey))[index]!;
const sceneOf = (...items: PlacedItem[]): SceneDocument => ({ ...PERF, items });

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  // jsdom has no 2D canvas: wood keys draw their flat colour here (cabinetMaterials.test.ts covers the grain).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  measured.renders.clear();
  measured.widths.clear();
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  shellFade.walls = [];
  vi.restoreAllMocks();
});

describe('CV3-02 §10 perf scene smoke', () => {
  it('the seeded 25-module U kitchen mounts as carcass geometry with at most 100 slot meshes', async () => {
    await mountScene(PERF);
    const groups = PERF.items.map((item) => itemGroup(item.id));
    // Every module draws its own carcass, none falls back to the proxy box.
    for (const group of groups) expect(slotMeshes(group).length).toBeGreaterThan(0);
    const meshes = groups.flatMap(slotMeshes);
    expect(meshes.length).toBeLessThanOrEqual(100);
    expect(meshes.reduce((sum, mesh) => sum + triangles(mesh), 0)).toBeLessThanOrEqual(15_000);
    // Slot meshes are the only meshes of a configured module (the ring and outline show only when selected or hovered).
    for (const group of groups) expect(meshesOf(group)).toEqual(slotMeshes(group));
  });
});

describe('CV3-03 §10 perf scene with real runs', () => {
  const totals = (scene: SceneDocument) => {
    const meshes = scene.items.flatMap((item) => slotMeshes(itemGroup(item.id)));
    return { meshes: meshes.length, tris: meshes.reduce((sum, mesh) => sum + triangles(mesh), 0) };
  };

  const runPartMeshes = () => {
    const found: Mesh[] = [];
    sceneRoot().traverse((o) => (o as Mesh).isMesh && (o as Mesh).userData.runPart && found.push(o as Mesh));
    return found;
  };

  it('CV3-04 §9: modules shed their zones to the run parts; draws ≤ 03 baseline + 14, tris ≤ baseline + 400', async () => {
    // The 03 baseline: the same 25 modules, each drawing its own plinth and worktop zone (no run parts).
    await mountScene(PERF);
    const baseline = totals(PERF);
    await act(async () => root!.unmount());
    const runs = perfRunsScene();
    await mountScene(runs, undefined, PERF_RUNS_ROOM, true);
    const modules = totals(runs);
    const parts = runPartMeshes();
    const draws = modules.meshes + parts.length;
    const tris = modules.tris + parts.reduce((sum, mesh) => sum + triangles(mesh), 0);
    // Every module still draws its carcass, except two whose only carcass parts were their zones and so lose that mesh:
    // the dishwasher door, and (D13/R12) the end panel, whose panel is now in the front finish and whose standalone
    // carcass was only its worktop stub. The run members draw no plinth or worktop of their own.
    expect(modules.meshes).toBe(baseline.meshes - 2);
    expect(modules.tris).toBeLessThan(baseline.tris);
    expect(modules.meshes).toBeLessThanOrEqual(100);
    // 3 base runs × (worktop + plinth) + 3 wall runs × cornice.
    expect(parts.map((mesh) => mesh.name).sort()).toEqual([
      'run-part:perf-run-b0:plinth', 'run-part:perf-run-b0:worktop', 'run-part:perf-run-b1:plinth', 'run-part:perf-run-b1:worktop',
      'run-part:perf-run-b3:plinth', 'run-part:perf-run-b3:worktop', 'run-part:perf-run-w0:cornice', 'run-part:perf-run-w1:cornice',
      'run-part:perf-run-w3:cornice',
    ]);
    expect(draws).toBeLessThanOrEqual(baseline.meshes + 14);
    expect(tris).toBeLessThanOrEqual(baseline.tris + 400);
    perfReport.push(`six-run: baseline ${baseline.meshes} draws / ${baseline.tris} tris → modules ${modules.meshes} / ${modules.tris} + parts ${parts.length} / ${tris - modules.tris} = ${draws} draws / ${tris} tris`);
  });

  it('D10: run parts fade with their wall (applyItemFade), stay ≥ 0.5 while a member is selected, and a partition run never fades', async () => {
    await mountScene(perfPartitionScene(), undefined, PERF_PARTITION_ROOM, true);
    const part = (name: string) => runPartMeshes().find((mesh) => mesh.name === name)!;
    const opacity = (name: string) => materialOf(part(name)).opacity;
    // Wall 0 fades: the back run's worktop and plinth with it, the right-wall run and the partition run do not.
    shellFade.walls = [0.2, 1, 1, 1];
    await act(async () => advance(performance.now()));
    expect(opacity('run-part:perf-run-b0:worktop')).toBeCloseTo(0.2, 6);
    expect(materialOf(part('run-part:perf-run-b0:worktop')).transparent).toBe(true);
    expect(opacity('run-part:perf-run-b1:worktop')).toBe(1);
    expect(opacity('run-part:perf-run-pb:worktop')).toBe(1);
    // m10: a selected member keeps its whole run's parts at least half visible.
    await act(async () => useEditorStore.setState({ selectedId: 'perf-02' }));
    await act(async () => advance(performance.now()));
    expect(opacity('run-part:perf-run-b0:worktop')).toBeCloseTo(0.5, 6);
    // Face runs never fade, whatever the walls do.
    shellFade.walls = [0.1, 0.1, 0.1, 0.1];
    await act(async () => useEditorStore.setState({ selectedId: null }));
    await act(async () => advance(performance.now()));
    expect(opacity('run-part:perf-run-pb:worktop')).toBe(1);
    expect(opacity('run-part:perf-run-pw:cornice')).toBe(1);
    // Back to full: opaque again (the transparent flip recompiles once).
    shellFade.walls = [1, 1, 1, 1];
    await act(async () => advance(performance.now()));
    expect(materialOf(part('run-part:perf-run-b0:worktop')).transparent).toBe(false);
    expect(opacity('run-part:perf-run-b0:worktop')).toBe(1);
  });

  it('run parts take no pointer, shadows: the worktop casts, plinth and cornice only receive; materials are per run', async () => {
    await mountScene(perfRunsScene(), undefined, PERF_RUNS_ROOM, true);
    const meshes = runPartMeshes();
    for (const mesh of meshes) {
      const hits: unknown[] = [];
      mesh.raycast(new THREE.Raycaster(new THREE.Vector3(1, 5, 0.3), new THREE.Vector3(0, -1, 0)), hits as never);
      expect(hits, mesh.name).toEqual([]);
      expect(mesh.receiveShadow).toBe(true);
      expect(mesh.castShadow, mesh.name).toBe(mesh.userData.runPart === 'worktop');
    }
    const worktops = meshes.filter((mesh) => mesh.userData.runPart === 'worktop');
    expect(new Set(worktops.map((mesh) => mesh.material)).size).toBe(worktops.length);
    // The oak worktop and the anthracite plinth (the perf seed's finishes).
    expect(`#${materialOf(worktops[0]!).color.getHexString()}`).toMatch(/^#(b98b5a|ffffff)$/);
  });

  it('the layer rebuilds geometry on a part change and disposes what it replaces, and everything on unmount', async () => {
    await mountScene(perfRunsScene(), undefined, PERF_RUNS_ROOM, true);
    const before = runPartMeshes().find((mesh) => mesh.name === 'run-part:perf-run-b3:worktop')!;
    const geometryGone = disposed(before.geometry);
    const materialGone = disposed(before.material as Material);
    // A finish change on the run: new look (and material); a member width change: new geometry.
    await act(async () => {
      const scene = useEditorStore.getState().scene!;
      useEditorStore.setState({
        scene: { ...scene, kitchenRuns: scene.kitchenRuns!.map((r) => (r.id === 'perf-run-b3' ? { ...r, worktop: { finish: 'black-compact' } } : r)) },
      });
    });
    const recoloured = runPartMeshes().find((mesh) => mesh.name === 'run-part:perf-run-b3:worktop')!;
    expect(materialGone.value).toBe(true);
    expect(`#${materialOf(recoloured).color.getHexString()}`).toBe('#1d1d1f');
    expect(geometryGone.value).toBe(true); // the material key is part of the mesh map key
    const last = disposed(recoloured.geometry);
    await act(async () => root!.unmount());
    root = undefined;
    expect(last.value).toBe(true);
  });

  it('04c review 1: an in-run module has an invisible pick box over its envelope (the dishwasher, whose zones went to the run)', async () => {
    await mountScene(perfRunsScene(), undefined, PERF_RUNS_ROOM, true);
    const dishwasher = itemGroup('perf-04');
    const box = meshesOf(dishwasher).find((mesh) => mesh.userData.pickBox)!;
    expect(box).toBeDefined();
    expect((box.material as Material).visible).toBe(false);
    expect(box.castShadow).toBe(false);
    // A ray straight down onto the worktop over the dishwasher hits the box at the worktop's height.
    dishwasher.updateWorldMatrix(true, true);
    const centre = new THREE.Vector3();
    dishwasher.getWorldPosition(centre);
    const hits = new THREE.Raycaster(new THREE.Vector3(centre.x, 3, centre.z), new THREE.Vector3(0, -1, 0)).intersectObject(dishwasher, true);
    expect(hits[0]?.object).toBe(box);
    expect(hits[0]!.point.y).toBeCloseTo(0.86, 6);
    // A standalone module has none (its own worktop stub is pickable).
    await act(async () => root!.unmount());
    await mountScene(perfScene());
    expect(meshesOf(itemGroup('perf-04')).some((mesh) => mesh.userData.pickBox)).toBe(false);
  });

  it('inRun comes from the engine: a proxy member is not in the run and keeps its own zones', async () => {
    const scene = perfRunsScene();
    const bad = { ...scene, items: scene.items.map((i) => (i.id === 'perf-08' ? { ...i, config: { ...i.config!, templateRev: 9 } } : i)) };
    await mountScene(bad, undefined, PERF_RUNS_ROOM, true);
    const state = useEditorStore.getState();
    const inRun = selectRunParts(state).result.inRun;
    expect(inRun.has('perf-08')).toBe(false);
    expect(inRun.has('perf-09')).toBe(true);
    expect(slotMeshes(itemGroup('perf-08'))).toHaveLength(0); // the proxy box
    // In the run, a base module lacks its plinth and worktop zone: fewer carcass triangles than standalone.
    const alone = carcassTris(configuredModulePlan(state.templates.get(productIdOf('alt-dolap')), productIdOf('alt-dolap'), scene.items.find((i) => i.id === 'perf-09')!.config!, false)!);
    const inside = carcassTris(configuredModulePlan(state.templates.get(productIdOf('alt-dolap')), productIdOf('alt-dolap'), scene.items.find((i) => i.id === 'perf-09')!.config!, true)!);
    expect(inside).toBe(alone - 24);
    expect(triangles(slotOf(itemGroup('perf-09'), 'carcass'))).toBe(inside);
  });
});

describe('ConfiguredItemMesh (CV3-02 §9)', () => {
  it('one mesh per slot; handles and glass cast no shadow; glass is see-through', async () => {
    const glazed = byKey('ust-dolap', 1);
    expect(glazed.config!.options).toMatchObject({ glass: true });
    await mountScene(sceneOf(glazed));
    const group = itemGroup(glazed.id);
    expect(slotMeshes(group).map((mesh) => mesh.userData.cabinetSlot).sort()).toEqual(['carcass', 'front', 'glass', 'handle']);
    expect(slotOf(group, 'carcass').castShadow).toBe(true);
    // Fronts sit inside the carcass silhouette for the sun and the lamps (review 3b).
    expect(slotOf(group, 'front').castShadow).toBe(false);
    expect(slotOf(group, 'handle').castShadow).toBe(false);
    expect(slotOf(group, 'glass').castShadow).toBe(false);
    expect(materialOf(slotOf(group, 'glass')).transparent).toBe(true);
    // The finishes: white wall fronts, a white carcass, steel bars.
    expect(`#${materialOf(slotOf(group, 'front')).color.getHexString()}`).toBe('#f2f1ec');
    expect(`#${materialOf(slotOf(group, 'handle')).color.getHexString()}`).toBe('#a7a9ac');
  });

  it('falls back to the proxy box: no template, no pinned revision, unknown line carcass, a rejected config', async () => {
    const base = byKey('alt-dolap');
    const cases: [string, PlacedItem, TemplateCatalog][] = [
      ['no template', base, new Map()],
      ['pinned revision missing', { ...base, config: { ...base.config!, templateRev: 2 } }, lineCatalog()],
      ['line carcass not read', base, lineCatalog({ carcass: false })],
      // A DRAFT line serves no revisions, options or carcass (lineCarcassKnown is false).
      ['DRAFT line', base, lineCatalog({ lineStatus: 'DRAFT' })],
      ['rejected (width off range)', { ...base, config: { ...base.config!, width: 1.5 } }, lineCatalog()],
      ['rejected (unknown finish)', { ...base, config: { ...base.config!, frontFinish: 'pink' } }, lineCatalog()],
    ];
    for (const [label, item, templates] of cases) {
      await mountScene(sceneOf(item), templates);
      const group = itemGroup(item.id);
      expect(slotMeshes(group), label).toHaveLength(0);
      const [box] = meshesOf(group);
      expect(box?.geometry.type, label).toBe('BoxGeometry');
      await act(async () => root?.unmount());
    }
  });

  it('renders from the pinned revision with hidden finishes allowed (a stored item keeps its look)', async () => {
    const tall = byKey('boy-dolap');
    expect(tall.config!.frontFinish).toBe('oak-light');
    const plan = configuredModulePlan(lineCatalog({ hidden: ['oak-light'] }).get(tall.productId), tall.productId, tall.config!);
    expect(plan?.looks.front.key).toBe('front.oak-light');
    await mountScene(sceneOf(tall), lineCatalog({ hidden: ['oak-light'] }));
    expect(slotMeshes(itemGroup(tall.id)).length).toBeGreaterThan(0);
  });

  it('CV3-04 §4.2 (M2): the plan input is the engine moduleCarcassInput, so a module and its run decide alike', () => {
    const catalog = lineCatalog();
    for (const key of ['alt-dolap', 'boy-dolap', 'l-kose-alt', 'ust-dolap']) {
      const item = byKey(key);
      const entry = catalog.get(item.productId);
      expect(configuredModulePlan(entry, item.productId, item.config!)?.input, key).toEqual(moduleCarcassInput(entry, item.productId, item.config!));
    }
    const base = byKey('alt-dolap');
    const rejected = { ...base.config!, width: 1.25 };
    expect(configuredModulePlan(catalog.get(base.productId), base.productId, rejected)).toBeNull();
    expect(moduleCarcassInput(catalog.get(base.productId), base.productId, rejected)).toBeNull();
  });

  it('a finish change rebuilds only the materials; a resize rebuilds only the geometry; both dispose what they replace', async () => {
    const item = byKey('alt-dolap', 1);
    await mountScene(sceneOf(item));
    const geometryBefore = slotOf(itemGroup(item.id), 'front').geometry;
    const materialsBefore = slotMeshes(itemGroup(item.id)).map(materialOf);
    const materialsGone = materialsBefore.map(disposed);

    await replaceConfig(item.id, { frontFinish: 'grey-light' });
    expect(slotOf(itemGroup(item.id), 'front').geometry).toBe(geometryBefore);
    expect(`#${materialOf(slotOf(itemGroup(item.id), 'front')).color.getHexString()}`).toBe('#c9cbcc');
    expect(materialsGone.every((seen) => seen.value)).toBe(true);

    const materialsAfter = slotMeshes(itemGroup(item.id)).map(materialOf);
    const geometriesBefore = slotMeshes(itemGroup(item.id)).map((mesh) => mesh.geometry);
    const geometriesGone = geometriesBefore.map(disposed);
    await replaceConfig(item.id, { width: 0.6 });
    expect(slotOf(itemGroup(item.id), 'front').geometry).not.toBe(geometryBefore);
    expect(geometriesGone.every((seen) => seen.value)).toBe(true);
    expect(slotMeshes(itemGroup(item.id)).map(materialOf)).toEqual(materialsAfter);
    expect(materialsAfter.every((material) => materialsBefore.includes(material))).toBe(false);
  });

  it('unmount disposes the geometries and the per-instance materials, never the shared state of another module', async () => {
    const a = byKey('alt-dolap', 0);
    const b = byKey('alt-dolap', 2);
    await mountScene(sceneOf(a, b));
    const own = slotMeshes(itemGroup(a.id)).flatMap((mesh): (BufferGeometry | Material)[] => [mesh.geometry, materialOf(mesh)]);
    const other = slotMeshes(itemGroup(b.id)).flatMap((mesh): (BufferGeometry | Material)[] => [mesh.geometry, materialOf(mesh)]);
    const ownGone = own.map(disposed);
    const otherGone = other.map(disposed);
    await act(async () => useEditorStore.setState({ scene: sceneOf(b) }));
    expect(ownGone.every((seen) => seen.value)).toBe(true);
    expect(otherGone.some((seen) => seen.value)).toBe(false);
    await act(async () => root?.unmount());
    root = undefined;
    expect(otherGone.every((seen) => seen.value)).toBe(true);
  });

  it('fade is per module: a faded wall unit leaves another unit with the same finishes opaque', async () => {
    // Two wall units with identical finishes, on walls 0 and 3.
    const back = byKey('ust-dolap', 0);
    const left = byKey('ust-dolap', 2);
    expect([back.wallIndex, left.wallIndex]).toEqual([0, 3]);
    expect([back.config!.frontFinish, back.config!.carcass]).toEqual([left.config!.frontFinish, left.config!.carcass]);
    await mountScene(sceneOf(back, left));
    shellFade.walls = [0.2, 1, 1, 1];
    await act(async () => advance(performance.now()));
    const backMaterials = slotMeshes(itemGroup(back.id)).map(materialOf);
    const leftMaterials = slotMeshes(itemGroup(left.id)).map(materialOf);
    expect(backMaterials.some((material) => leftMaterials.includes(material))).toBe(false);
    for (const material of backMaterials) expect(material.opacity).toBeLessThan(0.21);
    for (const material of leftMaterials) expect(material.opacity).toBe(1);
  });

  it('fade round trip: back at alpha 1 every slot is as it was (glass still see-through, no depth write)', async () => {
    const glazed = byKey('ust-dolap', 1);
    await mountScene(sceneOf(glazed));
    const group = itemGroup(glazed.id);
    const glass = materialOf(slotOf(group, 'glass'));
    const front = materialOf(slotOf(group, 'front'));
    expect([glass.opacity, glass.depthWrite, front.depthWrite]).toEqual([0.3, false, true]);
    shellFade.walls = [0.2, 1, 1, 1];
    await act(async () => advance(performance.now()));
    expect(front.opacity).toBeCloseTo(0.2);
    expect([front.depthWrite, glass.depthWrite]).toEqual([false, false]);
    shellFade.walls = [1, 1, 1, 1];
    await act(async () => advance(performance.now()));
    expect([glass.opacity, glass.transparent, glass.depthWrite]).toEqual([0.3, true, false]);
    expect([front.opacity, front.transparent, front.depthWrite]).toEqual([1, false, true]);
  });

  it('ten config changes in a row leave only the current geometries and materials undisposed', async () => {
    const item = byKey('alt-dolap', 1);
    await mountScene(sceneOf(item));
    const seen = new Map<BufferGeometry | Material, { value: boolean }>();
    const track = () => {
      for (const mesh of slotMeshes(itemGroup(item.id)))
        for (const owned of [mesh.geometry, materialOf(mesh)] as (BufferGeometry | Material)[])
          if (!seen.has(owned)) seen.set(owned, disposed(owned));
    };
    track();
    const fronts = ['grey-light', 'white-gloss', 'walnut', 'anthracite-matt', 'white-matt'];
    for (let change = 0; change < 10; change++) {
      await replaceConfig(item.id, change % 2 ? { width: [0.6, 0.8, 0.9, 1.0, 0.5][(change - 1) / 2]! } : { frontFinish: fronts[change / 2]! });
      track();
    }
    const current = new Set(slotMeshes(itemGroup(item.id)).flatMap((mesh): (BufferGeometry | Material)[] => [mesh.geometry, materialOf(mesh)]));
    expect(seen.size).toBeGreaterThan(current.size);
    for (const [owned, gone] of seen) expect(gone.value).toBe(!current.has(owned));
  });

  it('a reloaded catalogue entry with another colour rebuilds the materials (looks key, review 5)', async () => {
    const item = byKey('alt-dolap', 1);
    // A front entry whose key this build does not know: it draws its own colourHex.
    const recolour = (hex: string) =>
      lineCatalog({ edit: (entry) => (entry.id === 'anthracite-matt' ? { ...entry, materialKey: 'front.unknown', colourHex: hex } : entry) });
    await mountScene(sceneOf(item), recolour('#112233'));
    const before = materialOf(slotOf(itemGroup(item.id), 'front'));
    const geometry = slotOf(itemGroup(item.id), 'front').geometry;
    expect(`#${before.color.getHexString()}`).toBe('#112233');
    await act(async () => useEditorStore.setState({ templates: recolour('#445566') }));
    const after = materialOf(slotOf(itemGroup(item.id), 'front'));
    expect(after).not.toBe(before);
    expect(`#${after.color.getHexString()}`).toBe('#445566');
    expect(slotOf(itemGroup(item.id), 'front').geometry).toBe(geometry);
  });

  it('wood fronts draw the shared grain map inside the scene (one texture for every module of that key)', async () => {
    const ctx = new Proxy({}, { get: (target: Record<string, unknown>, key: string) => (key in target ? target[key] : () => undefined), set: (target, key: string, value) => ((target[key] = value), true) });
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => ctx as never);
    const tallOven = byKey('firin-boy');
    const tall = byKey('boy-dolap');
    expect([tallOven.config!.frontFinish, tall.config!.frontFinish]).toEqual(['oak-light', 'oak-light']);
    await mountScene(sceneOf(tallOven, tall));
    const a = materialOf(slotOf(itemGroup(tallOven.id), 'front'));
    const b = materialOf(slotOf(itemGroup(tall.id), 'front'));
    expect(a).not.toBe(b);
    expect(a.map).not.toBeNull();
    expect(a.map).toBe(b.map);
    expect(`#${a.color.getHexString()}`).toBe('#ffffff');
  });

  it('recess masks are per module: an opening on one host never hooks another host with the same finishes', async () => {
    const host = byKey('alt-dolap', 0);
    const other = byKey('alt-dolap', 2);
    load(sceneOf(host, other));
    const cutout: RecessCutout = { guestId: 'sink', cx: host.position.x, cz: host.position.z, hx: 0.2, hz: 0.15, rotationY: 0, yMin: 0.8, yMax: 0.861 };
    await mount(
      <>
        <group name="host">
          <ConfiguredItemMesh item={host} cutouts={[cutout]} fallback={null} />
        </group>
        <group name="other">
          <ConfiguredItemMesh item={other} cutouts={[]} fallback={null} />
        </group>
      </>,
    );
    // The cabinet materials carry the edge-band hook (09r-2) from the start, so the recess hook is told by its program cache key.
    const hooked = (material: Material) => material.customProgramCacheKey().includes(RECESS_PROGRAM_KEY);
    const hostMeshes = slotMeshes(sceneRoot().getObjectByName('host')!);
    const otherMeshes = slotMeshes(sceneRoot().getObjectByName('other')!);
    expect(hostMeshes.length).toBeGreaterThan(0);
    // The whole module group is masked (every slot), and only its own materials.
    for (const mesh of hostMeshes) {
      expect(hooked(materialOf(mesh))).toBe(true);
      if (mesh.castShadow) expect(mesh.customDepthMaterial).toBeDefined();
    }
    for (const mesh of otherMeshes) {
      expect(hooked(materialOf(mesh))).toBe(false);
      expect(mesh.customDepthMaterial).toBeUndefined();
      expect(hostMeshes.map(materialOf)).not.toContain(materialOf(mesh));
    }
  });

  it('a finish change re-hooks the new materials of a masked host', async () => {
    const host = byKey('alt-dolap', 0);
    load(sceneOf(host));
    const cutout: RecessCutout = { guestId: 'sink', cx: host.position.x, cz: host.position.z, hx: 0.2, hz: 0.15, rotationY: 0, yMin: 0.8, yMax: 0.861 };
    function Host() {
      const item = useEditorStore((s) => s.scene!.items[0]!);
      return <ConfiguredItemMesh item={item} cutouts={[cutout]} fallback={null} />;
    }
    await mount(<Host />);
    await replaceConfig(host.id, { carcass: 'anthracite' });
    for (const mesh of slotMeshes(sceneRoot())) expect(Object.prototype.hasOwnProperty.call(materialOf(mesh), 'onBeforeCompile')).toBe(true);
  });
});

describe('PlacedItemMesh with configured modules (CV3-02 §9)', () => {
  it('the memo holds: moving one module never re-renders another; the effective size is applied inside', async () => {
    const a = byKey('alt-dolap', 0);
    const b = byKey('alt-dolap', 2);
    load(sceneOf(a, b));
    useEditorStore.setState({ measurements: { room: false, dimensions: true, spacing: false, person: false } });
    await mount(<Items />);
    expect(measured.widths.get(a.id)).toBe(a.config!.width);
    expect(measured.widths.get(b.id)).toBe(b.config!.width);
    const before = { a: measured.renders.get(a.id)!, b: measured.renders.get(b.id)! };
    await act(async () => useEditorStore.getState().moveItem(b.id, { ...b.position, x: b.position.x + 0.01 }, b.wallIndex, { snap: false }));
    expect(useEditorStore.getState().scene!.items.find((item) => item.id === a.id)).toBe(a);
    expect(measured.renders.get(b.id)).toBeGreaterThan(before.b);
    expect(measured.renders.get(a.id)).toBe(before.a);
  });

  it('selection ring and outline are sized to the configured module and live in the module group', async () => {
    const item = byKey('alt-dolap', 1);
    load(sceneOf(item));
    useEditorStore.setState({ selectedId: item.id });
    function Selected() {
      const scene = useEditorStore((s) => s.scene);
      const products = useEditorStore((s) => s.products);
      return scene!.items.map((it) => (
        <PlacedItemMesh key={it.id} item={it} product={products[it.productId]!} selected blocked={false} warned={false} editable />
      ));
    }
    await mount(<Selected />);
    const group = itemGroup(item.id);
    const ring = meshesOf(group).find((mesh) => mesh.geometry instanceof PlaneGeometry)!;
    expect((ring.geometry as PlaneGeometry).parameters.width).toBeCloseTo(item.config!.width + 0.08);
    const outline = meshesOf(group).find((mesh) => mesh.geometry.type === 'BoxGeometry')!;
    expect((outline.geometry as THREE.BoxGeometry).parameters).toMatchObject({ width: item.config!.width, height: item.config!.height });
    expect(slotMeshes(group).length).toBeGreaterThan(0);
  });
});
