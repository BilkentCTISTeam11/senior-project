/**
 * OC-01c step A: the fixed looks of a product, read from and written to a product directory. `<productDir>/looks.json`
 * names at most eight parts worth a closer look: where each is in one prepared photo and which rectangle of the
 * model's front, left side or back it corresponds to.
 *
 * `composeLooks` makes, per look, one image with the photo crop on the left and the model's close-up render of the
 * same part on the right, and one contact sheet of the six overall renders. The composing itself (reading the list,
 * cutting, putting side by side) is in `@keyif/photo-model` since OC-10a part 1b; this is the half that knows files.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { composeLook, cropPhoto, parseLooks, rendersSheet, type PixelRect } from '@keyif/photo-model';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { readPrepared, type PreparedImage } from './prepare.js';
import { VIEW_NAMES, type ViewName } from './render.js';

export { CROP_PAD, LOOK_CELL_PX, closeupsOfLooks, composeLook, cropRect, parseLooks, type Look, type PixelRect } from '@keyif/photo-model';

/** What sharp reads without help; a HEIC original was converted by `prepare`, so its prepared copy is used. */
const READABLE = new Set(['.jpg', '.jpeg', '.png', '.webp']);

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
  const views = Object.fromEntries(await Promise.all(VIEW_NAMES.map(async (view) => [view, await readFile(join(rendersDir, `${view}.png`))] as const))) as Record<ViewName, Buffer>;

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
  const sheet = await rendersSheet(views);
  await writeFile(join(outDir, result.sheet.file), sheet);
  result.sheet = { file: result.sheet.file, ...(await sized(sheet)) };
  return result;
}
