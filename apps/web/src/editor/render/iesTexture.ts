import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  LinearFilter,
  NoColorSpace,
  RedFormat,
  RepeatWrapping,
} from 'three';

/**
 * S7-03 (Işık-3): 2D IES LM-63 parser producing normalized `DataTexture`s compatible with
 * `three-gpu-pathtracer@0.0.27` `LightsInfoNode.js` (`SpotLight.iesMap`):
 * - Symmetric profiles (`nHorizontal === 1`): `180 × 1` `RedFormat` `FloatType`
 * - Asymmetric profiles (`nHorizontal > 1`, e.g. `wallwasher`, `linear-troffer`, `cove-strip`): `180 × 360`
 *   with optional yaw azimuth row shift so rotated ceiling fixtures orient accurately despite `lookAt` gimbal lock.
 */

export interface ParsedIesProfile {
  /** Normalized `[0, 1]` candela map (`180 × 1` if symmetric, `180 × 360` if asymmetric). */
  texture: DataTexture;
  /** Raw peak luminous intensity in candela before normalization. */
  peakCandela: number;
  /** Numerically integrated total luminous flux (lumens) of the IES distribution. */
  iesLumens: number;
  /** True when the distribution is rotationally symmetric around the vertical axis. */
  symmetric: boolean;
}

interface RawIesGrid {
  verticalAngles: number[];
  horizontalAngles: number[];
  candelas: number[][]; // [hIdx][vIdx] already multiplied by candela multiplier
}

function parseRawIes(text: string): RawIesGrid {
  if (text.length > 4_194_304) throw new Error('IES file too large');
  const lines = text.split(/\r\n|\r|\n/);
  const tiltIdx = lines.findIndex((l) => l.trim().toUpperCase().startsWith('TILT='));
  if (tiltIdx < 0) throw new Error('IES missing TILT=');
  const tiltVal = lines[tiltIdx]!.trim().slice(5).trim().toUpperCase();

  const tokens: number[] = [];
  for (let i = tiltIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    for (const part of trimmed.split(/[\s,]+/)) {
      if (!part) continue;
      const num = Number(part);
      if (!Number.isFinite(num)) throw new Error('IES contains non-numeric data');
      tokens.push(num);
    }
  }

  let cursor = 0;
  const take = () => {
    if (cursor >= tokens.length) throw new Error('Truncated IES data');
    return tokens[cursor++]!;
  };
  if (tiltVal !== 'INCLUDE' && tiltVal !== 'NONE') throw new Error('External tilt data unavailable');

  if (tiltVal === 'INCLUDE') {
    if (![1, 2, 3].includes(take())) throw new Error('Invalid IES tilt geometry');
    const nPairs = take();
    if (!Number.isInteger(nPairs) || nPairs < 1 || nPairs > 4096) throw new Error('Invalid IES tilt count');
    // Flux is supplied by the fixture. A scalar lamp tilt multiplier cancels in the normalized distribution.
    let previous = -1;
    for (let i = 0; i < nPairs; i++) {
      const angle = take();
      if (angle < 0 || angle > 180 || angle <= previous) throw new Error('Invalid IES tilt angles');
      previous = angle;
    }
    for (let i = 0; i < nPairs; i++) if (take() < 0) throw new Error('Invalid IES tilt multiplier');
  }

  // 10-number LM-63 header
  take(); // nLamps
  take(); // lumensPerLamp
  const multiplier = take();
  const nVertical = take();
  const nHorizontal = take();
  if (!Number.isInteger(nVertical) || !Number.isInteger(nHorizontal) ||
      nVertical < 2 || nVertical > 1441 || nHorizontal < 1 || nHorizontal > 1441 ||
      nVertical * nHorizontal > 300_000 || !(multiplier > 0)) throw new Error('Invalid IES dimensions');
  if (take() !== 1) throw new Error('Only type-C photometry is supported');
  take(); // unitsType
  take(); // width
  take(); // length
  take(); // height
  // 3 lamp factor numbers
  const ballFactor = take();
  const blpFactor = take();
  take(); // inputWatts

  const scale = (multiplier > 0 ? multiplier : 1) * (ballFactor > 0 ? ballFactor : 1) * (blpFactor > 0 ? blpFactor : 1);

  const verticalAngles: number[] = [];
  for (let v = 0; v < nVertical; v++) verticalAngles.push(take());

  const horizontalAngles: number[] = [];
  for (let h = 0; h < nHorizontal; h++) horizontalAngles.push(take());

  for (const [angles, max] of [[verticalAngles, 180], [horizontalAngles, 360]] as const) {
    if (angles.some((v, i) => v < 0 || v > max || (i > 0 && v <= angles[i - 1]!))) throw new Error('Invalid IES angles');
  }
  const firstH = horizontalAngles[0]!;
  const lastH = horizontalAngles[nHorizontal - 1]!;
  if (!(firstH === 0 && [0, 90, 180, 360].includes(lastH)) && !(firstH === 90 && lastH === 270)) {
    throw new Error('Unsupported IES horizontal coverage');
  }
  const candelas: number[][] = [];
  for (let h = 0; h < nHorizontal; h++) {
    const row: number[] = [];
    for (let v = 0; v < nVertical; v++) {
      const value = take() * scale;
      if (value < 0 || !Number.isFinite(Math.fround(value))) throw new Error('Invalid IES intensity');
      row.push(value);
    }
    candelas.push(row);
  }

  return { verticalAngles, horizontalAngles, candelas };
}

