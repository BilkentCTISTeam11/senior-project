/**
 * OC-17 part A2 (spec §5.3, §17 item 22): the `zoom` tool and the overview photos, made in the API because the photos are
 * here (the worker never sees one). Nothing made here is stored: a zoom is re-cropped, and an overview re-encoded, from
 * the same stored set photo with the same fixed parameters every time it is sent, so the bytes are the same on every call
 * of a round (the cached prefix) and on a replay after a lost lease. `sharp` is pinned (`apps/api/package.json`); a
 * transcript keeps a crop's sha256 only to notice a miss, never to refuse.
 */
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { OVERVIEW_MARGIN_LEFT, OVERVIEW_MARGIN_TOP, OVERVIEW_RULER_PX, overviewScale, TEXT, ZOOM_GRID_PX, zoomText } from './agent-prompts';

/** The edge an overview photo is sent at (F0's overview size; `CALL_PHOTO_EDGES[1]`). */
export const AGENT_OVERVIEW_EDGE = 1024;
/** F0's zoom scale: a crop is shown at most 1400 px on its long side, and a small one is enlarged up to 3 times (to 700 px). */
export const ZOOM_MAX_SIDE = 1400;
export const ZOOM_ENLARGE_TO = 700;
export const ZOOM_MAX_ENLARGE = 3;
export const ZOOM_MIN_REGION_PX = 20;
export const ZOOM_JPEG_QUALITY = 80;

export interface PhotoSize { width: number; height: number }
export interface ZoomRegion { photo: number; x0: number; y0: number; x1: number; y1: number }

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * One stored photo as an overview: as stored when it is already that small, else scaled down. The same bytes for the same
 * input. With `rulers` (the agent's and the reviewer's overviews, OC-18 C1) the photo is drawn at `overviewScale` inside
 * white top and left margins that carry rulers in ORIGINAL photo pixels (a labelled tick and a faint guide line every
 * `OVERVIEW_RULER_PX`), so the image is still at most `edge` px on its long side when the photo is larger than that.
 */
