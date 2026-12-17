import { type Camera, type Object3D, type ToneMapping } from 'three';
import { create } from 'zustand';
import { DISPLAY_GL } from './displayRig';

/**
 * S7-07a: the live renderer's camera model. Outside a bake it is the legibility rig (`DISPLAY_GL`: Neutral at exposure 1);
 * while a v2 bake is applied in a perspective mode, `BakedCamera` switches it to Render's look (ACES at the baked exposure).
 */

/**
 * three r186 `ACESFilmicToneMapping` (Hill RRT/ODT fit, `/ 0.6` exposure scale, sRGB↔AP1 matrices) at this
 * `toneMappingExposure` matches Render's Narkowicz `acesFilmic` on greys within about 1/255 (S7-07a §3, §9).
 */
export const ACES_MATCH_EXPOSURE = 1.21;
/** The longest the frame loop is held for the ACES programs to compile (a timeout or a context loss; §9 item 9). */
export const BAKED_COMPILE_TIMEOUT_MS = 3000;
/** Cap of the fixture glow gain `1 / e` at full adaptation (§9 item 6). */
export const FIXTURE_GLOW_GAIN_MAX = 4;

const positiveOr1 = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 1);

/**
 * The glow gain at baked exposure `e` showing `share` of the day level: `min(4, share / e) / share`; 1 for a non-finite or
 * non-positive `e`, and a share that is not a positive number counts as 1. S7-07c (architect D7): the camera carries the night
 * share (`e = share · e₀`), and the displayed glow `e · gain` stays what it is at full adaptation (`e₀ · min(4, 1/e₀)`): a lamp
 * shade stays bright on a dim night, as Render's 2000-nit shades do. With share 1 this is `min(4, 1 / e)`.
 */
export const fixtureGlowGain = (e: number, share = 1): number => {
  if (!(Number.isFinite(e) && e > 0)) return 1;
  const s = positiveOr1(share);
  return Math.min(FIXTURE_GLOW_GAIN_MAX, s / e) / s;
};

/**
 * S7-07c (architect B1 / D13): the factor on the `toneMapped = false` overlays that stand for scene light (the window night sky
 * card, the LED wash) while the baked camera shows `share` of the day level: `min(1, share)`. They ignore the camera exposure,
 * so without it a dim night would keep them at full brightness. Halos and lamp glow are glow and stay constant. 1 for a
 * share that is not a positive number.
 */
export const bakedOverlayScale = (share: number): number => Math.min(1, positiveOr1(share));

export interface LiveCameraState {
  toneMapping: ToneMapping;
  exposure: number;
  /** True while `BakedCamera` holds the frame loop for a compile (ORed with Render's `liveLoopPaused`). */
  hold: boolean;
  /** S7-07c: `bakedOverlayScale(share)` while `BakedCamera` is active, 1 otherwise (read by the scene-light overlays). */
  overlayScale: number;
}

/**
 * S7-07a §9 item 1: the source of the Canvas `gl` prop. R3F's `root.configure` re-applies the `gl` prop whenever it differs
 * from the renderer, on every Canvas render, so `BakedCamera` writes the renderer and this store in the same step and the
 * prop always equals the live state.
 */
export const useLiveCameraStore = create<LiveCameraState>(() => ({
  toneMapping: DISPLAY_GL.toneMapping,
  exposure: DISPLAY_GL.toneMappingExposure,
  hold: false,
  overlayScale: 1,
}));

/** S7-07c: the overlay factor of the live camera (1 outside the baked camera). */
export const useBakedOverlayScale = (): number => useLiveCameraStore((s) => s.overlayScale);

/** The Canvas `gl` prop for a camera state (shallow-equal to the renderer's own fields). */
export const liveCameraGl = (state: Pick<LiveCameraState, 'toneMapping' | 'exposure'>) => ({
  toneMapping: state.toneMapping,
  toneMappingExposure: state.exposure,
});

/** The Canvas `frameloop` prop: never while a render pauses the loop or the baked camera holds it. */
export const liveFrameloop = (liveLoopPaused: boolean, hold: boolean): 'always' | 'never' =>
  liveLoopPaused || hold ? 'never' : 'always';

/** The renderer fields `BakedCamera` writes. */
export interface ToneMappedRenderer {
  toneMapping: ToneMapping;
  toneMappingExposure: number;
}

/**
 * The `BakedCamera` instance (one per Canvas) that last switched the store, so a canvas that is being replaced (TOP_DOWN ⇄
 * perspective remount) never resets the store that the other canvas owns (review finding 1).
 */
let currentOwner: object | null = null;

/**
 * Writes the tone mapping to the renderer and the store together (§9 item 1); `owner` becomes the store's owner. `overlayScale`
 * (S7-07c) goes to the store only, omitted = keep the current value.
 */
export function setLiveCamera(
  gl: ToneMappedRenderer,
  toneMapping: ToneMapping,
  exposure: number,
  owner: object | null = null,
  overlayScale?: number,
): void {
  currentOwner = owner;
  gl.toneMapping = toneMapping;
  gl.toneMappingExposure = exposure;
  const current = useLiveCameraStore.getState();
  const scale = overlayScale ?? current.overlayScale;
  if (current.toneMapping !== toneMapping || current.exposure !== exposure || current.overlayScale !== scale)
    useLiveCameraStore.setState({ toneMapping, exposure, overlayScale: scale });
}

/**
 * Back to the legibility rig with no hold. `gl` (this canvas's renderer) is always reset; the shared store only when no owner
 * is given, nobody owns it, or `owner` is the one that switched it.
 */
export function resetLiveCamera(gl: ToneMappedRenderer | null, owner?: object): void {
  if (gl) {
    gl.toneMapping = DISPLAY_GL.toneMapping;
    gl.toneMappingExposure = DISPLAY_GL.toneMappingExposure;
  }
  if (owner !== undefined && currentOwner !== null && currentOwner !== owner) return;
  currentOwner = null;
  useLiveCameraStore.setState({ toneMapping: DISPLAY_GL.toneMapping, exposure: DISPLAY_GL.toneMappingExposure, hold: false, overlayScale: 1 });
}

interface AsyncCompiler {
  compileAsync?: (scene: Object3D, camera: Camera) => Promise<unknown>;
}

/**
 * `gl.compileAsync(scene, camera)` bounded by `timeoutMs`. Never rejects: an error, a timeout or a renderer without
 * `compileAsync` resolves too, and three then compiles on the first frame (a hitch, never a broken frame; §4).
 */
export async function compileWithin(gl: AsyncCompiler, scene: Object3D, camera: Camera, timeoutMs = BAKED_COMPILE_TIMEOUT_MS): Promise<void> {
  if (typeof gl.compileAsync !== 'function') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      gl.compileAsync(scene, camera).then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // A synchronous throw from compileAsync: resume anyway.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
