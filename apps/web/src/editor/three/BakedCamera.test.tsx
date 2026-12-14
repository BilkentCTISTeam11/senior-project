// @vitest-environment jsdom
import { _roots, act, createRoot, events, extend, type ReconcilerRoot } from '@react-three/fiber';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ACESFilmicToneMapping, BoxGeometry, Mesh, MeshStandardMaterial, NeutralToneMapping, OrthographicCamera, PerspectiveCamera, Texture } from 'three';
import { type BakeManifestV1, type BakeManifestV2, type DesignBakeRecord } from '../bake/bake.api';
import { useBakeStore } from '../bake/bake.store';
import { bakedExposure } from '../bake/bakedExposure';
import { useEditorStore } from '../editor.store';
import { useRenderUi } from '../render/renderUi.store';
import { BakedCamera } from './BakedCamera';
import { ACES_MATCH_EXPOSURE, fixtureGlowGain, liveCameraGl, resetLiveCamera, useLiveCameraStore } from './liveCamera';
import { DISPLAY_GL } from './displayRig';
import { applyFixtureEmission, fixtureGlowBase, prepareFixturePart, type FixturePart } from './fixtureEmission';
import { requestLampShadowRefresh } from './lampShadows';
import { useLampGlowShown } from './lampGlowGate';
import { createLedMaterial, LED_LOOK, setLedOn } from './ledLook';

// S7-07a §7 / §9 items 1, 3, 6, 9, 13: the baked camera's switching, hold, stale compiles, day/night and the fixture glow,
// in a real R3F tree with a stubbed renderer (no WebGL in jsdom).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
extend(THREE as never);

const SIZE = { width: 400, height: 300, top: 0, left: 0 };

interface Deferred {
  resolve: () => void;
  reject: (err: unknown) => void;
}

/** A renderer stand-in with the fields R3F and the baked camera touch; `compileAsync` resolves when the test says so. */
function stubRenderer(target: HTMLCanvasElement) {
  const compiles: Deferred[] = [];
  return {
    compiles,
    gl: {
      domElement: target,
      toneMapping: NeutralToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1,
      xr: { enabled: false, isPresenting: false, setAnimationLoop: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
      shadowMap: { enabled: false, type: 0, needsUpdate: false },
      render: () => {},
      setSize: () => {},
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
      dispose: () => {},
      compileAsync: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            compiles.push({ resolve, reject });
          }),
      ),
    },
  };
}

// S7-07c layout C: night texels at the day key, so the night log-average is day-like; the share (adaptation) is the camera's.
const v2Manifest = (dayL = 0.45, nightL = 0.45, nightAdaptation = 0.7): BakeManifestV2 => ({
  version: 2,
  encoding: { headroom: 8, knee: 4 },
  uvAlgo: 1,
  day: { displayExposure: 0.03, keyIrradiance: 66, adaptation: 1, displayLogLuminance: dayL, whiteBalance: [1, 1, 1] },
  night: { displayExposure: 0.02, keyIrradiance: 40, adaptation: nightAdaptation, displayLogLuminance: nightL, whiteBalance: [0.9, 1, 1.3] },
  shellCharts: [],
  itemCharts: [],
  samplesPerTexel: 32,
  durationMs: 1,
  nightHasLitFixtures: true,
});

const v1Manifest: BakeManifestV1 = {
  version: 1,
  day: { shellExposure: 1, itemsExposure: 1 },
  night: { shellExposure: 1, itemsExposure: 1 },
  shellCharts: [],
  itemCharts: [],
  samplesPerTexel: 32,
  durationMs: 1,
  nightHasLitFixtures: true,
};

const record = (manifest: DesignBakeRecord['manifest']): DesignBakeRecord => ({
  id: 'b1',
  designId: 'd1',
  designVersion: 1,
  sceneSignature: 'sig',
  resolution: 1024,
  itemResolution: 0,
  manifest,
  dayShellUrl: 'day.webp',
  dayItemsUrl: null,
  nightShellUrl: 'night.webp',
  nightItemsUrl: null,
  totalBytes: 1,
  createdAt: '2026-12-14T00:00:00.000Z',
});

