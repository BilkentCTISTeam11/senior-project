/** M9-1e-A §3 — nearest line finish by colour: sRGB (D65) to CIELAB and the CIE76 distance. */
import type { ConfigLineOption } from '@keyif/scene-schema';

export type Lab = readonly [number, number, number];

const channel = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

export function hexToLab(hex: string): Lab | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => channel(parseInt(h, 16) / 255)) as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export const deltaE76 = (a: Lab, b: Lab): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface NearestOption {
  option: ConfigLineOption;
  dE: number;
}

/** The visible option with a colour nearest to `hex`; ties go to the lowest id. Null without a usable option. */
export function nearestOption(hex: string, options: readonly ConfigLineOption[]): NearestOption | null {
  const lab = hexToLab(hex);
  if (!lab) return null;
  let best: NearestOption | null = null;
  for (const option of [...options].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (option.hidden || !option.colourHex) continue;
    const other = hexToLab(option.colourHex);
    if (!other) continue;
    const dE = deltaE76(lab, other);
    if (!best || dE < best.dE - 1e-9) best = { option, dE };
  }
  return best;
}
