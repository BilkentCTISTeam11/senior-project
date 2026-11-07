/**
 * CV2-05f3-2 `stage --kind bulk`: measures the bulk shards for the verified anchors and writes `out/stage.json` (canonical bytes). The stage holds the
 * height map `insertRecord` stores and the measured primary/mobile facts for every anchor, plus the decoded image formats; its sha256 and the export
 * index sha256 are bound into the plan (`BulkImportPlanSchema.inputs`), and `apply` refuses a plan that does not name the stage it loaded.
 * No mobile is derived (a bulk record with a pending mobile is refused) and nothing is written but `stage.json`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  bindBulkStage,
  BulkStageSchema,
  serializeBulkStage,
  type BoundBulkStage,
  type VerifiedBulkImport,
} from '@keyif/catalog-manifest/bulk-import';
import {
  bulkMeasureSource,
  verifyBulkBundle,
  type BulkBundle,
  type BulkExportIndex,
} from './bulk-bundle.js';
import { ensurePrivateDir, readRegular, writeNewFile } from './fsutil.js';
import { measureRecords } from './measure.js';

const STAGE_READ_CAP = 256 * 1024 * 1024;

export async function runBulkStage(input: {
  bundle: BulkBundle;
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>;
  outDir: string;
}): Promise<BoundBulkStage> {
  const { bundle, verified, outDir } = input;
  // A second run must not half-overwrite a stage: refuse before doing any work (clear `out/` deliberately).
  if (existsSync(join(outDir, 'stage.json'))) throw new Error('stage_exists');
  const checked = verifyBulkBundle(bundle, verified);
  for (const a of verified.anchors)
    if (!a.record.mobile || 'derivation' in a.record.mobile)
      throw new Error('mobile_derivation_pending');
  const measured = await measureRecords(
    bulkMeasureSource(bundle),
    verified.anchors.map((a) => ({ modelKey: a.modelKey, record: a.record, images: a.images })),
  );
  const pick = (m: { sha256: string; bytes: number; triangles: number; bounds: unknown }) => ({
    sha256: m.sha256,
    bytes: m.bytes,
    triangles: m.triangles,
    bounds: m.bounds,
  });
  const records: Record<string, unknown> = {};
  for (const a of verified.anchors) {
    const m = measured.records.get(a.modelKey)!;
    records[a.modelKey] = {
      heightMap: m.heightMap,
      primary: pick(m.primary),
      mobile: pick(m.mobile!),
    };
  }
  const stage = BulkStageSchema.parse({
    schemaVersion: 1,
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      defaultsSha256: verified.hashes.defaults,
      exportIndexSha256: bundle.indexSha256,
    },
    records,
    // The decoded formats equal the index's (`measureRecords` refuses a difference); the bundle check already named the same files.
    imageFormats: { ...checked.imageFormats, ...measured.imageFormats },
  });
  const text = serializeBulkStage(stage);
  // Self-check through the very function `plan` and `apply` use, before anything is written.
  const bound = bindBulkStage(text, bundle.indexSha256, verified);
  await ensurePrivateDir(outDir);
  await writeNewFile(join(outDir, 'stage.json'), text);
  return bound;
}

/**
 * Loads `stage.json` and proves it belongs to these verified inputs and this export index (canonical bytes, same anchors, same facts). With the
 * parsed export index (`bundle.index` or `readBulkIndex`) it also proves that the decoded image format of every staged image is the one the index
 * records (`stage_image_format_mismatch`): upload derives content types and object keys from the stage's formats, the bundle's index must agree.
 */
export async function loadBulkStage(
  outDir: string,
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>,
  exportIndexSha256: string,
  index?: Pick<BulkExportIndex, 'files'>,
): Promise<BoundBulkStage> {
  const raw = await readRegular(join(outDir, 'stage.json'), STAGE_READ_CAP).catch((error) => {
    throw new Error('stage_missing', { cause: error });
  });
  const bound = bindBulkStage(raw, exportIndexSha256, verified);
  if (index) assertStageFormatsMatchIndex(bound.stage.imageFormats, index);
  return bound;
}

/** M3: `stage.imageFormats[sha]` must equal `index.files[sha].format` for every staged image. */
export function assertStageFormatsMatchIndex(
  imageFormats: Readonly<Record<string, string>>,
  index: Pick<BulkExportIndex, 'files'>,
): void {
  for (const [sha, format] of Object.entries(imageFormats)) {
    const entry = Object.hasOwn(index.files, sha) ? index.files[sha] : undefined;
    if (!entry || entry.kind !== 'image' || entry.format !== format)
      throw new Error('stage_image_format_mismatch');
  }
}
