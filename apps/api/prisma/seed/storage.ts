/**
 * Seed storage helpers, shared by the development catalogue seed (`catalog.ts`) and the S4-01 panel demo script
 * (`prisma/dev/seed-panel-demo-vendor.ts`). Moved here unchanged (S4-01 amendment 10) so importing them does not load
 * `catalog.ts`, which reads `seed/catalog.json` at module load.
 */
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getBounds, NodeIO } from '@gltf-transform/core';
import { readFile, stat } from 'node:fs/promises';

export interface ModelMetrics {
  triangleCount: number;
  fileSize: number;
  boundsWidth: number;
  boundsDepth: number;
  boundsHeight: number;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchBucket' ||
    candidate.name === 'NoSuchKey'
  );
}

export function createStorage(): {
  client: S3Client;
  bucket: string;
  publicUrl: string;
} {
  return {
    client: new S3Client({
      endpoint: requireEnv('S3_ENDPOINT'),
      region: process.env.S3_REGION ?? 'us-east-1',
      forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false',
      credentials: {
        accessKeyId: requireEnv('S3_ACCESS_KEY_ID'),
        secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY'),
      },
    }),
    bucket: requireEnv('S3_BUCKET'),
    publicUrl: requireEnv('ASSET_PUBLIC_URL').replace(/\/$/, ''),
  };
}

export async function uploadIfChanged(
  client: S3Client,
  bucket: string,
  key: string,
  filePath: string,
  contentType: string,
): Promise<boolean> {
  const file = await stat(filePath);
  try {
    const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (existing.ContentLength === file.size) return false;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: await readFile(filePath),
      ContentLength: file.size,
      ContentType: contentType,
    }),
  );
  return true;
}

function countPrimitiveTriangles(mode: number, vertexCount: number): number {
  if (mode === 4) return Math.floor(vertexCount / 3);
  if (mode === 5 || mode === 6) return Math.max(0, vertexCount - 2);
  return 0;
}

export async function inspectModel(filePath: string): Promise<ModelMetrics> {
  const document = await new NodeIO().read(filePath);
  const scene = document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];
  if (!scene) throw new Error(`GLB has no scene: ${filePath}`);

  let triangleCount = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const vertexCount =
        primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION')?.getCount();
      if (vertexCount) triangleCount += countPrimitiveTriangles(primitive.getMode(), vertexCount);
    }
  }

  const bounds = getBounds(scene);
  const file = await stat(filePath);
  return {
    triangleCount,
    fileSize: file.size,
    boundsWidth: bounds.max[0] - bounds.min[0],
    boundsDepth: bounds.max[2] - bounds.min[2],
    boundsHeight: bounds.max[1] - bounds.min[1],
  };
}
