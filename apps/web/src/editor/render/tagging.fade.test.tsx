// @vitest-environment jsdom
import { _roots, act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { type Group, type Mesh, type MeshStandardMaterial, PerspectiveCamera } from 'three';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { renderLighting } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { CeilingKornis } from '../three/CeilingKornis';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from '../three/cabinetTestKit';
import { RunPartsLayer } from '../three/RunPartsLayer';
import { applyItemFade, shellFade } from '../three/shellFade';
import { buildRenderScene } from './buildRenderScene';
import { renderTagOf } from './renderTags';

/**
 * LV-8i-1b review B1: everything the wall / ceiling fade hides through `applyItemFade` carries the keep tag, and the hand-over restores it:
 * the kitchen run parts (worktop, plinth, cornice) and the ceiling korniş, in a real R3F tree with the real fade loops.
 */
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('react-i18next', async (original) => ({ ...(await original<Record<string, unknown>>()), useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 400, top: 0, left: 0 };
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
async function mount(children: React.ReactNode) {
  root = createRoot(canvas);
  await root.configure({ gl: stubRenderer(canvas) as never, camera: new PerspectiveCamera(50, 1, 0.05, 200), size: SIZE, frameloop: 'never', events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }) });
  await act(async () => root!.render(children));
}
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  shellFade.walls = [];
  shellFade.ceiling = 1;
  vi.restoreAllMocks();
});
const sceneRoot = () => _roots.get(canvas)!.store.getState().scene;
const meshesOf = (o: THREE.Object3D) => {
  const out: Mesh[] = [];
  o.traverse((c) => (c as Mesh).isMesh && out.push(c as Mesh));
  return out;
};
const insideCamera = (room: { floorPolygon: readonly (readonly [number, number])[]; ceilingHeight: number }) => {
  const c = new PerspectiveCamera(60, 1.5, 0.05, 50);
  c.position.set(2, 1.4, 2);
  c.updateMatrixWorld(true);
  return { camera: c, room };
};
const handOver = (live: THREE.Scene, room: { floorPolygon: readonly (readonly [number, number])[]; ceilingHeight: number }) => {
  const result = buildRenderScene(live, { ...insideCamera(room), cameraMode: 'ORBIT', lighting: renderLighting({ room: room as RoomDocument, scene: emptyScene('r'), fixtures: new Map() }) });
  if (!result.ok) throw new Error(result.reason);
  return result;
};

describe('LV-8i review B1: run parts and korniş', () => {
  it('a fully faded wall hides the run parts; they carry a fresh keep tag and the render restores them (not dropped as invisible)', async () => {
    useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
    useEditorStore.getState().load({ designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: perfRunsScene(), products: lineProducts(), templates: lineCatalog() });
    await mount(<RunPartsLayer />);
    shellFade.walls = [0, 0, 0, 0];
    await act(async () => advance(performance.now()));
    const groups: Group[] = [];
    sceneRoot().traverse((o) => o.name.startsWith('run-parts:') && groups.push(o as Group));
    expect(groups.length).toBeGreaterThan(0);
    const faded = groups.filter((g) => !g.visible);
    expect(faded.length).toBeGreaterThan(0);
    for (const g of groups) {
      expect(renderTagOf(g)).toBe('keep');
      expect(Object.isFrozen(g.userData)).toBe(false);
    }
    expect(groups[0]!.userData).not.toBe(groups[1]?.userData);
    const result = handOver(sceneRoot(), PERF_RUNS_ROOM);
    const rendered = meshesOf(result.scene).filter((m) => m.name.startsWith('run-part:'));
    expect(rendered.length).toBe(groups.flatMap(meshesOf).length);
    for (const m of rendered) {
      const mat = m.material as MeshStandardMaterial;
      expect([m.visible, mat.opacity, mat.transparent]).toEqual([true, 1, false]);
    }
    expect(result.report.excluded.invisible).toBeUndefined();
  });

  it('a ceiling korniş only ghosts with the ceiling (never hidden by it) and the render restores its materials', async () => {
    const room: RoomDocument = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
      openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    } as unknown as RoomDocument;
    await mount(<CeilingKornis room={room} rails={[{ id: 'k', wallIndex: 0, offset: 0.5, length: 2, mount: 'CEILING' } as never]} />);
    shellFade.ceiling = 0;
    await act(async () => advance(performance.now()));
    const group = sceneRoot().children.find((c) => c.type === 'Group')!;
    expect(group.visible).toBe(true);
    // a ceiling item only ghosts (CEILING_ITEM_GHOST), it does not vanish: its materials are faded to the ghost opacity
    expect(meshesOf(group).every((m) => (m.material as MeshStandardMaterial).opacity < 1)).toBe(true);
    const result = handOver(sceneRoot(), room);
    expect(meshesOf(result.scene).filter((m) => m.name === 'kornis-track')).toHaveLength(1);
    expect(meshesOf(result.scene).every((m) => m.visible && (m.material as MeshStandardMaterial).opacity === 1)).toBe(true);
  });

  it('GENEL-19: a korniş hidden with its wall is still in the render, restored', async () => {
    const room: RoomDocument = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
      openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    } as unknown as RoomDocument;
    await mount(<CeilingKornis room={room} rails={[{ id: 'k', wallIndex: 0, offset: 0.5, length: 2, mount: 'CEILING' } as never]} />);
    shellFade.walls = [0];
    await act(async () => advance(performance.now()));
    expect(sceneRoot().getObjectByName('curtain-rail-k')!.visible).toBe(false);
    const result = handOver(sceneRoot(), room);
    expect(meshesOf(result.scene).filter((m) => m.name === 'kornis-track')).toHaveLength(1);
    expect(meshesOf(result.scene).every((m) => m.visible && (m.material as MeshStandardMaterial).opacity === 1)).toBe(true);
  });
});

describe('LV-8i review N5: applyItemFade never throws on frozen userData', () => {
  it('gives a mesh with frozen userData (a shared render tag) and its material their own copy first', () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    mesh.userData = Object.freeze({ render: 'exclude' });
    mesh.material.userData = Object.freeze({});
    group.add(mesh);
    expect(() => applyItemFade(group, 0.1)).not.toThrow();
    expect(() => applyItemFade(group, 1)).not.toThrow();
    expect(mesh.userData.render).toBe('exclude');
    expect(mesh.material.opacity).toBe(1);
  });
});
