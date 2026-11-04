/**
 * CV2-05f3-2 strict reader for the bulk export shards (the output of tools/catalog-cv2/export-cv2-05f3.py):
 *
 *   bulk-export-NNN.tar         each shard is opened with the seed bundle's strict scan (`openTar`): the per-archive caps (2 GiB, 20,000 members),
 *                               header rules, padding, trailer and member hashes are unchanged
 *   bulk-export-NNN.tar.sha256  `<sha256>  bulk-export-NNN.tar`, one per shard
 *   bulk-export-index.json      every file sha -> shard, data offset, size, kind, format, refs; the shard list with their tar sha256; the input shas
 *
 * Every member is resolved through the index (`bundle_shard_*` codes). Shards are size-bounded runs of the sha256-sorted files and are NOT aligned with
 * the importer's chunks. Nothing here writes, deletes or touches the network.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseStrictJson } from '@keyif/catalog-manifest';
import { bulkAnchorListBytes, type VerifiedBulkImport } from '@keyif/catalog-manifest/bulk-import';
import { sha256 } from '@keyif/catalog-manifest';
import {
  BundleIndexSchema,
  openTar,
  readMember,
  type BundleIndex,
  type RequiredFile,
} from './bundle.js';
import { readRegular } from './fsutil.js';
import type { MeasureSource } from './measure.js';

export const BULK_INDEX_NAME = 'bulk-export-index.json';
const SHARD_NAME = /^bulk-export-(\d{3})\.tar$/;
const Sha = z.string().regex(/^[a-f0-9]{64}$/);
const INDEX_READ_CAP = 64 * 1024 * 1024;

/** `index.json` inside a shard: the seed index shape under its own schema literal (a seed bundle can never pass as a shard). */
export const ShardIndexSchema = z.strictObject({
  schema: z.literal('keyif.cv2-05f3-shard/1'),
  files: BundleIndexSchema.shape.files,
});
export type ShardIndex = z.infer<typeof ShardIndexSchema>;
export const BulkExportIndexSchema = z.strictObject({
  schema: z.literal('keyif.cv2-05f3-export-index/1'),
  inputs: z.strictObject({
    manifestsSha256: Sha,
    reportSha256: Sha,
    /** sha256 of `anchors.json` (`bulkAnchorListBytes`). */
    anchorsSha256: Sha,
  }),
  anchors: z.number().int().positive(),
  shards: z
    .array(
      z.strictObject({
        name: z.string().regex(SHARD_NAME),
        tarSha256: Sha,
        bytes: z.number().int().positive(),
        /** Members of the tar, `index.json` included. */
        members: z.number().int().min(2),
      }),
    )
    .min(1)
    .max(999),
  files: z.record(
    Sha,
    z.strictObject({
      bytes: z.number().int().positive(),
      kind: z.enum(['glb', 'image']),
      format: z.string().min(1),
      refs: z.array(z.strictObject({ id: z.string(), role: z.string() })),
      shard: z.number().int().min(0),
      /** Offset of the first data byte of the member inside its shard. */
      offset: z.number().int().min(512),
    }),
  ),
});
export type BulkExportIndex = z.infer<typeof BulkExportIndexSchema>;

type Shard = Awaited<ReturnType<typeof openTar<ShardIndex>>>;
export interface BulkBundle {
  dir: string;
  /** sha256 of the raw `bulk-export-index.json` bytes: what `verify` prints and the plan binds. */
  indexSha256: string;
  index: BulkExportIndex;
  shards: readonly Shard[];
  /** file sha256 -> shard number */
  where: ReadonlyMap<string, number>;
}

const fail = (code: string): never => {
  throw new Error(code);
};
const need = (ok: boolean, code: string) => {
  if (!ok) fail(code);
};

/** `bulk-export-NNN.tar.sha256` content: `<sha256>  <shard name>`. */
export function parseShardSidecar(name: string, text: string): string {
  const match = /^([a-f0-9]{64}) {2}(bulk-export-\d{3}\.tar)\n?$/.exec(text);
  if (!match || match[2] !== name) return fail('bundle_shard_sidecar_invalid');
  return match[1]!;
}

/**
 * Opens the shard list of a directory: the index is read and strictly parsed, the directory must hold exactly the listed shards, their sidecars and
 * the index, every shard is scanned (caps, headers, hashes), and every member must agree with the index (shard, offset, size, kind, format, refs).
 * A sha in two shards, a member the index does not list and an indexed file no shard holds are all refused.
 */
