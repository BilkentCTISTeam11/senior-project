/**
 * OC-01c step A: the fixed looks of a product. `<productDir>/looks.json` names at most eight parts worth a closer look:
 * where each is in one prepared photo and which rectangle of the model's front, left side or back it corresponds to. They are written by
 * a person and stored beside the product, so whoever builds the model does not choose the referee's evidence.
 *
 * `composeLooks` makes, per look, one image with the photo crop on the left and the model's close-up render of the
 * same part on the right, and one contact sheet of the six overall renders.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { ID_PATTERN, MAX_CLOSEUPS, regionProblem, regionSchema, repeatedId, type Closeup } from './closeups.js';
import { readPrepared, type PreparedImage } from './prepare.js';
import { VIEW_NAMES } from './render.js';
import { contactSheet } from './sheet.js';

/** Each half of a composed look, and each render on the sheet, is fitted into a square of this size. */
export const LOOK_CELL_PX = 512;
/** Added around a look's rectangle in the photo, as a share of its own width and height. */
export const CROP_PAD = 0.15;
/** A rectangle narrower or lower than this share of the photo is a slip of the pen, not a look. */
const MIN_RECT = 0.01;
const NEUTRAL = '#8a8a8a';
const DIVIDER = '#1c1c1c';
const DIVIDER_PX = 4;
/** What sharp reads without help; a HEIC original was converted by `prepare`, so its prepared copy is used. */
const READABLE = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const unit = z.number().min(0).max(1);
const lookSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    /** Short English text: what the look shows. It is given to the referee as the image's label. */
    what: z.string().trim().min(1).max(160),
    /** Index into `prepared/index.json`. */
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

/**
 * Where a look's crop comes from: the original in `photos/` that the prepared photo was made from, when it is a file
 * sharp can read and it is still there (it has more pixels than the prepared copy); otherwise the prepared copy. A
 * video frame (`video@12.0s`) has no original, and a source that is not a plain file name is never followed.
 */
export function cropSource(entry: Pick<PreparedImage, 'file' | 'source'>, hasOriginal: (name: string) => boolean): { from: 'original' | 'prepared'; name: string } {
  const plain = entry.source !== '' && entry.source === basename(entry.source) && !entry.source.startsWith('.') && !entry.source.includes('\\');
  if (plain && READABLE.has(extname(entry.source).toLowerCase()) && hasOriginal(entry.source)) return { from: 'original', name: entry.source };
  return { from: 'prepared', name: entry.file };
}

/** Cuts `rect` (0..1 of the upright image) out of a photo. The photo is turned upright first, then cut, as in `swatch.ts`. */
async function cropPhoto(photo: Buffer, rect: Look['rect']): Promise<{ png: Buffer; crop: PixelRect; of: { width: number; height: number } }> {
  const upright = await sharp(photo).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = upright.info;
  const crop = cropRect(rect, width, height);
  const png = await sharp(upright.data, { raw: { width, height, channels } }).extract(crop).png().toBuffer();
  return { png, crop, of: { width, height } };
}

const cell = (image: Buffer) =>
  sharp(image).resize({ width: LOOK_CELL_PX, height: LOOK_CELL_PX, fit: 'contain', background: NEUTRAL }).flatten({ background: NEUTRAL }).png().toBuffer();

/** One look as one image: the photo crop on the left, the render close-up on the right, a thin divider between. No text. */
export async function composeLook(photoCrop: Buffer, closeup: Buffer): Promise<Buffer> {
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

export interface LooksResult {
  looks: { id: string; what: string; file: string; source: 'original' | 'prepared'; sourceFile: string; crop: PixelRect; of: { width: number; height: number }; width: number; height: number; bytes: number }[];
  sheet: { file: string; width: number; height: number; bytes: number };
}

const sized = async (jpeg: Buffer) => {
  const meta = await sharp(jpeg).metadata();
  return { width: meta.width, height: meta.height, bytes: jpeg.length };
};

/**
 * Writes `look-<id>.jpg` for every look of the product and `sheet-renders.jpg` into `outDir`. `rendersDir` holds the
 * six overall renders and one `closeup-<id>.png` per look, as `build --closeups` or `render --closeups` wrote them.
 */
export async function composeLooks(productDir: string, rendersDir: string, outDir: string, size: BlueprintSize): Promise<LooksResult> {
  const { index } = await readPrepared(productDir);
  const looks = parseLooks(JSON.parse(await readFile(join(productDir, 'looks.json'), 'utf8')), size, index.length);
  // Everything is read before anything is written: a missing render must not leave half a set behind.
  const closeups = new Map<string, Buffer>();
  for (const look of looks) {
    const path = join(rendersDir, `closeup-${look.id}.png`);
    if (!existsSync(path)) throw new Error(`No close-up render for the look "${look.id}" (${path}): render with --closeups first`);
    closeups.set(look.id, await readFile(path));
  }
  const views = await Promise.all(VIEW_NAMES.map((view) => readFile(join(rendersDir, `${view}.png`))));

  await mkdir(outDir, { recursive: true });
  const result: LooksResult = { looks: [], sheet: { file: 'sheet-renders.jpg', width: 0, height: 0, bytes: 0 } };
  for (const look of looks) {
    const entry = index[look.photo]!;
    const source = cropSource(entry, (name) => existsSync(join(productDir, 'photos', name)));
    const photo = await readFile(source.from === 'original' ? join(productDir, 'photos', source.name) : join(productDir, 'prepared', source.name));
    const { png, crop, of } = await cropPhoto(photo, look.rect);
    const jpeg = await composeLook(png, closeups.get(look.id)!);
    const file = `look-${look.id}.jpg`;
    await writeFile(join(outDir, file), jpeg);
    result.looks.push({ id: look.id, what: look.what, file, source: source.from, sourceFile: source.name, crop, of, ...(await sized(jpeg)) });
  }
  // Three by two, in the order of VIEW_NAMES, without gaps: 1536 x 1024 for 512 px cells.
  const sheet = await contactSheet([views.slice(0, 3), views.slice(3)], LOOK_CELL_PX, 0);
  await writeFile(join(outDir, result.sheet.file), sheet);
  result.sheet = { file: result.sheet.file, ...(await sized(sheet)) };
  return result;
}
