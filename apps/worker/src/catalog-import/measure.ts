/**
 * CV2-05b-3 `measure` (F8, F18): re-measures every file of the verified bundle with the inspector's own
 * in-process functions and requires the manifest facts to be exact. The manifest value is what is stored;
 * the re-measurement only detects a swapped file. Also computes each record's height map (no silent NULL).
 */
import { computeHeightMap, readGlb } from '../glb.js';
import {
  inspectImageBuffer,
  inspectModelBuffer,
  DEFAULT_READ_CAP,
} from '../catalog/inspect-core.js';
import {
  HeightMapSchema,
  type Stage,
  type VerifiedSeedInputs,
} from '@keyif/catalog-manifest/seed-import';
import type { AssetFacts, CatalogRecord } from '@keyif/catalog-manifest';
import { readMember, type Bundle } from './bundle.js';

const BOUND_EPSILON = 1e-6;
const IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp']);
const code = (modelId: string) => modelId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);

/** First differing field of the measured facts against the manifest, or null when equal (F18). */
export function factsDifference(measured: AssetFacts, manifest: AssetFacts): string | null {
  for (const field of [
    'sha256',
    'bytes',
    'triangles',
    'maxTexturePx',
    'unreadableTexture',
  ] as const)
    if (measured[field] !== manifest[field]) return field;
  for (const field of [
    'everyPrimitiveHasMaterial',
    'unlit',
    'materialCount',
    'primitiveCount',
  ] as const)
    if (measured.pbr[field] !== manifest.pbr[field]) return `pbr_${field}`;
  for (const side of ['min', 'max'] as const)
    for (let axis = 0; axis < 3; axis++)
      if (Math.abs(measured.bounds[side][axis]! - manifest.bounds[side][axis]!) > BOUND_EPSILON)
        return `bounds_${side}`;
  return null;
}

export interface MeasureResult {
  records: Stage['records'];
  imageFormats: Record<string, string>;
  measured: { models: number; images: number; bytes: number };
}

/** Where the bytes come from: the seed's single tar or the bulk shards. */
export interface MeasureSource {
  read(sha: string): Promise<Buffer>;
  /** The format the export index records for an image (cross-checked against the decoded one). */
  indexedFormat(sha: string): string | undefined;
}
export interface MeasureItem {
  modelKey: string;
  record: CatalogRecord;
  /** The images to measure: all of the record's (seed) or the kept up to four (bulk). */
  images: readonly CatalogRecord['images'][number][];
}
export interface MeasuredItem {
  heightMap: Stage['records'][string]['heightMap'];
  primary: AssetFacts;
  /** The measured mobile facts; null while the manifest defers the mobile to the worker. */
  mobile: AssetFacts | null;
}
export interface MeasureCoreResult {
  records: Map<string, MeasuredItem>;
  imageFormats: Record<string, string>;
  measured: { models: number; images: number; bytes: number };
}
/** Measures once per sha256; used by `measureBundle` (seed) and the bulk `stage`. */
export async function measureRecords(
  source: MeasureSource,
  items: readonly MeasureItem[],
): Promise<MeasureCoreResult> {
  const records = new Map<string, MeasuredItem>();
  const imageFormats: Record<string, string> = {};
  const imageCache = new Set<string>();
  const modelCache = new Map<string, AssetFacts>();
  let models = 0;
  let bytes = 0;
  /** Measures a model once per sha256; returns its bytes only when it was read now (cache hit: null). */
  const model = async (sha: string, manifest: AssetFacts, modelId: string, role: string) => {
    let measured = modelCache.get(sha);
    let buffer: Buffer | null = null;
    if (!measured) {
      buffer = await source.read(sha);
      measured = await inspectModelBuffer(buffer, manifest.path, { hardReadCap: DEFAULT_READ_CAP });
      modelCache.set(sha, measured);
      models++;
      bytes += buffer.length;
    }
    const different = factsDifference(measured, manifest);
    if (different) throw new Error(`facts_mismatch:${code(modelId)}:${role}.${different}`);
    return { buffer, measured };
  };
  for (const item of items) {
    const { record } = item;
    const id = record.modelId;
    const first = await model(record.primary!.sha256, record.primary!, id, 'primary');
    const primary = first.buffer ?? (await source.read(record.primary!.sha256));
    let mobile: AssetFacts | null = null;
    if (record.mobile && !('derivation' in record.mobile)) {
      mobile = (await model(record.mobile.sha256, record.mobile, id, 'mobile')).measured;
    }
    for (const image of item.images) {
      if (imageCache.has(image.sha256)) continue;
      const buffer = await source.read(image.sha256);
      const facts = await inspectImageBuffer(buffer, image.path, image.role);
      // Integer facts must equal the manifest exactly; the export index format must equal the decoded one.
      if (
        facts.sha256 !== image.sha256 ||
        facts.bytes !== image.bytes ||
        facts.width !== image.width ||
        facts.height !== image.height
      )
        throw new Error(`facts_mismatch:${code(id)}:image`);
      const indexed = source.indexedFormat(image.sha256);
      if (!IMAGE_FORMATS.has(facts.format) || indexed !== facts.format)
        throw new Error(`image_format_mismatch:${code(id)}`);
      imageFormats[image.sha256] = facts.format;
      imageCache.add(image.sha256);
      bytes += buffer.length;
    }
    let heightMap;
    try {
      heightMap = HeightMapSchema.parse(computeHeightMap(await readGlb(primary)));
    } catch {
      throw new Error(`height_map_failed:${code(id)}`);
    }
    records.set(item.modelKey, { heightMap, primary: first.measured, mobile });
  }
  return { records, imageFormats, measured: { models, images: imageCache.size, bytes } };
}

export async function measureBundle(
  bundle: Bundle,
  verified: VerifiedSeedInputs,
): Promise<MeasureResult> {
  const result = await measureRecords(
    {
      read: (sha) => readMember(bundle, sha),
      indexedFormat: (sha) => bundle.index.files[sha]?.format,
    },
    verified.selected.map((s) => ({
      modelKey: s.modelKey,
      record: s.record,
      images: s.record.images,
    })),
  );
  const records: Stage['records'] = {};
  for (const selected of verified.selected) {
    const measured = result.records.get(selected.modelKey)!;
    const mobile = measured.mobile
      ? { sha256: measured.mobile.sha256, bytes: measured.mobile.bytes }
      : null;
    // Pending records get their mobile entry from `derive-mobile`; filled by the stage orchestration.
    records[selected.modelKey] = {
      heightMap: measured.heightMap,
      mobile: mobile ?? { sha256: '0'.repeat(64), bytes: 1 },
    };
  }
  return { records, imageFormats: result.imageFormats, measured: result.measured };
}