/** A lit fixture body (map glow, strength 0.8), prepared like `PlacedItemMesh` does. */
function fixtureMesh(strength = 0.8): { mesh: Mesh; material: MeshStandardMaterial; parts: FixturePart[] } {
  const material = new MeshStandardMaterial({ color: '#ffffff', map: new Texture() });
  const mesh = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), material);
  const parts = [prepareFixturePart(mesh, material, { isGlow: false, modelHasGlow: false })];
  applyFixtureEmission(parts, { on: true, color: '#ffffff', strength, brightness: 1 }, true);
  return { mesh, material, parts };
}

let root: ReconcilerRoot<HTMLCanvasElement> | undefined;
let canvas: HTMLCanvasElement;
let renderer: ReturnType<typeof stubRenderer>;
let lamp: ReturnType<typeof fixtureMesh>;

const state = () => _roots.get(canvas)!.store.getState();
/** Review finding 1: the baked camera follows its own canvas's camera (the TOP_DOWN canvas is orthographic). */
const setOrtho = (ortho: boolean) =>
  state().set({ camera: ortho ? new OrthographicCamera(-1, 1, 1, -1, 0.1, 100) : new PerspectiveCamera(50, 4 / 3, 0.05, 200) });
const flush = () => act(async () => {});
const resolveCompile = async (index: number) => {
  await act(async () => {
    renderer.compiles[index]!.resolve();
  });
};
const configure = (gl: unknown) =>
  root!.configure({
    gl: gl as never,
    camera: new PerspectiveCamera(50, 4 / 3, 0.05, 200),
    size: SIZE,
    frameloop: 'never',
    events: (store) => ({ ...events(store), connect: () => {}, disconnect: () => {} }),
  });

async function mount() {
  renderer = stubRenderer(canvas);
  lamp = fixtureMesh();
  root = createRoot(canvas);
  await configure(renderer.gl);
  await act(async () =>
    root!.render(
      <>
        <primitive object={lamp.mesh} />
        <BakedCamera />
      </>,
    ),
  );
}

async function applyBake(manifest: DesignBakeRecord['manifest'] = v2Manifest()) {
  const bake = record(manifest);
  // S7-07d: what `BakeLightmapLayer` does once bound (the gate needs the bound bake to be the active one).
  await act(async () => useBakeStore.setState({ activeBake: bake, lightmapApplied: true, appliedBakeId: bake.id }));
}

const dayE = bakedExposure(v2Manifest(), 'day')!;
const nightE = bakedExposure(v2Manifest(), 'night')!;

beforeEach(async () => {
  canvas = document.createElement('canvas');
  resetLiveCamera(null);
  useRenderUi.setState({ liveLoopPaused: false });
  useBakeStore.setState({ activeBake: null, lightmapApplied: false, appliedBakeId: null, viewMode: null });
  useEditorStore.setState({ cameraMode: 'ORBIT' });
  await mount();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  useBakeStore.setState({ activeBake: null, lightmapApplied: false, appliedBakeId: null, viewMode: null });
  useEditorStore.setState({ cameraMode: 'ORBIT' });
  resetLiveCamera(null);
});

