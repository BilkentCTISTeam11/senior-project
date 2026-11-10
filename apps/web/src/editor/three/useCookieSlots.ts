import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type DeviceTier } from '@keyif/scene-engine';
import { cookieSlotsAfterMeasure, cookieSlotsFor, measurePrograms } from './cookieBudget';
import { createFrameGate } from './frameGate';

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
  info?: { programs?: { id?: number; program: WebGLProgram }[] | null };
  getContext?: () => WebGL2RenderingContext | WebGLRenderingContext;
}

/**
 * The number of spot maps (cookies) the viewport mounts (spec 14.3, 14.16.1): 0 unless `armed`, else `min(COOKIE_SLOTS table, maxTextures -
 * sampler budget)`, then limited by what the compiled programs really use.
 *
 * - From the first frame of an armed viewport the maps are already mounted, so the programs compile under the loading screen and picking an
 *   optic later only swaps a texture (no compile).
 * - When a viewport BECOMES armed later (touch: the Lighting sheet opened), the maps are added with the render paused while `compileAsync`
 *   builds the new programs (S0: iPhone 33 ms instead of 2.7 s); see `frameGate` for how the pause can never stick.
 * - A program that does not link means plain cones for good (`LINK_STATUS` guard); it is checked again whenever the program count changes
 *   (review M3). A lost context is not a link failure and an unknown (null) status is not one either (M4). After a downgrade the new number is
 *   marked as measured, so the stale programs of the old one cannot cascade it down again (M2).
 */
export function useCookieSlots(tier: DeviceTier, armed: boolean): number {
  const gl = useThree((state) => state.gl) as unknown as GlLike;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const get = useThree((state) => state.get);
  const maxTextures = gl.capabilities?.maxTextures ?? 16;
  const table = cookieSlotsFor({ tier, maxTextures });
  const [cap, setCap] = useState(sessionCap);
  const k = armed ? Math.min(table, cap) : 0;
  const frames = useRef(0);
  const measuredFor = useRef(-1);
  const programCount = useRef(0);
  const [gate] = useState(() =>
    createFrameGate({
      getLoop: () => get().frameloop,
      setLoop: (loop) => get().setFrameloop(loop),
      resume: () => get().invalidate(),
    }),
  );
  useEffect(() => () => gate.dispose(), [gate]);

  useFrame(() => {
    if (k <= 0) return;
    const context = gl.getContext?.();
    if (context?.isContextLost()) return; // M4: a lost context is not a link failure; nothing can be measured
    const programs = gl.info?.programs;
    // M3: whenever new programs appeared, look at their link status again (cheap), not only once.
    if (programs && programs.length !== programCount.current) {
      programCount.current = programs.length;
      const measurement = measurePrograms(gl as never);
      if (measurement && measurement.linkFailures > 0) {
        sessionCap = 0;
        setCap(0);
        return;
      }
    }
    if (measuredFor.current === k) return;
    frames.current += 1;
    if (frames.current < MEASURE_AFTER_FRAMES) return;
    frames.current = 0;
    const measurement = measurePrograms(gl as never);
    if (!measurement) return;
    measuredFor.current = k;
    const next = cookieSlotsAfterMeasure({ tier, maxTextures, mounted: k, measurement });
    if (next < k) {
      sessionCap = next;
      measuredFor.current = next; // M2: the programs of the old number are stale, they must not be measured again as the new one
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
    gate.pause(
      gl.compileAsync(scene, camera).then(() => {
        const measurement = measurePrograms(gl as never);
        if (measurement && measurement.linkFailures > 0) {
          sessionCap = 0;
          setCap(0);
        }
      }),
    );
    // runs when the number of maps changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k]);
  return k;
}
