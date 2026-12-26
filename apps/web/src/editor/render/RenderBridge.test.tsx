// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import { RenderBridge } from './RenderBridge';
import { currentRenderSource } from './renderSource';
import { useLiveCameraStore } from '../three/liveCamera';
import { useRenderUi } from './renderUi.store';

/**
 * LV-8i-1d: the bridge inside a real R3F root (stub renderer): it registers the live scene, camera and size, and its frame-loop control
 * pauses ('never', plus the store flag the Viewport turns into the Canvas prop) and resumes to what it was and invalidates.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);
const SIZE = { width: 640, height: 360, top: 0, left: 0 };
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
const state = () => _roots.get(canvas)!.store.getState();

beforeEach(async () => {
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ ...SIZE, x: 0, y: 0, right: SIZE.width, bottom: SIZE.height }) as DOMRect;
  useRenderUi.setState({ open: false, liveLoopPaused: false, gpuLost: false });
  root = createRoot(canvas);
  await root.configure({ gl: stubRenderer(canvas) as never, camera: new PerspectiveCamera(50, 1, 0.05, 200), size: SIZE, frameloop: 'always', events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }) });
  await act(async () => root!.render(<RenderBridge />));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('RenderBridge', () => {
  it('registers the live scene, camera and canvas size, and unregisters on unmount', async () => {
    const source = currentRenderSource()!;
    expect(source.scene).toBe(state().scene);
    expect(source.camera).toBe(state().camera);
    expect(source.size).toEqual({ width: 640, height: 360 });
    await act(async () => root!.unmount());
    root = undefined;
    expect(currentRenderSource()).toBeNull();
  });

  it('pause stops the frame loop and raises the store flag; resume restores the loop and clears the flag', () => {
    const { frameLoop } = currentRenderSource()!;
    expect(state().frameloop).toBe('always');
    frameLoop.pause();
    expect(state().frameloop).toBe('never');
    expect(useRenderUi.getState().liveLoopPaused).toBe(true);
    frameLoop.resume();
    expect(state().frameloop).toBe('always');
    expect(useRenderUi.getState().liveLoopPaused).toBe(false);
  });

  it('resume goes back to "demand" when that is what the canvas used', () => {
    state().setFrameloop('demand');
    const { frameLoop } = currentRenderSource()!;
    frameLoop.pause();
    expect(state().frameloop).toBe('never');
    frameLoop.resume();
    expect(state().frameloop).toBe('demand');
  });

  it('resume keeps the loop stopped while the baked camera holds it for a compile (S7-07a review finding 4)', () => {
    const { frameLoop } = currentRenderSource()!;
    frameLoop.pause();
    useLiveCameraStore.setState({ hold: true });
    try {
      frameLoop.resume();
      expect(state().frameloop).toBe('never');
      expect(useRenderUi.getState().liveLoopPaused).toBe(false);
    } finally {
      useLiveCameraStore.setState({ hold: false });
    }
  });

  it('notes a lost GPU for the page, but not the end of a canvas that was taken away', async () => {
    const old = canvas;
    await act(async () => root!.unmount());
    root = undefined;
    // React Three Fiber ends the context of an unmounted canvas on purpose, with the same event, 500 ms later.
    await new Promise((resolve) => setTimeout(resolve, 700));
    old.dispatchEvent(new Event('webglcontextlost'));
    expect(useRenderUi.getState().gpuLost).toBe(false);

    canvas = document.createElement('canvas');
    root = createRoot(canvas);
    await root.configure({ gl: stubRenderer(canvas) as never, size: SIZE, events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }) });
    await act(async () => root!.render(<RenderBridge />));
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(useRenderUi.getState().gpuLost).toBe(true);
  });

  describe('a camera no store holds (PRO-V1-7b)', () => {
    const controls = (target?: THREE.Vector3) => act(async () => state().set({ controls: { target, update: () => {} } as never }));
    it('reads it and puts it back, with what the controls turn around', async () => {
      const target = new THREE.Vector3(1, 0, 2);
      await controls(target);
      const { camera } = state();
      camera.position.set(1, 5, 2);
      camera.quaternion.set(0, 0.6, 0, 0.8);
      const view = currentRenderSource()!.view!;
      const mine = view.read();
      camera.position.set(9, 9, 9);
      camera.quaternion.identity();
      target.set(7, 7, 7);
      expect(view.write(mine)).toBe(false); // it was moved now; the next look tells
      expect(view.write(mine)).toBe(true);
      expect([camera.position.toArray(), camera.quaternion.toArray(), target.toArray()]).toEqual([[1, 5, 2], [0, 0.6, 0, 0.8], [1, 0, 2]]);
    });
    it('leaves another view alone: no controls yet, other controls, or another kind of camera', async () => {
      await controls();
      const { camera } = state();
      camera.position.set(1, 1.6, 2);
      const view = currentRenderSource()!.view!;
      const walk = view.read();
      expect(walk.target).toBeNull();
      camera.position.set(9, 9, 9);
      await controls(new THREE.Vector3());
      expect(view.write(walk)).toBe(false);
      await act(async () => state().set({ controls: null }));
      expect(view.write(walk)).toBe(false);
      await controls();
      expect(view.write({ ...walk, ortho: true })).toBe(false);
      expect(camera.position.toArray()).toEqual([9, 9, 9]);
      view.write(walk);
      expect(camera.position.toArray()).toEqual([1, 1.6, 2]);
    });
  });
});
