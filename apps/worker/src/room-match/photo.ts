import sharp from 'sharp';
import type { CropReader } from './crop-reader.js';
import type { CropRow } from './db.js';
import type { ImageEmbedder } from './vectors.js';

/**
 * The PHOTO pass's image side (M9-4 §3.4): read an object's crops with the matcher's read-only key, cut the tight box, embed each crop and
 * average. Bytes live in memory for one crop at a time and are never logged, stored or put in the proposal.
 */
export const PHOTO_BUDGET_MS = 90_000;
const MIN_BOX_PX = 16;

type Box = { x: number; y: number; w: number; h: number };

/** `meta.boxInCrop` (else `meta.objectRectInCrop`) as {x,y,w,h} or [x,y,w,h], normalised to the crop; anything unusable is null (the whole crop is used). */
export function boxOfMeta(meta: unknown): Box | null {
  const m = (meta ?? {}) as Record<string, unknown>;
  const raw = m.boxInCrop ?? m.objectRectInCrop;
  try {
    let v: number[];
    if (Array.isArray(raw)) v = raw.map(Number);
    else if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      v = [Number(r.x), Number(r.y), Number(r.w ?? r.width), Number(r.h ?? r.height)];
    } else return null;
    if (v.length < 4 || v.slice(0, 4).some((n) => !Number.isFinite(n))) return null;
    return { x: v[0]!, y: v[1]!, w: v[2]!, h: v[3]! };
  } catch {
    return null;
  }
}

/** The tight crop of an object inside its crop image (the reference's `tight_crop`): the whole crop when the box is missing or under 16 px. */
export async function tightCrop(image: Buffer, meta: unknown): Promise<Buffer> {
  const box = boxOfMeta(meta);
  if (!box) return image;
  const base = sharp(image, { limitInputPixels: 50_000_000, failOn: 'error' });
  const { width = 0, height = 0 } = await base.metadata();
  const left = Math.max(0, Math.floor(box.x * width));
  const top = Math.max(0, Math.floor(box.y * height));
  const right = Math.min(width, Math.ceil((box.x + box.w) * width));
  const bottom = Math.min(height, Math.ceil((box.y + box.h) * height));
  if (right - left < MIN_BOX_PX || bottom - top < MIN_BOX_PX) return image;
  return sharp(image, { limitInputPixels: 50_000_000, failOn: 'error' }).extract({ left, top, width: right - left, height: bottom - top }).jpeg({ quality: 92 }).toBuffer();
}

export function l2normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  if (!(n > 1e-12)) return v;
  return v.map((x) => x / n);
}

export interface PhotoStats { objectsWithCrops: number; objectsWithVectors: number; crops: number; cropsEmbedded: number; cropsFailed: number; budgetHit: boolean }

/**
 * Object id -> L2-normalised mean of its crop vectors. A crop that cannot be read, decoded or embedded is counted and skipped (the run is then
 * PARTIAL); an embedder or bucket outage that fails every crop of the run is infrastructure trouble and is thrown so the job retries.
 */
export async function objectVectors(
  crops: readonly CropRow[],
  objectIds: ReadonlySet<string>,
  opts: { reader: CropReader; embedder: ImageEmbedder; scope: { userId: string; roomId: string }; maxCropsPerObject: number; budgetMs?: number; signal?: AbortSignal; now?: () => number; yieldFn?: () => Promise<void> },
): Promise<{ vecs: Map<string, Float32Array>; stats: PhotoStats }> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budget = opts.budgetMs ?? PHOTO_BUDGET_MS;
  const byObject = new Map<string, CropRow[]>();
  for (const c of crops) if (objectIds.has(c.object_ref)) (byObject.get(c.object_ref) ?? byObject.set(c.object_ref, []).get(c.object_ref)!).push(c);
  const stats: PhotoStats = { objectsWithCrops: byObject.size, objectsWithVectors: 0, crops: 0, cropsEmbedded: 0, cropsFailed: 0, budgetHit: false };
  const vecs = new Map<string, Float32Array>();
  for (const [id, rows] of [...byObject].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const mine: Float32Array[] = [];
    for (const row of rows.sort((a, b) => a.index - b.index).slice(0, opts.maxCropsPerObject)) {
      if (opts.signal?.aborted) throw new Error('aborted');
      if (now() - started > budget) { stats.budgetHit = true; break; }
      stats.crops++;
      try {
        const bytes = await opts.reader.read(row.storage_key, opts.scope, opts.signal);
        const tight = await tightCrop(bytes, row.meta);
        mine.push(l2normalise(await opts.embedder.embed(tight)));
        stats.cropsEmbedded++;
      } catch {
        stats.cropsFailed++;
      }
      if (opts.yieldFn) await opts.yieldFn();
    }
    if (mine.length) {
      const sum = new Float32Array(mine[0]!.length);
      for (const v of mine) for (let i = 0; i < sum.length; i++) sum[i]! += v[i]!;
      vecs.set(id, l2normalise(sum.map((x) => x / mine.length)));
      stats.objectsWithVectors++;
    }
    if (stats.budgetHit) break;
  }
  if (stats.crops > 0 && stats.cropsEmbedded === 0) throw new Error('no crop could be embedded');
  return { vecs, stats };
}
