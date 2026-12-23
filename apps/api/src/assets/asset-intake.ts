import { ServiceUnavailableException } from '@nestjs/common';
import { ASSET_JOB_OPTIONS, type AssetJob, type ProcessAssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { AssetSourceFormat, AssetStatus, type Prisma } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { type StorageService } from '../storage/storage.service';
import { detectFormat } from './detect-format';

/** Raw scans can be large before conversion; CON-06 (the asset budget) applies to the output, in `process-asset`. */
export const MAX_RAW_UPLOAD = 60 * 1024 * 1024;

/**
 * The one way a raw model file becomes an asset that `process-asset` turns into a model (FR-AST-01/02). Used by the
 * vendor's upload (`VendorAssetsController.upload`) and by the photo model's accept (OC-10a part 10), so both get the same
 * key scheme, the same caps and content sniffing, the same version numbers under the product lock and the same
 * "failed enqueue fails the asset" rule.
 */

/** Content sniffing and the raw size cap of the upload route. Null when the bytes are not a model this pipeline takes. */
export function rawModelFormat(buffer: Buffer, filename: string): AssetSourceFormat | null {
  if (buffer.length === 0 || buffer.length > MAX_RAW_UPLOAD) return null;
  return detectFormat(buffer, filename);
}

/** The key a raw file of the product gets (`products/<id>/raw/<stamp>-<12 hex>.<ext>`); a caller may record it before the put. */
export function rawModelKey(storage: Pick<StorageService, 'newKey'>, productId: string, format: AssetSourceFormat): string {
  return storage.newKey(`products/${productId}/raw`, format.toLowerCase());
}

/**
 * GENEL-07: the stored type of a raw model, by its detected format. The bucket is public on live and serves an object with its
 * stored type, so the type is never the client's and never one a browser renders. FBX has no registered type.
 */
const RAW_MODEL_CONTENT_TYPES: ReadonlyMap<AssetSourceFormat, string> = new Map([
  [AssetSourceFormat.GLB, 'model/gltf-binary'],
  [AssetSourceFormat.GLTF, 'model/gltf+json'],
  [AssetSourceFormat.OBJ, 'model/obj'],
  [AssetSourceFormat.USDZ, 'model/vnd.usdz+zip'],
]);

/** Stores the raw file under `key` (from `rawModelKey`), private, with the type of its format. */
export async function putRawModelAt(storage: Pick<StorageService, 'put'>, key: string, body: Buffer, format: AssetSourceFormat): Promise<void> {
  await storage.put(key, body, RAW_MODEL_CONTENT_TYPES.get(format) ?? 'application/octet-stream', 'private, max-age=0');
}

/** Stores the raw file where every product's raw uploads live, private. Returns the key. */
export async function putRawModel(storage: Pick<StorageService, 'newKey' | 'put'>, productId: string, format: AssetSourceFormat, body: Buffer): Promise<string> {
  const key = rawModelKey(storage, productId, format);
  await putRawModelAt(storage, key, body, format);
  return key;
}

/** The asset's own failure text and the route's answer when the queue refuses its job; an upload says "upload again". */
export interface EnqueueRefusalText { reason: string; message: string }
export const UPLOAD_ENQUEUE_REFUSAL: EnqueueRefusalText = {
  reason: 'Kuyruğa eklenemedi; dosyayı yeniden yükleyin.',
  message: 'The 3D queue is unavailable; upload the file again later.',
};

/**
 * Creates the asset row with the product's next version number. The caller's transaction MUST hold the product lock
 * (`lockObjectProduct`): count+1 is unsafe after deletions or concurrent work.
 */
export async function createAssetVersion(tx: Prisma.TransactionClient, data: Omit<Prisma.Asset3DUncheckedCreateInput, 'version'>) {
  const maximum = await tx.asset3D.aggregate({ where: { productId: data.productId }, _max: { version: true } });
  return tx.asset3D.create({ data: { ...data, version: (maximum._max.version ?? 0) + 1 } });
}

/** The `process-asset` job of a raw file, with the product's declared size for the scale check. */
export function processAssetJob(asset: { id: string; productId: string; rawObjectKey: string; sourceFormat: Exclude<AssetSourceFormat, 'GENERATED'> },
  declared: { width: number; depth: number; height: number }): ProcessAssetJob {
  return {
    type: 'process-asset', assetId: asset.id, productId: asset.productId, rawObjectKey: asset.rawObjectKey, sourceFormat: asset.sourceFormat,
    declared: { width: declared.width, depth: declared.depth, height: declared.height },
  };
}

/**
 * Queues the job after the asset row is committed. If the queue refuses it, the asset is failed with a readable reason
 * (the vendor sees it and tries again) instead of waiting forever in PENDING, and 503 QUEUE_UNAVAILABLE is thrown.
 */
export async function enqueueAssetJob(
  queue: Pick<Queue<AssetJob>, 'add'>, prisma: Pick<PrismaService, 'asset3D'>, assetId: string, job: AssetJob, text: EnqueueRefusalText = UPLOAD_ENQUEUE_REFUSAL,
): Promise<void> {
  try {
    await queue.add(job.type, job, { ...ASSET_JOB_OPTIONS, jobId: `asset-${assetId}` });
  } catch {
    await prisma.asset3D.updateMany({
      where: { id: assetId, status: AssetStatus.PENDING },
      data: { status: AssetStatus.FAILED, rejectionReason: text.reason },
    });
    throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: text.message });
  }
}
