import { type BufferGeometry, type Matrix4, Vector3 } from 'three';
import {
  analyzeLightmapSurface,
  generateBoxUv1,
  generatePlanarUv1,
  ITEMS_TEXELS_PER_METRE,
  MAX_UNWRAP_CHARTS,
  SHELL_HIDDEN_TEXELS_PER_METRE,
  SHELL_ROOM_TEXELS_PER_METRE,
  unwrapLightmapCharts,
  type AtlasChartInput,
} from '@keyif/scene-engine';
import type { LightmapChart, LightmapChartUv } from './bake.api';

/**
 * S7-06b/c: the one place a receiver's lightmap chart is planned (baker) and its `uv1` computed (baker AND binder), so the
 * WebGPU bake and the WebGL walkthrough agree by construction. UVs are computed in geometry (local) space from the cloned,
 * non-indexed geometry; chart sizes and areas use world space (baker only), so a GLB authored in centimetres with a 0.01
 * node scale still gets the right texel density.
 */

export type LightmapClass = 'room' | 'hidden';
export type ReceiverKind = 'shell' | 'item';

/** Unwrapped items fill about this share of their square chart (gutters, shelf packing). */
export const ITEM_CHART_FILL = 0.55;

export interface PlannedReceiverChart {
  input: AtlasChartInput;
  uv: LightmapChartUv;
  /** World-space surface area (m²): the exposure weight of the chart's texels. */
  worldArea: number;
  /** Vertex count of the non-indexed geometry: the binder skips a mesh whose geometry no longer matches. */
  vc: number;
}

function worldAreaOf(positions: ArrayLike<number>, matrixWorld: Matrix4): number {
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  let area = 0;
  const tris = Math.floor(positions.length / 9);
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    a.set(positions[o]!, positions[o + 1]!, positions[o + 2]!).applyMatrix4(matrixWorld);
    b.set(positions[o + 3]!, positions[o + 4]!, positions[o + 5]!).applyMatrix4(matrixWorld);
    c.set(positions[o + 6]!, positions[o + 7]!, positions[o + 8]!).applyMatrix4(matrixWorld);
    b.sub(a);
    c.sub(a);
    area += b.cross(c).length() / 2;
  }
  return area;
}

/** Length of a local direction after the world transform's linear part (the scale along that axis). */
function axisScale(axis: readonly [number, number, number], matrixWorld: Matrix4): number {
  const e = matrixWorld.elements;
  const x = e[0]! * axis[0] + e[4]! * axis[1] + e[8]! * axis[2];
  const y = e[1]! * axis[0] + e[5]! * axis[1] + e[9]! * axis[2];
  const z = e[2]! * axis[0] + e[6]! * axis[1] + e[10]! * axis[2];
  return Math.sqrt(x * x + y * y + z * z) || 1;
}

/**
 * Plans one receiver's chart. `geometry` is the cloned, non-indexed geometry; `authoredUv` = the mesh carries a lightmap uv1
 * of its own (`userData.lightmapUv === true`, S7-06d).
 */
export function planReceiverChart(
  key: string,
  kind: ReceiverKind,
  lightmapClass: LightmapClass,
  geometry: BufferGeometry,
  matrixWorld: Matrix4,
  authoredUv = false,
): PlannedReceiverChart | null {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count === 0) return null;
  const positions = pos.array as ArrayLike<number>;
  const worldArea = worldAreaOf(positions, matrixWorld);
  const vc = pos.count;
  const unwrappedSquare = (tpm: number): AtlasChartInput => {
    const side = Math.sqrt(Math.max(worldArea, 1e-4) / ITEM_CHART_FILL);
    return { key, widthM: side, heightM: side, texelsPerMetre: tpm };
  };

  if (kind === 'item') {
    const uv: LightmapChartUv = authoredUv && geometry.getAttribute('uv1') ? { uv: 'mesh' } : { uv: 'charts' };
    return { input: unwrappedSquare(ITEMS_TEXELS_PER_METRE), uv, worldArea, vc };
  }

  const tpm = lightmapClass === 'hidden' ? SHELL_HIDDEN_TEXELS_PER_METRE : SHELL_ROOM_TEXELS_PER_METRE;
  const surface = analyzeLightmapSurface(positions);
  if (surface.planar) {
    return {
      input: {
        key,
        widthM: surface.spanU * axisScale(surface.axisU, matrixWorld),
        heightM: surface.spanV * axisScale(surface.axisV, matrixWorld),
        texelsPerMetre: tpm,
      },
      uv: { uv: 'planar', axisU: surface.axisU, axisV: surface.axisV },
      worldArea,
      vc,
    };
  }
  // Non-planar shell meshes (a wall's reveals around several openings, profiled baseboards, corner blocks): the item
  // unwrapper, so parallel faces never share texels (architect B1).
  return { input: unwrappedSquare(tpm), uv: { uv: 'charts' }, worldArea, vc };
}