export async function overviewPhoto(stored: Buffer, size: PhotoSize | undefined, edge = AGENT_OVERVIEW_EDGE, rulers = false): Promise<Buffer> {
  if (!rulers) {
    if (size && Math.max(size.width, size.height) <= edge) return stored;
    return sharp(stored).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  }
  let real = size;
  if (!real) {
    const meta = await sharp(stored).metadata();
    real = { width: meta.width ?? 0, height: meta.height ?? 0 };
  }
  const scale = overviewScale(real, edge);
  const w = Math.max(1, Math.round(real.width * scale)), h = Math.max(1, Math.round(real.height * scale));
  // Resized to raw pixels, so the photo is JPEG-encoded once, with its rulers.
  const photo = await sharp(stored).removeAlpha().resize({ width: w, height: h, fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return sharp(photo.data, { raw: { width: photo.info.width, height: photo.info.height, channels: photo.info.channels } })
    .extend({ top: OVERVIEW_MARGIN_TOP, left: OVERVIEW_MARGIN_LEFT, bottom: 0, right: 0, background: '#ffffff' })
    .composite([{ input: rulerSvg(real, scale, w, h), top: 0, left: 0 }])
    .jpeg({ quality: 85 }).toBuffer();
}

/** Seven-segment digits as lines (no font: the same pixels wherever the API runs). Segments a b c d e f g. */
const SEGMENTS: Record<string, string> = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
const DIGIT_W = 5;
const DIGIT_H = 9;
const DIGIT_STEP = 8;
function digitsSvg(text: string, x: number, y: number): string {
  const out: string[] = [];
  for (const [i, ch] of [...text].entries()) {
    const l = x + i * DIGIT_STEP, r = l + DIGIT_W, m = y + DIGIT_H / 2, b = y + DIGIT_H;
    const seg: Record<string, [number, number, number, number]> = { a: [l, y, r, y], b: [r, y, r, m], c: [r, m, r, b], d: [l, b, r, b], e: [l, m, l, b], f: [l, y, l, m], g: [l, m, r, m] };
    for (const name of SEGMENTS[ch] ?? '') {
      const [x1, y1, x2, y2] = seg[name]!;
      out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
    }
  }
  return out.join('');
}

/** The rulers of an overview (its margins included): ticks and labels in original pixels, faint guide lines over the photo. */
function rulerSvg(size: PhotoSize, scale: number, w: number, h: number): Buffer {
  const width = w + OVERVIEW_MARGIN_LEFT, height = h + OVERVIEW_MARGIN_TOP;
  const marks: string[] = [], guides: string[] = [];
  for (let v = 0; v <= size.width; v += OVERVIEW_RULER_PX) {
    const x = Math.round(OVERVIEW_MARGIN_LEFT + v * scale) + 0.5;
    marks.push(`<line x1="${x}" y1="${OVERVIEW_MARGIN_TOP - 7}" x2="${x}" y2="${OVERVIEW_MARGIN_TOP}"/>`, digitsSvg(String(v), Math.min(x + 2, width - String(v).length * DIGIT_STEP), 4));
    if (v > 0) guides.push(`<line x1="${x}" y1="${OVERVIEW_MARGIN_TOP}" x2="${x}" y2="${height}"/>`);
  }
  for (let v = 0; v <= size.height; v += OVERVIEW_RULER_PX) {
    const y = Math.round(OVERVIEW_MARGIN_TOP + v * scale) + 0.5;
    marks.push(`<line x1="${OVERVIEW_MARGIN_LEFT - 7}" y1="${y}" x2="${OVERVIEW_MARGIN_LEFT}" y2="${y}"/>`, digitsSvg(String(v), 3, Math.min(y + 2, height - DIGIT_H - 1)));
    if (v > 0) guides.push(`<line x1="${OVERVIEW_MARGIN_LEFT}" y1="${y}" x2="${width}" y2="${y}"/>`);
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" shape-rendering="crispEdges">`
    + `<g stroke="#ffff00" stroke-opacity="0.35" stroke-width="1">${guides.join('')}</g>`
    + `<g stroke="#000000" stroke-width="1.5" stroke-linecap="square">${marks.join('')}</g></svg>`, 'utf8');
}

/**
 * OC-18 C1: whether a region looks read off the overview's own pixels: it lies wholly inside the top-left area of the
 * overview's photo size, while the photo is drawn at most at 3/4 in its overview. Null when not; else the overview's size
 * and the factor (a hint for a zoom, a refusal once for a swatch: a real region in the top-left corner is possible).
 */
export function overviewFrameSuspect(region: { x1: number; y1: number }, size: PhotoSize, edge = AGENT_OVERVIEW_EDGE): { width: number; height: number; factor: number } | null {
  const scale = overviewScale(size, edge);
  if (scale > 0.75) return null;
  const width = Math.round(size.width * scale), height = Math.round(size.height * scale);
  if (region.x1 > width || region.y1 > height) return null;
  return { width, height, factor: Math.round((1 / scale) * 100) / 100 };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * A zoom's input as the model wrote it, read into a region of whole pixels inside the photo (F0 clamped the same way), or
 * the text the tool answers with. Never throws: a photo that is not in the set, a coordinate that is not a number and a
 * region under 20 px are answers to the model.
 */
export function parseZoomInput(input: unknown, photos: readonly PhotoSize[]): { region: ZoomRegion } | { error: string } {
  if (!isRecord(input) || !Number.isInteger(input.photo) || ![input.x0, input.y0, input.x1, input.y1].every(finite)) {
    return { error: 'zoom needs photo (an integer) and x0, y0, x1, y1 (numbers, original photo pixels).' };
  }
  const photo = input.photo as number;
  const size = photos[photo];
  if (photo < 0 || !size) return { error: `There is no photo ${photo}; the photos are 0 to ${photos.length - 1}.` };
  const x0 = Math.max(0, Math.trunc(input.x0 as number));
  const y0 = Math.max(0, Math.trunc(input.y0 as number));
  const x1 = Math.min(size.width, Math.trunc(input.x1 as number));
  const y1 = Math.min(size.height, Math.trunc(input.y1 as number));
  if (x1 - x0 < ZOOM_MIN_REGION_PX || y1 - y0 < ZOOM_MIN_REGION_PX) return { error: TEXT.zoomTooSmall };
  return { region: { photo, x0, y0, x1, y1 } };
}

/** The factor a crop is shown at. */
export function zoomScale(region: Pick<ZoomRegion, 'x0' | 'y0' | 'x1' | 'y1'>): number {
  const side = Math.max(region.x1 - region.x0, region.y1 - region.y0);
  return Math.min(1, ZOOM_MAX_SIDE / side) * Math.max(1, Math.min(ZOOM_MAX_ENLARGE, ZOOM_ENLARGE_TO / side));
}

/** The first multiple of `step` at or after `from` (a grid line's place in the photo). */
const firstLine = (from: number, step: number): number => from + ((((-from) % step) + step) % step);

/**
 * The grid of a zoom: where its lines are in the PHOTO (absolute multiples of 25 px, every fourth a bright one), and
 * where that is in the enlarged crop. Pure, so a test can hold a known pixel of a photo against the line drawn over it.
 */
export function zoomGrid(region: Pick<ZoomRegion, 'x0' | 'y0' | 'x1' | 'y1'>): {
  scale: number; width: number; height: number; first: { x: number; y: number };
  vertical: { photo: number; at: number; bright: boolean }[]; horizontal: { photo: number; at: number; bright: boolean }[];
} {
  const scale = zoomScale(region);
  const width = Math.max(1, Math.round((region.x1 - region.x0) * scale));
  const height = Math.max(1, Math.round((region.y1 - region.y0) * scale));
  const lines = (from: number, to: number): { photo: number; at: number; bright: boolean }[] => {
    const out = [];
    for (let photo = firstLine(from, ZOOM_GRID_PX); photo < to; photo += ZOOM_GRID_PX) {
      out.push({ photo, at: Math.round((photo - from) * scale * 100) / 100, bright: photo % (4 * ZOOM_GRID_PX) === 0 });
    }
    return out;
  };
  return {
    scale, width, height,
    first: { x: firstLine(region.x0, 4 * ZOOM_GRID_PX), y: firstLine(region.y0, 4 * ZOOM_GRID_PX) },
    vertical: lines(region.x0, region.x1), horizontal: lines(region.y0, region.y1),
  };
}

function gridSvg(grid: ReturnType<typeof zoomGrid>): Buffer {
  const line = (x1: number, y1: number, x2: number, y2: number, bright: boolean): string =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${bright ? '#ffff00' : '#00ffff'}" stroke-opacity="${bright ? '0.7' : '0.35'}" stroke-width="1"/>`;
  // Thin lines first, bright ones over them, as F0's two drawgrid passes.
  const all = [
    ...grid.vertical.map((entry) => ({ bright: entry.bright, svg: line(entry.at + 0.5, 0, entry.at + 0.5, grid.height, entry.bright) })),
    ...grid.horizontal.map((entry) => ({ bright: entry.bright, svg: line(0, entry.at + 0.5, grid.width, entry.at + 0.5, entry.bright) })),
  ].sort((a, b) => Number(a.bright) - Number(b.bright));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${grid.width}" height="${grid.height}" shape-rendering="crispEdges">${all.map((entry) => entry.svg).join('')}</svg>`, 'utf8');
}

export interface ZoomImage {
  jpeg: Buffer;
  sha256: string;
  text: string;
}

/**
 * The zoom itself: the region cut from the stored photo, enlarged by `zoomScale`, with the grid over it, as a JPEG of
 * fixed quality, and F0's line under it. Deterministic. Throws only when the stored photo cannot be read as an image or
 * is not the size the set says (the caller answers the model with an error, never the round with a fault).
 */
export async function zoomImage(stored: Buffer, size: PhotoSize, region: ZoomRegion): Promise<ZoomImage> {
  const grid = zoomGrid(region);
  const crop = await sharp(stored)
    .extract({ left: region.x0, top: region.y0, width: region.x1 - region.x0, height: region.y1 - region.y0 })
    .resize({ width: grid.width, height: grid.height, fit: 'fill', kernel: 'lanczos3' })
    .toBuffer();
  const jpeg = await sharp(crop).composite([{ input: gridSvg(grid), top: 0, left: 0 }]).jpeg({ quality: ZOOM_JPEG_QUALITY }).toBuffer();
  return { jpeg, sha256: sha256Hex(jpeg), text: zoomText(region, size, grid.first) };
}
