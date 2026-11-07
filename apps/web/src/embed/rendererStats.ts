/**
 * CV3-02 §10 (dev only): the last frame's draw calls and triangles from `renderer.info`, written by the editor canvas's
 * `RendererInfoProbe` while `?perf=1` is on and shown by `PerfMeter` next to the fps. Null when no probe runs, which is
 * always the case in a production build.
 */
export interface RendererStats {
  calls: number;
  triangles: number;
}

export const rendererStats: { current: RendererStats | null } = { current: null };
