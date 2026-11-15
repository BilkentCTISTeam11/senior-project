/**
 * OC-10a part 9 (spec D6, D9): the images a revise call carries after the photos: one sheet of the six views of the version
 * the round starts from, and one image per marked point (the photo crop beside the render crop). Made in memory with
 * `sharp`, whose work runs in libuv's thread pool, off the event loop; never stored, never logged, dropped with the claim.
 *
 * A mark's rectangle is a share of the stored photo or of the render (D6) and is only ever used to cut that image: it is never
 * mapped to the model's millimetres. A crop is grown by `CROP_PAD` of its own size so the model sees what is around it.
 */
import { composeLook, cropPhoto, LOOK_CELL_PX, rendersSheet } from '@keyif/photo-model';
import sharp from 'sharp';
import type { MarkRect } from './correction';
import { PHOTO_MODEL_VIEWS, type PhotoModelView } from './storage-keys';

/** One point of the round as the images need it: its marks. */
export interface ImagePoint {
  photo: { index: number; rect: MarkRect } | null;
  render: { versionId: string; view: PhotoModelView; rect: MarkRect } | null;
}

export interface RoundImages {
  /** The six views of the base version on one JPEG; null when they could not all be read. */
  sheet: Buffer | null;
  /** One JPEG per point that marked something, with the point's position in the round. */
  looks: { point: number; image: Buffer }[];
}

const NEUTRAL = '#8a8a8a';
const edges = (rect: MarkRect) => ({ left: rect.x, top: rect.y, right: Math.min(1, rect.x + rect.w), bottom: Math.min(1, rect.y + rect.h) });

/** One crop alone, fitted into one cell (a point that marked only a photo or only a render). */
const single = (crop: Uint8Array): Promise<Buffer> =>
  sharp(crop).resize({ width: LOOK_CELL_PX, height: LOOK_CELL_PX, fit: 'contain', background: NEUTRAL }).flatten({ background: NEUTRAL }).jpeg({ quality: 90 }).toBuffer();

/**
 * The round's images. `renders` are the base version's six PNGs by view (null when they are not there); `frames` the set's
 * stored photos by number; `baseVersionId` the version a render mark must name (any other render mark is left out of its
 * image: the route refuses it, so only an old row can have one).
 */
export async function roundImages(input: {
  renders: Readonly<Record<PhotoModelView, Uint8Array>> | null;
  frames: readonly Uint8Array[];
  points: readonly ImagePoint[];
  baseVersionId: string;
}): Promise<RoundImages> {
  const sheet = input.renders && PHOTO_MODEL_VIEWS.every((view) => input.renders![view]) ? await rendersSheet(input.renders) : null;
  const looks: RoundImages['looks'] = [];
  for (const [point, mark] of input.points.entries()) {
    const photo = mark.photo ? input.frames[mark.photo.index] : undefined;
    const render = mark.render && mark.render.versionId === input.baseVersionId && input.renders ? input.renders[mark.render.view] : undefined;
    const photoCrop = photo && mark.photo ? (await cropPhoto(photo, edges(mark.photo.rect))).png : null;
    const renderCrop = render && mark.render ? (await cropPhoto(render, edges(mark.render.rect))).png : null;
    if (photoCrop && renderCrop) looks.push({ point, image: await composeLook(photoCrop, renderCrop) });
    else if (photoCrop ?? renderCrop) looks.push({ point, image: await single((photoCrop ?? renderCrop)!) });
  }
  return { sheet, looks };
}

/** The other images of a revise call in the order they are sent: the sheet first, then the looks. */
export const otherImagesOf = (images: RoundImages): Buffer[] => [...(images.sheet ? [images.sheet] : []), ...images.looks.map((look) => look.image)];
