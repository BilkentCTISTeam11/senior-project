// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import * as engine from '@keyif/scene-engine';
import { renderDaylight, resolveExterior } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { guestItem, loadScene, product, room as baseRoom, sceneOf } from '../recessTestKit';
import { getOpeningGlass, registerOpeningGlass } from '../three/glazedOpenings';
import { Lights } from '../three/Lights';
import { useSkylightStatus } from '../three/skylight/skylightStatus';
import { slideProduct } from '../three/slidingTestKit';
import { currentRenderWebFacts, renderWebFacts } from './renderWebFacts';

/**
 * LV-8i-1b part 4: `renderWebFacts` against what `Lights.tsx` really hands to `windowFillLights` (real R3F tree, stubbed renderer, the engine
 * function spied): a glazed sliding door, an open door, a curtain, a window; live and render must agree map for map.
 */
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<typeof engine>();
  return { ...actual, windowFillLights: vi.fn(actual.windowFillLights) };
});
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

const room: RoomDocument = {
  ...baseRoom,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 1.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'win', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
  ] as RoomDocument['openings'],
};
const GLASS = { minX: -0.9, maxX: 0.9, minY: -0.84, maxY: 0.84 };

function Harness() {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene ? <Lights room={room} scene={scene} products={products} tier="desktop" /> : null;
}

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  vi.mocked(engine.windowFillLights).mockClear();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('renderWebFacts parity with Lights', () => {
  it('passes the same facts Lights hands to windowFillLights (glazed + open slide door, curtain, window), and the daylight openings match the live fills', async () => {
    const door = slideProduct('IN_FRAME');
    const curtain = product('perde1', { anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.1, height: 2.2 });
    const items = [guestItem('curtain-1', 'perde1', 'none', { x: 3, y: 0, z: 0.1 }, { anchor: 'WALL', wallIndex: 1, parentItemId: undefined })];
    const scene = { ...sceneOf(items), lighting: { preset: 'DAYLIGHT' } as never, openings: [{ openingId: 'door', productId: door.id }] };
    loadScene(scene, [door, curtain], room);
    useEditorStore.setState({ openDoors: { door: true } });
    const off = registerOpeningGlass('door', { bounds: GLASS, slideTravel: 0.9 }, useEditorStore.getState().designId);
    root = createRoot(canvas);
    await root.configure({
      gl: stubRenderer(canvas) as never,
      camera: new PerspectiveCamera(50, 1, 0.05, 200),
      size: SIZE,
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    await act(async () => root!.render(<Harness />));
    expect(_roots.get(canvas)).toBeDefined();
    const calls = vi.mocked(engine.windowFillLights).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const live = calls[calls.length - 1]![3]!;

    const state = useEditorStore.getState();
    const facts = renderWebFacts({
      room,
      scene: state.scene!,
      products: state.products,
      glass: getOpeningGlass(),
      openDoors: state.openDoors,
      draftOpeningId: state.draftOpeningId,
      ceilingExposure: state.ceilingExposure,
      skylightCutFailed: useSkylightStatus.getState().cutFailed,
    });
    expect(facts.glazedOpenings!.size).toBeGreaterThan(0);
    expect(facts.openDoors).toEqual({ door: true });
    expect(facts.curtains!.has('curtain-1')).toBe(true);
    expect(facts.glazedOpenings).toEqual(live.glazedOpenings);
    expect(facts.openGlazedOpenings).toEqual(live.openGlazedOpenings);
    expect(facts.openDoors).toEqual(live.openDoors);
    expect(facts.curtains).toEqual(live.curtains);
    expect(facts.curtainRoles).toEqual(live.curtainRoles);
    expect(facts.fittedOpeningIds).toEqual(live.fittedOpeningIds);
    // The convenience reader is the same function over the live store.
    const current = currentRenderWebFacts(room, state.scene!, state.products);
    expect(current.glazedOpenings).toEqual(facts.glazedOpenings);
    expect(current.ceilingExposure).toBe(state.ceilingExposure);

    // The inventory's daylight openings are exactly the openings the live fills light, with the same factors.
    const exterior = resolveExterior(state.scene!.lighting);
    const liveFills = engine.windowFillLights(room, state.scene!, exterior, { ...live, gain: 1 });
    const daylight = renderDaylight({ room, scene: state.scene!, webFacts: facts });
    expect(daylight.openings.map((o) => o.id).sort()).toEqual(liveFills.map((f) => f.openingId).sort());
    off();
  });

  it('the skylight gates are the store/status values: covered ceiling and a failed cut pass through', () => {
    loadScene({ ...sceneOf([]), lighting: { preset: 'DAYLIGHT' } as never }, [], room);
    useEditorStore.setState({ ceilingExposure: 'COVERED' });
    useSkylightStatus.setState({ cutFailed: true });
    const facts = currentRenderWebFacts(room, useEditorStore.getState().scene!, {});
    expect(facts.ceilingExposure).toBe('COVERED');
    expect(facts.skylightCutFailed).toBe(true);
    useSkylightStatus.setState({ cutFailed: false });
    useEditorStore.setState({ ceilingExposure: null });
  });
});
