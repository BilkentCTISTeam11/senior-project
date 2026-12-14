import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACESFilmicToneMapping, NeutralToneMapping, Object3D, PerspectiveCamera, ShaderChunk } from 'three';
import { acesFilmic, linearToSrgb } from '../render/exposure';
import {
  ACES_MATCH_EXPOSURE,
  bakedOverlayScale,
  compileWithin,
  fixtureGlowGain,
  liveCameraGl,
  liveFrameloop,
  resetLiveCamera,
  setLiveCamera,
  useLiveCameraStore,
} from './liveCamera';
import { DISPLAY_GL } from './displayRig';

// S7-07a §3 / §9 item 13: three's ACES at `ACES_MATCH_EXPOSURE` stands in for Render's Narkowicz curve, without a custom shader.

/** The pinned three r186 `ACESFilmicToneMapping` (and its `RRTAndODTFit`), comments and whitespace stripped. */
const PINNED_ACES = [
  'vec3 RRTAndODTFit( vec3 v ) {',
  'vec3 a = v * ( v + 0.0245786 ) - 0.000090537;',
  'vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081;',
  'return a / b;',
  '}',
  'vec3 ACESFilmicToneMapping( vec3 color ) {',
  'const mat3 ACESInputMat = mat3(',
  'vec3( 0.59719, 0.07600, 0.02840 ),',
  'vec3( 0.35458, 0.90834, 0.13383 ),',
  'vec3( 0.04823, 0.01566, 0.83777 )',
  ');',
  'const mat3 ACESOutputMat = mat3(',
  'vec3( 1.60475, -0.10208, -0.00327 ),',
  'vec3( -0.53108, 1.10813, -0.07276 ),',
  'vec3( -0.07367, -0.00605, 1.07602 )',
  ');',
  'color *= toneMappingExposure / 0.6;',
  'color = ACESInputMat * color;',
  'color = RRTAndODTFit( color );',
  'color = ACESOutputMat * color;',
  'return saturate( color );',
  '}',
].join(' ');

/** Comments dropped and whitespace collapsed (three's build strips comments with their line breaks). */
const stripGlsl = (source: string): string =>
  source
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The chunk from `vec3 RRTAndODTFit` to the end of `ACESFilmicToneMapping`. */
function acesChunk(): string {
  const source = ShaderChunk.tonemapping_pars_fragment;
  const start = source.indexOf('vec3 RRTAndODTFit(');
  const body = source.indexOf('vec3 ACESFilmicToneMapping(');
  const end = source.indexOf('\n}', body);
  if (start < 0 || body < 0 || end < 0) return '';
  return stripGlsl(source.slice(start, end + 2));
}

/** TS port of the pinned GLSL above (column-major `mat3(c0, c1, c2) * v = c0·v.x + c1·v.y + c2·v.z`). */
function threeAces(rgb: [number, number, number], exposure: number): [number, number, number] {
  const inM = [
    [0.59719, 0.076, 0.0284],
    [0.35458, 0.90834, 0.13383],
    [0.04823, 0.01566, 0.83777],
  ];
  const outM = [
    [1.60475, -0.10208, -0.00327],
    [-0.53108, 1.10813, -0.07276],
    [-0.07367, -0.00605, 1.07602],
  ];
  const mul = (m: number[][], v: number[]) => [0, 1, 2].map((r) => m[0]![r]! * v[0]! + m[1]![r]! * v[1]! + m[2]![r]! * v[2]!);
  const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
  const scaled = rgb.map((c) => (c * exposure) / 0.6);
  const out = mul(outM, mul(inM, scaled).map(fit));
  return out.map((c) => Math.min(1, Math.max(0, c))) as [number, number, number];
}

const byte = (linear: number) => linearToSrgb(Math.min(1, Math.max(0, linear))) * 255;

afterEach(() => {
  resetLiveCamera(null);
  vi.useRealTimers();
});

describe('ACES match (S7-07a §3)', () => {
  it("three's ShaderChunk still carries the pinned ACESFilmicToneMapping body (a three upgrade fails here)", () => {
    expect(acesChunk()).toBe(PINNED_ACES);
  });

  it('toneMappingExposure 1.21 matches Render’s acesFilmic on greys 0.02–4 within 2/255', () => {
    let worst = 0;
    let squares = 0;
    let n = 0;
    for (let x = 0.02; x <= 4.0001; x *= 1.05) {
      const three = byte(threeAces([x, x, x], ACES_MATCH_EXPOSURE)[1]);
      const render = byte(acesFilmic(x));
      worst = Math.max(worst, Math.abs(three - render));
      squares += (three - render) ** 2;
      n++;
    }
    expect(worst).toBeLessThanOrEqual(2);
    expect(Math.sqrt(squares / n)).toBeLessThan(1);
    // Spot values from the spec: 0.18 -> 141, 1 -> 232.
    expect(Math.round(byte(threeAces([0.18, 0.18, 0.18], ACES_MATCH_EXPOSURE)[0]))).toBe(141);
    expect(Math.round(byte(threeAces([1, 1, 1], ACES_MATCH_EXPOSURE)[0]))).toBe(232);
  });
});

