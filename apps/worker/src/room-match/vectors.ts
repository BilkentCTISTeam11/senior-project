import sharp from 'sharp';
import type { MatchDb } from './db.js';

/** The embedding space of the matcher (spec §3.4): SigLIP 2 base, 768-d. A new model gets its own `model` key and its own index. */
export const VECTOR_DIM = 768;
export const SIGLIP2_BASE_MODEL = 'siglip2-base';

/**
 * Turns one catalogue image into a vector. The runtime is decided by the P0 spike (ONNX Runtime in the matcher, or a Python sidecar); P1a
 * ships only this interface, so the table, the CLI and the SQL are ready and tested without a model dependency.
 */
export interface ImageEmbedder {
  readonly model: string;
  /** The model revision the vectors belong to (a git sha of the weights): part of the key, so a new revision is new rows. */
  readonly revision: string;
  embed(image: Buffer): Promise<Float32Array>;
}
/**
 * Registered embedders for the backfill CLI. `siglip2-onnx` is the matcher's own runtime (P0 go: ONNX Runtime fp32, parity measured): it reads
 * ROOM_MATCH_EMBEDDER_MODEL and ROOM_MATCH_EMBEDDER_SHA256 and is imported lazily so the CLI's other commands never load the native module.
 */
export const EMBEDDERS: Record<string, () => Promise<ImageEmbedder>> = {
  'siglip2-onnx': async () => {
    const modelPath = process.env.ROOM_MATCH_EMBEDDER_MODEL?.trim();
    const sha256 = process.env.ROOM_MATCH_EMBEDDER_SHA256?.trim();
    if (!modelPath || !sha256) throw new Error('siglip2-onnx needs ROOM_MATCH_EMBEDDER_MODEL and ROOM_MATCH_EMBEDDER_SHA256');
    return (await import('./onnx-embedder.js')).createOnnxEmbedder({ modelPath, sha256 });
  },
};

// ───────────────────────────── colour ─────────────────────────────

const srgbToLinear = (c: number): number => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
/** sRGB (0-255) to CIE L*a*b* (D65, 2 degrees). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * The dominant colour of a product photo as Lab. A baseline: sharp's histogram-bucket `dominant`, on a 64 px copy with the alpha flattened
 * to white (catalogue photos are mostly on a white background, so a transparent background must not read as black). P1b may recompute the
 * column with the reference method of tools/m9-match; the column is `lab real[3]`, nullable, and the backfill is idempotent per revision.
 */
export async function dominantLab(image: Buffer): Promise<[number, number, number]> {
  await assertRasterImage(image);
  // `stats()` reads the pipeline's input, not its output, so the flattened small copy is rendered first.
  const small = await sharp(image, { limitInputPixels: 50_000_000 }).flatten({ background: '#ffffff' }).resize(64, 64, { fit: 'inside' }).png().toBuffer();
  const { dominant } = await sharp(small).stats();
  return rgbToLab(dominant.r, dominant.g, dominant.b);
}

/** Catalogue photos are JPEG, PNG or WebP. libvips would also open SVG, TIFF, GIF or PDF-like input: refused before any decode. */
export async function assertRasterImage(image: Buffer): Promise<void> {
  const { format } = await sharp(image, { limitInputPixels: 50_000_000, failOn: 'error' }).metadata();
  if (format !== 'jpeg' && format !== 'png' && format !== 'webp') throw new Error('image format is not allowed');
}

// ───────────────────────────── rows ─────────────────────────────

export interface PendingImage { id: string; url: string; product_id: string }

/**
 * Catalogue images that still need a vector for (model, revision): images of ACTIVE OBJECT products that have a current VALIDATED GLB
 * (the products the matcher can propose, spec §3.4), oldest first.
 */
export async function pendingImages(db: MatchDb, model: string, revision: string, limit: number): Promise<PendingImage[]> {
  return (await db.query<PendingImage>(
    `SELECT pi.id, pi.url, pi.product_id
     FROM product_images pi
     JOIN products p ON p.id = pi.product_id AND p.status = 'ACTIVE' AND p.kind = 'OBJECT'
     WHERE EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED')
       AND NOT EXISTS (SELECT 1 FROM product_image_vectors v WHERE v.image_id = pi.id AND v.model = $1 AND v.revision = $2)
     ORDER BY pi.created_at, pi.id LIMIT $3`,
    [model, revision, limit],
  )).rows;
}

