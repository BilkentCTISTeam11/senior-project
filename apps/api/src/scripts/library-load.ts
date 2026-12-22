import { existsSync, readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { LIBRARY_REVIEW_FIELDS, libraryPackSchema, looksLike, packObjectFile, packRowDiff, packRowOf, sha256Hex, type LibraryPack, type LibraryPackObject, type LibraryPackRow } from '../photo-model/library-pack';

/**
 * OC-36: loads a pack of the material library (`scripts/matlib-pack.ts`) into a database and its asset bucket.
 *
 *   library-load <pack-dir> --pack-sha256 HEX --expect-database NAME --expect-bucket NAME [--update-review] [--per-second N] [--yes]
 *
 * Live: only through infra/library-load.sh. No .env file is read: DATABASE_URL, S3_ENDPOINT, S3_BUCKET and the asset token come
 * from the environment.
 * - A dry run unless `--yes`: it hashes every file of the pack, checks every row (licence record included), asks the database and
 *   looks at every object, and prints the plan.
 * - Nothing is ever deleted or overwritten. A row that is there and equal is left; one that differs stops the run before any
 *   write. `--update-review` allows the review fields (class, names, visibility, pickable, review date) to change, nothing else.
 * - Objects first, then all rows in one transaction: a row is never live without its maps. A stopped run is repeated; what is
 *   already stored is recognised (MD5 = ETag of a single upload, else its bytes are read and hashed).
 * Exit codes: 0 done or dry run, 1 refused or failed, 2 usage.
 */
export class UsageError extends Error {}
export class Refused extends Error {}

export interface LoadArgs { dir: string; packSha256: string; database: string; bucket: string; updateReview: boolean; perSecond: number; yes: boolean }

export function parseLoadArgs(argv: readonly string[]): LoadArgs {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (['--pack-sha256', '--expect-database', '--expect-bucket', '--per-second'].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      values[arg] = value;
    } else if (arg === '--yes' || arg === '--update-review') flags.add(arg);
    else if (arg.startsWith('-')) throw new UsageError(`unknown argument ${arg}`);
    else positional.push(arg);
  }
  const perSecond = Number(values['--per-second'] ?? 20);
  if (positional.length !== 1) throw new UsageError('one pack directory is needed');
  if (!/^[0-9a-f]{64}$/.test(values['--pack-sha256'] ?? '')) throw new UsageError('--pack-sha256 needs the sha256 the pack script printed');
  if (!values['--expect-database'] || !values['--expect-bucket']) throw new UsageError('--expect-database and --expect-bucket are needed');
  if (!Number.isFinite(perSecond) || perSecond <= 0 || perSecond > 200) throw new UsageError('--per-second must be over 0 and at most 200');
  return { dir: positional[0]!, packSha256: values['--pack-sha256']!, database: values['--expect-database'], bucket: values['--expect-bucket'], updateReview: flags.has('--update-review'), perSecond, yes: flags.has('--yes') };
}

