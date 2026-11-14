/**
 * LV-8 ADR-1 §4.2: the paint suggestion for a free colour. Pure, deterministic, client-side (no server round trip).
 * sRGB -> linear -> XYZ (D65) -> CIELAB -> CIEDE2000 (kL = kC = kH = 1), Sharma, Wu and Dalal (2005).
 */
import type { ColorHex } from '@keyif/scene-schema';

export type PaintSurface = 'FLOOR' | 'WALL' | 'CEILING';

export interface Lab {
  L: number;
  a: number;
  b: number;
}

const WHITE_D65 = { x: 0.95047, y: 1, z: 1.08883 } as const;

const toLinear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const labF = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);

/** sRGB hex (`#rrggbb`) to CIELAB under D65. */
export function hexToLab(hex: ColorHex): Lab {
  const r = toLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = toLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = toLinear(parseInt(hex.slice(5, 7), 16) / 255);
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
  const fx = labF(x / WHITE_D65.x);
  const fy = labF(y / WHITE_D65.y);
  const fz = labF(z / WHITE_D65.z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (radians: number): number => (radians * 180) / Math.PI;

/** CIEDE2000 between two Lab colours (Sharma, Wu, Dalal 2005, equations 1 to 22). */
export function ciede2000(lab1: Lab, lab2: Lab): number {
  const { L: L1, a: a1, b: b1 } = lab1;
  const { L: L2, a: a2, b: b2 } = lab2;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Cbar ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hue = (b: number, ap: number): number => {
    if (b === 0 && ap === 0) return 0;
    const h = deg(Math.atan2(b, ap));
    return h >= 0 ? h : h + 360;
  };
  const h1p = hue(b1, a1p);
  const h2p = hue(b2, a2p);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2));
  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
    else hbarp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos(rad(hbarp - 30)) +
    0.24 * Math.cos(rad(2 * hbarp)) +
    0.32 * Math.cos(rad(3 * hbarp + 6)) -
    0.2 * Math.cos(rad(4 * hbarp - 63));
  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Cbarp7 = Cbarp ** 7;
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lbarp - 50) ** 2) / Math.sqrt(20 + (Lbarp - 50) ** 2);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(rad(2 * dTheta)) * RC;
  return Math.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH));
}

/** CIEDE2000 between two sRGB hex colours. */
export function deltaE2000(a: ColorHex, b: ColorHex): number {
  return ciede2000(hexToLab(a), hexToLab(b));
}

export interface PaintCandidate {
  productId: string;
  variantId?: string;
  paintHex: ColorHex;
  paintCode?: string;
  /** Only `LITRE` products are paints; anything else is ignored. */
  priceUnit: 'LITRE' | 'M2';
  targets: readonly PaintSurface[];
}

export type PaintTier = 'EXACT' | 'CLOSE' | 'FAR';

export interface PaintSuggestion {
  productId: string;
  variantId?: string;
  paintHex: ColorHex;
  deltaE: number;
  tier: PaintTier;
}

/** Tiers (to approve with Katalog): EXACT <= 1, CLOSE <= 5, FAR <= 12; above `maxDeltaE` (12) there is no suggestion. */
export const PAINT_TIER_LIMITS = { EXACT: 1, CLOSE: 5, FAR: 12 } as const;

const labCache = new WeakMap<object, Lab>();
const labOf = (candidate: PaintCandidate): Lab => {
  let lab = labCache.get(candidate);
  if (!lab) {
    lab = hexToLab(candidate.paintHex);
    labCache.set(candidate, lab);
  }
  return lab;
};

/**
 * The paint product nearest to a free colour for a surface. The caller passes published, purchasable products only (the
 * engine has no publish state); this keeps the `LITRE` paints that declare the surface and have a `paintHex`. Lowest
 * deltaE wins, ties break by `productId` ascending, so the result is deterministic. No candidate within `maxDeltaE`
 * (default 12): `null` (the UI shows the free colour alone).
 */
export function nearestPaintProduct(
  colorHex: ColorHex,
  surface: PaintSurface,
  catalog: readonly PaintCandidate[],
  opts: { maxDeltaE?: number } = {},
): PaintSuggestion | null {
  const max = Math.min(opts.maxDeltaE ?? PAINT_TIER_LIMITS.FAR, PAINT_TIER_LIMITS.FAR);
  const target = hexToLab(colorHex);
  let best: { candidate: PaintCandidate; deltaE: number } | null = null;
  for (const candidate of catalog) {
    if (candidate.priceUnit !== 'LITRE' || !candidate.targets.includes(surface)) continue;
    const deltaE = ciede2000(target, labOf(candidate));
    if (deltaE > max) continue;
    if (!best || deltaE < best.deltaE || (deltaE === best.deltaE && candidate.productId < best.candidate.productId))
      best = { candidate, deltaE };
  }
  if (!best) return null;
  const { candidate, deltaE } = best;
  return {
    productId: candidate.productId,
    ...(candidate.variantId !== undefined ? { variantId: candidate.variantId } : {}),
    paintHex: candidate.paintHex,
    deltaE,
    tier: deltaE <= PAINT_TIER_LIMITS.EXACT ? 'EXACT' : deltaE <= PAINT_TIER_LIMITS.CLOSE ? 'CLOSE' : 'FAR',
  };
}
