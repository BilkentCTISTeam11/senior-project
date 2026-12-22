/**
 * OC-30 step 1 (A14): the database/bucket side of the `LibraryResolver` port. Reads the library rows of one release from the
 * test database and their runtime maps from the test bucket, checks every map's sha256, and writes an export folder
 * (`library.json` + `maps/<sha256>.<ext>`) that `fileLibraryResolver` reads (the offline re-finish, the QA boards).
 * Read-only on the database and the bucket; refused unless both are the test stack.
 *
 *   DATABASE_URL=... S3_ENDPOINT=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
 *   pnpm --filter @keyif/api exec tsx scripts/matlib-export.ts <out-dir> [--library-version v1]
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import type { LibraryMaterialRow } from '../src/photo-model/library-material';
import { exportedMapName, type LibraryExport, type LibraryMapRef } from '../src/photo-model/library-store';
import { assertLibraryKey, assertTestBucket, assertTestDatabase, TEST_BUCKET } from './lib/matlib/test-stack-guard';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--library-version');
  const version = at >= 0 ? args.splice(at, 2)[1]! : 'v1';
  const out = args[0] ? resolve(args[0]) : null;
  if (!out) { console.error('usage: matlib-export.ts <out-dir> [--library-version v1]'); return 2; }
  assertTestDatabase(process.env.DATABASE_URL);
  assertTestBucket(process.env.S3_ENDPOINT, TEST_BUCKET.name);
  const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION ?? 'auto', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! } });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const rows = await prisma.libraryMaterial.findMany({ where: { libraryVersion: version }, orderBy: [{ slug: 'asc' }, { revision: 'desc' }] });
    const latest = rows.filter((row, i) => i === 0 || rows[i - 1]!.slug !== row.slug);
    mkdirSync(join(out, 'maps'), { recursive: true });
    const data: LibraryExport = { libraryVersion: version, exportedAt: new Date().toISOString(), rows: [] };
    let bytes = 0;
    for (const r of latest) {
      const maps = r.maps as { colour?: LibraryMapRef; normal?: LibraryMapRef; mr?: LibraryMapRef };
      for (const ref of Object.values(maps)) {
        if (!ref) continue;
        assertLibraryKey(ref.key);
        const res = await s3.send(new GetObjectCommand({ Bucket: TEST_BUCKET.name, Key: ref.key }));
        const body = Buffer.from(await res.Body!.transformToByteArray());
        if (createHash('sha256').update(body).digest('hex') !== ref.sha256) throw new Error(`sha256 mismatch: ${ref.key}`);
        writeFileSync(join(out, 'maps', exportedMapName(ref)), body);
        bytes += body.byteLength;
      }
      const row: LibraryMaterialRow = {
        slug: r.slug, revision: r.revision, libraryVersion: r.libraryVersion, source: r.source as LibraryMaterialRow['source'], sourceAssetId: r.sourceAssetId,
        class: r.class as LibraryMaterialRow['class'], family: r.family, tintMode: r.tintMode as LibraryMaterialRow['tintMode'],
        repeatWidthMm: r.repeatWidthMm, repeatHeightMm: r.repeatHeightMm, grainAngleDeg: r.grainAngleDeg, contrast: r.contrast,
        params: r.params as unknown as LibraryMaterialRow['params'],
      };
      data.rows.push({ row, maps });
    }
    writeFileSync(join(out, 'library.json'), `${JSON.stringify(data, null, 1)}\n`);
    console.log(JSON.stringify({ out, version, rows: data.rows.length, mapBytes: bytes }));
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main().then((code) => process.exit(code), (error: unknown) => { console.error((error as Error).message); process.exit(2); });