/** The pack, checked; every object's file hashed. */
export async function readPack(dir: string, expectedSha256: string): Promise<LibraryPack> {
  const path = join(dir, 'pack.json');
  if (!existsSync(path)) throw new Refused(`no pack.json in ${dir}`);
  const text = readFileSync(path);
  const got = sha256Hex(text);
  if (got !== expectedSha256) throw new Refused(`pack.json has sha256 ${got}, not the one named`);
  const parsed = libraryPackSchema.safeParse(JSON.parse(text.toString('utf8')));
  if (!parsed.success) throw new Refused(`the pack is not valid: ${parsed.error.issues.slice(0, 10).map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
  for (const object of parsed.data.objects) await objectBytes(dir, object);
  return parsed.data;
}

async function objectBytes(dir: string, object: LibraryPackObject): Promise<Buffer> {
  const file = join(dir, 'objects', packObjectFile(object));
  const size = await stat(file).then((s) => s.size, () => -1);
  if (size !== object.bytes) throw new Refused(`${file}: ${size < 0 ? 'missing' : `${size} bytes, not ${object.bytes}`}`);
  const bytes = await readFile(file);
  if (sha256Hex(bytes) !== object.sha256) throw new Refused(`${file}: the bytes do not match their sha256`);
  if (!looksLike(bytes, object.mime)) throw new Refused(`${file}: not ${object.mime}`);
  return bytes;
}

export interface ObjectStore {
  /** The stored object's size and ETag; null when there is none. */
  head(key: string): Promise<{ bytes: number; etag: string; mime: string } | null>;
  get(key: string): Promise<Uint8Array>;
  /** Writes only when the key is free; false when something is there. */
  putNew(key: string, bytes: Uint8Array, mime: string): Promise<boolean>;
}

const statusOf = (error: unknown): number | undefined => (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

export function s3Store(client: S3Client, bucket: string): ObjectStore {
  return {
    async head(key) {
      try {
        const found = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return { bytes: found.ContentLength ?? -1, etag: (found.ETag ?? '').replace(/"/g, ''), mime: found.ContentType ?? '' };
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    },
    get: async (key) => (await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body!.transformToByteArray(),
    async putNew(key, bytes, mime) {
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: mime, CacheControl: 'public, max-age=31536000, immutable', IfNoneMatch: '*' }));
        return true;
      } catch (error) {
        // 412: it is there. 409: another run is writing it now. Both: what is stored is read and compared.
        if (statusOf(error) === 412 || statusOf(error) === 409) return false;
        throw error;
      }
    },
  };
}

/** Throws when the stored object is not these bytes; false when there is none. */
async function storedAs(store: ObjectStore, object: LibraryPackObject, bytes: Uint8Array): Promise<boolean> {
  const head = await store.head(object.key);
  if (!head) return false;
  if (head.mime !== object.mime) throw new Refused(`${object.key} is stored as ${head.mime || 'no type'}; nothing is overwritten`);
  if (head.bytes === object.bytes && head.etag === createHash('md5').update(bytes).digest('hex')) return true;
  if (head.bytes === object.bytes && sha256Hex(await store.get(object.key)) === object.sha256) return true;
  throw new Refused(`${object.key} is stored with other bytes; nothing is overwritten`);
}

export interface RowPlan { create: LibraryPackRow[]; same: number; update: { id: string; row: LibraryPackRow; fields: string[] }[] }

export async function planRows(db: Pick<Prisma.TransactionClient, 'libraryMaterial'>, pack: LibraryPack, updateReview: boolean): Promise<RowPlan> {
  const stored = await db.libraryMaterial.findMany({ where: { slug: { in: pack.rows.map((row) => row.slug) } } });
  const parents = stored.flatMap((row) => (row.duplicateOfId ? [row.duplicateOfId] : []));
  const slugById = new Map((await db.libraryMaterial.findMany({ where: { id: { in: parents } }, select: { id: true, slug: true } })).map((row) => [row.id, row.slug]));
  const known = new Map(stored.map((row) => [`${row.slug}@${row.revision}`, row]));
  const plan: RowPlan = { create: [], same: 0, update: [] };
  const refused: string[] = [];
  for (const row of pack.rows) {
    const there = known.get(`${row.slug}@${row.revision}`);
    if (!there) { plan.create.push(row); continue; }
    const fields = packRowDiff(packRowOf(there, slugById), row);
    if (fields.length === 0) plan.same++;
    else if (updateReview && fields.every((field) => (LIBRARY_REVIEW_FIELDS as readonly string[]).includes(field))) plan.update.push({ id: there.id, row, fields });
    else refused.push(`${row.slug}@${row.revision} (${fields.join(', ')})`);
  }
  if (refused.length > 0) throw new Refused(`${refused.length} rows are there and differ; nothing is overwritten: ${refused.slice(0, 10).join('; ')}`);
  return plan;
}

const dataOf = ({ duplicateOf: _duplicateOf, licenceFetchedAt, reviewedAt, fileShas, features, params, maps, masterKeys, ...row }: LibraryPackRow) => ({
  ...row, licenceFetchedAt: licenceFetchedAt ? new Date(licenceFetchedAt) : null, reviewedAt: reviewedAt ? new Date(reviewedAt) : null,
  fileShas: fileShas as Prisma.InputJsonValue, features: features as Prisma.InputJsonValue, params: params as Prisma.InputJsonValue, maps: maps as unknown as Prisma.InputJsonValue, masterKeys: masterKeys as Prisma.InputJsonValue,
});

/** The rows, in one transaction, one loader at a time; read again and compared before the commit. */
export async function writeRows(prisma: PrismaClient, pack: LibraryPack, updateReview: boolean): Promise<{ created: number; updated: number; same: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('library-load'))`;
    const plan = await planRows(tx, pack, updateReview);
    await tx.libraryMaterial.createMany({ data: plan.create.map(dataOf) });
    for (const { id, row } of plan.update) {
      const data = dataOf(row);
      await tx.libraryMaterial.update({ where: { id }, data: Object.fromEntries(LIBRARY_REVIEW_FIELDS.map((field): [string, unknown] => (field === 'duplicateOf' ? ['duplicateOfId', null] : [field, data[field]]))) });
    }
    for (const row of [...plan.create, ...plan.update.map((update) => update.row)]) {
      if (!row.duplicateOf) continue;
      const parent = await tx.libraryMaterial.findFirstOrThrow({ where: { slug: row.duplicateOf }, orderBy: { revision: 'desc' } });
      await tx.libraryMaterial.update({ where: { slug_revision: { slug: row.slug, revision: row.revision } }, data: { duplicateOfId: parent.id } });
    }
    const after = await planRows(tx, pack, false);
    if (after.same !== pack.rows.length) throw new Refused(`after the write ${pack.rows.length - after.same} rows are missing; rolled back`);
    return { created: plan.create.length, updated: plan.update.length, same: plan.same };
  }, { timeout: 180_000, maxWait: 30_000 });
}

