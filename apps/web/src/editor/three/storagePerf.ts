import type { Object3D } from 'three';

/**
 * CV3-09 §10 — `window.__storagePerf`: renderer draw calls and triangles (the previous frame, shadow passes included), an estimate
 * of the texture memory of what is visible (`textureBytes`, CV3-09r-9) and the frame times of open/close transitions, sampled only while measuring (`?perf=1` or a dev build, like `__kitchenDragPerf`).
 * A production visit records nothing and leaves no global.
 */
const SAMPLES = 240;
const enabled = (() => {
  try {
    return import.meta.env.DEV || (typeof location !== 'undefined' && new URLSearchParams(location.search).get('perf') === '1');
  } catch {
    return false;
  }
})();

interface PerfInfo { calls: number; triangles: number; textureBytes: number }
const frames: number[] = [];
let info: (() => PerfInfo) | null = null;
let installed = false;

function summary(values: readonly number[]) {
  if (!values.length) return { count: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { count: values.length, p50: r(at(50)), p95: r(at(95)), max: r(sorted[sorted.length - 1]!) };
}

interface TextureLike { isTexture?: boolean; uuid: string; source?: { uuid: string }; image?: { width?: number; height?: number } | null }

/** Mip chain share of a texture's base level (1 + 1/4 + 1/16 + ...). */
export const MIP_FACTOR = 1.33;

/**
 * CV3-09r-9: the texture memory of the visible scene, estimated: every texture a visible mesh's material holds in a property
 * (map, normalMap, roughnessMap, emissiveMap, ...), once per image source, at width x height x 4 bytes x `MIP_FACTOR`. Textures a
 * shader patch binds only as uniforms are not counted; the shared room environment map is counted (about 4 MB, in the room total).
 */
export function textureBytesOf(root: Object3D): number {
  const seen = new Set<string>();
  let bytes = 0;
  root.traverseVisible((o) => {
    const held = (o as Object3D & { material?: object | object[] }).material;
    if (!held) return;
    for (const material of Array.isArray(held) ? held : [held])
      for (const value of Object.values(material) as unknown[]) {
        const t = value as TextureLike | null;
        if (!t || typeof t !== 'object' || t.isTexture !== true) continue;
        const key = t.source?.uuid ?? t.uuid;
        if (seen.has(key)) continue;
        seen.add(key);
        bytes += (t.image?.width ?? 0) * (t.image?.height ?? 0) * 4 * MIP_FACTOR;
      }
  });
  return Math.round(bytes);
}

export const storagePerf = {
  enabled,
  /** The renderer's `info.render` reader; set by the first storage item mounted. */
  attach(read: () => PerfInfo) {
    if (!enabled || typeof window === 'undefined') return;
    info = read;
    if (installed) return;
    installed = true;
    Object.defineProperty(window, '__storagePerf', {
      configurable: true,
      get: () => ({ ...(info?.() ?? { calls: 0, triangles: 0, textureBytes: 0 }), transitions: summary(frames) }),
    });
  },
  /** One frame of a running transition, in milliseconds. */
  frame(ms: number) {
    if (!enabled) return;
    frames.push(ms);
    if (frames.length > SAMPLES) frames.shift();
  },
  reset() {
    frames.length = 0;
  },
  summary: () => summary(frames),
};
