import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type { AssetFacts } from '@keyif/catalog-manifest';
import {
  bulkAnchorListBytes,
  type VerifiedBulkAnchor,
  type VerifiedBulkImport,
} from '@keyif/catalog-manifest/bulk-import';
import { buildMobileDerivative, buildParametricBox, readGlb } from '../../src/glb.js';
import { inspectModelBuffer } from '../../src/catalog/inspect-core.js';
import { buildTar, type TarEntry } from './tar.js';

export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const solid = (color: string, format: 'jpeg' | 'png') => {
  const base = sharp({ create: { width: 1000, height: 1000, channels: 3, background: color } });
  return format === 'jpeg' ? base.jpeg().toBuffer() : base.png().toBuffer();
};

export type BulkVerified = Pick<VerifiedBulkImport, 'anchors' | 'hashes'>;
type IndexFile = {
  bytes: number;
  kind: 'glb' | 'image';
  format: string;
  refs: { id: string; role: string }[];
};
export interface BulkScenarioOptions {
  /** Anchors (default 5): 2 or 3 images each, the last anchor 4; the first image of anchor 0 is shared with anchor 1. */
  anchors?: number;
  /** Files per shard (default 4): shards are runs of the sha256-sorted files and never align with anything else. */
  perShard?: number;
  /** Applied to the manifest record of an anchor after the real facts were written (to forge a mismatch). */
  tamperFacts?: (record: VerifiedBulkAnchor['record'], index: number) => void;
}
const MANIFESTS = sha(Buffer.from('bulk run-2 manifests'));
const REPORT = sha(Buffer.from('bulk run-2 report'));

/**
 * A synthetic bulk bundle whose assets are REAL (parametric-box GLBs, a mobile derivative, solid-colour images): a `VerifiedBulkImport`-shaped
 * object (anchors + hashes), the shards exactly as the Python exporter writes them (sorted `files/<sha>`, then `index.json`), their sidecars and the
 * global index.
 */
