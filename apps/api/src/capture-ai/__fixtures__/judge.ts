import { createHash } from 'node:crypto';
import type { EvidenceSet } from '../../capture-evidence/capture-evidence.service';
import { REVIEW_VIEWS, type ReviewPhase } from '../../storage/review-keys';
import type { JudgeAssetFacts, JudgeLineage } from '../judge-rules';

/** OC-08 08b-1 test fixtures (no database): lineages, manifests, evidence sets and the PNG renders they name. */

export const VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
export const ROOT = '0192f3a4-5b6c-7d8e-9f01-000000000001';
export const CHILD = '0192f3a4-5b6c-7d8e-9f01-000000000002';
export const PRODUCT = '0192f3a4-5b6c-7d8e-9f01-000000000003';
export const CATEGORY = '0192f3a4-5b6c-7d8e-9f01-000000000004';

export const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** A 256 px PNG header with a marker after it, so every (asset, phase, view) has its own bytes and sha. */
export function renderPng(asset: string, phase: ReviewPhase, view: string, size = 256): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(size, 8);
  ihdr.writeUInt32BE(size, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.from(`${asset}/${phase}/${view}`)]);
}

/** The worker's manifest for one phase, keyed by `owner` (the root for `before`, the asset itself for `after`). */
export function manifest(owner: string, phase: ReviewPhase) {
  return {
    schemaVersion: 1, phase, assetId: owner, inputHash: 'e'.repeat(64), cameraRevision: 'gltf-six-v1',
    entries: REVIEW_VIEWS.map((view) => {
      const hash = sha256(renderPng(owner, phase, view));
      return { view, objectKey: `review/scan-repair/${owner}/${phase}/${hash}-${view}.png`, sha256: hash, width: 256, height: 256, contentType: 'image/png' };
    }),
  };
}

export function assetFacts(over: Partial<JudgeAssetFacts> = {}): JudgeAssetFacts {
  return {
    id: ROOT, status: 'ADMIN_REVIEW', tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null,
    repairMetadata: { schemaVersion: 1, state: 'ANALYSED', before: manifest(ROOT, 'before') },
    reviewedById: null, productId: PRODUCT, productKind: 'OBJECT', productDeleted: false, productName: 'Gardırop', width: 1.29, depth: 0.51, height: 1.91,
    categoryId: CATEGORY, categoryName: 'gardirop', vendorId: VENDOR, vendorStatus: 'APPROVED', ...over,
  };
}

/** A repair child in review with its before (the root's, re-rendered) and after manifests. */
export function childFacts(over: Partial<JudgeAssetFacts> = {}): JudgeAssetFacts {
  return assetFacts({
    id: CHILD, repairSourceAssetId: ROOT,
    repairMetadata: { schemaVersion: 1, state: 'COMPLETED', before: manifest(ROOT, 'before'), after: manifest(CHILD, 'after') }, ...over,
  });
}

export const rootLineage = (children: JudgeLineage['children'] = [], over: Partial<JudgeAssetFacts> = {}): JudgeLineage => ({ asset: assetFacts(over), children });
export const childOf = (status: string, withAfter = true) => ({
  id: CHILD, status, repairSourceAssetId: ROOT,
  repairMetadata: withAfter ? { before: manifest(ROOT, 'before'), after: manifest(CHILD, 'after') } : { before: manifest(ROOT, 'before') },
});

/** JPEG-looking frames (the client checks the signature) with their records. */
export function frame(index: number, bytes = 200_000): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`frame-${index}`), Buffer.alloc(Math.max(0, bytes - 12), index)]).subarray(0, Math.max(bytes, 16));
}

export function evidenceSet(over: Partial<EvidenceSet> = {}, count = 12, bytes = 200_000): EvidenceSet & { data: Buffer[] } {
  const data = Array.from({ length: count }, (_, index) => frame(index, bytes));
  return {
    id: '0192f3a4-5b6c-7d8e-9f01-0000000000e1', productId: PRODUCT, assetId: ROOT, frameCount: count,
    frames: data.map((buffer) => ({ width: 1280, height: 960, bytes: buffer.length, sha256: sha256(buffer) })),
    consentVersion: 1, uploadedById: 'user-uploader', createdAt: new Date('2026-11-14T08:00:00Z'), expiresAt: new Date('2026-12-14T08:00:00Z'), data, ...over,
  };
}
