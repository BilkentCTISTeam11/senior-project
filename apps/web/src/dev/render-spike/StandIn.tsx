import { Canvas, useFrame } from '@react-three/fiber';
import { memo, useEffect, useMemo, useRef } from 'react';
import { buildReferenceRoom, disposeGraph, referenceCameraPose } from './referenceRoom';
import type { StandInControl } from './spikeRun';

/**
 * 8i-1a spike: the "editor stand-in", a normal R3F WebGL canvas showing the reference room with physical spot lights, two shadowing
 * ones among them, rotating slowly so the frame rate means something. `onReady` hands the page a control object: frame loop on/off,
 * frame counter, a frame-rate probe and the WebGL context loss/restore counters.
 */

function Room({ onFrame }: { onFrame: () => void }) {
  const group = useMemo(() => buildReferenceRoom({ shadows: true }), []);
  useEffect(() => () => disposeGraph(group), [group]);
  useFrame(({ camera, clock }) => {
    const pose = referenceCameraPose();
    const a = clock.elapsedTime * 0.35;
    camera.position.copy(pose.position);
    camera.lookAt(2.5 + Math.cos(a) * 2.2, 1.1, 2 + Math.sin(a) * 1.8);
    onFrame();
  });
  return <primitive object={group} />;
}

// memo + a stable `onReady`: a re-render of <Canvas> re-applies its frameloop="always" prop, which would silently end a pause.
export const StandIn = memo(function StandIn({ onReady }: { onReady: (control: StandInControl) => void }) {
  const frames = useRef(0);
  return (
    <Canvas
      frameloop="always"
      dpr={1}
      shadows
      camera={{ fov: 62, near: 0.05, far: 50, position: [4.6, 1.5, 3.7] }}
      gl={{ antialias: true }}
      onCreated={(state) => {
        const canvas = state.gl.domElement;
        let lost = 0;
        let restored = 0;
        canvas.addEventListener('webglcontextlost', () => {
          lost++;
          console.warn('[render-spike] stand-in WebGL context lost');
        });
        canvas.addEventListener('webglcontextrestored', () => {
          restored++;
          console.warn('[render-spike] stand-in WebGL context restored');
        });
        onReady({
          canvas,
          setFrameloop: (mode) => {
            state.setFrameloop(mode);
            // R3F lets its rAF loop die once the frame loop is 'never'; flipping back to 'always' does not restart it by itself.
            if (mode === 'always') state.invalidate();
          },
          frames: () => frames.current,
          contextLostCount: () => lost,
          contextRestoredCount: () => restored,
          measureFps: async (ms) => {
            const f0 = frames.current;
            const t0 = performance.now();
            await new Promise<void>((resolve) => setTimeout(resolve, ms));
            const seconds = (performance.now() - t0) / 1000;
            return (frames.current - f0) / seconds;
          },
        });
      }}
    >
      <color attach="background" args={['#1a1814']} />
      <Room
        onFrame={() => {
          frames.current++;
        }}
      />
    </Canvas>
  );
});