export async function countPending(db: MatchDb, model: string, revision: string): Promise<{ pending: number; total: number }> {
  const r = (await db.query<{ pending: string; total: string }>(
    `SELECT count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM product_image_vectors v WHERE v.image_id = pi.id AND v.model = $1 AND v.revision = $2)) AS pending,
            count(*) AS total
     FROM product_images pi
     JOIN products p ON p.id = pi.product_id AND p.status = 'ACTIVE' AND p.kind = 'OBJECT'
     WHERE EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED')`,
    [model, revision],
  )).rows[0]!;
  return { pending: Number(r.pending), total: Number(r.total) };
}

const vectorLiteral = (vec: ArrayLike<number>): string => {
  if (vec.length !== VECTOR_DIM) throw new Error(`a vector must have ${VECTOR_DIM} components, got ${vec.length}`);
  for (let i = 0; i < vec.length; i++) if (!Number.isFinite(vec[i]!)) throw new Error('a vector component is not a finite number');
  return `[${Array.from(vec).join(',')}]`;
};

/** Writes one vector; an existing (image, model, revision) row is left as it is. Returns whether a row was written. */
export async function insertVector(
  db: MatchDb,
  row: { imageId: string; model: string; revision: string; vec: ArrayLike<number>; lab?: readonly number[] | null },
): Promise<boolean> {
  if (row.lab && (row.lab.length !== 3 || row.lab.some((n) => !Number.isFinite(n)))) throw new Error('lab must be three finite numbers');
  const r = await db.query(
    `INSERT INTO product_image_vectors (image_id, model, revision, vec, lab) VALUES ($1, $2, $3, $4::vector, $5::real[])
     ON CONFLICT (image_id, model, revision) DO NOTHING`,
    [row.imageId, row.model, row.revision, vectorLiteral(row.vec), row.lab ? `{${row.lab.join(',')}}` : null],
  );
  return (r.rowCount ?? 0) > 0;
}

// ───────────────────────────── image fetch ─────────────────────────────

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/** True only for an http(s) URL on exactly the origin of the public asset URL: the CLI never follows a stored URL to another host. */
export function isPublicAssetUrl(url: string, assetPublicUrl: string): boolean {
  try {
    const u = new URL(url);
    const base = new URL(assetPublicUrl);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === base.origin && !u.username && !u.password;
  } catch {
    return false;
  }
}

type Fetch = (url: string, init: { redirect: 'error'; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>;

/** One public catalogue image: same-origin only, no redirects, a size cap and a timeout. */
export async function fetchPublicImage(url: string, assetPublicUrl: string, doFetch: Fetch = fetch as unknown as Fetch): Promise<Buffer> {
  if (!isPublicAssetUrl(url, assetPublicUrl)) throw new Error('image URL is not on the public asset origin');
  const res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`image fetch failed with status ${res.status}`);
  if (Number(res.headers.get('content-length') ?? 0) > IMAGE_MAX_BYTES) throw new Error('image is too large');
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > IMAGE_MAX_BYTES) throw new Error('image is too large');
  return body;
}

export interface BackfillResult { written: number; failed: number; skipped: number }

/**
 * Embeds up to `limit` pending images. A failed image (fetch, decode, embed) is counted and skipped, never fatal; it is tried again by the
 * next run. `signal` stops between images. No log line carries a URL or an id beyond counts.
 */
export async function backfill(
  db: MatchDb,
  embedder: ImageEmbedder,
  opts: { limit: number; assetPublicUrl: string; fetchImage?: (url: string) => Promise<Buffer>; signal?: AbortSignal; onProgress?: (r: BackfillResult) => void },
): Promise<BackfillResult> {
  const result: BackfillResult = { written: 0, failed: 0, skipped: 0 };
  const fetchImage = opts.fetchImage ?? ((url: string) => fetchPublicImage(url, opts.assetPublicUrl));
  const batch = await pendingImages(db, embedder.model, embedder.revision, opts.limit);
  for (const image of batch) {
    if (opts.signal?.aborted) break;
    try {
      const bytes = await fetchImage(image.url);
      await assertRasterImage(bytes); // before the embedder decodes it too
      const [vec, lab] = await Promise.all([embedder.embed(bytes), dominantLab(bytes)]);
      if (await insertVector(db, { imageId: image.id, model: embedder.model, revision: embedder.revision, vec, lab })) result.written++;
      else result.skipped++;
    } catch {
      result.failed++;
    }
    opts.onProgress?.(result);
  }
  return result;
}
