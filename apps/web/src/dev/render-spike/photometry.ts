/**
 * 8i-1a spike: analytic reference values for the calibration scene (white Lambertian floor under one light).
 * All numbers are linear radiance in the unit the tracer returns (cd/m2 = nit), lengths in metres.
 */

export interface CalibrationExpectation {
  /** Illuminance on the floor point under the light, lux. */
  illuminanceLux: number;
  /** Radiance leaving the floor towards the camera: L = rho * E / pi. */
  radiance: number;
  /** Plain-text derivation, copied into the result JSON so the page is self-explanatory. */
  derivation: string;
}

export const CAL = {
  lumens: 1000,
  albedo: 0.8,
  lightHeight: 2,
  floorSize: 4,
  spotFullAngleDeg: 60,
  rectSide: 0.6,
} as const;

/** Point light: I = phi / (4 pi) cd, E = I / d^2. */
export function pointExpectation(lm: number = CAL.lumens, rho: number = CAL.albedo, d: number = CAL.lightHeight): CalibrationExpectation {
  const intensityCd = lm / (4 * Math.PI);
  const e = intensityCd / (d * d);
  return {
    illuminanceLux: e,
    radiance: (rho * e) / Math.PI,
    derivation: `I = ${lm} / (4 pi) = ${intensityCd.toFixed(3)} cd; E = I / d^2 = ${e.toFixed(3)} lx; L = rho E / pi = ${((rho * e) / Math.PI).toFixed(4)}`,
  };
}

/** Candela of a spot that spreads `lm` evenly over a cone of full angle `fullAngleDeg`: I = phi / (2 pi (1 - cos half)). */
export function spotCandela(lm: number = CAL.lumens, fullAngleDeg: number = CAL.spotFullAngleDeg): number {
  const half = (fullAngleDeg / 2) * (Math.PI / 180);
  return lm / (2 * Math.PI * (1 - Math.cos(half)));
}

/** Spot (uniform cone): on the axis E = I / d^2, same Lambert step as the point light. */
export function spotExpectation(lm: number = CAL.lumens, rho: number = CAL.albedo, d: number = CAL.lightHeight): CalibrationExpectation {
  const intensityCd = spotCandela(lm);
  const e = intensityCd / (d * d);
  return {
    illuminanceLux: e,
    radiance: (rho * e) / Math.PI,
    derivation: `I = ${lm} / (2 pi (1 - cos 30deg)) = ${intensityCd.toFixed(3)} cd; E = I / d^2 = ${e.toFixed(3)} lx; L = rho E / pi = ${((rho * e) / Math.PI).toFixed(4)}`,
  };
}

/** Radiance of one Lambertian emitting face: L_e = phi / (pi A). */
export function rectEmitterRadiance(lm: number = CAL.lumens, side: number = CAL.rectSide): number {
  return lm / (Math.PI * side * side);
}

/**
 * Rect area light, 'side' x 'side' m, facing down at height d above the point: E = L_e * integral of d^2 / (x^2 + y^2 + d^2)^2 dA
 * (cos at the emitter times cos at the floor over r^2, both cosines d / r). Midpoint rule, exact to well under 0.01 %.
 */
export function rectExpectation(lm: number = CAL.lumens, rho: number = CAL.albedo, d: number = CAL.lightHeight, side = CAL.rectSide): CalibrationExpectation {
  const le = rectEmitterRadiance(lm, side);
  const n = 600;
  const h = side / n;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = -side / 2 + (i + 0.5) * h;
    for (let j = 0; j < n; j++) {
      const y = -side / 2 + (j + 0.5) * h;
      const r2 = x * x + y * y + d * d;
      sum += (d * d) / (r2 * r2);
    }
  }
  const e = le * sum * h * h;
  return {
    illuminanceLux: e,
    radiance: (rho * e) / Math.PI,
    derivation: `L_e = ${lm} / (pi ${side}^2) = ${le.toFixed(3)} nit; E = L_e * integral(d^2 / r^4 dA) = ${e.toFixed(3)} lx; L = rho E / pi = ${((rho * e) / Math.PI).toFixed(4)}`,
  };
}

const CANDIDATES: readonly (readonly [string, number])[] = [
  ['1', 1],
  ['pi', Math.PI],
  ['1/pi', 1 / Math.PI],
  ['2 pi', 2 * Math.PI],
  ['1/(2 pi)', 1 / (2 * Math.PI)],
  ['4 pi', 4 * Math.PI],
  ['1/(4 pi)', 1 / (4 * Math.PI)],
  ['2', 2],
  ['1/2', 0.5],
];

/** Names a clean constant when measured/expected sits within 3 % of one (pi, 4 pi, ...), else null. */
export function explainRatio(ratio: number): string | null {
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  for (const [name, value] of CANDIDATES) {
    if (Math.abs(ratio / value - 1) < 0.03) return name;
  }
  return null;
}
