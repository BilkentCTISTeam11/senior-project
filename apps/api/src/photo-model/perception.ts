/**
 * OC-30 step 6 (`sc-5f`): product masks. The product's box per photo comes from the classifier's answer; the self-hosted service
 * (`apps/gpu-perception`, SAM 2.1) turns a box into a mask; code uses the mask to doubt a colour region and to crop the product.
 *
 *  - Nothing here is ever required: every failure is a closed code and the round goes on without masks (S6.5).
 *  - A mask is never stored: `work.perception` and the build report hold boxes, crop boxes, flags and numbers (D8).
 *  - A clean mask can still be the wrong object or half of the product (batch 1: beds without their bedding), so a mask only asks
 *    (`material-pick.ts`); the agent's second answer is believed.
 */
import sharp from 'sharp';
import { z } from 'zod';
import type { PhotoSize } from './agent-tools';
import type { PhotoMask } from './photo-mask';

export type PixelBox = [number, number, number, number];
/** One photo as the round keeps it. `box`: the classifier's, in stored pixels; the numbers are the service's. */
export interface PerceptionPhoto {
  photo: number;
  box: PixelBox;
  /** The classifier saw no second item that could be taken for the product, and the product is one connected thing. */
  single: boolean;
  /** Absent: no mask was made. */
  mask?: { crop: PixelBox; cut: boolean; ambiguous: boolean; confidence: number; pieces: number; stability: number; boxIou: number };
}
/** `REFUSED`: the service does not take this deployment's key. */
export type PerceptionOff = 'NOT_READY' | 'NO_BOXES' | 'INTERRUPTED' | 'UNAVAILABLE' | 'REFUSED' | 'SLOW';
export interface PerceptionWork {
  /** `asked`: boxes kept, masks being made (a claim that finds this died there). `on`: usable. `off`: not asked again in this round; before the tier is kept, only today's classifier call is made. */
  state: 'asked' | 'on' | 'off';
  code: PerceptionOff | null;
  photos: PerceptionPhoto[];
  /** The photos whose product crop the first message carries. */
  crops: number[];
  /** The materials the agent was asked about because of a mask: their regions are believed from then on. */
  told: string[];
}

/** The classifier's boxes are read on photos of this edge; one side under this many stored pixels is not a product. */
const BOX_MIN_PX = 16;
export const PERCEPTION_MAX_CROPS = 3;
/** A crop is sent when it shows the product at least this many times larger than the overview does. */
export const PERCEPTION_CROP_GAIN = 1.5;
/** The time all of a round's masks may take at once, and the readiness question before the classifier. */
export const PERCEPTION_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 2_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const boxOf = (value: unknown): PixelBox | null =>
  (Array.isArray(value) && value.length === 4 && value.every((side) => num(side, 0, 100_000)) && value[2]! > value[0]! && value[3]! > value[1]! ? (value as PixelBox) : null);

/**
 * The classifier's `boxes` in stored pixels. `shown`: the size each photo was sent at. An entry that does not read, names a
 * photo that was not shown or has no real area is left out; a photo named twice keeps its first.
 */
export function classifierBoxesOf(value: unknown, shown: ReadonlyMap<number, PhotoSize>, stored: readonly PhotoSize[]): PerceptionPhoto[] {
  if (!Array.isArray(value)) return [];
  const out: PerceptionPhoto[] = [];
  for (const raw of value.slice(0, 64)) {
    if (!isRecord(raw) || !Number.isInteger(raw.photo) || !Array.isArray(raw.box) || raw.box.length !== 4 || !raw.box.every((side) => typeof side === 'number' && Number.isFinite(side))) continue;
    const photo = raw.photo as number, seen = shown.get(photo), size = stored[photo];
    if (!seen || !size || !(size.width > 0) || !(size.height > 0) || out.some((entry) => entry.photo === photo)) continue;
    const sx = size.width / seen.width, sy = size.height / seen.height;
    const [a, b, c, d] = raw.box as number[];
    const box: PixelBox = [Math.max(0, Math.round(a! * sx)), Math.max(0, Math.round(b! * sy)), Math.min(size.width, Math.round(c! * sx)), Math.min(size.height, Math.round(d! * sy))];
    if (box[2] - box[0] < BOX_MIN_PX || box[3] - box[1] < BOX_MIN_PX) continue;
    out.push({ photo, box, single: raw.single === true });
  }
  return out.sort((x, y) => x.photo - y.photo);
}

