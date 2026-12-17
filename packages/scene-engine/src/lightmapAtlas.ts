/**
 * S7-03 (Işık-3) + S7-05 (Işık-5): Deterministic, DOM/WebGPU-free UV2 lightmap atlas planner.
 * Shared by the WebGPU baker and the WebGL walkthrough binder (`apps/web`, desktop and the phone WebView) so both generate
 * byte-identical `uv1` lightmap coordinates for room shells and placed items.
 */

export interface AtlasChartInput {
  /** Deterministic key (e.g. `floor`, `ceiling`, `wall:0`, `item:<id>:mesh:0`). */
  key: string;
  /** Physical width and height in metres (used to allocate proportional texels). */
  widthM: number;
  heightM: number;
  /** S7-06b: this chart's own texel density (defaults to the plan's `targetTexelsPerMetre`); scaled together on overflow. */
  texelsPerMetre?: number;
}

export interface PackedAtlasChart {
  key: string;
  /** Pixel rectangle inside the atlas (excluding gutter). */
  px: number;
  py: number;
  pw: number;
  ph: number;
  /** Normalized UV1 rectangle in `[0, 1]` (inclusive of half-texel safety inside the pixel rect). */
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface LightmapAtlasPlan {
  width: number;
  height: number;
  texelsPerMetre: number;
  gutterPx: number;
  charts: PackedAtlasChart[];
}

export const DEFAULT_SHELL_TEXELS_PER_METRE = 28;
export const DEFAULT_ITEMS_TEXELS_PER_METRE = 10;
/** S7-06b: room-facing shell surfaces (floor, inner walls, ceiling, reveals, baseboards). */
export const SHELL_ROOM_TEXELS_PER_METRE = 84;
/** S7-06b: shell surfaces never seen from inside the room (outer walls, caps, slab bottoms and edges, roof rims). */
export const SHELL_HIDDEN_TEXELS_PER_METRE = 6;
/** LV-10: improve curved receivers at the existing 1024 item cap. Packing still scales to the device limit. */
export const ITEMS_TEXELS_PER_METRE = 72;
export const DEFAULT_GUTTER_PX = 2;
export const MIN_CHART_PX = 8;

function nextPow2(value: number): number {
  let p = 256;
  while (p < value) p *= 2;
  return p;
}

interface RawBox {
  key: string;
  w: number;
  h: number;
}

/**
 * Deterministic shelf-packing of integer pixel rectangles with `gutterPx` padding on all sides.
 * Sorts by `(height DESC, width DESC, key ASC)` so packing is independent of input order.
 */
function tryShelfPack(
  boxes: readonly RawBox[],
  atlasWidth: number,
  atlasHeight: number,
  gutterPx: number,
): PackedAtlasChart[] | null {
  const out: PackedAtlasChart[] = [];
  let cursorX = gutterPx;
  let cursorY = gutterPx;
  let shelfH = 0;

  for (const box of boxes) {
    if (box.w + 2 * gutterPx > atlasWidth || box.h + 2 * gutterPx > atlasHeight) {
      return null;
    }
    if (cursorX + box.w + gutterPx > atlasWidth) {
      cursorX = gutterPx;
      cursorY += shelfH + gutterPx;
      shelfH = 0;
    }
    if (cursorY + box.h + gutterPx > atlasHeight) {
      return null;
    }
    out.push({
      key: box.key,
      px: cursorX,
      py: cursorY,
      pw: box.w,
      ph: box.h,
      u0: cursorX / atlasWidth,
      v0: cursorY / atlasHeight,
      u1: (cursorX + box.w) / atlasWidth,
      v1: (cursorY + box.h) / atlasHeight,
    });
    cursorX += box.w + gutterPx;
    if (box.h > shelfH) shelfH = box.h;
  }
  return out;
}

/** The packer's box order: `(height DESC, width DESC, key ASC)`. */
const compareBoxes = (a: RawBox, b: RawBox): number => b.h - a.h || b.w - a.w || a.key.localeCompare(b.key);

/** Clamped power-of-two atlas cap of the planner (256..2048). */
const atlasCap = (maxResolution: number): number => Math.max(256, Math.min(2048, nextPow2(maxResolution)));

/**
 * S7-06b: every input keeps its own density (`texelsPerMetre`, default `target`); on overflow one factor scales them all,
 * so the classes keep their ratio. `tpm` is the density of an input at the default (`target`) rate. `sortedInputs` are
 * sorted by key; the boxes come back in the packer's order.
 */
function chartBoxesAt(
  sortedInputs: readonly AtlasChartInput[],
  target: number,
  tpm: number,
  maxRes: number,
  gutterPx: number,
): RawBox[] {
  return sortedInputs
    .map((item) => {
      const own = (item.texelsPerMetre ?? target) * (tpm / target);
      return {
        key: item.key,
        w: Math.max(MIN_CHART_PX, Math.min(maxRes - 2 * gutterPx, Math.round(Math.max(0.05, item.widthM) * own))),
        h: Math.max(MIN_CHART_PX, Math.min(maxRes - 2 * gutterPx, Math.round(Math.max(0.05, item.heightM) * own))),
      };
    })
    .sort(compareBoxes);
}

/**
 * Packs physical surfaces into a power-of-two square atlas `<= maxResolution`.
 * If the target texel density overflows `maxResolution`, uniformly scales texel density down via
 * binary search until every chart fits cleanly with zero overlaps and `gutterPx` borders.
 */
export function planLightmapAtlas(
  inputs: readonly AtlasChartInput[],
  options: { maxResolution: number; targetTexelsPerMetre: number; gutterPx?: number },
): LightmapAtlasPlan {
  const gutterPx = options.gutterPx ?? DEFAULT_GUTTER_PX;
  const maxRes = atlasCap(options.maxResolution);
  if (inputs.length === 0) {
    return { width: 256, height: 256, texelsPerMetre: options.targetTexelsPerMetre, gutterPx, charts: [] };
  }

  const sortedInputs = [...inputs].sort((a, b) => a.key.localeCompare(b.key));
  const target = options.targetTexelsPerMetre;
  const makeBoxes = (tpm: number): RawBox[] => chartBoxesAt(sortedInputs, target, tpm, maxRes, gutterPx);

  // Try fitting at target density in the smallest power-of-two size <= maxRes first.
  const targetBoxes = makeBoxes(target);
  for (let size = 256; size <= maxRes; size *= 2) {
    const packed = tryShelfPack(targetBoxes, size, size, gutterPx);
    if (packed) {
      return { width: size, height: size, texelsPerMetre: options.targetTexelsPerMetre, gutterPx, charts: packed };
    }
  }

  // Otherwise binary-search the highest texelsPerMetre that fits into maxRes x maxRes.
  let lo = 0.5;
  let hi = options.targetTexelsPerMetre;
  let bestTpm = lo;
  let bestCharts: PackedAtlasChart[] | null = null;

  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) / 2;
    const packed = tryShelfPack(makeBoxes(mid), maxRes, maxRes, gutterPx);
    if (packed) {
      bestTpm = mid;
      bestCharts = packed;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (!bestCharts) {
    // Extreme fallback: pack all charts at MIN_CHART_PX (guaranteed for up to ~10,000 charts at 1024).
    const minBoxes = sortedInputs.map((i) => ({ key: i.key, w: MIN_CHART_PX, h: MIN_CHART_PX }));
    bestCharts = tryShelfPack(minBoxes, maxRes, maxRes, gutterPx) ?? [];
    bestTpm = lo;
  }

  return { width: maxRes, height: maxRes, texelsPerMetre: bestTpm, gutterPx, charts: bestCharts };
}

/**
 * S7-07b (§8 B4): the shell atlas with a reserved block for the baked reflection probe (`3P × 2P` pixels, layout in the web
 * app's `probeCodec.ts`).
 *
 * - The block is a fixed-pixel box: density scaling never shrinks it.
 * - The atlas size is the no-probe plan's size: it never grows (512 → 1024) for the probe.
 * - Charts are packed at the no-probe plan's density; up to `PROBE_MAX_DENSITY_LOSS` of it may be given up so the block
 *   fits. Otherwise the next smaller face is tried (`probeFaceSizesFor`), then no probe (the no-probe plan is returned).
 * - The block sits inside a box padded by `PROBE_BLOCK_MARGIN_PX` on every side, packed like a chart (so the packer's
 *   gutter comes on top): no chart, and none of a chart's dilated texels (`encodeLightmap` dilates 4 px into empty
 *   texels), lands in the block. The block is written after the lightmap is encoded.
 */
export const PROBE_BLOCK_MARGIN_PX = 4;
/** B4: the most chart density the probe may cost (a share of the no-probe plan's density). */
export const PROBE_MAX_DENSITY_LOSS = 0.05;
/** Key of the reserved box inside the packer; never a chart key (chart keys are `shell:` / `item:` / test names). */
const PROBE_BOX_KEY = '\u0000probe-block';

/** B4: probe face sizes to try, best first, for an atlas of `atlasSize` pixels: 128 then 64 on 1024 and 2048, 64 on 512. */
export function probeFaceSizesFor(atlasSize: number): number[] {
  if (atlasSize >= 1024) return [128, 64];
  if (atlasSize >= 512) return [64];
  return [];
}

/** The probe block's top-left pixel and face size P inside the shell atlas. */
export interface ProbeBlockReservation {
  x: number;
  y: number;
  face: number;
}

export interface LightmapAtlasPlanWithProbe {
  /** The plan the bake uses: charts only (the block is not a chart). Equal to `base` when no probe was reserved. */
  plan: LightmapAtlasPlan;
  /** The block, or null when no face size fits. */
  probe: ProbeBlockReservation | null;
  /** The no-probe plan (same size as `plan`). */
  base: LightmapAtlasPlan;
  /** `1 − plan.texelsPerMetre / base.texelsPerMetre` (0 without a probe). */
  densityLoss: number;
}

export function planLightmapAtlasWithProbe(
  inputs: readonly AtlasChartInput[],
  options: {
    maxResolution: number;
    targetTexelsPerMetre: number;
    gutterPx?: number;
    maxDensityLoss?: number;
    marginPx?: number;
    /** Restricts the face sizes (e.g. `[]` when the room has no probe position); default `probeFaceSizesFor(size)`. */
    faceSizes?: readonly number[];
  },
): LightmapAtlasPlanWithProbe {
  const base = planLightmapAtlas(inputs, options);
  const none: LightmapAtlasPlanWithProbe = { plan: base, probe: null, base, densityLoss: 0 };
  if (inputs.length === 0 || base.charts.length === 0) return none;
  const gutterPx = base.gutterPx;
  const margin = Math.max(0, Math.ceil(options.marginPx ?? PROBE_BLOCK_MARGIN_PX));
  const maxLoss = Math.min(1, Math.max(0, options.maxDensityLoss ?? PROBE_MAX_DENSITY_LOSS));
  const size = base.width;
  const maxRes = atlasCap(options.maxResolution);
  const target = options.targetTexelsPerMetre;
  const d0 = base.texelsPerMetre;
  const sortedInputs = [...inputs].sort((a, b) => a.key.localeCompare(b.key));
  const allowed = probeFaceSizesFor(size).filter((f) => !options.faceSizes || options.faceSizes.includes(f));

  for (const face of allowed) {
    const box: RawBox = { key: PROBE_BOX_KEY, w: 3 * face + 2 * margin, h: 2 * face + 2 * margin };
    if (box.w + 2 * gutterPx > size || box.h + 2 * gutterPx > size) continue;
    const packAt = (tpm: number): PackedAtlasChart[] | null =>
      tryShelfPack([...chartBoxesAt(sortedInputs, target, tpm, maxRes, gutterPx), box].sort(compareBoxes), size, size, gutterPx);

    let tpm = d0;
    let packed = packAt(d0);
    if (!packed) {
      // Not at the no-probe density: the lowest allowed density must fit, then a binary search between the two.
      const lowest = d0 * (1 - maxLoss);
      packed = maxLoss > 0 ? packAt(lowest) : null;
      if (!packed) continue;
      tpm = lowest;
      let lo = lowest;
      let hi = d0;
      for (let iter = 0; iter < 12; iter++) {
        const mid = (lo + hi) / 2;
        const attempt = packAt(mid);
        if (attempt) {
          packed = attempt;
          tpm = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
    }
    const reserved = packed.find((c) => c.key === PROBE_BOX_KEY)!;
    const charts = packed.filter((c) => c.key !== PROBE_BOX_KEY);
    return {
      plan: { width: size, height: size, texelsPerMetre: tpm, gutterPx, charts },
      probe: { x: reserved.px + margin, y: reserved.py + margin, face },
      base,
      densityLoss: d0 > 0 ? 1 - tpm / d0 : 0,
    };
  }
  return none;
}

export function planShellAtlas(
  surfaces: readonly AtlasChartInput[],
  maxResolution = 1024,
): LightmapAtlasPlan {
  return planLightmapAtlas(surfaces, {
    maxResolution,
    targetTexelsPerMetre: DEFAULT_SHELL_TEXELS_PER_METRE,
    gutterPx: DEFAULT_GUTTER_PX,
  });
}

export function planItemsAtlas(
  items: readonly AtlasChartInput[],
  maxResolution = 512,
): LightmapAtlasPlan {
  return planLightmapAtlas(items, {
    maxResolution: Math.min(1024, maxResolution),
    targetTexelsPerMetre: DEFAULT_ITEMS_TEXELS_PER_METRE,
    gutterPx: DEFAULT_GUTTER_PX,
  });
}

/**
 * Generates deterministic 6-face box-projected `uv1` coordinates packed into a single chart rectangle `[u0, v0, u1, v1]`.
 * Divides the chart into a 3×2 tile grid (one tile per dominant axis ±X, ±Y, ±Z) so opposing faces never overlap in UV1 space.
 * Pure Float32Array math — no Three.js dependency, usable identically on web and mobile.
 */
export function generateBoxUv1(
  positions: ArrayLike<number>,
  normals: ArrayLike<number> | null | undefined,
  chart: Pick<PackedAtlasChart, 'u0' | 'v0' | 'u1' | 'v1'>,
): Float32Array {
  const vertexCount = Math.floor(positions.length / 3);
  const uv1 = new Float32Array(vertexCount * 2);
  if (vertexCount === 0) return uv1;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const spanX = Math.max(1e-4, maxX - minX);
  const spanY = Math.max(1e-4, maxY - minY);
  const spanZ = Math.max(1e-4, maxZ - minZ);
  const chartW = chart.u1 - chart.u0;
  const chartH = chart.v1 - chart.v0;
  // Small inner inset per tile (2%) to prevent cross-face bleeding between the 6 box tiles.
  const tilePad = 0.02;

  const projectVertex = (
    i: number,
    nx: number,
    ny: number,
    nz: number,
  ) => {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);

    let tileCol: number;
    let tileRow: number;
    let lu: number;
    let lv: number;

    if (ax >= ay && ax >= az) {
      tileCol = 0;
      tileRow = nx >= 0 ? 0 : 1;
      lu = (z - minZ) / spanZ;
      lv = (y - minY) / spanY;
    } else if (ay >= ax && ay >= az) {
      tileCol = 1;
      tileRow = ny >= 0 ? 0 : 1;
      lu = (x - minX) / spanX;
      lv = (z - minZ) / spanZ;
    } else {
      tileCol = 2;
      tileRow = nz >= 0 ? 0 : 1;
      lu = (x - minX) / spanX;
      lv = (y - minY) / spanY;
    }

    const clampedU = tilePad + Math.max(0, Math.min(1, lu)) * (1 - 2 * tilePad);
    const clampedV = tilePad + Math.max(0, Math.min(1, lv)) * (1 - 2 * tilePad);
    const normU = (tileCol + clampedU) / 3;
    const normV = (tileRow + clampedV) / 2;

    uv1[i * 2] = chart.u0 + normU * chartW;
    uv1[i * 2 + 1] = chart.v0 + normV * chartH;
  };

  // Assign box tiles per triangle (face normal) when vertexCount is a triangle list (multiple of 3),
  // preventing smooth-shaded vertices from straddling different tiles and smearing across the atlas.
  if (vertexCount >= 3 && vertexCount % 3 === 0) {
    for (let t = 0; t < vertexCount; t += 3) {
      const x0 = positions[t * 3]!;
      const y0 = positions[t * 3 + 1]!;
      const z0 = positions[t * 3 + 2]!;
      const e1x = positions[(t + 1) * 3]! - x0;
      const e1y = positions[(t + 1) * 3 + 1]! - y0;
      const e1z = positions[(t + 1) * 3 + 2]! - z0;
      const e2x = positions[(t + 2) * 3]! - x0;
      const e2y = positions[(t + 2) * 3 + 1]! - y0;
      const e2z = positions[(t + 2) * 3 + 2]! - z0;

      let fnx = e1y * e2z - e1z * e2y;
      let fny = e1z * e2x - e1x * e2z;
      let fnz = e1x * e2y - e1y * e2x;
      const lenSq = fnx * fnx + fny * fny + fnz * fnz;
      if (lenSq < 1e-12 && normals) {
        fnx = (normals[t * 3]! + normals[(t + 1) * 3]! + normals[(t + 2) * 3]!) / 3;
        fny = (normals[t * 3 + 1]! + normals[(t + 1) * 3 + 1]! + normals[(t + 2) * 3 + 1]!) / 3;
        fnz = (normals[t * 3 + 2]! + normals[(t + 1) * 3 + 2]! + normals[(t + 2) * 3 + 2]!) / 3;
      } else if (lenSq < 1e-12) {
        fnx = 0;
        fny = 1;
        fnz = 0;
      }

      projectVertex(t, fnx, fny, fnz);
      projectVertex(t + 1, fnx, fny, fnz);
      projectVertex(t + 2, fnx, fny, fnz);
    }
  } else {
    for (let i = 0; i < vertexCount; i++) {
      const nx = normals ? normals[i * 3]! : 0;
      const ny = normals ? normals[i * 3 + 1]! : 1;
      const nz = normals ? normals[i * 3 + 2]! : 0;
      projectVertex(i, nx, ny, nz);
    }
  }

  return uv1;
}

/**
 * Generates planar UV1 coordinates for a planar surface (floor, ceiling, wall) mapped into `chart`.
 * `axes` are two orthogonal unit vectors spanning the plane; `origin` is a reference point on the plane.
 */
export function generatePlanarUv1(
  positions: ArrayLike<number>,
  chart: Pick<PackedAtlasChart, 'u0' | 'v0' | 'u1' | 'v1'>,
  axisU: readonly [number, number, number],
  axisV: readonly [number, number, number],
): Float32Array {
  const vertexCount = Math.floor(positions.length / 3);
  const uv1 = new Float32Array(vertexCount * 2);
  if (vertexCount === 0) return uv1;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const rawU = new Float32Array(vertexCount);
  const rawV = new Float32Array(vertexCount);

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    const u = x * axisU[0] + y * axisU[1] + z * axisU[2];
    const v = x * axisV[0] + y * axisV[1] + z * axisV[2];
    rawU[i] = u;
    rawV[i] = v;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const spanU = Math.max(1e-4, maxU - minU);
  const spanV = Math.max(1e-4, maxV - minV);
  const chartW = chart.u1 - chart.u0;
  const chartH = chart.v1 - chart.v0;

  for (let i = 0; i < vertexCount; i++) {
    uv1[i * 2] = chart.u0 + ((rawU[i]! - minU) / spanU) * chartW;
    uv1[i * 2 + 1] = chart.v0 + ((rawV[i]! - minV) / spanV) * chartH;
  }

  return uv1;
}

export interface LightmapSurfaceAnalysis {
  /** True when every non-degenerate face normal is within `PLANAR_COS` of the area-weighted mean normal. */
  planar: boolean;
  /** Deterministic in-plane axes (see `planeAxes` in `lightmapUnwrap.ts`), valid when `planar`. */
  axisU: [number, number, number];
  axisV: [number, number, number];
  /** Extents along the axes in metres. */
  spanU: number;
  spanV: number;
  /** Total triangle area in m². */
  area: number;
}

/** S7-06b: faces this close to the mean normal count as one plane (≈ 2.6°). Decisions use only IEEE-exact operations
 * (+ − × ÷ sqrt), so the baker and a binder on another engine agree. */
export const PLANAR_COS = 0.999;

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;

/**
 * S7-06b: is a (world-space, non-indexed) shell mesh one plane, and on which axes? Planar shell meshes get a single planar
 * chart (`generatePlanarUv1`) instead of the 3 × 2 box grid, which used one tile = 1/6 of the chart for a flat wall.
 */
export function analyzeLightmapSurface(positions: ArrayLike<number>): LightmapSurfaceAnalysis {
  const triCount = Math.floor(positions.length / 9);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let area = 0;
  const normals: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const e1x = positions[o + 3]! - positions[o]!;
    const e1y = positions[o + 4]! - positions[o + 1]!;
    const e1z = positions[o + 5]! - positions[o + 2]!;
    const e2x = positions[o + 6]! - positions[o]!;
    const e2y = positions[o + 7]! - positions[o + 1]!;
    const e2z = positions[o + 8]! - positions[o + 2]!;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (len < 2e-12) continue;
    area += len / 2;
    sx += cx;
    sy += cy;
    sz += cz;
    normals.push(cx / len, cy / len, cz / len);
  }
  const ml = Math.sqrt(sx * sx + sy * sy + sz * sz);
  const none: LightmapSurfaceAnalysis = { planar: false, axisU: [1, 0, 0], axisV: [0, 1, 0], spanU: 0, spanV: 0, area };
  if (!(ml > 0) || normals.length === 0) return none;
  const n: [number, number, number] = [sx / ml, sy / ml, sz / ml];
  for (let i = 0; i < normals.length; i += 3) {
    if (normals[i]! * n[0] + normals[i + 1]! * n[1] + normals[i + 2]! * n[2] < PLANAR_COS) return none;
  }
  // Axes snapped to a 1e-6 grid after normalising (same rule as the item unwrapper's `planeAxes`).
  const ref: [number, number, number] = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
  let vx = ref[0] - d * n[0];
  let vy = ref[1] - d * n[1];
  let vz = ref[2] - d * n[2];
  const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  let ux = vy * n[2] - vz * n[1];
  let uy = vz * n[0] - vx * n[2];
  let uz = vx * n[1] - vy * n[0];
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const axisU: [number, number, number] = [round6(ux), round6(uy), round6(uz)];
  const axisV: [number, number, number] = [round6(vx), round6(vy), round6(vz)];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const vertexCount = triCount * 3;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    const u = x * axisU[0] + y * axisU[1] + z * axisU[2];
    const v = x * axisV[0] + y * axisV[1] + z * axisV[2];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  // Same normal is not enough: stacked parallel layers (a stepped floor merged into one mesh) would share texels. Every
  // vertex must also lie on one plane, within 1e-4 of the larger span (review S7-06 #2).
  let minW = Infinity;
  let maxW = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const w = positions[i * 3]! * n[0] + positions[i * 3 + 1]! * n[1] + positions[i * 3 + 2]! * n[2];
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }
  const spanU = maxU - minU;
  const spanV = maxV - minV;
  if (maxW - minW > Math.max(1e-5, 1e-4 * Math.max(spanU, spanV))) return { ...none, area };
  return { planar: true, axisU, axisV, spanU, spanV, area };
}
