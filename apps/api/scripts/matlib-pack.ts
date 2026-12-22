/**
 * OC-36: packs releases of the TEST material library for the live loader (`src/scripts/library-load.ts`). Read-only on the test
 * database and bucket (refused elsewhere). Every object's bytes are checked against the sha256 in its key; the pack is checked
 * as the loader checks it. Resumable: an object already in the folder is hashed, not fetched again.
 *   DATABASE_URL=... S3_ENDPOINT=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
 *   pnpm --filter @keyif/api exec tsx scripts/matlib-pack.ts <out-dir> --library-version v1[,v2]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import type { LibraryMapRef } from '../src/photo-model/library-store';
import { libraryPackSchema, packObjectFile, packRowOf, sha256Hex, type LibraryPackObject } from '../src/photo-model/library-pack';
import { assertLibraryKey, assertTestBucket, assertTestDatabase, TEST_BUCKET } from './lib/matlib/test-stack-guard';

async function main(): Promise<number> {
  const [dir, flag, list] = process.argv.slice(2);
  if (!dir || flag !== '--library-version' || !list) { console.error('usage: matlib-pack.ts <out-dir> --library-version v1[,v2]'); return 2; }
  const out = resolve(dir), libraryVersions = list.split(',');
  assertTestDatabase(process.env.DATABASE_URL);
  assertTestBucket(process.env.S3_ENDPOINT, TEST_BUCKET.name);
  const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION ?? 'auto', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! } });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const stored = await prisma.libraryMaterial.findMany({ where: { libraryVersion: { in: libraryVersions } }, orderBy: [{ libraryVersion: 'asc' }, { slug: 'asc' }, { revision: 'asc' }] });
    const slugById = new Map(stored.map((row) => [row.id, row.slug]));
    const rows = stored.map((row) => packRowOf(row, slugById));
    const wanted = new Set<string>();
    for (const row of rows) for (const key of [...Object.values(row.maps as Record<string, LibraryMapRef>).map((ref) => ref.key), row.thumbKey, row.sphereKey]) if (key) wanted.add(key);
    mkdirSync(join(out, 'objects'), { recursive: true });
    const objects: LibraryPackObject[] = [];
    const queue = [...wanted].sort();
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let key = queue.shift(); key; key = queue.shift()) {
        assertLibraryKey(key);
        const file = join(out, 'objects', packObjectFile({ key })), digest = /([0-9a-f]{64})/.exec(key)![1]!;
        let bytes = existsSync(file) ? readFileSync(file) : null;
        if (!bytes || sha256Hex(bytes) !== digest) {
          bytes = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: TEST_BUCKET.name, Key: key }))).Body!.transformToByteArray());
          if (sha256Hex(bytes) !== digest) throw new Error(`sha256 mismatch: ${key}`);
          writeFileSync(`${file}.part`, bytes);
          renameSync(`${file}.part`, file);
        }
        objects.push({ key, sha256: digest, bytes: bytes.byteLength, mime: key.endsWith('.png') ? 'image/png' : 'image/jpeg' });
      }
    }));
    objects.sort((a, b) => (a.key < b.key ? -1 : 1));
    const pack = libraryPackSchema.parse({ format: 1, exportedAt: new Date().toISOString(), libraryVersions, rows, objects });
    const text = `${JSON.stringify(pack)}\n`;
    writeFileSync(join(out, 'pack.json'), text);
    console.log(JSON.stringify({ out, libraryVersions, rows: rows.length, pickable: rows.filter((row) => row.aiPickable).length, visible: rows.filter((row) => row.visible).length, objects: objects.length, bytes: objects.reduce((sum, object) => sum + object.bytes, 0), packSha256: sha256Hex(Buffer.from(text)) }));
    return 0;
  } finally { await prisma.$disconnect(); }
}
main().then((code) => process.exit(code), (error: unknown) => { console.error((error as Error).message.slice(0, 3000)); process.exit(1); });
