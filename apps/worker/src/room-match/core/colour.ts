/** CIELAB and CIEDE2000, a port of tools/m9-match/m9_match/colour.py (D65, sRGB, Sharma/Wu/Dalal 2005). Pure, no I/O. */

export type Lab = readonly [number, number, number];

const WHITE = [0.95047, 1.0, 1.08883] as const;
const M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
] as const;
const EPS = 216 / 24389;
const KAPPA = 24389 / 27;

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#+/, '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error('bad hex colour');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function srgbToLab(rgb: readonly [number, number, number]): Lab {
  const lin = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const xyz = M.map((row, i) => (row[0] * lin[0]! + row[1] * lin[1]! + row[2] * lin[2]!) / WHITE[i]!);
  const f = xyz.map((t) => (t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116));
  return [116 * f[1]! - 16, 500 * (f[0]! - f[1]!), 200 * (f[1]! - f[2]!)];
}

export const hexToLab = (hex: string): Lab => srgbToLab(hexToRgb(hex));

/** Null for a value that is not a colour (the reference skips such a colour instead of failing). */
export function safeHexToLab(hex: string | null | undefined): Lab | null {
  if (!hex) return null;
  try { return hexToLab(hex); } catch { return null; }
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const mod360 = (d: number) => ((d % 360) + 360) % 360;

export function deltaE2000(lab1: Lab, lab2: Lab): number {
  const [l1, a1, b1] = lab1;
  const [l2, a2, b2] = lab2;
  const c1 = Math.hypot(a1, b1);
  const c2 = Math.hypot(a2, b2);
  const cbar7 = ((c1 + c2) / 2) ** 7;
  const g = 0.5 * (1 - Math.sqrt(cbar7 / (cbar7 + 25 ** 7)));
  const a1p = (1 + g) * a1;
  const a2p = (1 + g) * a2;
  const c1p = Math.hypot(a1p, b1);
  const c2p = Math.hypot(a2p, b2);
  const h1p = mod360(deg(Math.atan2(b1, a1p)));
  const h2p = mod360(deg(Math.atan2(b2, a2p)));
  const dlp = l2 - l1;
  const dcp = c2p - c1p;
  let dh = h2p - h1p;
  dh = dh > 180 ? dh - 360 : dh < -180 ? dh + 360 : dh;
  if (c1p * c2p === 0) dh = 0;
  const dhp = 2 * Math.sqrt(c1p * c2p) * Math.sin(rad(dh) / 2);
  const lbar = (l1 + l2) / 2;
  const cbarp = (c1p + c2p) / 2;
  const hsum = h1p + h2p;
  const hbar = c1p * c2p === 0 ? hsum : Math.abs(h1p - h2p) <= 180 ? hsum / 2 : hsum < 360 ? (hsum + 360) / 2 : (hsum - 360) / 2;
  const t = 1 - 0.17 * Math.cos(rad(hbar - 30)) + 0.24 * Math.cos(rad(2 * hbar)) + 0.32 * Math.cos(rad(3 * hbar + 6)) - 0.2 * Math.cos(rad(4 * hbar - 63));
  const dtheta = 30 * Math.exp(-(((hbar - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(cbarp ** 7 / (cbarp ** 7 + 25 ** 7));
  const sl = 1 + (0.015 * (lbar - 50) ** 2) / Math.sqrt(20 + (lbar - 50) ** 2);
  const sc = 1 + 0.045 * cbarp;
  const sh = 1 + 0.015 * cbarp * t;
  const rt = -Math.sin(rad(2 * dtheta)) * rc;
  return Math.sqrt((dlp / sl) ** 2 + (dcp / sc) ** 2 + (dhp / sh) ** 2 + rt * (dcp / sc) * (dhp / sh));
}
