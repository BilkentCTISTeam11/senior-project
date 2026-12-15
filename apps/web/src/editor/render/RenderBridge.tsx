import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { registerRenderSource } from './renderSource';
import { useLiveCameraStore } from '../three/liveCamera';
import { useRenderUi } from './renderUi.store';

/**
 * LV-8i-1d: mounted inside the editor's Canvas (only with VITE_RENDER on). Registers the live scene, camera, size and a frame-loop control
 * for the render. Renders nothing.
 *
 * Pause: the Canvas's `frameloop` prop follows `liveLoopPaused` (Viewport), and the loop is switched straight away as well. Resume: the prop
 * goes back, the loop is set to what it was, and `invalidate()` restarts it (R3F does not restart a stopped loop by itself).
 */
export function RenderBridge() {
  const get = useThree((state) => state.get);
  useEffect(() => {
    let previous: 'always' | 'demand' | 'never' = 'always';
    return registerRenderSource(() => {
      const state = get();
      return {
        scene: state.scene,
        camera: state.camera,
        size: { width: state.size.width, height: state.size.height },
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
