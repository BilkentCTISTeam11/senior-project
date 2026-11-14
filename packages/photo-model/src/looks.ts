/**
 * OC-01c step A: the fixed looks of a product. A look names a part worth a closer look: where it is in one photo and
 * which rectangle of the model's front, left side or back it corresponds to. They are written by a person and stored
 * beside the product, so whoever builds the model does not choose the referee's evidence.
 *
 * This file is the composing half (OC-10a part 1b): reading a list of looks, cutting a rectangle out of a photo, and
 * putting a photo crop beside a render of the same part as one image; and the sheet of the six overall renders. All
 * of it works on bytes in memory. Reading a product directory and writing the files is the worker's
 * (`apps/worker/src/photo-model/looks.ts`).
 */
import sharp from 'sharp';
import { z } from 'zod';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { ID_PATTERN, MAX_CLOSEUPS, regionProblem, regionSchema, repeatedId, type Closeup } from './closeups.js';
import { contactSheet } from './sheet.js';
import { VIEW_NAMES, type ViewName } from './views.js';

/** Each half of a composed look, and each render on the sheet, is fitted into a square of this size. */
export const LOOK_CELL_PX = 512;
/** Added around a look's rectangle in the photo, as a share of its own width and height. */
export const CROP_PAD = 0.15;
/** A rectangle narrower or lower than this share of the photo is a slip of the pen, not a look. */
const MIN_RECT = 0.01;
const NEUTRAL = '#8a8a8a';
const DIVIDER = '#1c1c1c';
const DIVIDER_PX = 4;

const unit = z.number().min(0).max(1);
const lookSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    /** Short English text: what the look shows. It is given to the referee as the image's label. */
    what: z.string().trim().min(1).max(160),
    /** Index into the product's photos (`prepared/index.json` in a product directory). */
    photo: z.number().int().min(0),
    /** The part in that prepared photo, 0..1 from its top-left corner. */
    rect: z.object({ left: unit, top: unit, right: unit, bottom: unit }).strict(),
    /** The same part on the model, in the draft's millimetres. */
    region: regionSchema,
  })
  .strict();
export type Look = z.infer<typeof lookSchema>;

/** Reads `looks.json`. Throws with the reason when it is not a list of at most eight usable looks. */
export function parseLooks(json: unknown, size: BlueprintSize, photoCount: number): Look[] {
  const parsed = z.array(lookSchema).max(MAX_CLOSEUPS).safeParse(json);
  if (!parsed.success) throw new Error(`Invalid looks: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')}`);
  const twice = repeatedId(parsed.data);
  if (twice !== null) throw new Error(`Invalid looks: the id "${twice}" is used twice`);
  for (const look of parsed.data) {
    const fail = (why: string) => new Error(`Invalid looks: "${look.id}": ${why}`);
    if (look.photo >= photoCount) throw fail(`photo ${look.photo} does not exist (${photoCount} prepared photos)`);
    if (look.rect.right - look.rect.left < MIN_RECT || look.rect.bottom - look.rect.top < MIN_RECT) throw fail('rect is empty or inside out');
    const problem = regionProblem(look.region, size);
    if (problem) throw fail(`region ${problem}`);
  }
  return parsed.data;
}

/** The close-up renders that the looks need: the `--closeups` list of `build` and `render`. */
export const closeupsOfLooks = (looks: readonly Look[]): Closeup[] => looks.map((look) => ({ id: look.id, ...look.region }));

export interface PixelRect { left: number; top: number; width: number; height: number }

/**
 * The pixels to cut from an upright image of `width` x `height` for a rectangle given in 0..1: the rectangle grown by
 * `pad` of its own size on every side, kept inside the image, never empty.
 */
export function cropRect(rect: Look['rect'], width: number, height: number, pad = CROP_PAD): PixelRect {
  const padX = (rect.right - rect.left) * pad;
  const padY = (rect.bottom - rect.top) * pad;
  const clamp = (value: number, high: number) => Math.max(0, Math.min(high, value));
  const left = clamp(Math.floor((rect.left - padX) * width), width - 1);
  const top = clamp(Math.floor((rect.top - padY) * height), height - 1);
  const right = clamp(Math.ceil((rect.right + padX) * width), width);
  const bottom = clamp(Math.ceil((rect.bottom + padY) * height), height);
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/** Cuts `rect` (0..1 of the upright image) out of a photo. The photo is turned upright first, then cut, as in `swatch.ts`. */
export async function cropPhoto(photo: Uint8Array, rect: Look['rect']): Promise<{ png: Buffer; crop: PixelRect; of: { width: number; height: number } }> {
  const upright = await sharp(photo).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = upright.info;
  const crop = cropRect(rect, width, height);
  const png = await sharp(upright.data, { raw: { width, height, channels } }).extract(crop).png().toBuffer();
  return { png, crop, of: { width, height } };
}

const cell = (image: Uint8Array) =>
  sharp(image).resize({ width: LOOK_CELL_PX, height: LOOK_CELL_PX, fit: 'contain', background: NEUTRAL }).flatten({ background: NEUTRAL }).png().toBuffer();

/** One look as one image: the photo crop on the left, the render close-up on the right, a thin divider between. No text. */
export async function composeLook(photoCrop: Uint8Array, closeup: Uint8Array): Promise<Buffer> {
  const divider = await sharp({ create: { width: DIVIDER_PX, height: LOOK_CELL_PX, channels: 3, background: DIVIDER } }).png().toBuffer();
  return sharp({ create: { width: LOOK_CELL_PX * 2, height: LOOK_CELL_PX, channels: 3, background: NEUTRAL } })
    .composite([
      { input: await cell(photoCrop), left: 0, top: 0 },
      { input: await cell(closeup), left: LOOK_CELL_PX, top: 0 },
      { input: divider, left: LOOK_CELL_PX - DIVIDER_PX / 2, top: 0 },
    ])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * The six overall renders as one sheet: three by two, in the order of `VIEW_NAMES`, without gaps (1536 x 1024 for
 * 512 px cells). A JPEG.
 */
export function rendersSheet(views: Readonly<Record<ViewName, Uint8Array>>): Promise<Buffer> {
  const row = VIEW_NAMES.map((view) => views[view]);
  return contactSheet([row.slice(0, 3), row.slice(3)], LOOK_CELL_PX, 0);
}
