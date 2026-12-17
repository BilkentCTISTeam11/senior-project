/**
 * S7-07b (§8 B5, S10): the baked reflection probe's storage format, shared by the live decoder (part 1) and the bake-side
 * writer (part 2). Pure: no three, no DOM, so a worker can import it.
 *
 * Layout of the probe block inside a shell atlas image (top-left origin, rows as stored in the WebP; the shell texture is
 * loaded with `flipY = false`, so image row 0 is also texture row 0):
 *
 *     x ─────────── 3P ───────────▶
 *   y ┌─────────┬─────────┬─────────┐
 *     │ face 0  │ face 1  │ face 2  │   face f sits at (x + (f % 3)·P, y + ⌊f / 3⌋·P)
 *  2P ├─────────┼─────────┼─────────┤
 *     │ face 3  │ face 4  │ face 5  │
 *     └─────────┴─────────┴─────────┘
 *
 * - Faces are in three's `CubeTexture` image order, which is the GL face order: +X, −X, +Y, −Y, +Z, −Z (GL directions).
 * - Inside a face, pixel column i and row j are copied unchanged into row j of the `CubeTexture` face (flipY false), so
 *   (s, t) = ((i + ½) / P, (j + ½) / P) in the GL cube-map face table.
 * - three samples a non-render-target `CubeTexture` with `flipEnvMap = -1` (`PMREMGenerator._textureToCubeUV`,
 *   `WebGLMaterials` `_m`): the texel at GL direction g holds the radiance arriving from WORLD direction (−gx, gy, gz).
 *   `probeTexelDirection` gives that world direction; the bake side renders each texel along it.
 * - Channels R, G, B hold `round(255 · v)` with v from `encodeProbeChannel`; A is 255. No sRGB transfer: the bytes are read
 *   raw (`createImageBitmap` with `colorSpaceConversion: 'none'`).
 */

/** B5: the log encoding's knee c and headroom Hp (display radiance units, after the mode's k and white-balance gains). */
export const PROBE_LOG_C = 0.05;
export const PROBE_LOG_HP = 64;

/** Face sizes the reservation policy uses (B4); PMREM needs at least 16. */
export const PROBE_FACE_MIN = 16;

export interface ProbeLogEncoding {
  kind: 'log2';
  c: number;
  hp: number;
}

export const DEFAULT_PROBE_ENCODING: ProbeLogEncoding = { kind: 'log2', c: PROBE_LOG_C, hp: PROBE_LOG_HP };

/** Block size in pixels of a probe with face size `face`. */
export function probeBlockSize(face: number): { width: number; height: number } {
  return { width: 3 * face, height: 2 * face };
}

/** Top-left pixel of face `index` (0..5) inside the block. */
export function probeFaceOrigin(index: number, face: number): { x: number; y: number } {
  return { x: (index % 3) * face, y: Math.floor(index / 3) * face };
}

/** B5: `v = log2(1 + x/c) / log2(1 + Hp/c)`, clamped to [0, 1]; negative and non-finite radiance encode as 0. */
export function encodeProbeChannel(x: number, c = PROBE_LOG_C, hp = PROBE_LOG_HP): number {
  if (!(x > 0)) return 0;
  const v = Math.log2(1 + x / c) / Math.log2(1 + hp / c);
  return v >= 1 ? 1 : v;
}

/** B5 inverse: `x = c · (2^(v · log2(1 + Hp/c)) − 1)`. */
export function decodeProbeChannel(v: number, c = PROBE_LOG_C, hp = PROBE_LOG_HP): number {
  const t = v <= 0 ? 0 : v >= 1 ? 1 : v;
  return c * (Math.pow(2, t * Math.log2(1 + hp / c)) - 1);
}

/** One channel to its stored byte. */
export function encodeProbeByte(x: number, c = PROBE_LOG_C, hp = PROBE_LOG_HP): number {
  return Math.round(encodeProbeChannel(x, c, hp) * 255);
}

/** A 256-entry byte → radiance table for one encoding. */
export function probeDecodeTable(c = PROBE_LOG_C, hp = PROBE_LOG_HP): Float32Array {
  const table = new Float32Array(256);
  for (let b = 0; b < 256; b++) table[b] = decodeProbeChannel(b / 255, c, hp);
  return table;
}

export type Vec3 = [number, number, number];

/**
 * The GL cube-map face table (OpenGL ES 3.0 §3.8.10, table 3.21) inverted: face (GL order) and (s, t) in [0, 1] to the
 * un-normalised GL lookup direction.
 */
export function glCubeDirection(face: number, s: number, t: number): Vec3 {
  const sc = 2 * s - 1;
  const tc = 2 * t - 1;
  switch (face) {
    case 0:
      return [1, -tc, -sc];
    case 1:
      return [-1, -tc, sc];
    case 2:
      return [sc, 1, tc];
    case 3:
      return [sc, -1, -tc];
    case 4:
      return [sc, -tc, 1];
    case 5:
      return [-sc, -tc, -1];
    default:
      throw new RangeError(`cube face ${face}`);
  }
}

/** The forward GL table: a direction to its face (GL order) and (s, t). */
export function glCubeFaceOf(dir: Vec3): { face: number; s: number; t: number } {
  const [x, y, z] = dir;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let face: number;
  let sc: number;
  let tc: number;
  let ma: number;
  if (ax >= ay && ax >= az) {
    ma = ax;
    face = x >= 0 ? 0 : 1;
    sc = x >= 0 ? -z : z;
    tc = -y;
  } else if (ay >= az) {
    ma = ay;
    face = y >= 0 ? 2 : 3;
    sc = x;
    tc = y >= 0 ? z : -z;
  } else {
    ma = az;
    face = z >= 0 ? 4 : 5;
    sc = z >= 0 ? x : -x;
    tc = -y;
  }
  return { face, s: (sc / ma + 1) / 2, t: (tc / ma + 1) / 2 };
}

/** three's `flipEnvMap = -1` for a `CubeTexture`: GL lookup direction ↔ world direction (its own inverse). */
export function flipEnvMapX(dir: Vec3): Vec3 {
  return [-dir[0], dir[1], dir[2]];
}

/**
 * The normalised WORLD direction whose radiance face `face`'s texel (column i, row j) of a P-sized probe holds, as three
 * samples it from a `CubeTexture` (GL face table, then `flipEnvMap = -1`).
 */
export function probeTexelDirection(face: number, i: number, j: number, size: number): Vec3 {
  const g = glCubeDirection(face, (i + 0.5) / size, (j + 0.5) / size);
  const w = flipEnvMapX(g);
  const len = Math.hypot(w[0], w[1], w[2]);
  return [w[0] / len, w[1] / len, w[2] / len];
}
