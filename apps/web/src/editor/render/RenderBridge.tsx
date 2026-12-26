import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import type { Object3D, OrthographicCamera, Vector3 } from 'three';
import { type LiveView, registerRenderSource } from './renderSource';
import { useLiveCameraStore } from '../three/liveCamera';
import { useRenderUi } from './renderUi.store';

interface LiveState {
  camera: Object3D;
  controls: unknown;
  invalidate(): void;
}
type Controls = { target?: Vector3; update?: () => void } | null;
/** Far below anything visible; the walkthrough's eye settles onto its height within it. */
const SAME = 1e-3;
const near = (a: readonly number[], b: readonly number[]) => a.every((value, i) => Math.abs(value - b[i]!) <= SAME);

function readView({ camera, controls }: LiveState): LiveView {
  const target = (controls as Controls)?.target;
  return {
    ortho: Boolean((camera as OrthographicCamera).isOrthographicCamera),
    position: camera.position.toArray(),
    quaternion: camera.quaternion.toArray() as LiveView['quaternion'],
    zoom: (camera as OrthographicCamera).zoom,
    target: target ? target.toArray() : null,
  };
}

function writeView(state: LiveState, view: LiveView): boolean {
  const now = readView(state);
  if (now.ortho !== view.ortho || !state.controls || (now.target === null) !== (view.target === null)) return false;
  if (near(now.position, view.position) && near(now.quaternion, view.quaternion) && near([now.zoom], [view.zoom]) && (!view.target || near(now.target!, view.target))) return true;
  const camera = state.camera as OrthographicCamera;
  const controls = state.controls as Controls;
  camera.position.fromArray(view.position);
  camera.quaternion.fromArray(view.quaternion);
  camera.zoom = view.zoom;
  camera.updateProjectionMatrix();
  if (view.target) {
    controls!.target!.fromArray(view.target);
    controls!.update?.();
  }
  state.invalidate();
  return false;
}

/**
 * LV-8i-1d: mounted inside the editor's Canvas, with and without VITE_RENDER (the light bake uses it too). Registers the live scene, camera, size and a frame-loop control
 * for the render. Renders nothing.
 *
 * Pause: the Canvas's `frameloop` prop follows `liveLoopPaused` (Viewport), and the loop is switched straight away as well. Resume: the prop
 * goes back, the loop is set to what it was, and `invalidate()` restarts it (R3F does not restart a stopped loop by itself).
 *
 * PRO-V1-7b: it also notes a lost GPU for the page, and lets a batch of renders put back a camera that no store holds.
 */
export function RenderBridge() {
  const canvas = useThree((state) => state.gl.domElement);
  // Only while this canvas is mounted: React Three Fiber ends the context of an unmounted one on purpose, with the same event.
  useEffect(() => {
    const lost = () => useRenderUi.getState().markGpuLost();
    canvas.addEventListener('webglcontextlost', lost);
    return () => canvas.removeEventListener('webglcontextlost', lost);
  }, [canvas]);
  const get = useThree((state) => state.get);
  useEffect(() => {
    let previous: 'always' | 'demand' | 'never' = 'always';
    return registerRenderSource(() => {
      const state = get();
      return {
        scene: state.scene,
        camera: state.camera,
        size: { width: state.size.width, height: state.size.height },
        view: { read: () => readView(get()), write: (view) => writeView(get(), view) },
        frameLoop: {
          pause() {
            const live = get();
            previous = live.frameloop === 'never' ? 'always' : live.frameloop;
            useRenderUi.getState().setLiveLoopPaused(true);
            live.setFrameloop('never');
          },
          resume() {
            useRenderUi.getState().setLiveLoopPaused(false);
            const live = get();
            // S7-07a review finding 4: a baked-camera compile hold keeps the loop stopped; BakedCamera resumes it.
            live.setFrameloop(useLiveCameraStore.getState().hold ? 'never' : previous);
            live.invalidate();
          },
        },
      };
    });
  }, [get]);
  return null;
}
