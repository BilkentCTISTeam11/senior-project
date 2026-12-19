import { describe, expect, it } from 'vitest';
import pmremSource from 'three/src/extras/PMREMGenerator.js?raw';
import materialsSource from 'three/src/renderers/webgl/WebGLMaterials.js?raw';
import {
  PROBE_LOG_C,
  PROBE_LOG_HP,
  decodeProbeChannel,
  encodeProbeByte,
  encodeProbeChannel,
  flipEnvMapX,
  glCubeDirection,
  glCubeFaceOf,
  probeBlockSize,
  probeFaceOrigin,
  probeTexelDirection,
  type Vec3,
} from './probeCodec';

/** Drops signed zeros (toEqual tells -0 from +0). */
const z = (v: readonly number[]) => v.map((n) => n + 0);

const normalise = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

describe('S7-07b probe codec: log2 encoding (§8 B5)', () => {
  it('encodes 0 → 0 and Hp → 1, clamps above, and decodes back', () => {
    expect(encodeProbeChannel(0)).toBe(0);
    expect(encodeProbeChannel(-3)).toBe(0);
    expect(encodeProbeChannel(Number.NaN)).toBe(0);
    expect(encodeProbeChannel(PROBE_LOG_HP)).toBeCloseTo(1, 12);
    expect(encodeProbeChannel(1000)).toBe(1);
    expect(decodeProbeChannel(0)).toBe(0);
    expect(decodeProbeChannel(1)).toBeCloseTo(PROBE_LOG_HP, 9);
    for (const x of [0.001, 0.05, 0.18, 1, 3.7, 12, 63.9]) expect(decodeProbeChannel(encodeProbeChannel(x))).toBeCloseTo(x, 9);
  });

  it('the byte round trip stays within half a step (about 2 % relative above the knee)', () => {
    const step = Math.log2(1 + PROBE_LOG_HP / PROBE_LOG_C) / 255;
    for (let i = 0; i <= 400; i++) {
      const x = (PROBE_LOG_HP * i * i) / (400 * 400);
      const back = decodeProbeChannel(encodeProbeByte(x) / 255);
      // In the log domain the error is at most half a byte step.
      expect(Math.abs(Math.log2(1 + back / PROBE_LOG_C) - Math.log2(1 + x / PROBE_LOG_C))).toBeLessThanOrEqual(step / 2 + 1e-9);
    }
    expect(step / 2).toBeLessThan(0.021);
  });

  it('is monotonic, and the knee and headroom are parameters', () => {
    let last = -1;
    for (let b = 0; b <= 255; b++) {
      const x = decodeProbeChannel(b / 255);
      expect(x).toBeGreaterThan(last);
      last = x;
    }
    expect(decodeProbeChannel(encodeProbeChannel(5, 0.1, 16), 0.1, 16)).toBeCloseTo(5, 9);
    expect(encodeProbeChannel(16, 0.1, 16)).toBeCloseTo(1, 12);
  });
});

describe('S7-07b probe layout', () => {
  it('a 3P × 2P block, faces in CubeTexture order, two rows of three', () => {
    expect(probeBlockSize(128)).toEqual({ width: 384, height: 256 });
    expect([0, 1, 2, 3, 4, 5].map((f) => probeFaceOrigin(f, 64))).toEqual([
      { x: 0, y: 0 },
      { x: 64, y: 0 },
      { x: 128, y: 0 },
      { x: 0, y: 64 },
      { x: 64, y: 64 },
      { x: 128, y: 64 },
    ]);
  });
});