/** Looks at every object and, with `write`, stores the missing ones, at most `perSecond` a second. */
export async function loadObjects(store: ObjectStore, dir: string, pack: LibraryPack, options: { write: boolean; perSecond: number; out: (line: string) => void; sleep?: (ms: number) => Promise<void> }): Promise<{ stored: number; missing: number; written: number; missingBytes: number }> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tally = { stored: 0, missing: 0, written: 0, missingBytes: 0 };
  const retried = async <T>(run: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try { return await run(); } catch (error) {
        const status = statusOf(error);
        if (error instanceof Refused || attempt === 5 || (status !== undefined && status < 500 && status !== 429 && status !== 408)) throw error;
        await sleep(500 * 2 ** attempt);
      }
    }
  };
  const lanes = 8, queue = [...pack.objects];
  let done = 0;
  await Promise.all(Array.from({ length: lanes }, async () => {
    for (let object = queue.shift(); object; object = queue.shift()) {
      const started = Date.now(), one = object;
      try {
        // The bytes that are hashed are the bytes that are sent.
        const bytes = await objectBytes(dir, one);
        if (await retried(() => storedAs(store, one, bytes))) tally.stored++;
        else {
          tally.missing++;
          tally.missingBytes += one.bytes;
          if (options.write) {
            if (await retried(() => store.putNew(one.key, bytes, one.mime))) tally.written++;
            if (!(await retried(() => storedAs(store, one, bytes)))) throw new Refused(`${one.key} is not there after its upload`);
          }
        }
      } catch (error) { queue.length = 0; throw error; }
      if (++done % 1000 === 0) options.out(`objects: ${done} of ${pack.objects.length}`);
      await sleep(Math.max(0, (lanes * 1000) / options.perSecond - (Date.now() - started)));
    }
  }));
  return tally;
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv = process.env, out: (line: string) => void = console.log): Promise<number> {
  let args: LoadArgs;
  try { args = parseLoadArgs(argv); } catch (error) {
    out(`${(error as Error).message}\nusage: library-load <pack-dir> --pack-sha256 HEX --expect-database NAME --expect-bucket NAME [--update-review] [--per-second N] [--yes]`);
    return 2;
  }
  let prisma: PrismaClient | null = null;
  try {
    for (const name of ['DATABASE_URL', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) if (!env[name]) throw new Refused(`${name} is not set`);
    if (env.S3_BUCKET !== args.bucket) throw new Refused(`S3_BUCKET is ${env.S3_BUCKET}, not ${args.bucket}`);
    const pack = await readPack(args.dir, args.packSha256);
    out(`pack: releases ${pack.libraryVersions.join(',')}, ${pack.rows.length} rows (${pack.rows.filter((row) => row.visible).length} visible, ${pack.rows.filter((row) => row.aiPickable).length} pickable), ${pack.objects.length} objects, ${pack.objects.reduce((sum, object) => sum + object.bytes, 0)} bytes; every file matches its sha256`);
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL! }) });
    const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    if (row?.db !== args.database) throw new Refused(`the database is ${row?.db}, not ${args.database}`);
    const plan = await planRows(prisma, pack, args.updateReview);
    out(`database ${row.db}: ${plan.create.length} rows to add, ${plan.update.length} reviews to update, ${plan.same} already there and equal`);
    for (const update of plan.update.slice(0, 20)) out(`  ${update.row.slug}: ${update.fields.join(', ')}`);
    const store = s3Store(new S3Client({ endpoint: env.S3_ENDPOINT, region: env.S3_REGION ?? 'auto', forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false', credentials: { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY! } }), args.bucket);
    const objects = await loadObjects(store, args.dir, pack, { write: args.yes, perSecond: args.perSecond, out });
    out(`bucket ${args.bucket}: ${objects.stored} objects already there, ${objects.missing} missing (${objects.missingBytes} bytes), ${objects.written} written`);
    if (!args.yes) { out('dry run: nothing written; run again with --yes to apply'); return 0; }
    const rows = await writeRows(prisma, pack, args.updateReview);
    out(`done: ${rows.created} rows added, ${rows.updated} reviews updated, ${rows.same} unchanged; all ${pack.rows.length} read back equal`);
    return 0;
  } catch (error) {
    // A client's error may carry the connection string: only our own refusals are said in full.
    out(error instanceof Refused ? `refused: ${error.message}` : `failed: ${(error as Error).name} ${(error as { code?: string }).code ?? statusOf(error) ?? ''}`);
    return 1;
  } finally { await prisma?.$disconnect(); }
}

if (require.main === module) void main(process.argv.slice(2)).then((code) => process.exit(code));