describe('live camera store (S7-07a §9 items 1 and 9)', () => {
  it('starts at the legibility rig and builds the Canvas gl prop from the store', () => {
    expect(useLiveCameraStore.getState()).toMatchObject({ toneMapping: NeutralToneMapping, exposure: 1, hold: false });
    expect(liveCameraGl(useLiveCameraStore.getState())).toEqual(DISPLAY_GL);
  });

  it('setLiveCamera writes the renderer and the store in the same step; reset gives both back', () => {
    const gl = { toneMapping: DISPLAY_GL.toneMapping as number, toneMappingExposure: 1 };
    setLiveCamera(gl as never, ACESFilmicToneMapping, 0.6);
    expect(gl).toEqual({ toneMapping: ACESFilmicToneMapping, toneMappingExposure: 0.6 });
    expect(liveCameraGl(useLiveCameraStore.getState())).toEqual(gl);
    useLiveCameraStore.setState({ hold: true });
    resetLiveCamera(gl as never);
    expect(gl).toEqual(DISPLAY_GL);
    expect(useLiveCameraStore.getState()).toMatchObject({ toneMapping: NeutralToneMapping, exposure: 1, hold: false });
  });

  it('only the owner that switched the store resets it; any canvas resets its own renderer (review finding 1)', () => {
    const live = { toneMapping: DISPLAY_GL.toneMapping as number, toneMappingExposure: 1 };
    const outgoing = { toneMapping: ACESFilmicToneMapping as number, toneMappingExposure: 0.6 };
    const owner = {};
    setLiveCamera(live as never, ACESFilmicToneMapping, 0.6, owner);
    resetLiveCamera(outgoing as never, {});
    expect(outgoing).toEqual(DISPLAY_GL);
    expect(useLiveCameraStore.getState()).toMatchObject({ toneMapping: ACESFilmicToneMapping, exposure: 0.6 });
    resetLiveCamera(live as never, owner);
    expect(useLiveCameraStore.getState()).toMatchObject({ toneMapping: NeutralToneMapping, exposure: 1 });
  });

  it('the frame loop stops while a render pauses it or the baked camera holds it', () => {
    expect(liveFrameloop(false, false)).toBe('always');
    expect(liveFrameloop(true, false)).toBe('never');
    expect(liveFrameloop(false, true)).toBe('never');
  });

  it('fixture glow gain is 1/e capped at 4', () => {
    expect(fixtureGlowGain(0.5)).toBe(2);
    expect(fixtureGlowGain(0.1)).toBe(4);
    expect(fixtureGlowGain(2)).toBe(0.5);
    expect(fixtureGlowGain(Number.NaN)).toBe(1);
    expect(fixtureGlowGain(0)).toBe(1);
  });

  it('S7-07c: the share-aware glow gain min(4, share / e) / share keeps the displayed glow e · gain of full adaptation', () => {
    const e0 = 0.5;
    const shown = e0 * fixtureGlowGain(e0);
    for (const share of [0.15, 0.32, 0.7, 1, 1.6]) {
      expect(share * e0 * fixtureGlowGain(share * e0, share)).toBeCloseTo(shown, 12);
    }
    // At the cap too (a dark day exposure: 1/e0 > 4).
    expect(0.15 * 0.1 * fixtureGlowGain(0.15 * 0.1, 0.15)).toBeCloseTo(0.1 * fixtureGlowGain(0.1), 12);
    expect(fixtureGlowGain(0.5, 1)).toBe(fixtureGlowGain(0.5));
    expect(fixtureGlowGain(0.5, Number.NaN)).toBe(fixtureGlowGain(0.5));
    expect(fixtureGlowGain(0.5, 0)).toBe(fixtureGlowGain(0.5));
    expect(fixtureGlowGain(Number.NaN, 0.3)).toBe(1);
  });

  it('S7-07c: the overlay scale is min(1, share); setLiveCamera stores it, reset puts it back to 1', () => {
    expect(bakedOverlayScale(0.15)).toBe(0.15);
    expect(bakedOverlayScale(1.6)).toBe(1);
    expect(bakedOverlayScale(Number.NaN)).toBe(1);
    expect(bakedOverlayScale(-1)).toBe(1);
    const gl = { toneMapping: DISPLAY_GL.toneMapping as number, toneMappingExposure: 1 };
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
    setLiveCamera(gl as never, ACESFilmicToneMapping, 0.6, null, 0.4);
    expect(useLiveCameraStore.getState().overlayScale).toBe(0.4);
    // Omitted: kept.
    setLiveCamera(gl as never, ACESFilmicToneMapping, 0.7);
    expect(useLiveCameraStore.getState()).toMatchObject({ exposure: 0.7, overlayScale: 0.4 });
    resetLiveCamera(gl as never);
    expect(useLiveCameraStore.getState().overlayScale).toBe(1);
  });
});

describe('compileWithin (S7-07a §4, §9 item 9)', () => {
  const scene = new Object3D();
  const camera = new PerspectiveCamera();

  it('waits for compileAsync', async () => {
    let done = false;
    const gl = { compileAsync: vi.fn(() => new Promise<void>((r) => setTimeout(() => ((done = true), r()), 5))) };
    await compileWithin(gl, scene, camera, 1000);
    expect(done).toBe(true);
    expect(gl.compileAsync).toHaveBeenCalledWith(scene, camera);
  });

  it('resolves on a rejection, a synchronous throw, a missing compileAsync and a timeout', async () => {
    await expect(compileWithin({ compileAsync: () => Promise.reject(new Error('lost')) }, scene, camera)).resolves.toBeUndefined();
    await expect(
      compileWithin(
        {
          compileAsync: () => {
            throw new Error('sync');
          },
        },
        scene,
        camera,
      ),
    ).resolves.toBeUndefined();
    await expect(compileWithin({}, scene, camera)).resolves.toBeUndefined();
    vi.useFakeTimers();
    const pending = compileWithin({ compileAsync: () => new Promise(() => {}) }, scene, camera, 3000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toBeUndefined();
  });
});
