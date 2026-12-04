import { LED_WASH_TEXELS, LED_WASH_TEXELS_U } from './ledLook';

/**
 * CV3-10-2 (spec §6, §7) — `window.__wallPerf`: what the wall treatments add, per mounted zone (draw calls and triangles of the live meshes, the
 * wash gradient's texture bytes), like `__storagePerf`. Recorded only while measuring (`?perf=1` or a dev build); a production visit leaves no global.
 */
const enabled = (() => {
  try {
    return import.meta.env.DEV || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('perf') === '1');
  } catch {
    return false;
  }
})();

export interface WallZonePerf {
  calls: number;
  triangles: number;
  panel: number;
  lining: number;
  led: number;
}

const zones = new Map<string, WallZonePerf>();
let installed = false;

export function wallPerfSummary() {
  const list = [...zones.values()];
  return {
    zones: list.length,
    calls: list.reduce((n, z) => n + z.calls, 0),
    triangles: list.reduce((n, z) => n + z.triangles, 0),
    textureBytes: list.length ? LED_WASH_TEXELS_U * LED_WASH_TEXELS * 4 : 0,
    byZone: Object.fromEntries(zones),
  };
}

export const wallPerf = {
  enabled,
  set(zoneId: string, stats: WallZonePerf) {
    if (!enabled) return;
    zones.set(zoneId, stats);
    if (installed || typeof window === 'undefined') return;
    installed = true;
    Object.defineProperty(window, '__wallPerf', { configurable: true, get: wallPerfSummary });
  },
  delete(zoneId: string) {
    zones.delete(zoneId);
  },
};
