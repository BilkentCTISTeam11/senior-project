import sharp, { type Sharp } from 'sharp';

/**
 * The one way an uploaded image of a project becomes a stored WebP (docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md): product photos and
 * the renders of a presentation. The format is read from the content, and one image is decoded at a time per process.
 */

/** The same as the other image inputs (ai/chat/visual-images.ts). */
export const MAX_IMAGE_PIXELS = 40_000_000;
/**
 * For a 16-bit image or an interlaced PNG: decoded whole, at up to 8 bytes a pixel and more than once. Phones and shops do not
 * make them at this size.
 */
const MAX_COMPLEX_PIXELS = 10_000_000;
/** An ordinary photo takes well under one second; the line behind a stuck one has to move on. */
const IMAGE_SECONDS = 10;

export interface ImageRules {
  formats: readonly ('jpeg' | 'png' | 'webp')[];
  maxPixels: number;
  /** The longest side of each WebP to make. */
  sides: readonly number[];
}
export interface PreparedImage {
  data: Buffer;
  width: number;
  height: number;
}
export type PhotoRefusal = 'INVALID_IMAGE' | 'PHOTO_TOO_COMPLEX';

/**
 * One WebP without metadata for each of `rules.sides`, in that order, or the reason the image is refused. The decoded format decides,
 * never the client's MIME type, and it is read before any pixel is processed, so an SVG or another format never reaches the pipeline.
 */
export async function prepareImage(source: Buffer, rules: ImageRules): Promise<PreparedImage[] | PhotoRefusal> {
  try {
    const options = { limitInputPixels: rules.maxPixels };
    const { format, depth, isProgressive, width, height } = await sharp(source, options).metadata();
    if (!rules.formats.some((f) => f === format)) return 'INVALID_IMAGE';
    const complex = depth !== 'uchar' || (format === 'png' && isProgressive);
    if (complex && width * height > MAX_COMPLEX_PIXELS) return 'PHOTO_TOO_COMPLEX';
    const decoded = fit(sharp(source, options).rotate(), Math.max(...rules.sides));
    if (rules.sides.length === 1) return [await toWebp(decoded)];
    // Several sides: the upload is decoded once, to the pixels of the largest one, and the others are made from those.
    const { data, info } = await decoded.raw().timeout({ seconds: IMAGE_SECONDS }).toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: info.channels };
    const files: PreparedImage[] = [];
    for (const side of rules.sides) files.push(await toWebp(fit(sharp(data, { raw }), side)));
    return files;
  } catch {
    return 'INVALID_IMAGE';
  } finally {
    forgetDecodedImages();
  }
}

const fit = (image: Sharp, side: number) => image.resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true });

async function toWebp(image: Sharp): Promise<PreparedImage> {
  const { data, info } = await image.webp({ quality: 85 }).timeout({ seconds: IMAGE_SECONDS }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Empties the libvips operation cache and puts its limits back. The cache keeps the last images, and does not count what libjpeg
 * holds for a progressive JPEG: a handful of photos near the pixel limit stay in memory (1 GB) although its own limit is 50 MB.
 */
function forgetDecodedImages(): void {
  const { memory, files, items } = sharp.cache();
  sharp.cache(false);
  sharp.cache({ memory: memory.max, files: files.max, items: items.max });
}

export class PhotoQueueFullError extends Error {}

/** Runs one image when its turn comes. */
export type ImageTurn = <T>(job: () => Promise<T>) => Promise<T>;

/**
 * One image at a time, in the order they ask. A request holds one place from its start to its end, however many images it has, and can
 * be refused only at its start: when `places` requests, or `perOwner` of the same owner, are in line, or, for a request with several
 * images, when `batches` of those are. A failed image does not stop the line.
 */
export function imageLine({ places, perOwner, batches }: { places: number; perOwner: number; batches: number }) {
  let last: Promise<unknown> = Promise.resolve();
  let running = 0;
  const owners: string[] = [];
  const turn: ImageTurn = (job) => {
    const mine = last.then(job);
    last = mine.catch(() => undefined);
    return mine;
  };
  const hold = async <T>(owner: string, work: () => Promise<T>): Promise<T> => {
    if (owners.length >= places || owners.filter((o) => o === owner).length >= perOwner) throw new PhotoQueueFullError();
    owners.push(owner);
    try {
      return await work();
    } finally {
      owners.splice(owners.indexOf(owner), 1);
    }
  };
  return {
    /** A request with one image. */
    run: <T>(owner: string, job: () => Promise<T>): Promise<T> => hold(owner, () => turn(job)),
    /** A request with several images: `work` asks for a turn for each, so other requests get theirs in between. */
    batch: async <T>(owner: string, work: (turn: ImageTurn) => Promise<T>): Promise<T> => {
      if (running >= batches) throw new PhotoQueueFullError();
      return hold(owner, async () => {
        running++;
        try {
          return await work(turn);
        } finally {
          running--;
        }
      });
    },
  };
}

/**
 * One per process: decoding a photo near the pixel limit takes a few hundred MB, and the API container has 1 GB. Each request in line
 * holds its upload in memory: at most 10 MB for a photo, at most 12 files of 10 MB for a presentation, so only two of those at a time.
 */
export const photoQueue = imageLine({ places: 8, perOwner: 2, batches: 2 });
