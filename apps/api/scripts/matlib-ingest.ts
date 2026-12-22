/**
 * OC-30 step 1 (spec S3–S5 with A15–A17): the material library ingest. Offline, resumable, no AI call. Built for the whole
 * catalogue (2,949 CC0 assets of Poly Haven and ambientCG); step 1 runs it on the curated starter pool only.
 *
 *   DATABASE_URL=... S3_ENDPOINT=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
 *   pnpm --filter @keyif/api exec tsx scripts/matlib-ingest.ts --pool starter [--library-version v1] \
 *     [--masters-dir <dir>] [--reuse-dir <spike raw dir>] [--log-dir <dir>] [--pace-ms 4000] [--dry-run] [--licence-read <SOURCE>:<sha>]
 *   pnpm --filter @keyif/api exec tsx scripts/matlib-ingest.ts --plan-all [--listing-dir <dir>]   (counts only, no network, no write)
 *
 * Writes only to the test stack (`test-stack-guard.ts`): rows into `library_material` of `oc_test_oc27`, the runtime pack and
 * thumbnails into `oc27-seed` under `matlib/<libraryVersion>/<sha256>.<ext>` (content-addressed, never overwritten). Masters
 * stay on disk (`--masters-dir`) with their sha256 in the row. A row whose slug exists with the same masters and maps is left
 * as it is; a changed one stops the run (a new revision is a deliberate step). Network: `net.ts` (https, allowlisted hosts on
 * every redirect, paced, size-capped, `MATLIB_USER_AGENT`). Step 1 reuses the spike's downloads (`--reuse-dir`) and fetches
 * only what is missing from the CDN hosts (no `api.polyhaven.com` call).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client';
import { classifyAmbientCg, classifyPolyHaven } from './lib/matlib/classify';
import { licenceText, LICENCE_PAGES, PacedFetcher } from './lib/matlib/net';
import { blackFineMarble, flutedNormal, measureColour, runtimeColour, runtimeMr, runtimeNormal, thumbOf, unzipExpected, type Measured } from './lib/matlib/process';
import { STARTER_POOL, type CuratedEntry } from './lib/matlib/starter-pool';
import { assertLibraryKey, assertTestBucket, assertTestDatabase, TEST_BUCKET } from './lib/matlib/test-stack-guard';

const TMP = '/home/ulas/work/oc27-tmp';
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const arg = (args: string[], name: string, fallback?: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };

interface MapRef { key: string; sha256: string; px: number; bytes: number; mime: string }
interface Masters { files: Record<string, string>; origin: string; colour?: string; normal?: string; rough?: string }

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const listingDir = resolve(arg(args, '--listing-dir', `${TMP}/matlib/api`)!);
  if (args.includes('--plan-all')) return planAll(listingDir);
  if (arg(args, '--pool') !== 'starter') { console.error('usage: --pool starter | --plan-all (see the header)'); return 2; }
  const version = arg(args, '--library-version', 'v1')!;
  const mastersDir = resolve(arg(args, '--masters-dir', `${TMP}/matlib-masters`)!);
  const reuseDir = arg(args, '--reuse-dir', `${TMP}/matlib/raw`);
  const logDir = resolve(arg(args, '--log-dir', `${TMP}/f4/ingest`)!);
  const dryRun = args.includes('--dry-run');
  const licenceRead = arg(args, '--licence-read');
  assertTestDatabase(process.env.DATABASE_URL);
  assertTestBucket(process.env.S3_ENDPOINT, TEST_BUCKET.name);
  const net = new PacedFetcher({ userAgent: process.env.MATLIB_USER_AGENT, paceMs: Number(arg(args, '--pace-ms', '4000')) });
  mkdirSync(mastersDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  const run = new Date().toISOString().replace(/[:.]/g, '-');
  const log: Record<string, unknown>[] = [];

  // Licence pages (A16: the extracted text's sha256 against the saved, read page's).
  const licences: Record<string, { url: string; sha256: string; fetchedAt: string }> = {};
  for (const [source, page] of Object.entries(LICENCE_PAGES)) {
    // The saved page a person read is pinned by its recorded sha256 (C §1); its text's sha256 is what a live page must match.
    const savedBytes = readFileSync(join(TMP, 'matlib/licences', source === 'POLYHAVEN' ? 'polyhaven-license.html' : 'ambientcg-license.html'));
    if (sha256(savedBytes) !== page.htmlSha256) { console.error(`STOP: the saved ${source} licence page is not the one read on 2026-12-21`); return 3; }
    const expected = sha256(Buffer.from(licenceText(savedBytes.toString('utf8'))));
    const live = (await net.get(page.url)).toString('utf8');
    const got = sha256(Buffer.from(licenceText(live)));
    if (got !== expected && licenceRead !== `${source}:${got}`) {
      console.error(`STOP: the ${source} licence page changed (text sha256 ${got}, recorded ${expected}). A person reads it, then --licence-read ${source}:${got}.`);
      return 3;
    }
    licences[source] = { url: page.url, sha256: got, fetchedAt: new Date().toISOString() };
  }

  const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION ?? 'auto', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! } });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  // Objects are planned first (sha256 and key only) and written only for a row that is new (review item 7).
  const pending: { key: string; bytes: Buffer; mime: string }[] = [];
  const put = async (bytes: Buffer, ext: string, mime: string): Promise<MapRef & { written: boolean }> => {
    const digest = sha256(bytes);
    const key = `${TEST_BUCKET.prefix}${version}/${digest}.${ext}`;
    assertLibraryKey(key);
    const meta = await import('sharp').then((m) => m.default(bytes).metadata());
    pending.push({ key, bytes, mime });
    return { key, sha256: digest, px: Math.max(meta.width ?? 0, meta.height ?? 0), bytes: bytes.byteLength, mime, written: false };
  };
  const flush = async (): Promise<number> => {
    let written = 0;
    for (const object of pending.splice(0)) {
      if (dryRun) continue;
      try { await s3.send(new HeadObjectCommand({ Bucket: TEST_BUCKET.name, Key: object.key })); continue; } catch { /* absent: write */ }
      await s3.send(new PutObjectCommand({ Bucket: TEST_BUCKET.name, Key: object.key, Body: object.bytes, ContentType: object.mime }));
      written++;
    }
    return written;
  };

  try {
    for (const entry of STARTER_POOL) {
      try {
        const masters = await mastersOf(entry, mastersDir, reuseDir, net);
        const read = (rel: string | undefined) => (rel ? readFileSync(join(mastersDir, rel)) : null);
        const colourMaster = entry.noColour ? null : entry.generated === 'black-fine-marble' ? await blackFineMarble() : read(masters.colour);
        const normalMaster = entry.generated === 'fluted-normal' ? await flutedNormal() : read(masters.normal);
        const roughMaster = read(masters.rough);
        const maps: Record<string, MapRef> = {};
        let measured: Measured | null = null;
        pending.length = 0;
        let written = 0;
        if (colourMaster) {
          const c = await runtimeColour(colourMaster);
          maps.colour = strip(await put(c, 'jpg', 'image/jpeg'));
          measured = await measureColour(c);
        }
        if (normalMaster) {
          const png = entry.generated === 'fluted-normal';
          const n = png ? normalMaster : await runtimeNormal(normalMaster);
          maps.normal = strip(await put(n, png ? 'png' : 'jpg', png ? 'image/png' : 'image/jpeg'));
        }
        if (roughMaster) {
          maps.mr = strip(await put(await runtimeMr(roughMaster, entry.params.roughness), 'jpg', 'image/jpeg'));
        }
        const thumbColour = maps.colour ? await runtimeColour(colourMaster!) : null;
        const thumb = await put(await thumbOf(thumbColour, entry.params.baseLinear ?? entry.params.defaultLinear), 'jpg', 'image/jpeg');
        const ph = entry.source === 'POLYHAVEN' ? phListing(listingDir)[entry.assetId!] : undefined;
        const acg = entry.source === 'AMBIENTCG' ? acgListing(listingDir)[entry.assetId!] : undefined;
        const repeat = entry.repeatMm ?? (ph?.dimensions ? [Math.round(ph.dimensions[0]! * 100) / 100, Math.round(ph.dimensions[1]! * 100) / 100] as [number, number] : [1000, 1000] as [number, number]);
        const grainAngle = entry.grainAngleDeg !== undefined ? entry.grainAngleDeg : (measured?.grainAngleDeg ?? null);
        const licence = entry.source === 'POLYHAVEN' || entry.source === 'AMBIENTCG' ? licences[entry.source]! : null;
        const data = {
          slug: entry.slug, libraryVersion: version, source: entry.source, sourceAssetId: entry.assetId ?? null,
          sourceUrl: entry.source === 'POLYHAVEN' ? `https://polyhaven.com/a/${entry.assetId}` : entry.source === 'AMBIENTCG' ? `https://ambientcg.com/a/${entry.assetId}` : null,
          licenceId: licence ? 'CC0-1.0' : 'OWN', licenceUrl: licence ? licence.url : 'https://renoda.invalid/own-generated',
          licencePageSha256: licence?.sha256 ?? null, licenceFetchedAt: licence ? new Date(licence.fetchedAt) : null,
          author: ph?.authors ? Object.keys(ph.authors).join(', ') : entry.source === 'AMBIENTCG' ? 'ambientCG (Lennart Demes)' : 'own',
          changes: changesOf(entry), fileShas: masters.files, derivedFrom: entry.derivedFrom ?? null,
          class: entry.class, family: entry.family, nameTr: entry.nameTr, nameEn: entry.nameEn,
          tags: [...new Set([...entry.tags, ...(ph?.tags ?? acg?.tags ?? [])])],
          colourLab: measured?.colourLab ?? [], contrast: measured?.contrast ?? null, anisotropy: measured?.anisotropy ?? null, grainAngleDeg: grainAngle,
          features: { ...(measured ? { hueSpreadDeg: measured.hueSpreadDeg, dctHash: measured.dctHash, measuredGrainAngleDeg: measured.grainAngleDeg } : {}), mastersOrigin: masters.origin, sourceCategory: ph?.categories ?? acg?.cat ?? null } as Prisma.InputJsonValue,
          repeatWidthMm: repeat[0], repeatHeightMm: repeat[1], scaleEstimated: entry.source === 'AMBIENTCG' || entry.source === 'PARAMETRIC',
          tintMode: entry.tintMode, params: entry.params as unknown as Prisma.InputJsonValue, maps: maps as unknown as Prisma.InputJsonValue,
          masterKeys: Object.fromEntries(Object.keys(masters.files).map((name) => [name, join(masterDirOf(entry), name)])) as Prisma.InputJsonValue,
          thumbKey: thumb.key, level: 'INGESTED', visible: true, aiPickable: false,
        };
        const existing = await prisma.libraryMaterial.findFirst({ where: { slug: entry.slug }, orderBy: { revision: 'desc' } });
        let outcome: string;
        // Every field the row derives from is compared (not the fetch dates); a change stops the run before any write.
        const derived = (r: Record<string, unknown>) => canonical(Object.fromEntries(DERIVED_FIELDS.map((f) => [f, r[f] ?? null])));
        if (!existing) {
          written = await flush();
          if (!dryRun) await prisma.libraryMaterial.create({ data: { ...data, revision: 1 } });
          outcome = dryRun ? 'would-write' : 'written';
        } else if (derived(existing as unknown as Record<string, unknown>) === derived(data as unknown as Record<string, unknown>)) {
          pending.length = 0;
          outcome = 'unchanged';
        } else {
          pending.length = 0;
          outcome = 'CHANGED (stopped: a new revision is a deliberate step)';
          log.push({ slug: entry.slug, source: entry.source, assetId: entry.assetId ?? null, outcome });
          console.error(`${entry.slug}: ${outcome}`);
          return 1;
        }
        log.push({ slug: entry.slug, source: entry.source, assetId: entry.assetId ?? null, outcome, objectsWritten: written, maps: Object.fromEntries(Object.entries(maps).map(([k, v]) => [k, { key: v.key, bytes: v.bytes, px: v.px }])), mastersOrigin: masters.origin, contrast: measured?.contrast ?? null, grainAngleDeg: grainAngle });
        console.log(`${entry.slug.padEnd(28)} ${outcome}  maps ${Object.keys(maps).join(',') || '-'}  ${masters.origin}`);
      } catch (error) {
        log.push({ slug: entry.slug, outcome: 'failed', error: (error as Error).message });
        console.error(`${entry.slug}: FAILED ${(error as Error).message}`);
      }
    }
  } finally {
    await prisma.$disconnect();
    writeFileSync(join(logDir, `${run}.json`), JSON.stringify({ run, version, dryRun, licences, userAgent: process.env.MATLIB_USER_AGENT ? 'custom' : 'default', requests: net.log, entries: log }, null, 1));
  }
  console.log(`log: ${join(logDir, `${run}.json`)}  requests: ${net.log.length}`);
  return log.some((e) => e.outcome === 'failed' || String(e.outcome).startsWith('CHANGED')) ? 1 : 0;
}

