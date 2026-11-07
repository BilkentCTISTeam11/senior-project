// @vitest-environment jsdom
import { act, advance, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PerspectiveCamera } from 'three';
import { rendererStats } from '../../embed/rendererStats';
import { RendererInfoProbe, rendererOverlayEnabled } from './RendererInfoProbe';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('renderer overlay (CV3-02 §10)', () => {
  it('is on only on the dev server (MODE development) with ?perf=1', () => {
    vi.stubEnv('MODE', 'development');
    expect(rendererOverlayEnabled('?perf=1')).toBe(true);
    expect(rendererOverlayEnabled('?perf=0')).toBe(false);
    expect(rendererOverlayEnabled('')).toBe(false);
    // A `vite build` is MODE production even when a repo-root .env makes it a DEV build (review 6).
    vi.stubEnv('MODE', 'production');
    expect(rendererOverlayEnabled('?perf=1')).toBe(false);
    vi.unstubAllEnvs();
  });

  it('copies the last frame’s draw calls and triangles from renderer.info, and clears them on unmount', async () => {
    const canvas = document.createElement('canvas');
    const info = { render: { calls: 0, triangles: 0 } };
    root = createRoot(canvas);
    await root.configure({
      gl: {
        domElement: canvas,
        info,
        xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
        shadowMap: { enabled: false, type: 0, needsUpdate: false },
        render: () => {},
        setSize: () => {},
        setPixelRatio: () => {},
        getPixelRatio: () => 1,
        dispose: () => {},
      } as never,
      camera: new PerspectiveCamera(),
      size: { width: 100, height: 100, top: 0, left: 0 },
      frameloop: 'never',
      events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
    });
    await act(async () => root!.render(<RendererInfoProbe />));
    info.render = { calls: 42, triangles: 12_345 };
    await act(async () => advance(performance.now()));
    expect(rendererStats.current).toEqual({ calls: 42, triangles: 12_345 });
    await act(async () => root?.unmount());
    root = undefined;
    expect(rendererStats.current).toBeNull();
  });
});