/** Whether a photo's mask may doubt a region or make a crop. A mask that is cut by the frame is still right about what it shows. */
export const maskUsable = (photo: PerceptionPhoto): boolean => photo.single && photo.mask !== undefined && !photo.mask.ambiguous;

/** The photos whose crop is worth sending, in set order: usable, not a close-up, and clearly larger than in the overview. */
export function cropsWorthSending(photos: readonly PerceptionPhoto[], sizes: readonly PhotoSize[], closeUps: readonly number[], scaleOf: (size: PhotoSize) => number, zoomOf: (box: { x0: number; y0: number; x1: number; y1: number }) => number): number[] {
  return photos.filter((entry) => {
    const size = sizes[entry.photo];
    if (!size || !maskUsable(entry) || closeUps.includes(entry.photo)) return false;
    const [x0, y0, x1, y1] = entry.mask!.crop;
    return zoomOf({ x0, y0, x1, y1 }) / scaleOf(size) >= PERCEPTION_CROP_GAIN;
  }).slice(0, PERCEPTION_MAX_CROPS).map((entry) => entry.photo);
}

const OFF_CODES: readonly string[] = ['NOT_READY', 'NO_BOXES', 'INTERRUPTED', 'UNAVAILABLE', 'REFUSED', 'SLOW'] satisfies PerceptionOff[];

/** `work.perception` read back into closed shapes; one that does not read is off, never a round that fails. */
export function perceptionOf(value: unknown): PerceptionWork | null {
  if (value === undefined || value === null) return null;
  const off: PerceptionWork = { state: 'off', code: 'INTERRUPTED', photos: [], crops: [], told: [] };
  if (!isRecord(value) || !Array.isArray(value.photos) || (value.state !== 'asked' && value.state !== 'on' && value.state !== 'off')) return off;
  const photos = value.photos.slice(0, 64).flatMap((raw): PerceptionPhoto[] => {
    const box = isRecord(raw) ? boxOf(raw.box) : null;
    if (!isRecord(raw) || !box || !num(raw.photo, 0, 63) || !Number.isInteger(raw.photo)) return [];
    const crop = isRecord(raw.mask) ? boxOf(raw.mask.crop) : null;
    const mask = isRecord(raw.mask) && crop && num(raw.mask.confidence, 0, 1) && num(raw.mask.pieces, 0, 1e9) && num(raw.mask.stability, 0, 1) && num(raw.mask.boxIou, 0, 1)
      ? { crop, cut: raw.mask.cut === true, ambiguous: raw.mask.ambiguous !== false, confidence: raw.mask.confidence, pieces: raw.mask.pieces, stability: raw.mask.stability, boxIou: raw.mask.boxIou } : undefined;
    return [{ photo: raw.photo, box, single: raw.single === true, ...(mask ? { mask } : {}) }];
  });
  return {
    state: value.state, code: typeof value.code === 'string' && OFF_CODES.includes(value.code) ? value.code as PerceptionOff : null, photos,
    crops: Array.isArray(value.crops) ? value.crops.filter((photo): photo is number => num(photo, 0, 63) && Number.isInteger(photo)).slice(0, PERCEPTION_MAX_CROPS) : [],
    told: Array.isArray(value.told) ? value.told.filter((name): name is string => typeof name === 'string' && name.length <= 64).slice(0, 64) : [],
  };
}

// ----------------------------------------------------------------------------------------------------------- the service

const side = z.number().finite().min(0).max(100_000);
const answerShape = z.object({
  width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), mask_png_b64: z.string().min(1).max(20_000_000), crop_box: z.tuple([side, side, side, side]),
  quality: z.object({ confidence: z.number().min(0).max(1), pieces: z.number().int().min(0), stability: z.number().min(0).max(1), box_iou: z.number().min(0).max(1) }),
  flags: z.object({ cut: z.boolean(), ambiguous: z.boolean() }),
});

