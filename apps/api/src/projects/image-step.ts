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
 * `source` is the image or the path of its file. One WebP without metadata for each of `rules.sides`, in that order, or the reason the image is refused. The decoded format decides,
 * never the client's MIME type, and it is read before any pixel is processed, so an SVG or another format never reaches the pipeline.
 */
export async function prepareImage(source: Buffer | string, rules: ImageRules): Promise<PreparedImage[] | PhotoRefusal> {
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
export class PreparationTooLongError extends Error {}

/** Runs one image when its turn comes. */
export type ImageTurn = <T>(job: () => Promise<T>) => Promise<T>;

export interface ImageLineLimits {
  /** Requests in line, and those of one owner. */
  places: number;
  perOwner: number;
  /** Requests with several images that may wait while another one prepares its images (one of each owner), and for how long. */
  waiting: number;
  waitMs: number;
  /** How long one request may prepare its images; asked before each image. */
  prepareMs: number;
}

/**
 * One image at a time, in the order they ask. A request holds one place from its start to its end, however many images it has: at most
 * `places` requests, `perOwner` of the same owner. Of the requests with several images one prepares at a time and the others wait. The
 * turn goes to the first waiting request of another owner, so the accounts take turns. A failed image does not stop the line.
 */
export function imageLine({ places, perOwner, waiting, waitMs, prepareMs }: ImageLineLimits) {
  let last: Promise<unknown> = Promise.resolve();
  const owners: string[] = [];
  let preparing = false;
  const queue: { owner: string; go: () => void }[] = [];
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
  /** Resolves when the request that prepares its images hands over; `preparing` then stands for this one. */
  const myTurn = async (owner: string, left?: AbortSignal): Promise<void> => {
    if (queue.length >= waiting || queue.some((w) => w.owner === owner)) throw new PhotoQueueFullError();
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        left?.removeEventListener('abort', onLeft);
      };
      const me = {
        owner,
        go: () => {
          stop();
          resolve();
        },
      };
      const leave = (reason: Error) => {
        stop();
        queue.splice(queue.indexOf(me), 1);
        reject(reason);
      };
      const onLeft = () => leave(left!.reason as Error);
      const timer = setTimeout(() => leave(new PhotoQueueFullError()), waitMs);
      left?.addEventListener('abort', onLeft);
      queue.push(me);
    });
  };
  const passOn = (owner: string): void => {
    const other = queue.findIndex((w) => w.owner !== owner);
    const [next] = queue.splice(Math.max(other, 0), 1);
    if (next) next.go();
    else preparing = false;
  };
  return {
    /** A request with one image. */
    run: <T>(owner: string, job: () => Promise<T>): Promise<T> => hold(owner, () => turn(job)),
    /**
     * A request with several images: `work` asks for a turn for each, so photos get theirs in between. `left` says that the client has
     * gone: the request then leaves the line with the signal's reason, at once while it waits, otherwise before its next image.
     */
    batch: <T>(owner: string, work: (turn: ImageTurn) => Promise<T>, left?: AbortSignal): Promise<T> =>
      hold(owner, async () => {
        left?.throwIfAborted();
        if (preparing) await myTurn(owner, left);
        preparing = true;
        const until = Date.now() + prepareMs;
        const inTime: ImageTurn = (job) =>
          turn(async () => {
            left?.throwIfAborted();
            if (Date.now() >= until) throw new PreparationTooLongError();
            return job();
          });
        try {
          return await work(inTime);
        } finally {
          passOn(owner);
        }
      }),
  };
}

/**
 * One per process. A photo in line is in memory (at most 10 MB); the renders of a presentation are on the disk (`PresentationUploads`),
 * so a publish can wait for its turn.
 */
export const photoQueue = imageLine({ places: 8, perOwner: 2, waiting: 2, waitMs: 30_000, prepareMs: 60_000 });