describe('BakedCamera (S7-07a)', () => {
  it('stays on the legibility rig without a bake', () => {
    expect(renderer.gl.toneMapping).toBe(NeutralToneMapping);
    expect(renderer.gl.toneMappingExposure).toBe(1);
    expect(renderer.gl.compileAsync).not.toHaveBeenCalled();
    expect(useLiveCameraStore.getState().hold).toBe(false);
  });

  it('entering: holds the loop, switches renderer and store to ACES at 1.21·e, compiles, then releases and resumes', async () => {
    await applyBake();
    expect(useLiveCameraStore.getState()).toMatchObject({ toneMapping: ACESFilmicToneMapping, exposure: ACES_MATCH_EXPOSURE * dayE, hold: true });
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * dayE, 12);
    expect(state().frameloop).toBe('never');
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(1);
    expect(renderer.gl.compileAsync).toHaveBeenCalledWith(state().scene, state().camera);
    await resolveCompile(0);
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(state().frameloop).toBe('always');
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
  });

  it('a render pause is respected: releasing the hold does not restart a paused loop', async () => {
    useRenderUi.setState({ liveLoopPaused: true });
    await applyBake();
    await resolveCompile(0);
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(state().frameloop).toBe('never');
  });

  it('restores DISPLAY_GL when the lightmap, the v2 fields or the perspective mode go away; v1 stays on Neutral', async () => {
    await applyBake();
    await resolveCompile(0);
    await act(async () => setOrtho(true));
    expect(renderer.gl).toMatchObject(DISPLAY_GL);
    expect(liveCameraGl(useLiveCameraStore.getState())).toEqual(DISPLAY_GL);

    await act(async () => setOrtho(false));
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    await resolveCompile(1);
    await act(async () => useBakeStore.setState({ lightmapApplied: false }));
    expect(renderer.gl).toMatchObject(DISPLAY_GL);

    await act(async () => useBakeStore.setState({ lightmapApplied: true }));
    await resolveCompile(2);
    await applyBake(v1Manifest);
    expect(renderer.gl).toMatchObject(DISPLAY_GL);
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(3);
  });

  it('moving between perspective modes neither recompiles nor holds', async () => {
    await applyBake();
    await resolveCompile(0);
    for (const mode of ['WALKTHROUGH', 'DOLLHOUSE', 'TOP_3D', 'ELEVATION', 'ORBIT'] as const) {
      await act(async () => useEditorStore.setState({ cameraMode: mode }));
      expect(useLiveCameraStore.getState().hold).toBe(false);
      expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    }
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(1);
  });

  it('the day/night toggle changes only the exposure (no hold, no compile)', async () => {
    await applyBake();
    await resolveCompile(0);
    await act(async () => useBakeStore.setState({ viewMode: 'night' }));
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * nightE, 12);
    expect(useLiveCameraStore.getState()).toMatchObject({ exposure: ACES_MATCH_EXPOSURE * nightE, hold: false });
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(1);
  });

  it('a black night keeps ACES with the day exposure (§9 item 3)', async () => {
    await applyBake(v2Manifest(0.45, 0, 0));
    await resolveCompile(0);
    await act(async () => useBakeStore.setState({ viewMode: 'night' }));
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * dayE, 12);
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(1);
  });

  it('a stale compile does not overwrite a newer state', async () => {
    await applyBake();
    // Leave before the first compile finishes: no hold, Neutral; the late result changes nothing.
    await act(async () => setOrtho(true));
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(renderer.gl).toMatchObject(DISPLAY_GL);
    await resolveCompile(0);
    expect(renderer.gl).toMatchObject(DISPLAY_GL);
    expect(useLiveCameraStore.getState().hold).toBe(false);

    // Re-enter twice: only the newest compile releases the hold.
    await act(async () => setOrtho(false));
    await act(async () => useBakeStore.setState({ lightmapApplied: false }));
    await act(async () => useBakeStore.setState({ lightmapApplied: true }));
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(3);
    await resolveCompile(1);
    expect(useLiveCameraStore.getState().hold).toBe(true);
    expect(state().frameloop).toBe('never');
    await resolveCompile(2);
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(state().frameloop).toBe('always');
  });

  it('the loop resumes after a compile error', async () => {
    await applyBake();
    await act(async () => {
      renderer.compiles[0]!.reject(new Error('context lost'));
    });
    await flush();
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(state().frameloop).toBe('always');
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
  });

  it('the loop resumes after the 3 s guard when compileAsync never settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await applyBake();
      expect(useLiveCameraStore.getState().hold).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(useLiveCameraStore.getState().hold).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fixture glow: scaled by min(4, 1/e) while active, restored on exit, never scaled twice', async () => {
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.8, 12);
    await applyBake();
    await resolveCompile(0);
    const gain = Math.min(4, 1 / dayE);
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.8 * gain, 12);
    // A toggle under the baked camera keeps the gain on the new base.
    applyFixtureEmission(lamp.parts, { on: true, color: '#ffffff', strength: 0.5, brightness: 1 }, true);
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.5 * gain, 12);
    expect(fixtureGlowBase(lamp.material)).toBe(0.5);
    // Night: the gain follows the exposure, from the base (not from the scaled value).
    await act(async () => useBakeStore.setState({ viewMode: 'night' }));
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.5 * fixtureGlowGain(nightE, 0.7), 12);
    await act(async () => useBakeStore.setState({ viewMode: null }));
    await act(async () => setOrtho(true));
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.5, 12);
    // Re-entry: the same gain again, not gain².
    await act(async () => setOrtho(false));
    await resolveCompile(1);
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.5 * gain, 12);
  });

  it('S7-07c: the night share is in the exposure; the displayed glow (e · gain) stays the day\'s at shares 0.7, 0.15 and 1.6', async () => {
    await applyBake();
    await resolveCompile(0);
    const shown = () => (renderer.gl.toneMappingExposure / ACES_MATCH_EXPOSURE) * (lamp.material.emissiveIntensity / 0.8);
    const dayShown = shown();
    expect(dayShown).toBeCloseTo(dayE * Math.min(4, 1 / dayE), 12);
    await act(async () => useBakeStore.setState({ viewMode: 'night' }));
    expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * dayE * 0.7, 12);
    expect(shown()).toBeCloseTo(dayShown, 12);
    for (const share of [0.15, 1.6]) {
      await applyBake(v2Manifest(0.45, 0.45, share));
      expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * dayE * share, 12);
      expect(shown()).toBeCloseTo(dayShown, 12);
    }
    // Only exposure uniforms changed: one compile for the whole sequence.
    expect(renderer.gl.compileAsync).toHaveBeenCalledTimes(1);
  });

  it('S7-07c (D13): the overlay scale is min(1, share) at night while active, 1 by day, for a black night and after exit', async () => {
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    await applyBake(v2Manifest(0.45, 0.45, 0.3));
    await resolveCompile(0);
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    await act(async () => useBakeStore.setState({ viewMode: 'night' }));
    expect(useLiveCameraStore.getState().overlayScale).toBeCloseTo(0.3, 12);
    // A bright night (share 1.6) never brightens the overlays beyond their own look.
    await applyBake(v2Manifest(0.45, 0.45, 1.6));
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    // A black night falls back to the day camera: share 1.
    await applyBake(v2Manifest(0.45, 0, 0));
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    await applyBake(v2Manifest(0.45, 0.45, 0.3));
    expect(useLiveCameraStore.getState().overlayScale).toBeCloseTo(0.3, 12);
    // Leaving the baked camera (the plan view's orthographic canvas) puts it back to 1.
    await act(async () => setOrtho(true));
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    // Entering again at night applies it with the first exposure.
    await act(async () => setOrtho(false));
    expect(useLiveCameraStore.getState().overlayScale).toBeCloseTo(0.3, 12);
  });

  it('a fixture that loads while active gets the gain on its lamp-shadow refresh', async () => {
    await applyBake();
    await resolveCompile(0);
    const late = fixtureMesh(0.6);
    state().scene.add(late.mesh);
    expect(late.material.emissiveIntensity).toBeCloseTo(0.6, 12);
    await act(async () => {
      requestLampShadowRefresh();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(late.material.emissiveIntensity).toBeCloseTo(0.6 * Math.min(4, 1 / dayE), 12);
  });

  it('configure-reset regression: a Canvas re-render with the store-built gl prop keeps ACES (§9 item 1)', async () => {
    await applyBake();
    await resolveCompile(0);
    // What Viewport hands to the Canvas on every render (a resize, a mode change, the hold flag): built from the store.
    await act(async () => {
      await configure(liveCameraGl(useLiveCameraStore.getState()));
    });
    expect(renderer.gl.toneMapping).toBe(ACESFilmicToneMapping);
    expect(renderer.gl.toneMappingExposure).toBeCloseTo(ACES_MATCH_EXPOSURE * dayE, 12);
    // Control: the old constant prop would have put Neutral back silently (R3F applies a differing `gl` prop).
    await act(async () => {
      await configure(DISPLAY_GL);
    });
    expect(renderer.gl.toneMapping).toBe(NeutralToneMapping);
  });

  it('unmounting while active gives the renderer and the store back, and drops the hold', async () => {
    await applyBake();
    expect(useLiveCameraStore.getState().hold).toBe(true);
    await act(async () => root!.render(<primitive object={lamp.mesh} />));
    expect(liveCameraGl(useLiveCameraStore.getState())).toEqual(DISPLAY_GL);
    expect(useLiveCameraStore.getState().hold).toBe(false);
    expect(renderer.gl).toMatchObject(DISPLAY_GL);
    expect(lamp.material.emissiveIntensity).toBeCloseTo(0.8, 12);
    // The late compile of the unmounted instance is ignored.
    await resolveCompile(0);
    expect(useLiveCameraStore.getState().hold).toBe(false);
  });
});