export async function bulkScenario(options: BulkScenarioOptions = {}) {
  const count = options.anchors ?? 5;
  const perShard = options.perShard ?? 4;
  const files = new Map<string, Buffer>();
  const index = new Map<string, IndexFile>();
  const anchors: VerifiedBulkAnchor[] = [];
  let colour = 1;
  const addFile = (buffer: Buffer, entry: IndexFile) => {
    const hash = sha(buffer);
    files.set(hash, buffer);
    const known = index.get(hash);
    if (known) known.refs.push(...entry.refs);
    else index.set(hash, entry);
    return hash;
  };
  const imageCache: { sha: string; bytes: number; width: number; height: number }[] = [];
  for (let i = 0; i < count; i++) {
    const modelId = `B${String(i).padStart(9, '0')}`;
    const modelKey = `abo:model:${modelId}`;
    const dims = { width: 0.5 + i * 0.07, depth: 0.4 + i * 0.03, height: 0.6 + i * 0.05 };
    const primary = await buildParametricBox(dims);
    const mobile = (
      await buildMobileDerivative(
        await readGlb(primary),
        { maxTriangles: 25_000, maxTexturePx: 1024 },
        primary.length,
      )
    ).buffer;
    const primaryFacts = await inspectModelBuffer(primary, `a/${modelId}/primary.glb`);
    const mobileFacts = await inspectModelBuffer(mobile, `a/${modelId}/mobile.glb`);
    addFile(primary, {
      bytes: primary.length,
      kind: 'glb',
      format: 'glb',
      refs: [{ id: `abo:${modelId}`, role: 'primary' }],
    });
    addFile(mobile, {
      bytes: mobile.length,
      kind: 'glb',
      format: 'glb',
      refs: [{ id: `abo:${modelId}`, role: 'mobile' }],
    });
    const imageCount = i === count - 1 && count > 2 ? 4 : 2 + (i % 2);
    const images: VerifiedBulkAnchor['images'] = [];
    for (let k = 0; k < imageCount; k++) {
      // anchor 1 re-uses the first image of anchor 0 (a shared sha lives in exactly one shard)
      const shared = i === 1 && k === 0 && imageCache[0];
      const buffer = shared
        ? files.get(imageCache[0]!.sha)!
        : await solid(`#${(colour++ * 1118481).toString(16).padStart(6, '0')}`, 'jpeg');
      const hash = addFile(buffer, {
        bytes: buffer.length,
        kind: 'image',
        format: 'jpeg',
        refs: [{ id: `abo:${modelId}`, role: 'catalogue_photo' }],
      });
      if (!shared) imageCache.push({ sha: hash, bytes: buffer.length, width: 1000, height: 1000 });
      images.push({
        path: `out/img/${modelId}-${k}.jpg`,
        sha256: hash,
        bytes: buffer.length,
        width: 1000,
        height: 1000,
        role: 'catalogue_photo',
      } as never);
    }
    const record = {
      source: 'abo',
      modelId,
      primary: primaryFacts,
      mobile: mobileFacts,
      images,
    } as unknown as VerifiedBulkAnchor['record'];
    options.tamperFacts?.(record, i);
    anchors.push({
      record,
      productKey: `abo:family:${sha(Buffer.from(modelId)).slice(0, 32)}`,
      modelKey,
      publicName: `Bulk article ${i}`,
      scaleEvidence: 'synthetic',
      familyOriginalKey: null,
      frontUnscreened: false,
      images,
    });
  }
  anchors.sort((a, b) => (a.productKey < b.productKey ? -1 : 1));
  const verified: BulkVerified = {
    anchors,
    hashes: {
      manifests: MANIFESTS,
      registry: sha(Buffer.from('bulk run-2 registry')),
      report: REPORT,
      defaults: sha(Buffer.from('defaults')),
    } as VerifiedBulkImport['hashes'],
  };
  const hashes = [...index.keys()].sort();
  const shardsOf: string[][] = [];
  for (let i = 0; i < hashes.length; i += perShard) shardsOf.push(hashes.slice(i, i + perShard));
  const built = shardsOf.map((members) => {
    const entries: TarEntry[] = members.map((h) => ({ name: `files/${h}`, data: files.get(h)! }));
    const local = {
      schema: 'keyif.cv2-05f3-shard/1',
      files: Object.fromEntries(members.map((h) => [h, index.get(h)!])),
    };
    const indexJson = Buffer.from(`${JSON.stringify(local)}\n`);
    return { members, entries, indexJson };
  });
  const offsetOf = new Map<string, { shard: number; offset: number }>();
  built.forEach((shard, number) => {
    let position = 0;
    for (const entry of shard.entries) {
      offsetOf.set(entry.name.slice(6), { shard: number, offset: position + 512 });
      position += 512 + Math.ceil(entry.data.length / 512) * 512;
    }
  });
  const tarsOf = () =>
    built.map((shard) =>
      buildTar([...shard.entries, { name: 'index.json', data: shard.indexJson }]),
    );
  const indexFor = (tars: Buffer[]) =>
    ({
      schema: 'keyif.cv2-05f3-export-index/1',
      inputs: {
        manifestsSha256: MANIFESTS,
        reportSha256: REPORT,
        anchorsSha256: sha(Buffer.from(bulkAnchorListBytes(verified))),
      },
      anchors: anchors.length,
      shards: tars.map((tar, number) => ({
        name: `bulk-export-${String(number).padStart(3, '0')}.tar`,
        tarSha256: sha(tar),
        bytes: tar.length,
        members: built[number]!.members.length + 1,
      })),
      files: Object.fromEntries(hashes.map((h) => [h, { ...index.get(h)!, ...offsetOf.get(h)! }])),
    }) as Record<string, unknown>;
  /**
   * Writes the shard directory exactly as the exporter leaves it (and scp keeps it). `tars` may replace shard bytes; the global index and the
   * sidecars then describe the replaced bytes unless `index` / `sidecar` say otherwise.
   */
  const write = (
    dir: string,
    hooks: {
      tars?: (tars: Buffer[]) => void;
      index?: (index: Record<string, unknown>) => void;
      sidecar?: (number: number, text: string) => string;
    } = {},
  ) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tars = tarsOf();
    hooks.tars?.(tars);
    const globalIndex = indexFor(tars);
    hooks.index?.(globalIndex);
    tars.forEach((tar, number) => {
      const name = `bulk-export-${String(number).padStart(3, '0')}.tar`;
      writeFileSync(join(dir, name), tar);
      const text = `${sha(tar)}  ${name}\n`;
      writeFileSync(
        join(dir, `${name}.sha256`),
        hooks.sidecar ? hooks.sidecar(number, text) : text,
      );
    });
    const raw = Buffer.from(`${JSON.stringify(globalIndex)}\n`);
    writeFileSync(join(dir, 'bulk-export-index.json'), raw);
    return { indexSha256: sha(raw), tars, globalIndex };
  };
  return {
    verified,
    files,
    index,
    hashes,
    shardCount: built.length,
    shardMembers: built.map((b) => b.members),
    write,
    originalTars: tarsOf,
  };
}
export type BulkScenario = Awaited<ReturnType<typeof bulkScenario>>;
export type { AssetFacts };
