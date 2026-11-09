// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera, RectAreaLight } from 'three';
import { GLAZED_DOOR_MIN_FILL, openGlazedShare } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { loadScene, room, sceneOf } from '../recessTestKit';
import { registerOpeningGlass } from './glazedOpenings';
import { Lights } from './Lights';
import { slideProduct, type SlideKind } from './slidingTestKit';

// CV2-16g1b-1b-render review: the window fill of a sliding door as `Lights` wires it (real R3F tree, stubbed renderer): opening never lowers it.
vi.mock('../../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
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

const WIDTH = 1.8;
const doorRoom = (swing: string): RoomDocument => ({
  ...room,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: WIDTH, height: 2.1, sillHeight: 0, offset: 1, swing } as RoomDocument['openings'][number]],
});
// Glass over 80 % of the opening's area: 1.44 x 1.68 of 1.8 x 2.1 is 0.64; use a wider pane for a clear number.
const GLASS = { minX: -0.9, maxX: 0.9, minY: -0.84, maxY: 0.84 };
const SHUT_SHARE = (1.8 * 1.68) / (1.8 * 2.1);

function Harness({ r }: { r: RoomDocument }) {
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  return scene ? <Lights room={r} scene={scene} products={products} tier="desktop" /> : null;
}
async function mount(kind: SlideKind | 'hinged', swing: string, travel?: number) {
  const base = slideProduct(kind === 'hinged' ? 'IN_FRAME' : kind);
  const product = kind === 'hinged' ? { ...base, opening: { ...base.opening!, operation: 'SINGLE_LEAF' as const, slideMode: null } } : base;
  const scene = { ...sceneOf([]), lighting: { preset: 'DAYLIGHT' } as never, openings: [{ openingId: 'door', productId: product.id }] };
  loadScene(scene, [product]);
  useEditorStore.setState({ openDoors: {} });
  const off = registerOpeningGlass('door', { bounds: GLASS, ...(travel === undefined ? {} : { slideTravel: travel }) }, useEditorStore.getState().designId);
  root = createRoot(canvas);
  await root.configure({
    gl: stubRenderer(canvas) as never,
    camera: new PerspectiveCamera(50, 1, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });
  await act(async () => root!.render(<Harness r={doorRoom(swing)} />));
  return off;
}
const setOpen = (open: boolean) => act(async () => useEditorStore.setState({ openDoors: open ? { door: true } : {} }));
const fill = (): number => {
  const found: RectAreaLight[] = [];
  _roots.get(canvas)!.store.getState().scene.traverse((o) => o instanceof RectAreaLight && o.userData.openingId === 'door' && found.push(o));
  expect(found).toHaveLength(1);
  return found[0]!.intensity;
};

beforeEach(() => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('Lights window fill of a sliding door', () => {
  it('opening a sürme (IN_FRAME, moving pane travels W/2) never lowers the fill and lands on shut*(1-c)+c', async () => {
    const off = await mount('IN_FRAME', 'INWARD_LEFT', 0.9);
    const shut = fill();
    expect(shut).toBeGreaterThan(0);
    await setOpen(true);
    const open = fill();
    expect(open).toBeGreaterThanOrEqual(shut);
    expect(open / shut).toBeCloseTo(openGlazedShare(SHUT_SHARE, 0.9, WIDTH) / SHUT_SHARE);
    expect(open / shut).toBeGreaterThan(1);
    await setOpen(false);
    expect(fill()).toBeCloseTo(shut);
    off();
  });

  it.each([['SURFACE'], ['POCKET'], ['hinged']] as const)('%s: opening gives the full fill, never less than shut', async (kind) => {
    const off = await mount(kind, 'INWARD_LEFT');
    const shut = fill();
    await setOpen(true);
    expect(fill()).toBeGreaterThanOrEqual(shut);
    expect(fill() / shut).toBeCloseTo(1 / Math.max(SHUT_SHARE, GLAZED_DOOR_MIN_FILL));
    off();
  });

  it('a stale open flag on a slide door with swing NONE changes nothing; a hinged door keeps the raw flag', async () => {
    for (const [kind, travel] of [['IN_FRAME', 0.9], ['SURFACE', undefined], ['POCKET', undefined]] as const) {
      const off = await mount(kind, 'NONE', travel);
      const shut = fill();
      await setOpen(true);
      expect(fill(), kind).toBeCloseTo(shut);
      await act(async () => root!.unmount());
      root = undefined;
      off();
    }
    const off = await mount('hinged', 'NONE');
    const shut = fill();
    await setOpen(true);
    expect(fill()).toBeGreaterThan(shut);
    off();
  });
});