describe('S7-07d: the baked camera and the lamp-glow gate', () => {
  /** A lit lamp wired like `Model`: its glow follows the gate (`useLampGlowShown`), not a direct `shown = true`. */
  function GatedLamp({ parts, strength }: { parts: FixturePart[]; strength: number }) {
    const shown = useLampGlowShown();
    useLayoutEffect(() => applyFixtureEmission(parts, { on: true, color: '#ffffff', strength, brightness: 1 }, shown), [parts, strength, shown]);
    return null;
  }
  /** A hidden-LED strip wired like `StorageItemMesh`. */
  function GatedStrip({ material }: { material: MeshStandardMaterial }) {
    const shown = useLampGlowShown();
    useLayoutEffect(() => setLedOn(material, true, shown), [material, shown]);
    return null;
  }
  let gated: ReturnType<typeof fixtureMesh>;
  let strip: { mesh: Mesh; material: MeshStandardMaterial };
  const renderGated = async () => {
    gated = fixtureMesh(0.6);
    const material = createLedMaterial();
    strip = { mesh: new Mesh(new BoxGeometry(0.5, 0.01, 0.02), material), material };
    await act(async () =>
      root!.render(
        <>
          <primitive object={gated.mesh} />
          <primitive object={strip.mesh} />
          <GatedLamp parts={gated.parts} strength={0.6} />
          <GatedStrip material={strip.material} />
          <BakedCamera />
        </>,
      ),
    );
  };

  it('no bake: the gated lamp and strip show nothing; applied: the gain scales the lamp only, never the strip; leaving restores gain 1 and closes the gate', async () => {
    await renderGated();
    expect(gated.material.emissiveIntensity).toBe(0);
    expect(strip.material.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(gated.material)).toBe(0.6);
    await applyBake();
    await resolveCompile(0);
    const gain = Math.min(4, 1 / dayE);
    expect(gated.material.emissiveIntensity).toBeCloseTo(0.6 * gain, 12);
    expect(strip.material.emissiveIntensity).toBe(LED_LOOK.intensity);
    await act(async () => useBakeStore.setState({ activeBake: null, lightmapApplied: false, appliedBakeId: null }));
    expect(gated.material.emissiveIntensity).toBe(0);
    expect(strip.material.emissiveIntensity).toBe(0);
    // The gain was restored on exit: re-opening the gate alone (no baked camera, e.g. TOP_DOWN) shows the base.
    await act(async () => setOrtho(true));
    await applyBake();
    expect(gated.material.emissiveIntensity).toBeCloseTo(0.6, 12);
  });

  it('TOP_DOWN with an applied v2 or v1 bake: the lamp glows at its base (gain 1)', async () => {
    await renderGated();
    await act(async () => setOrtho(true));
    await applyBake(v2Manifest());
    expect(gated.material.emissiveIntensity).toBeCloseTo(0.6, 12);
    expect(renderer.gl.compileAsync).not.toHaveBeenCalled();
    await act(async () => useBakeStore.setState({ activeBake: null, lightmapApplied: false, appliedBakeId: null }));
    expect(gated.material.emissiveIntensity).toBe(0);
    await applyBake(v1Manifest);
    expect(gated.material.emissiveIntensity).toBeCloseTo(0.6, 12);
    // A v1 bake in perspective: the baked camera stays off, the gate is open, gain 1.
    await act(async () => setOrtho(false));
    expect(gated.material.emissiveIntensity).toBeCloseTo(0.6, 12);
  });
});