export async function openBulkBundle(dir: string): Promise<BulkBundle> {
  const raw = await readRegular(join(dir, BULK_INDEX_NAME), INDEX_READ_CAP).catch((error) => {
    throw new Error('bundle_index_missing', { cause: error });
  });
  let index: BulkExportIndex;
  try {
    index = BulkExportIndexSchema.parse(parseStrictJson(raw.toString('utf8')));
  } catch (error) {
    throw new Error('bundle_index_invalid', { cause: error });
  }
  index.shards.forEach((row, number) =>
    need(SHARD_NAME.exec(row.name)?.[1] === String(number).padStart(3, '0'), 'bundle_shard_names'),
  );
  const expected = new Set([
    BULK_INDEX_NAME,
    ...index.shards.flatMap((row) => [row.name, `${row.name}.sha256`]),
  ]);
  const present = new Set(await readdir(dir));
  for (const name of present) need(expected.has(name), 'bundle_shard_extra');
  for (const name of expected) need(present.has(name), 'bundle_shard_missing');

  const shards: Shard[] = [];
  const where = new Map<string, number>();
  for (const [number, row] of index.shards.entries()) {
    const sidecar = await readRegular(join(dir, `${row.name}.sha256`), 4096);
    need(
      parseShardSidecar(row.name, sidecar.toString('utf8')) === row.tarSha256,
      'bundle_shard_sidecar_mismatch',
    );
    const shard = await openTar(join(dir, row.name), ShardIndexSchema);
    need(shard.tarSha256 === row.tarSha256, 'bundle_shard_sha_mismatch');
    need(shard.members.size === row.members, 'bundle_shard_members_mismatch');
    const local = new Set(Object.keys(shard.index.files));
    const members = [...shard.members.values()].filter((m) => m.name !== 'index.json');
    need(
      members.length === local.size && members.every((m) => local.has(m.name.slice(6))),
      'bundle_shard_index_mismatch',
    );
    for (const member of members) {
      const sha = member.name.slice('files/'.length);
      need(!where.has(sha), 'bundle_shard_duplicate');
      const entry = Object.hasOwn(index.files, sha) ? index.files[sha] : undefined;
      need(!!entry && entry.shard === number, 'bundle_shard_index_mismatch');
      need(entry!.offset === member.offset, 'bundle_shard_offset_mismatch');
      need(entry!.bytes === member.size, 'bundle_shard_index_mismatch');
      const own = shard.index.files[sha]!;
      need(
        own.bytes === entry!.bytes &&
          own.kind === entry!.kind &&
          own.format === entry!.format &&
          JSON.stringify(own.refs) === JSON.stringify(entry!.refs),
        'bundle_shard_index_mismatch',
      );
      where.set(sha, number);
    }
    shards.push(shard);
  }
  for (const sha of Object.keys(index.files)) need(where.has(sha), 'bundle_shard_file_missing');
  return { dir, indexSha256: sha256(raw), index, shards, where };
}

/** Reads one file by its sha256 through the index and re-hashes it (the shard may have changed since the scan). */
export async function readBulkMember(bundle: BulkBundle, sha: string): Promise<Buffer> {
  const number = bundle.where.get(sha);
  if (number === undefined) return fail('bundle_file_missing');
  return readMember(bundle.shards[number]!, sha);
}

/** Every file the anchors name: primary, mobile and the kept (up to four, distinct) images. */
export function requiredBulkFiles(
  verified: Pick<VerifiedBulkImport, 'anchors'>,
): Map<string, RequiredFile> {
  const required = new Map<string, RequiredFile>();
  const add = (sha: string, bytes: number, kind: RequiredFile['kind']) => {
    const known = required.get(sha);
    need(!known || (known.bytes === bytes && known.kind === kind), 'bundle_index_mismatch');
    required.set(sha, { sha256: sha, bytes, kind });
  };
  for (const { record, images } of verified.anchors) {
    add(record.primary!.sha256, record.primary!.bytes, 'glb');
    need(!!record.mobile && !('derivation' in record.mobile), 'mobile_derivation_pending');
    add(
      (record.mobile as { sha256: string }).sha256,
      (record.mobile as { bytes: number }).bytes,
      'glb',
    );
    for (const image of images) add(image.sha256, image.bytes, 'image');
  }
  return required;
}

/**
 * Checks the bundle against the verified anchors: the index names these manifests, this report and exactly this anchor list; the files are exactly
 * the required ones (`bundle_file_missing`, `bundle_file_extra`), with the same sizes and kinds. Returns the image format map for planning.
 */
export function verifyBulkBundle(
  bundle: BulkBundle,
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>,
): { imageFormats: Record<string, string>; files: number; bytes: number } {
  const inputs = bundle.index.inputs;
  need(
    inputs.manifestsSha256 === verified.hashes.manifests &&
      inputs.reportSha256 === verified.hashes.report,
    'bundle_inputs_mismatch',
  );
  need(
    inputs.anchorsSha256 === sha256(bulkAnchorListBytes(verified)) &&
      bundle.index.anchors === verified.anchors.length,
    'bundle_anchor_set_mismatch',
  );
  const required = requiredBulkFiles(verified);
  for (const sha of required.keys()) need(bundle.where.has(sha), 'bundle_file_missing');
  for (const sha of bundle.where.keys()) need(required.has(sha), 'bundle_file_extra');
  const imageFormats: Record<string, string> = {};
  let bytes = 0;
  for (const [sha, want] of required) {
    const entry = bundle.index.files[sha]!;
    need(entry.bytes === want.bytes && entry.kind === want.kind, 'bundle_index_mismatch');
    if (want.kind === 'image') imageFormats[sha] = entry.format;
    else need(entry.format === 'glb', 'bundle_index_mismatch');
    bytes += want.bytes;
  }
  return { imageFormats, files: required.size, bytes };
}

export const bulkMeasureSource = (bundle: BulkBundle): MeasureSource => ({
  read: (sha) => readBulkMember(bundle, sha),
  indexedFormat: (sha) =>
    Object.hasOwn(bundle.index.files, sha) ? bundle.index.files[sha]!.format : undefined,
});

export type { BundleIndex };

/** The export index alone (`bulk-export-index.json`), read and strictly parsed WITHOUT scanning the shards: what `plan`, `apply` and `report` need. */
export async function readBulkIndex(
  dir: string,
): Promise<{ indexSha256: string; index: BulkExportIndex }> {
  const raw = await readRegular(join(dir, BULK_INDEX_NAME), INDEX_READ_CAP).catch((error) => {
    throw new Error('bundle_index_missing', { cause: error });
  });
  try {
    return {
      indexSha256: sha256(raw),
      index: BulkExportIndexSchema.parse(parseStrictJson(raw.toString('utf8'))),
    };
  } catch (error) {
    throw new Error('bundle_index_invalid', { cause: error });
  }
}
