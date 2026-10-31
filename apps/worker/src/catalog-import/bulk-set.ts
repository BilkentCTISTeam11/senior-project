/**
 * CV2-05f3 inputs of `--kind bulk`: one scratch directory holds `in/` (the run-2 manifests, registry and report, `sibling_of_seeded.json`, the two r4 files),
 * `bundle/` (the export shards and their index) and `out/` (`stage.json`, `anchors.json`, `upload-KKK.json`). The inputs are verified before any
 * connection is opened; `plan`, `apply` and `report` read only the export INDEX (never scan the 12 GB of shards), `upload` and `stage` open the shards.
 */
import { join } from 'node:path';
import {
  bulkAnchorListBytes,
  deriveBulkMetadata,
  verifyBulkImportInputs,
  type BoundBulkStage,
  type BulkImportPins,
  type BulkInputBytes,
  type BulkMetadataRecord,
  type BulkReviewedData,
  type VerifiedBulkImport,
} from '@keyif/catalog-manifest/bulk-import';
import { sha256 } from '@keyif/catalog-manifest';
import { readBulkIndex, type BulkExportIndex } from './bulk-bundle.js';
import { loadBulkStage } from './bulk-stage.js';
import { readRegular } from './fsutil.js';

/** The run-2 report and manifests are tens of MB; the 64 MiB default of `readRegular` is not for them. */
export const BULK_INPUT_CAP = 1024 * 1024 * 1024;

/** Code-level seams for tests (never reachable from argv): synthetic pins and reviewed data, or a prepared set. */
export interface BulkDeps {
  bulkPins?: BulkImportPins;
  bulkData?: BulkReviewedData;
  /** A prepared set (synthetic DB-checks): the CLI then reads no scratch directory. */
  bulkSet?: BulkSet;
}
/** Everything the commands need from one scratch set. */
export interface BulkSet {
  verified: VerifiedBulkImport;
  /** The stage bound to the export index (its sha256 and the index sha256 are in the plan). */
  stage: BoundBulkStage;
  /** The derived metadata of the plannable anchors, by model key (what `insertRecord` writes). */
  records: ReadonlyMap<string, BulkMetadataRecord>;
  /** `derivedFrom.manifestPartSha256` of the metadata. */
  manifestPartSha256: string;
  /** The export index, parsed (no shard has been read). */
  index: BulkExportIndex;
  scratch: string | null;
  /** Products per chunk (`--chunk-products`), default 500. */
  chunkProducts?: number;
}

const FILES = {
  manifests: 'manifests.json',
  registry: 'registry.json',
  report: 'report.json',
  siblingOfSeeded: 'sibling_of_seeded.json',
  selectionR4Bulk: 'selection-r4-bulk.json',
  selectionR4Families: 'selection-r4-families.json',
} as const satisfies Record<keyof BulkInputBytes, string>;

export async function loadBulkVerified(
  scratch: string,
  deps: BulkDeps,
): Promise<VerifiedBulkImport> {
  const raw = {} as BulkInputBytes;
  for (const [key, name] of Object.entries(FILES))
    raw[key as keyof BulkInputBytes] = await readRegular(join(scratch, 'in', name), BULK_INPUT_CAP);
  return verifyBulkImportInputs(raw, deps.bulkPins, deps.bulkData);
}

/** `plan | apply | report | upload`: verified inputs, the stage bound to the bundle's index, and the derived metadata. */
export async function loadBulkSet(
  scratch: string,
  deps: BulkDeps,
  options: { chunkProducts?: number } = {},
): Promise<BulkSet> {
  const verified = await loadBulkVerified(scratch, deps);
  const { indexSha256, index } = await readBulkIndex(join(scratch, 'bundle'));
  // M3: the stage's decoded formats are checked against the index here, before the plan names the stage.
  const stage = await loadBulkStage(join(scratch, 'out'), verified, indexSha256, index);
  const derived = deriveBulkMetadata(verified, stage.stage.imageFormats);
  return {
    verified,
    stage,
    records: new Map(derived.metadata.records.map((r) => [r.modelKey, r])),
    manifestPartSha256: derived.metadata.derivedFrom.manifestPartSha256,
    index,
    scratch,
    chunkProducts: options.chunkProducts,
  };
}

/** `anchors.json` for the exporter: exactly `bulkAnchorListBytes`, created exclusively; an existing file must hold the same bytes. */
export const anchorsDigest = (verified: Pick<VerifiedBulkImport, 'anchors'>) =>
  sha256(bulkAnchorListBytes(verified));
