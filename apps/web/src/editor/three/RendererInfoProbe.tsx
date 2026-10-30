import { useFrame, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { rendererStats } from '../../embed/rendererStats';

/**
 * CV3-02 §10 (dev only, `?perf=1`): copies `renderer.info` into `rendererStats` every frame. `useFrame` runs before the
 * frame's render and `info` resets at the start of each render, so this is the previous frame, shadow passes included.
 */
export function RendererInfoProbe() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    rendererStats.current = { calls: 0, triangles: 0 };
    return () => {
      rendererStats.current = null;
    };
  }, []);
  useFrame(() => {
    const stats = rendererStats.current;
    if (!stats) return;
    stats.calls = gl.info.render.calls;
    stats.triangles = gl.info.render.triangles;
  });
  return null;
}

/** Whether this page shows the renderer overlay: a dev build opened with `?perf=1` (never a production build). */
export const rendererOverlayEnabled = (search: string): boolean =>
  import.meta.env.DEV && new URLSearchParams(search).get('perf') === '1';