describe('S7-07b probe orientation, GPU-free (§8 S10)', () => {
  it('matches the GL cube-map face table (major axis, sc, tc)', () => {
    // GL ES 3.0 table 3.21: face → (ma, sc, tc). Checked at the face centre and along +s and +t.
    const table: { face: number; axis: Vec3; plusS: Vec3; plusT: Vec3 }[] = [
      { face: 0, axis: [1, 0, 0], plusS: [0, 0, -1], plusT: [0, -1, 0] },
      { face: 1, axis: [-1, 0, 0], plusS: [0, 0, 1], plusT: [0, -1, 0] },
      { face: 2, axis: [0, 1, 0], plusS: [1, 0, 0], plusT: [0, 0, 1] },
      { face: 3, axis: [0, -1, 0], plusS: [1, 0, 0], plusT: [0, 0, -1] },
      { face: 4, axis: [0, 0, 1], plusS: [1, 0, 0], plusT: [0, -1, 0] },
      { face: 5, axis: [0, 0, -1], plusS: [-1, 0, 0], plusT: [0, -1, 0] },
    ];
    for (const { face, axis, plusS, plusT } of table) {
      expect(z(glCubeDirection(face, 0.5, 0.5))).toEqual(z(axis));
      const s = glCubeDirection(face, 1, 0.5);
      const t = glCubeDirection(face, 0.5, 1);
      for (let k = 0; k < 3; k++) {
        expect(s[k]).toBeCloseTo(axis[k]! + plusS[k]!, 12);
        expect(t[k]).toBeCloseTo(axis[k]! + plusT[k]!, 12);
      }
    }
  });

  it('the forward and inverse tables agree on every texel of every face', () => {
    const P = 8;
    for (let face = 0; face < 6; face++)
      for (let j = 0; j < P; j++)
        for (let i = 0; i < P; i++) {
          const s = (i + 0.5) / P;
          const t = (j + 0.5) / P;
          const back = glCubeFaceOf(glCubeDirection(face, s, t));
          expect(back.face).toBe(face);
          expect(back.s).toBeCloseTo(s, 12);
          expect(back.t).toBeCloseTo(t, 12);
        }
  });

  it('three samples a CubeTexture with flipEnvMap = -1 (the source this mapping assumes)', () => {
    expect(pmremSource).toContain('textureCube( envMap, vec3( flipEnvMap * vOutputDirection.x, vOutputDirection.yz ) )');
    expect(pmremSource).toContain('flipEnvMap.value = ( texture.isRenderTargetTexture === false ) ? - 1 : 1;');
    expect(materialsSource).toContain('_m.set( - 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0 );');
    expect(materialsSource).toMatch(/envMap\.isCubeTexture && envMap\.isRenderTargetTexture === false[\s\S]{0,80}premultiply\( _m \)/);
  });

  it('texel → world direction: face centres, and the world direction looks itself up at the same texel', () => {
    const P = 16;
    expect(z(probeTexelDirection(0, 7.5, 7.5, P))).toEqual([-1, 0, 0]);
    const centres = [0, 1, 2, 3, 4, 5].map((f) => probeTexelDirection(f, (P - 1) / 2, (P - 1) / 2, P).map((v) => Math.round(v) + 0));
    expect(centres).toEqual([
      [-1, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]);
    // Looking world +Y with three's convention lands on GL face 2 with +s → world -X (x is flipped), +t → world +Z.
    const a = probeTexelDirection(2, P - 1, (P - 1) / 2, P);
    expect(a[0]).toBeLessThan(0);
    const b = probeTexelDirection(2, (P - 1) / 2, P - 1, P);
    expect(b[2]).toBeGreaterThan(0);
    for (let face = 0; face < 6; face++)
      for (let j = 0; j < P; j += 3)
        for (let i = 0; i < P; i += 3) {
          const world = probeTexelDirection(face, i, j, P);
          // What three does at draw time: world direction → flip → GL lookup.
          const hit = glCubeFaceOf(flipEnvMapX(world));
          expect(hit.face).toBe(face);
          expect(hit.s * P - 0.5).toBeCloseTo(i, 9);
          expect(hit.t * P - 0.5).toBeCloseTo(j, 9);
          expect(Math.hypot(...world)).toBeCloseTo(1, 12);
          expect(z(world)).toEqual(z(normalise(flipEnvMapX(glCubeDirection(face, (i + 0.5) / P, (j + 0.5) / P)))));
        }
  });
});
