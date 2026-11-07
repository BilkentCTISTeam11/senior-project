import type { LayoutQuality } from '@keyif/scene-engine';

/**
 * AI-07 E10a2 (spec 4.3.6, review finding 9, Q11): the code-scored proxies of the judge's CRAMPED tag. The cross-tab
 * (`cramped-crosstab.ts`, through `density-calibrate.ts --judge-history`) scores each against the committed judge history; the
 * one with the best balanced accuracy is registered here and in `AI-07-E10-replay.md` before E10d is measured, and the replay
 * reports it per split (`crampedProxy`).
 */

export interface ProxyInput {
  quality: Pick<LayoutQuality, 'walkwayWidthM' | 'useZoneIntrusions' | 'densityRatio'>;
  /** The room type's density cap (`densityCapFor`), for the post-solve `densityRatio` fallback. */
  cap: number;
  /** The pre-solve density estimate of the input (`layoutDensityEstimate`), when known. */
  estimate: number | null;
}

export interface CrampedProxy {
  name: string;
  /** The variable the proxy thresholds (for the bins), and the direction: a render is flagged when `value > threshold`. */
  value: (x: ProxyInput) => number | null;
  threshold: number;
}

/** Proxy families and the thresholds the cross-tab scans (a render is flagged when its value is above the threshold). */
export const PROXY_FAMILIES: readonly { family: string; describe: (t: number) => string; value: CrampedProxy['value']; thresholds: readonly number[] }[] = [
  // Walkway: flagged when the widest clear path between openings is below w, i.e. `-walkwayWidthM > -w`.
  { family: 'walkway', describe: (t) => `walkwayWidthM < ${-t}`, value: (x) => -x.quality.walkwayWidthM, thresholds: [-0.9, -0.8, -0.7, -0.6] },
  { family: 'intrusion', describe: (t) => `useZoneIntrusions > ${t}`, value: (x) => x.quality.useZoneIntrusions, thresholds: [0, 1, 2, 3] },
  // The E10d default trigger (spec 4.5.2): a walkway below 0.8 m or any use-zone intrusion (1 = flagged).
  {
    family: 'walkway0.8|intrusion', describe: () => 'walkwayWidthM < 0.8 or useZoneIntrusions > 0',
    value: (x) => (x.quality.walkwayWidthM < 0.8 || x.quality.useZoneIntrusions > 0 ? 1 : 0), thresholds: [0.5],
  },
  {
    family: 'densityRatio', describe: (t) => `densityRatio > ${t}`, value: (x) => x.quality.densityRatio,
    thresholds: [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7],
  },
  // Q11 fallback: the post-solve densityRatio above the room type's cap plus a margin.
  {
    family: 'densityRatio-cap', describe: (t) => `densityRatio > cap ${t >= 0 ? '+' : '-'} ${Math.abs(t).toFixed(2)}`, value: (x) => x.quality.densityRatio - x.cap,
    thresholds: [-0.45, -0.4, -0.35, -0.3, -0.25, -0.2, -0.15, -0.1, -0.05, 0, 0.05],
  },
  {
    family: 'estimate', describe: (t) => `pre-solve estimate > ${t}`, value: (x) => x.estimate,
    thresholds: [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65],
  },
];

export const proxyOf = (family: string, threshold: number): CrampedProxy => {
  const f = PROXY_FAMILIES.find((p) => p.family === family);
  if (!f) throw new Error(`cramped proxy: unknown family ${family}`);
  return { name: f.describe(threshold), value: f.value, threshold };
};

export const flags = (proxy: CrampedProxy, x: ProxyInput): boolean => {
  const v = proxy.value(x);
  return v !== null && v > proxy.threshold;
};

/**
 * The registered proxy (spec 4.3.6), chosen by the E10a2 cross-tab over the committed judge history (`AI-07-E10-replay.md`,
 * "CRAMPED proxy registration"; 294 renders, 47 CRAMPED: balanced accuracy 0.799, precision 0.376, recall 0.872; walkway < 0.8
 * alone 0.661, intrusion > 0 alone 0.755). Fixed before E10d is measured: it is the E10d default trigger (spec 4.5.2).
 */
export const REGISTERED_CRAMPED_PROXY: CrampedProxy = proxyOf('walkway0.8|intrusion', 0.5);