/** JSON with every object's keys sorted (jsonb reorders keys). */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
/** The row's fields a re-run compares (everything derived from the masters, the curated entry and the listing). */
const DERIVED_FIELDS = ['libraryVersion', 'source', 'sourceAssetId', 'sourceUrl', 'licenceId', 'licenceUrl', 'licencePageSha256', 'author', 'changes', 'fileShas', 'derivedFrom', 'class', 'family', 'nameTr', 'nameEn', 'tags', 'colourLab', 'contrast', 'anisotropy', 'grainAngleDeg', 'repeatWidthMm', 'repeatHeightMm', 'scaleEstimated', 'tintMode', 'params', 'maps', 'masterKeys', 'thumbKey'];
const strip = (ref: MapRef & { written?: boolean }): MapRef => ({ key: ref.key, sha256: ref.sha256, px: ref.px, bytes: ref.bytes, mime: ref.mime });
const masterDirOf = (entry: CuratedEntry): string => (entry.source === 'POLYHAVEN' ? `polyhaven/${entry.assetId}` : entry.source === 'AMBIENTCG' ? `ambientcg/${entry.assetId}` : `generated/${entry.slug}`);
const changesOf = (entry: CuratedEntry): string => (entry.source === 'PARAMETRIC' ? 'parametric: no source file'
  : entry.source === 'GENERATED' ? 'generated by scripts/lib/matlib/process.ts'
    : `runtime pack made from the masters: colour resized to 1024 (sRGB JPEG q85)${entry.noColour ? ' (not used: preset metal colour)' : ''}, normal (OpenGL) resized to 512, roughness rescaled to mean ${entry.params.roughness} and packed into a glTF metallic-roughness map (512); tinted per product at finish time`);

