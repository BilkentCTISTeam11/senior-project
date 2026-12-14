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
  useRenderUi.setState({ open: false, liveLoopPaused: false });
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
});