export interface PerceptionResult { numbers: NonNullable<PerceptionPhoto['mask']>; mask: PhotoMask }
export interface PerceptionClient {
  /** Whether the service answers now and can load its model. Never throws. */
  ready(): Promise<boolean>;
  /**
   * The masks of these photos, one request after another within `PERCEPTION_TIMEOUT_MS` for all. The masks that came are kept;
   * `failed` says why the rest did not (a photo the service refused, 422, is only left out). Never throws.
   */
  masks(photos: readonly { photo: number; image: Uint8Array; box: PixelBox; size: PhotoSize }[]): Promise<{ results: PerceptionResult[]; failed: 'UNAVAILABLE' | 'REFUSED' | 'SLOW' | null }>;
}

export interface PerceptionClientOptions { url: string; key: string; signal: AbortSignal; timeoutMs?: number }

/** The client of `apps/gpu-perception` (POST /v1/mask). A private address: nothing is followed to another host. */
export function httpPerceptionClient(options: PerceptionClientOptions): PerceptionClient {
  const base = options.url.replace(/\/+$/, '');
  return {
    async ready() {
      try {
        const res = await fetch(`${base}/health`, { redirect: 'error', signal: AbortSignal.any([options.signal, AbortSignal.timeout(READY_TIMEOUT_MS)]) });
        const body: unknown = await res.json();
        return res.ok && isRecord(body) && body.ok === true;
      } catch {
        return false;
      }
    },
    async masks(photos) {
      const results: PerceptionResult[] = [];
      const limit = options.timeoutMs ?? PERCEPTION_TIMEOUT_MS;
      const started = Date.now();
      const deadline = AbortSignal.timeout(limit);
      for (const entry of photos) {
        const left = limit - (Date.now() - started);
        if (left < 1 || deadline.aborted) return { results, failed: 'SLOW' };
        try {
          const res = await fetch(`${base}/v1/mask`, {
            method: 'POST', redirect: 'error', signal: AbortSignal.any([options.signal, deadline]),
            headers: { 'Content-Type': 'application/json', Authorization: `Key ${options.key}` },
            body: JSON.stringify({ image_b64: Buffer.from(entry.image.buffer, entry.image.byteOffset, entry.image.byteLength).toString('base64'), box: entry.box, timeout_ms: Math.max(1, Math.floor(left)) }),
          });
          if (res.status === 422) { await res.body?.cancel(); continue; }
          if (!res.ok) return { results, failed: res.status === 401 ? 'REFUSED' : 'UNAVAILABLE' };
          const result = await readAnswer(await res.json(), entry);
          if (result) results.push(result);
        } catch {
          return { results, failed: deadline.aborted ? 'SLOW' : 'UNAVAILABLE' };
        }
      }
      return { results, failed: null };
    },
  };
}

/** One answer, or null when it is not a mask of this photo (another size, an image that does not decode). */
async function readAnswer(value: unknown, entry: { photo: number; size: PhotoSize }): Promise<PerceptionResult | null> {
  const parsed = answerShape.safeParse(value);
  if (!parsed.success || parsed.data.width !== entry.size.width || parsed.data.height !== entry.size.height) return null;
  const { width, height, quality, flags } = parsed.data;
  const crop = parsed.data.crop_box.map(Math.round) as PixelBox;
  if (crop[2] > width || crop[3] > height || crop[2] - crop[0] < BOX_MIN_PX || crop[3] - crop[1] < BOX_MIN_PX) return null;
  try {
    const { data, info } = await sharp(Buffer.from(parsed.data.mask_png_b64, 'base64'), { limitInputPixels: 8192 * 8192 }).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
    if (info.width !== width || info.height !== height) return null;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * info.channels]! >= 128 ? 1 : 0;
    return {
      numbers: { crop, cut: flags.cut, ambiguous: flags.ambiguous, confidence: quality.confidence, pieces: quality.pieces, stability: quality.stability, boxIou: quality.box_iou },
      mask: { photo: entry.photo, width, height, data: mask },
    };
  } catch {
    return null;
  }
}