/** The masters of one entry, from the masters folder, the spike's downloads, or the CDN (A17). Paths relative to `root`. */
async function mastersOf(entry: CuratedEntry, root: string, reuseDir: string | undefined, net: PacedFetcher): Promise<Masters> {
  if (entry.source === 'PARAMETRIC' || entry.source === 'GENERATED') return { files: {}, origin: entry.source.toLowerCase() };
  const dir = masterDirOf(entry);
  mkdirSync(join(root, dir), { recursive: true });
  const id = entry.assetId!;
  const done = (names: Record<'colour' | 'normal' | 'rough', string>, origin: string): Masters => {
    const files: Record<string, string> = {};
    for (const name of readdirSync(join(root, dir)).sort()) files[name] = sha256(readFileSync(join(root, dir, name)));
    const pick = (n: string): string | undefined => (existsSync(join(root, dir, n)) ? join(dir, n) : undefined);
    return { files, origin, colour: pick(names.colour), normal: pick(names.normal), rough: pick(names.rough) };
  };
  if (entry.source === 'POLYHAVEN') {
    const names = { colour: `${id}_diff_2k.jpg`, normal: `${id}_nor_gl_2k.jpg`, rough: `${id}_rough_2k.jpg` };
    const spike = { colour: `${id}_diff_1k.jpg`, normal: `${id}_nor_gl_1k.jpg`, rough: `${id}_rough_1k.jpg` };
    if (existsSync(join(root, dir, spike.colour))) return done(spike, 'spike download (1K)');
    if (existsSync(join(root, dir, names.colour))) return done(names, 'CDN (2K)');
    const reuse = reuseDir ? join(reuseDir, `ph-${id}`) : null;
    if (reuse && existsSync(join(reuse, 'diff.jpg'))) {
      writeFileSync(join(root, dir, spike.colour), readFileSync(join(reuse, 'diff.jpg')));
      writeFileSync(join(root, dir, spike.normal), readFileSync(join(reuse, 'nor.jpg')));
      writeFileSync(join(root, dir, spike.rough), readFileSync(join(reuse, 'rough.jpg')));
      return done(spike, 'spike download (1K)');
    }
    for (const [map, name] of [['diff', names.colour], ['nor_gl', names.normal], ['rough', names.rough]] as const) {
      writeFileSync(join(root, dir, name), await net.get(`https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/${id}/${id}_${map}_2k.jpg`));
    }
    return done(names, 'CDN (2K)');
  }
  const names2k = { colour: `${id}_2K-JPG_Color.jpg`, normal: `${id}_2K-JPG_NormalGL.jpg`, rough: `${id}_2K-JPG_Roughness.jpg` };
  const names1k = { colour: `${id}_1K-JPG_Color.jpg`, normal: `${id}_1K-JPG_NormalGL.jpg`, rough: `${id}_1K-JPG_Roughness.jpg` };
  if (existsSync(join(root, dir, names1k.colour)) || existsSync(join(root, dir, names1k.rough))) return done(names1k, 'spike download (1K)');
  if (existsSync(join(root, dir, names2k.colour)) || existsSync(join(root, dir, names2k.rough))) return done(names2k, 'CDN (2K)');
  const reuse = reuseDir ? join(reuseDir, `acg-${id}`) : null;
  if (reuse && existsSync(reuse)) {
    for (const name of readdirSync(reuse).filter((n) => /_1K-JPG_(Color|NormalGL|Roughness|Metalness|Opacity)\.jpg$/.test(n))) writeFileSync(join(root, dir, name), readFileSync(join(reuse, name)));
    return done(names1k, 'spike download (1K)');
  }
  // The zip is the master as downloaded (kept, its sha256 recorded); the maps are extracted from it into the masters folder.
  const zip = join(root, dir, `${id}_2K-JPG.zip`);
  if (!existsSync(zip)) writeFileSync(zip, await net.get(`https://ambientcg.com/get?file=${id}_2K-JPG.zip`));
  mkdirSync(join(root, '.scratch'), { recursive: true });
  const scratch = mkdtempSync(join(root, '.scratch', 'zip-'));
  try {
    const out = join(scratch, 'x');
    mkdirSync(out);
    const kept = unzipExpected(zip, out, id);
    for (const name of kept) writeFileSync(join(root, dir, name), readFileSync(join(out, name)));
    if (!kept.some((name) => /_(Color|Roughness)\.jpg$/.test(name))) throw new Error(`no colour or roughness map in ${id}_2K-JPG.zip (${kept.length} kept)`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return done(names2k, 'CDN (2K)');
}

type PhListing = Record<string, { dimensions?: number[]; authors?: Record<string, string>; categories?: string[]; tags?: string[] }>;
type AcgListing = Record<string, { cat: string; tags: string[]; dim: number[] }>;
let phCache: PhListing | null = null;
const phListing = (dir: string): PhListing => (phCache ??= JSON.parse(readFileSync(join(dir, 'ph-textures.json'), 'utf8')) as PhListing);
let acgCache: AcgListing | null = null;
const acgListing = (dir: string): AcgListing => (acgCache ??= JSON.parse(readFileSync(join(dir, 'acg-index.json'), 'utf8')) as AcgListing);

/** `--plan-all`: what the full run would do with every listed asset (class, visible/hidden/skipped), from the saved listings. */
function planAll(listingDir: string): number {
  const counts: Record<string, number> = {};
  const add = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };
  const ph = phListing(listingDir);
  for (const value of Object.values(ph)) { const c = classifyPolyHaven(value.categories ?? [], value.dimensions); add(`polyhaven ${c.skip ? 'skipped' : c.visible ? 'visible' : 'hidden'}`); add(`class ${c.class}`); }
  const acg = acgListing(listingDir);
  for (const value of Object.values(acg)) { const c = classifyAmbientCg(value.cat); add(`ambientcg ${c.skip ? 'skipped' : c.visible ? 'visible' : 'hidden'}`); add(`class ${c.class}`); }
  console.log(JSON.stringify({ polyhaven: Object.keys(ph).length, ambientcg: Object.keys(acg).length, counts }, null, 1));
  return 0;
}

main().then((code) => process.exit(code), (error: unknown) => { console.error((error as Error).message); process.exit(2); });
