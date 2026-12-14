import { useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ACESFilmicToneMapping } from 'three';
import { useBakeViewMode } from '../bake/BakeLightmapLayer';
import { useBakeStore } from '../bake/bake.store';
import { bakedExposure } from '../bake/bakedExposure';
import { useRenderUi } from '../render/renderUi.store';
import {
  ACES_MATCH_EXPOSURE,
  compileWithin,
  fixtureGlowGain,
  resetLiveCamera,
  setLiveCamera,
  useLiveCameraStore,
} from './liveCamera';
import { applyFixtureGlowGain } from './fixtureEmission';
import { onLampShadowRefresh } from './lampShadows';

/**
 * S7-07a (owner §10): Render's camera wherever a v2 bake is applied in a perspective mode (ORBIT, TOP_3D, DOLLHOUSE,
 * ELEVATION, WALKTHROUGH): ACES at `ACES_MATCH_EXPOSURE · e`, with `e` from the manifest (`bakedExposure`). `TOP_DOWN`,
 * unbaked scenes and v1 bakes keep the legibility rig (`DISPLAY_GL`). Mounted inside the Canvas next to `BakeLightmapLayer`.
 *
 * - Entering: hold the frame loop, set the tone mapping on the renderer and the store (§9 item 1), compile the scene's
 *   programs (`compileAsync`, 3 s guard), release the hold and invalidate. A newer switch or an unmount wins (token).
 * - Leaving: back to `DISPLAY_GL` with no hold (three keeps the Neutral programs).
 * - Day/night and perspective-mode changes only change the exposure (a uniform): no recompile.
 * - Fixture glow: scaled by `min(4, 1 / e)` while active, restored on exit (§9 item 6).
 */
export function BakedCamera() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const applied = useBakeStore((s) => s.lightmapApplied);
  const manifest = useBakeStore((s) => s.activeBake?.manifest ?? null);
  const mode = useBakeViewMode();
  // Review finding 1: this canvas's own camera, not the global camera mode, so the outgoing orthographic canvas never switches
  // itself on while TOP_DOWN is being left (and the incoming one never waits for the store).
  const perspective = useThree((s) => !(s.camera as { isOrthographicCamera?: boolean }).isOrthographicCamera);
  const e = useMemo(() => bakedExposure(manifest, mode), [manifest, mode]);
  const active = applied && e !== null && perspective;

  // The enter effect reads the exposure without depending on it, so a day/night toggle never re-runs the hold and compile.
  const exposure = useRef(e);
  useLayoutEffect(() => {
    exposure.current = e;
  }, [e]);
  const token = useRef(0);
  const owns = useRef(false);
  const [owner] = useState<object>(() => ({}));

  useEffect(() => {
    const current = ++token.current;
    const release = () => {
      useLiveCameraStore.setState({ hold: false });
      if (!useRenderUi.getState().liveLoopPaused) get().setFrameloop('always');
      invalidate();
    };
    if (!active) {
      const held = useLiveCameraStore.getState().hold;
      resetLiveCamera(gl, owner);
      if (owns.current) applyFixtureGlowGain(scene, 1);
      owns.current = false;
      if (held) release();
      else invalidate();
      return;
    }
    owns.current = true;
    useLiveCameraStore.setState({ hold: true });
    get().setFrameloop('never');
    setLiveCamera(gl, ACESFilmicToneMapping, ACES_MATCH_EXPOSURE * (exposure.current ?? 1), owner);
    void compileWithin(gl, scene, get().camera).then(() => {
      if (token.current === current) release();
    });
  }, [active, gl, scene, get, invalidate, owner]);

  // Exposure only: day/night, a new bake with the same activity, the first entry. The glow follows the exposure.
  useEffect(() => {
    if (!active || e === null) return;
    setLiveCamera(gl, ACESFilmicToneMapping, ACES_MATCH_EXPOSURE * e, owner);
    applyFixtureGlowGain(scene, fixtureGlowGain(e));
    invalidate();
  }, [active, e, gl, scene, invalidate, owner]);

  // A model that loads while active (a GLB, a re-clone) gets the glow gain too; its materials start unscaled.
  useEffect(() => {
    if (!active || e === null) return;
    let frame: number | null = null;
    const unsubscribe = onLampShadowRefresh(() => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        if (applyFixtureGlowGain(scene, fixtureGlowGain(e)) > 0) invalidate();
      });
    });
    return () => {
      unsubscribe();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [active, e, scene, invalidate]);

  // Unmount (canvas remount, leaving the editor): a pending compile is stale; only the instance that switched gives the
  // renderer and the store back, so an inactive canvas never resets a live one.
  useEffect(
    () => () => {
      token.current++;
      if (!owns.current) return;
      owns.current = false;
      applyFixtureGlowGain(scene, 1);
      resetLiveCamera(gl, owner);
    },
    [gl, scene, owner],
  );

  return null;
}
