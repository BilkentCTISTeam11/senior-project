import { useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useRef, useState } from 'react';
import { type DeviceTier } from '@keyif/scene-engine';
import { cookieSlotsAfterMeasure, cookieSlotsFor, measurePrograms } from './cookieBudget';

/** Frames to wait after the maps were mounted before the compiled programs are read (the first frames compile them). */
const MEASURE_AFTER_FRAMES = 4;
/**
 * The measured limit of this page: Infinity until a viewport measured its programs, 0 after a link failure (cones only, for good), else the
 * number of maps the heaviest program leaves room for. Shared by every viewport of the page.
 */
let sessionCap = Number.POSITIVE_INFINITY;
/** Test hook. */
export function resetCookieSessionCap(): void {
  sessionCap = Number.POSITIVE_INFINITY;
}

interface GlLike {
  capabilities?: { maxTextures?: number };
  compileAsync?: (scene: unknown, camera: unknown) => Promise<unknown>;
  extensions?: { has?: (name: string) => boolean };
  info?: { programs?: { program: WebGLProgram }[] | null };
  getContext?: () => WebGL2RenderingContext | WebGLRenderingContext;
}

/**
 * The number of spot maps (cookies) the viewport mounts (spec 14.3, 14.16.1): 0 unless `armed` (the scene has a spot that can wear a cookie),
 * else `min(COOKIE_SLOTS table, maxTextures - sampler budget)`, then limited by what the compiled programs really use.
 *
 * - From the first frame of an armed scene the maps are already mounted, so the programs compile under the loading screen and picking an
 *   optic later only swaps a texture (no compile).
 * - When a scene BECOMES armed (the user places the first spot that takes a cookie), the maps are added with the render paused while
 *   `compileAsync` builds the new programs, where the browser has `KHR_parallel_shader_compile` (S0: iPhone 33 ms instead of 2.7 s).
 * - A program that does not link (three only logs it) means the viewport falls back to plain cones for good (`LINK_STATUS` guard).
 */
export function useCookieSlots(tier: DeviceTier, armed: boolean): number {
  const gl = useThree((state) => state.gl) as unknown as GlLike;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const setFrameloop = useThree((state) => state.setFrameloop);
  const invalidate = useThree((state) => state.invalidate);
  const frameloop = useThree((state) => state.frameloop);
  const maxTextures = gl.capabilities?.maxTextures ?? 16;
  const table = cookieSlotsFor({ tier, maxTextures });
  const [cap, setCap] = useState(sessionCap);
  const k = armed ? Math.min(table, cap) : 0;
  const frames = useRef(0);
  const measuredFor = useRef(-1);

  useFrame(() => {
    if (k <= 0 || measuredFor.current === k) return;
    frames.current += 1;
    if (frames.current < MEASURE_AFTER_FRAMES) return;
    measuredFor.current = k;
    frames.current = 0;
    const measurement = measurePrograms(gl as never);
    if (!measurement) return;
    const next = cookieSlotsAfterMeasure({ tier, maxTextures, mounted: k, measurement });
    if (next < k) {
      sessionCap = next;
      setCap(next);
    }
  });

  const previousK = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = previousK.current;
    previousK.current = k;
    frames.current = 0;
    // The first mount compiles in its first frame (under the loading screen); only a LATER arming needs the warm-up.
    if (before !== 0 || k <= 0) return;
    if (
      typeof gl.compileAsync !== 'function' ||
      !gl.extensions?.has?.('KHR_parallel_shader_compile')
    )
      return;
    const loop = frameloop;
    setFrameloop('never');
    void gl
      .compileAsync(scene, camera)
      .catch(() => undefined)
      .finally(() => {
        const measurement = measurePrograms(gl as never);
        if (measurement && measurement.linkFailures > 0) {
          sessionCap = 0;
          setCap(0);
        }
        setFrameloop(loop);
        invalidate();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the number of maps changes, with the frameloop it finds then
  }, [k]);
  return k;
}
