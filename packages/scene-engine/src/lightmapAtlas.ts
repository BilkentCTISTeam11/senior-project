/**
 * S7-03 (Işık-3) + S7-05 (Işık-5): Deterministic, DOM/WebGPU-free UV2 lightmap atlas planner.
 * Shared between `apps/web` (WebGPU baker + WebGL walkthrough) and `apps/mobile` (iPhone walkthrough)
 * so both platforms generate byte-identical `uv1` lightmap coordinates for room shells and placed items.
 */

export interface AtlasChartInput {
  /** Deterministic key (e.g. `floor`, `ceiling`, `wall:0`, `item:<id>:mesh:0`). */
  key: string;
  /** Physical width and height in metres (used to allocate proportional texels). */
  widthM: number;
  heightM: number;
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
  const maxRes = Math.max(256, Math.min(2048, nextPow2(options.maxResolution)));
  if (inputs.length === 0) {
    return { width: 256, height: 256, texelsPerMetre: options.targetTexelsPerMetre, gutterPx, charts: [] };
  }

  const sortedInputs = [...inputs].sort((a, b) => a.key.localeCompare(b.key));
  const makeBoxes = (tpm: number): RawBox[] =>
    sortedInputs
      .map((item) => ({
        key: item.key,
        w: Math.max(MIN_CHART_PX, Math.min(maxRes - 2 * gutterPx, Math.round(Math.max(0.05, item.widthM) * tpm))),
        h: Math.max(MIN_CHART_PX, Math.min(maxRes - 2 * gutterPx, Math.round(Math.max(0.05, item.heightM) * tpm))),
      }))
      .sort((a, b) => b.h - a.h || b.w - a.w || a.key.localeCompare(b.key));

  // Try fitting at target density in the smallest power-of-two size <= maxRes first.
  const targetBoxes = makeBoxes(options.targetTexelsPerMetre);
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