interface ReceiverProjection {
  uv1: Float32Array;
  /** True only for separate, automatically packed UV islands. Do not persist this bake hint. */
  stitchable: boolean;
}
/** Binder cache: normalised unwraps per source geometry and chart pixel size (instances of one product unwrap once). */
export type ReceiverUvCache = WeakMap<object, Map<string, ReceiverProjection>>;
export const createReceiverUvCache = (): ReceiverUvCache => new WeakMap();

function remap(normalised: Float32Array, chart: Pick<LightmapChart, 'u0' | 'v0' | 'u1' | 'v1'>): Float32Array {
  const out = new Float32Array(normalised.length);
  const du = chart.u1 - chart.u0;
  const dv = chart.v1 - chart.v0;
  for (let i = 0; i < normalised.length; i += 2) {
    out[i] = chart.u0 + normalised[i]! * du;
    out[i + 1] = chart.v0 + normalised[i + 1]! * dv;
  }
  return out;
}

/** Unit-square unwrap of `positions` at the chart's pixel size, the only form computed (baker and binder alike). */
function normalisedUnwrap(positions: ArrayLike<number>, pw: number, ph: number) {
  return unwrapLightmapCharts(positions, { u0: 0, v0: 0, u1: 1, v1: 1, pw, ph });
}

/** An authored uv1 rescaled from its own bounding box into the unit square. */
function normalisedAuthored(uv: ArrayLike<number>): Float32Array {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < uv.length; i += 2) {
    const u = uv[i]!;
    const v = uv[i + 1]!;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const su = maxU - minU > 1e-9 ? 1 / (maxU - minU) : 0;
  const sv = maxV - minV > 1e-9 ? 1 / (maxV - minV) : 0;
  const out = new Float32Array(uv.length);
  for (let i = 0; i < uv.length; i += 2) {
    out[i] = (uv[i]! - minU) * su;
    out[i + 1] = (uv[i + 1]! - minV) * sv;
  }
  return out;
}

/**
 * The receiver's `uv1` inside its chart. `geometry` is the cloned, non-indexed geometry; `chart` carries the uv mode the
 * baker recorded (absent = S7-03 box projection, v1 bakes). `cache` / `cacheKey` (the source geometry) let the binder reuse
 * unwraps; the result is identical with or without them.
 */
export function computeReceiverUv1(
  geometry: BufferGeometry,
  chart: LightmapChart,
  cache?: ReceiverUvCache,
  cacheKey?: object,
): Float32Array | null {
  return projectReceiver(geometry, chart, cache, cacheKey)?.uv1 ?? null;
}

export function projectReceiver(
  geometry: BufferGeometry,
  chart: LightmapChart,
  cache?: ReceiverUvCache,
  cacheKey?: object,
): ReceiverProjection | null {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count === 0) return null;
  const positions = pos.array as ArrayLike<number>;
  const mode = chart.uv ?? 'box';
  if (mode === 'planar' && chart.axisU && chart.axisV) {
    return { uv1: generatePlanarUv1(positions, chart, chart.axisU, chart.axisV), stitchable: false };
  }
  if (mode === 'charts' || mode === 'mesh') {
    const pw = Math.max(1, chart.pw ?? 64);
    const ph = Math.max(1, chart.ph ?? 64);
    const memoKey = `${mode}:${pw}x${ph}`;
    let normalised = cacheKey ? cache?.get(cacheKey)?.get(memoKey) : undefined;
    if (!normalised) {
      const authored = mode === 'mesh' ? geometry.getAttribute('uv1') : undefined;
      if (authored) normalised = { uv1: normalisedAuthored(authored.array as ArrayLike<number>), stitchable: false };
      else {
        const result = normalisedUnwrap(positions, pw, ph);
        // The baker alone needs this hint. Box fallback and the unwrapper's last 27
        // direction buckets can overlap. Never stitch these or authored lightmaps.
        normalised = {
          uv1: result.uv1,
          stitchable: mode === 'charts' && !result.fallback && result.chartCount > 1 && result.chartCount < MAX_UNWRAP_CHARTS - 27,
        };
      }
      if (cache && cacheKey) {
        let perGeometry = cache.get(cacheKey);
        if (!perGeometry) {
          perGeometry = new Map();
          cache.set(cacheKey, perGeometry);
        }
        perGeometry.set(memoKey, normalised);
      }
    }
    return { uv1: remap(normalised.uv1, chart), stitchable: normalised.stitchable };
  }
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const uv1 = generateBoxUv1(positions, geometry.getAttribute('normal')?.array as ArrayLike<number> | undefined, chart);
  return { uv1, stitchable: false };
}