function interp1D(angles: readonly number[], values: readonly number[], target: number): number {
  const n = angles.length;
  if (n === 0) return 0;
  if (target <= angles[0]!) return values[0]!;
  if (target >= angles[n - 1]!) return values[n - 1]!;
  for (let i = 0; i < n - 1; i++) {
    const a0 = angles[i]!;
    const a1 = angles[i + 1]!;
    if (target >= a0 && target <= a1) {
      const span = a1 - a0;
      const t = span > 1e-9 ? (target - a0) / span : 0;
      return values[i]! * (1 - t) + values[i + 1]! * t;
    }
  }
  return values[n - 1]!;
}

/** Fold an arbitrary azimuth `[0, 360)` into the horizontal angle range covered by the IES file (LM-63 symmetry). */
function foldAzimuth(phiDeg: number, hAngles: readonly number[]): number {
  const maxH = hAngles[hAngles.length - 1] ?? 0;
  const wrapped = ((phiDeg % 360) + 360) % 360;
  if (maxH <= 0) return 0;
  if (hAngles[0] === 90 && maxH === 270) {
    return wrapped < 90 ? 180 - wrapped : wrapped > 270 ? 540 - wrapped : wrapped;
  }
  if (maxH <= 90) {
    // Quadrant symmetry
    const q = wrapped % 180;
    return q <= 90 ? q : 180 - q;
  }
  if (maxH <= 180) {
    // Bilateral symmetry
    return wrapped <= 180 ? wrapped : 360 - wrapped;
  }
  return wrapped;
}

function sampleRawCandela(grid: RawIesGrid, thetaDeg: number, phiDeg: number): number {
  // A file covering one hemisphere emits zero in the other, even with nonzero intensity at 90°.
  if (thetaDeg < grid.verticalAngles[0]! || thetaDeg > grid.verticalAngles[grid.verticalAngles.length - 1]!) return 0;
  const hCount = grid.horizontalAngles.length;
  if (hCount <= 1) {
    return interp1D(grid.verticalAngles, grid.candelas[0] ?? [], thetaDeg);
  }
  const folded = foldAzimuth(phiDeg, grid.horizontalAngles);
  const hAngles = grid.horizontalAngles;
  if (folded <= hAngles[0]!) return interp1D(grid.verticalAngles, grid.candelas[0]!, thetaDeg);
  if (folded >= hAngles[hCount - 1]!) return interp1D(grid.verticalAngles, grid.candelas[hCount - 1]!, thetaDeg);

  for (let i = 0; i < hCount - 1; i++) {
    const h0 = hAngles[i]!;
    const h1 = hAngles[i + 1]!;
    if (folded >= h0 && folded <= h1) {
      const t = h1 - h0 > 1e-9 ? (folded - h0) / (h1 - h0) : 0;
      const v0 = interp1D(grid.verticalAngles, grid.candelas[i]!, thetaDeg);
      const v1 = interp1D(grid.verticalAngles, grid.candelas[i + 1]!, thetaDeg);
      return v0 * (1 - t) + v1 * t;
    }
  }
  return interp1D(grid.verticalAngles, grid.candelas[hCount - 1]!, thetaDeg);
}

/**
 * Parses an IES LM-63 string into a normalized 1D (`180×1`) or 2D (`180×360`) `DataTexture`
 * plus physical `peakCandela` and numerically integrated `iesLumens`.
 *
 * `yawOffsetDeg`: rotates asymmetric 2D azimuth rows so ceiling fixtures orient accurately when rotated around Y.
 */
export function parseIesToTexture(text: string, yawOffsetDeg = 0): ParsedIesProfile {
  const grid = parseRawIes(text);
  const symmetric = grid.horizontalAngles.length <= 1;
  const width = 180;
  const height = symmetric ? 1 : 360;
  const raw = new Float32Array(width * height);

  let peakCandela = 0;
  let iesLumens = 0;
  const dTheta = Math.PI / 180;
  const dPhi = symmetric ? 2 * Math.PI : (2 * Math.PI) / 360;
  const shift = ((Math.round(yawOffsetDeg) % 360) + 360) % 360;

  for (let row = 0; row < height; row++) {
    const phi = symmetric ? 0 : (row - shift + 360) % 360;
    for (let col = 0; col < width; col++) {
      const thetaDeg = col + 0.5;
      const cd = sampleRawCandela(grid, thetaDeg, phi);
      raw[row * width + col] = cd;
      if (cd > peakCandela) peakCandela = cd;
      iesLumens += cd * Math.sin((thetaDeg * Math.PI) / 180) * dTheta * dPhi;
    }
  }

  if (!(peakCandela > 1e-9) || !(iesLumens > 1e-6) || !Number.isFinite(iesLumens)) throw new Error('Empty IES distribution');
  const invPeak = 1 / peakCandela;
  for (let i = 0; i < raw.length; i++) {
    raw[i] = raw[i]! * invPeak;
  }

  const texture = new DataTexture(raw, width, height, RedFormat, FloatType);
  texture.colorSpace = NoColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = symmetric ? ClampToEdgeWrapping : RepeatWrapping;
  texture.flipY = false;
  texture.needsUpdate = true;

  return {
    texture,
    peakCandela,
    iesLumens: Math.max(1e-3, iesLumens),
    symmetric,
  };
}

/**
 * Physical `SpotLight.intensity` (candela) for a normalized IES texture so total emitted flux equals `targetLumens`.
 */
export function iesSpotIntensityCandela(profile: Pick<ParsedIesProfile, 'peakCandela' | 'iesLumens'>, targetLumens: number): number {
  if (!(targetLumens > 0) || !(profile.peakCandela > 0) || !(profile.iesLumens > 0)) return 0;
  return profile.peakCandela * (targetLumens / profile.iesLumens);
}
