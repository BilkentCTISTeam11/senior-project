/**
 * OC-01 — a product folder → the images a model sees. Photos are turned upright, shrunk and stripped of metadata;
 * a video adds its sharpest frames. Spike tooling: it shells out to `sips` (HEIC on macOS) and `ffmpeg` (video).
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

const PHOTO = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const HEIC = new Set(['.heic', '.heif']);
const VIDEO = new Set(['.mp4', '.mov', '.m4v']);

export const productSpecSchema = z
  .object({
    name: z.string().min(1).max(200),
    category: z.string().min(1).max(100),
    /** Metres. */
    width: z.number().positive().max(10),
    depth: z.number().positive().max(10),
    height: z.number().positive().max(10),
    notes: z.string().max(1000).optional(),
    /** Extra measurements in metres, e.g. `{ "leg height": 0.12 }`. */
    measures: z.record(z.string().max(60), z.number().positive().max(10)).optional(),
  })
  .strict();
export type ProductSpec = z.infer<typeof productSpecSchema>;

export interface PreparedImage {
  file: string;
  /** Where it came from: a photo's file name, or `video@<seconds>`. */
  source: string;
  width: number;
  height: number;
}

export async function readProductSpec(productDir: string): Promise<ProductSpec> {
  return productSpecSchema.parse(JSON.parse(await readFile(join(productDir, 'spec.json'), 'utf8')));
}

/** Upright JPEG, at most `maxEdge` on its long side, without metadata. */
async function normalise(input: Buffer, maxEdge: number): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Variance of a Laplacian over a small greyscale copy: higher is sharper. */
export async function sharpness(image: Buffer): Promise<number> {
  const { data } = await sharp(image)
    .greyscale()
    .resize({ width: 320, height: 320, fit: 'inside' })
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], scale: 1, offset: 128 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let squares = 0;
  for (const value of data) {
    sum += value;
    squares += value * value;
  }
  const mean = sum / data.length;
  return squares / data.length - mean * mean;
}

/** From frames in time order, the sharpest of each of `count` equal stretches. */
export function pickSpread<T extends { score: number }>(frames: readonly T[], count: number): T[] {
  if (count <= 0 || frames.length === 0) return [];
  const picks = Math.min(count, frames.length);
  const out: T[] = [];
  for (let i = 0; i < picks; i++) {
    const slice = frames.slice(Math.floor((i * frames.length) / picks), Math.floor(((i + 1) * frames.length) / picks));
    out.push(slice.reduce((best, frame) => (frame.score > best.score ? frame : best)));
  }
  return out;
}

const FPS = 2;

async function videoFrames(video: string, count: number): Promise<{ data: Buffer; source: string }[]> {
  const dir = await mkdtemp(join(tmpdir(), 'photo-model-frames-'));
  try {
    await execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${FPS}`, '-q:v', '3', join(dir, '%05d.jpg')], {
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const names = (await readdir(dir)).filter((name) => name.endsWith('.jpg')).sort();
    const frames: { name: string; index: number; score: number }[] = [];
    for (const [index, name] of names.entries()) frames.push({ name, index, score: await sharpness(await readFile(join(dir, name))) });
    const chosen = pickSpread(frames, count);
    return Promise.all(chosen.map(async (frame) => ({ data: await readFile(join(dir, frame.name)), source: `video@${(frame.index / FPS).toFixed(1)}s` })));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function heicToJpeg(path: string): Promise<Buffer> {
  if (process.platform !== 'darwin') throw new Error(`HEIC needs macOS (sips): convert ${path} to JPEG first`);
  const dir = await mkdtemp(join(tmpdir(), 'photo-model-heic-'));
  try {
    const out = join(dir, 'photo.jpg');
    await execFileAsync('sips', ['-s', 'format', 'jpeg', path, '--out', out], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Writes `<productDir>/prepared/NN.jpg` and `index.json` from `photos/` (in name order) and an optional `video.*`.
 * Photos come first; video frames fill what is left of `max`.
 */
export async function prepareProduct(productDir: string, options: { maxEdge: number; max: number }): Promise<PreparedImage[]> {
  const photosDir = join(productDir, 'photos');
  const names = (await readdir(photosDir)).filter((name) => !name.startsWith('.')).sort();
  const inputs: { data: Buffer; source: string }[] = [];
  for (const name of names) {
    const extension = extname(name).toLowerCase();
    if (PHOTO.has(extension)) inputs.push({ data: await readFile(join(photosDir, name)), source: name });
    else if (HEIC.has(extension)) inputs.push({ data: await heicToJpeg(join(photosDir, name)), source: name });
  }
  const photos = inputs.slice(0, options.max);
  const video = (await readdir(productDir)).find((name) => name.startsWith('video.') && VIDEO.has(extname(name).toLowerCase()));
  if (video && photos.length < options.max) photos.push(...(await videoFrames(join(productDir, video), options.max - photos.length)));
  if (photos.length === 0) throw new Error(`No photos in ${photosDir}`);

  const outDir = join(productDir, 'prepared');
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const index: PreparedImage[] = [];
  for (const [i, photo] of photos.entries()) {
    const file = `${String(i).padStart(2, '0')}.jpg`;
    const image = await normalise(photo.data, options.maxEdge);
    await writeFile(join(outDir, file), image.data);
    index.push({ file, source: photo.source, width: image.width, height: image.height });
  }
  await writeFile(join(outDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  return index;
}

export async function readPrepared(productDir: string): Promise<{ index: PreparedImage[]; images: Buffer[] }> {
  const dir = join(productDir, 'prepared');
  const index = z
    .array(z.object({ file: z.string().regex(/^\d{2}\.jpg$/), source: z.string(), width: z.number(), height: z.number() }))
    .parse(JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')));
  return { index, images: await Promise.all(index.map((entry) => readFile(join(dir, entry.file)))) };
}
