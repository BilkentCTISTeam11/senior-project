import {
  CubeTexture,
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  RGBAFormat,
} from 'three';
import type { BakeProbeRecord } from './bake.api';
import { PROBE_FACE_MIN, probeBlockSize, probeDecodeTable, probeFaceOrigin } from './probeCodec';

/** S7-07b: reads `w × h` raw RGBA bytes at (x, y) of an image. Injected in tests (no canvas in jsdom). */
export type ProbeRegionReader = (image: unknown, x: number, y: number, w: number, h: number) => Promise<Uint8ClampedArray>;

/** The decoded probe of one bake: one cube per time of day (night may be the day cube at intensity 0). */
export interface LoadedBakeProbe {
  record: BakeProbeRecord;
  day: CubeTexture;
  night: CubeTexture;
  dayIntensity: number;
  nightIntensity: number;
}

const finite3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/** S7-07b: a manifest probe record the live view can use (shape, encoding, sizes); anything else means no probe. */
export function isUsableProbeRecord(record: BakeProbeRecord | undefined | null): record is BakeProbeRecord {
  if (!record || typeof record !== 'object') return false;
  const { x, y, face, position, box, encoding } = record;
  if (![x, y, face].every((n) => Number.isInteger(n) && n >= 0) || face < PROBE_FACE_MIN) return false;
  if (!finite3(position) || !box || !finite3(box.center) || !finite3(box.halfExtents)) return false;
  if (!box.halfExtents.every((h) => h > 0) || !(typeof box.yaw === 'number' && Number.isFinite(box.yaw))) return false;
  return Boolean(encoding && encoding.kind === 'log2' && encoding.c > 0 && encoding.hp > 0 && Number.isFinite(encoding.c) && Number.isFinite(encoding.hp));
}

/** Width and height of an image as the texture holds it (`naturalWidth` for an `<img>`). */
export function imageSize(image: unknown): { width: number; height: number } | null {
  const img = image as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number } | null;
  if (!img) return null;
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

/** S7-07b nit: the binder checks that the probe block lies inside the texture. */
export function probeBlockFits(record: BakeProbeRecord, image: unknown): boolean {
  const size = imageSize(image);
  if (!size) return false;
  const block = probeBlockSize(record.face);
  return record.x + block.width <= size.width && record.y + block.height <= size.height;
}

/**
 * S7-07b: the block's raw RGBA bytes (3P × 2P) to six HalfFloat RGBA faces of linear display radiance, in `CubeTexture`
 * order. Each face's rows are copied unchanged (layout in `probeCodec.ts`).
 */
export function decodeProbeFaces(block: Uint8ClampedArray | Uint8Array, face: number, encoding: { c: number; hp: number }): Uint16Array[] {
  const { width, height } = probeBlockSize(face);
  if (block.length < width * height * 4) throw new RangeError('probe block too small');
  const table = probeDecodeTable(encoding.c, encoding.hp);
  const halves = new Uint16Array(256);
  for (let b = 0; b < 256; b++) halves[b] = DataUtils.toHalfFloat(table[b]!);
  const one = DataUtils.toHalfFloat(1);
  const faces: Uint16Array[] = [];
  for (let f = 0; f < 6; f++) {
    const origin = probeFaceOrigin(f, face);
    const out = new Uint16Array(face * face * 4);
    for (let j = 0; j < face; j++) {
      for (let i = 0; i < face; i++) {
        const src = ((origin.y + j) * width + origin.x + i) * 4;
        const dst = (j * face + i) * 4;
        out[dst] = halves[block[src]!]!;
        out[dst + 1] = halves[block[src + 1]!]!;
        out[dst + 2] = halves[block[src + 2]!]!;
        out[dst + 3] = one;
      }
    }
    faces.push(out);
  }
  return faces;
}

/**
 * S7-07b (§8 S5): six HalfFloat faces to a `CubeTexture` of `DataTexture` images. Assigned to `envMap`, three's
 * `WebGLEnvironments` builds the PMREM (inside `compileAsync`, and again after a context restore).
 */
export function buildProbeCube(faces: readonly Uint16Array[], face: number): CubeTexture {
  const images = faces.map((data) => {
    const tex = new DataTexture(data, face, face, RGBAFormat, HalfFloatType);
    tex.flipY = false;
    return tex;
  });
  const cube = new CubeTexture(images);
  cube.format = RGBAFormat;
  cube.type = HalfFloatType;
  cube.colorSpace = LinearSRGBColorSpace;
  cube.flipY = false;
  cube.generateMipmaps = false;
  cube.minFilter = LinearFilter;
  cube.magFilter = LinearFilter;
  cube.name = 'baked-probe';
  cube.needsUpdate = true;
  return cube;
}

/** Browser reader: `createImageBitmap` crop with no colour conversion (nit), drawn into a 2D canvas and read back. */
export const readImageRegion: ProbeRegionReader = async (image, x, y, w, h) => {
  const bitmap = await createImageBitmap(image as ImageBitmapSource, x, y, w, h, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    type Ctx2d = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
    const domContext = (): Ctx2d | null =>
      typeof document === 'undefined'
        ? null
        : Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
    // Review: an OffscreenCanvas without a 2D context (older Safari) falls back to a DOM canvas.
    const offscreen =
      typeof OffscreenCanvas !== 'undefined'
        ? (new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | null)
        : null;
    const ctx: Ctx2d | null = offscreen ?? domContext();
    if (!ctx) throw new Error('2d context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  } finally {
    bitmap.close();
  }
};

/**
 * S7-07b (§8 B6, S7): decodes the manifest's probe from the loaded shell images. Returns null (the view falls back to no
 * probe) for an unusable record, a block outside either texture, or a failed read. A night with no lit fixture reuses the
 * day cube at intensity 0, so both modes keep one PMREM size and one program.
 */
export async function decodeBakeProbe(
  record: BakeProbeRecord | undefined,
  dayImage: unknown,
  nightImage: unknown,
  nightHasLitFixtures: boolean,
  read: ProbeRegionReader = readImageRegion,
): Promise<LoadedBakeProbe | null> {
  if (!isUsableProbeRecord(record)) return null;
  if (!probeBlockFits(record, dayImage) || (nightHasLitFixtures && !probeBlockFits(record, nightImage))) return null;
  const { width, height } = probeBlockSize(record.face);
  try {
    const dayBlock = await read(dayImage, record.x, record.y, width, height);
    const day = buildProbeCube(decodeProbeFaces(dayBlock, record.face, record.encoding), record.face);
    if (!nightHasLitFixtures) return { record, day, night: day, dayIntensity: 1, nightIntensity: 0 };
    // Review: any later failure (read, decode or cube build) gives the day cube back.
    try {
      const nightBlock = await read(nightImage, record.x, record.y, width, height);
      const night = buildProbeCube(decodeProbeFaces(nightBlock, record.face, record.encoding), record.face);
      return { record, day, night, dayIntensity: 1, nightIntensity: 1 };
    } catch (error) {
      day.dispose();
      throw error;
    }
  } catch {
    return null;
  }
}

/** Disposes the probe's cubes (once when night shares the day cube); three drops the PMREMs on the dispose event. */
export function disposeBakeProbe(probe: LoadedBakeProbe | null | undefined): void {
  if (!probe) return;
  probe.day.dispose();
  if (probe.night !== probe.day) probe.night.dispose();
}
