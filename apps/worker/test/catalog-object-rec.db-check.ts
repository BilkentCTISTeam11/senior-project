import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import {
  OBJECT_SET_PINS,
  OBJECT_SIZE_TABLE_REC,
  loadObjectSet,
  loadObjectSetUnpinned,
  objectFamilyIds,
  objectIds,
  objectRecordSha256,
  objectUploadPlan,
  serializeObjectSet,
  buildObjectSet,
  type LoadedObjectSet,
} from '@keyif/catalog-manifest/object-import';
import { insert, SQL_NOW } from '../src/catalog-import/apply.js';
import { run } from '../src/catalog-import/cli.js';
import {
  GENERATOR_SCRIPT_PATH,
  OBJECT_IMPORT_SOURCE_PATH,
  OBJECT_WAVE_FILES,
  freezeObject,
} from '../src/catalog-import/object.js';
import { resolveProfile, type ImportTarget } from '../src/catalog-import/profile.js';
import { connectTarget } from '../src/catalog-import/target.js';
import {
  FIXTURE_IMAGE_DIGEST,
  FIXTURE_REC_SPOTS,
  unpinnedObjectImportSource,
  writeGenOutput,
} from '../src/catalog-import/testing/object-fixtures.js';

/**
 * CV2-04g S3 DB-check (spec §6, §11 "Importer"). Runs ONLY through test/run-catalog-object-rec.cjs: a scratch database
 * `keyif_cv216_scratch_<8 hex>` that runner creates with `prisma migrate deploy` + bootstrap and drops afterwards; the check refuses any other
 * name. The import goes through the real CLI (`--kind object --set rec`, profile `scratch`) with a frozen FIXTURE set (the real
 * `params-04g.json` and script, fixture closed-can GLBs/renders frozen by the real `freeze` into a temporary repository copy: the committed rec
 * pin stays null until the ai-server run). No object store is touched: the apply preflight is answered from the frozen scratch objects
 * (existence and byte length of each planned object), so nothing is uploaded anywhere.
 */
const SCRATCH = /^keyif_cv216_scratch_[a-f0-9]{8}$/;
const MARK = 'c204a3b';
const REC = 'renoda-blender:spot-recessed';
const repo = new URL('../../../', import.meta.url).pathname;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let db: pg.Client;
let env: Record<string, string>;
let target: ImportTarget;
let scratchDir: string;
let loaded: LoadedObjectSet;
const temps: string[] = [];
const evidence: Record<string, unknown> = {};

const one = async (sql: string, args: unknown[] = []) =>
  (await db.query(sql, args)).rows[0] as Loose;
const n = async (sql: string, args: unknown[] = []) => Number((await one(sql, args)).n);
const ids = () => loaded.set.records.map((r) => objectIds(r).productId);
const count = (status?: string) =>
  n(
    `SELECT count(*) AS n FROM products WHERE id=ANY($1::text[])${status ? ' AND status=$2' : ''}`,
    status ? [ids(), status] : [ids()],
  );

/** The apply preflight of this run: every planned object must exist in the frozen scratch with the planned length (no store involved). */
const scratchVerifier = async ({ key, bytes }: { url: string; key: string; bytes: number }) => {
  const object = objectUploadPlan(loaded.set).find((o) => o.key === key);
  if (!object) return { status: 404, bytes: 0 };
  const file = join(scratchDir, 'objects', `${object.sha256}.${key.split('.').pop()}`);
  return existsSync(file) && statSync(file).size === bytes
    ? { status: 200, bytes }
    : { status: 404, bytes: 0 };
};

async function cli(
  argv: string[],
  set: LoadedObjectSet = loaded,
): Promise<{ code: number | string; out: Loose[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const code = await run(argv, env, {
      objectSet: set,
      objectVerifyPublicObject: scratchVerifier,
    });
    return { code, out: log.mock.calls.map((c) => JSON.parse(String(c[0])) as Loose) };
  } catch (error) {
    return {
      code: (error as Error).message,
      out: log.mock.calls.map((c) => JSON.parse(String(c[0]))),
    };
  } finally {
    log.mockRestore();
  }
}
const last = (r: { out: Loose[] }) => r.out[r.out.length - 1]!;
const wave = ['--kind', 'object', '--set', 'rec', '--profile', 'scratch'];
const plan = async (set?: LoadedObjectSet) => last(await cli(['plan', ...wave], set));
const write = (sha: string) => ['--plan-sha256', sha, '--ack', sha.slice(0, 12), '--yes'];
const applyCli = (planSha: string, extra: string[] = []) =>
  cli(['apply', ...wave, ...write(planSha), '--tool-commit', MARK, ...extra]);
const switchCli = (mode: string, sha: string, extra: string[]) =>
  cli([mode, ...wave, ...write(sha), ...extra]);
const batches = async () =>
  (
    await db.query(
      "SELECT id,status,plan_sha256,counts FROM catalog_import_batches WHERE kind='BULK_OBJECT' AND selection_sha256=$1 ORDER BY created_at",
      [loaded.setSha256],
    )
  ).rows as Loose[];

beforeAll(async () => {
  expect(process.env.CV204G_DB_REVIEWED).toBe('1');
  const url = new URL(process.env.CV204G_SCRATCH_URL ?? '');
  const name = url.pathname.slice(1);
  expect(SCRATCH.test(name)).toBe(true);
  expect(['localhost', '127.0.0.1']).toContain(url.hostname);
  env = {
    DATABASE_URL: url.href,
    CATALOG_IMPORT_SCRATCH_DB: name,
    // No object store: the scratch profile still needs a syntactically valid target; nothing connects to it.
    S3_ENDPOINT: 'http://localhost:9000',
    S3_REGION: 'auto',
    S3_BUCKET: 'keyif-catalog',
    S3_ACCESS_KEY_ID: 'unused',
    S3_SECRET_ACCESS_KEY: 'unused',
    S3_FORCE_PATH_STYLE: 'true',
    ASSET_PUBLIC_URL: 'http://localhost:9000/keyif-catalog',
  };
  target = resolveProfile(env, 'scratch');
  expect(target.database).toBe(name);
  db = await connectTarget(target);
  expect((await one('SELECT current_database() AS db')).db).toBe(name);
  scratchDir = mkdtempSync(join(tmpdir(), 'cv204g-scratch-'));
  temps.push(scratchDir);
  const real = process.env.CV204G_REAL_SCRATCH;
  if (real) {
    // The REAL committed set (ai-server run frozen on the Mac): its 12 objects are copied from the Mac scratch directory `freeze` wrote.
    expect(real.startsWith('/')).toBe(true);
    loaded = loadObjectSet(undefined, OBJECT_SET_PINS.rec, 'rec');
    cpSync(join(real, 'objects'), join(scratchDir, 'objects'), { recursive: true });
    mkdirSync(join(scratchDir, 'out'));
  } else {
    const root = mkdtempSync(join(tmpdir(), 'cv204g-repo-'));
    const gen = mkdtempSync(join(tmpdir(), 'cv204g-gen-'));
    temps.push(root, gen);
    const files = OBJECT_WAVE_FILES.rec;
    for (const rel of [files.params, GENERATOR_SCRIPT_PATH, OBJECT_IMPORT_SOURCE_PATH]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(repo, rel), join(root, rel));
    }
    const source = join(root, OBJECT_IMPORT_SOURCE_PATH);
    writeFileSync(source, unpinnedObjectImportSource(readFileSync(source, 'utf8'), 'rec'));
    mkdirSync(dirname(join(root, files.set)), { recursive: true });
    await writeGenOutput(gen, root, FIXTURE_REC_SPOTS, {}, 'params-04g.json');
    const frozen = await freezeObject({
      expectedImageDigest: FIXTURE_IMAGE_DIGEST,
      repoRoot: root,
      scratch: scratchDir,
      gen,
      wave: 'rec',
    });
    loaded = loadObjectSet(
      readFileSync(frozen.setPath, 'utf8'),
      { setSha256: frozen.setSha256, verifyReportSha256: frozen.verifyReportSha256 },
      'rec',
    );
  }
  evidence.real = !!real;
  evidence.set = { setSha256: loaded.setSha256, verifyReportSha256: loaded.verifyReportSha256 };
}, 120_000);
afterAll(async () => {
  await db?.end();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
  console.info(`CV204G evidence ${JSON.stringify(evidence)}`);
});

describe('CV2-04g S3 recessed object wave on a scratch database', () => {
  it('verify (offline, --set rec) passes and writes the verify report with the recess rules', async () => {
    const v = await cli(['verify', '--kind', 'object', '--set', 'rec', '--scratch', scratchDir]);
    expect(v.code, JSON.stringify(v)).toBe(0);
    expect(last(v)).toMatchObject({ ok: true, records: 3, objects: 12 });
    const report = readFileSync(join(scratchDir, 'out', 'verify.json'), 'utf8');
    expect(sha256(report)).toBe(loaded.verifyReportSha256);
    expect(report).toContain('recessRules');
  }, 120_000);

  it('plan on an empty database: 3 CREATE + 1 family CREATE in one chunk; the importer vendor is created by the apply (scratch copy)', async () => {
    const p = await plan();
    expect(p).toMatchObject({
      setId: 'cv216-04g-recessed',
      counts: { CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 },
      familyCounts: { CREATE: 1, NOOP: 0, CONFLICT: 0, BLOCK: 0 },
      chunks: 1,
      setSha256: loaded.setSha256,
    });
    evidence.plan = p.planSha256;
  });

  it('canary apply (--max-chunks 1 = the single chunk): products, assets_3d recess columns, family, provenance, batch identity', async () => {
    const p = await plan();
    const canary = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(canary.code, JSON.stringify(canary)).toBe(0);
    const c0 = last(canary).chunks[0];
    expect(c0).toMatchObject({ index: 0, canary: true, created: 3, families: [REC] });
    expect(last(canary).remainingChunks).toBe(0);
    expect(await count('ACTIVE')).toBe(3);
    // The recess metadata of every size is in the CURRENT VALIDATED asset row, in metres, shape CIRCLE.
    const rows = (
      await db.query(
        `SELECT p.name,p.kind,p.status,p.price::float AS price,p.width,p.depth,p.height,p.anchor_type,p.fixture_type,c.slug AS category,
                a.status AS asset_status,a.is_current,a.recess_depth,a.recess_shape,a.bounds_height,a.glb_url,a.mobile_glb_url
           FROM products p JOIN assets_3d a ON a.product_id=p.id JOIN categories c ON c.id=p.category_id
          WHERE p.id=ANY($1::text[]) ORDER BY p.width`,
        [ids()],
      )
    ).rows as Loose[];
    expect(
      rows.map((r) => [
        r.name,
        r.price,
        r.width,
        r.height,
        r.recess_depth,
        r.recess_shape,
        r.asset_status,
        r.is_current,
      ]),
    ).toEqual([
      ['Gömme Downlight LED Ø80', 200, 0.08, 0.06, 0.057, 'CIRCLE', 'VALIDATED', true],
      ['Gömme Downlight LED Ø100', 250, 0.1, 0.068, 0.065, 'CIRCLE', 'VALIDATED', true],
      ['Gömme Downlight LED Ø120', 350, 0.12, 0.072, 0.069, 'CIRCLE', 'VALIDATED', true],
    ]);
    for (const r of rows) {
      expect([r.kind, r.anchor_type, r.fixture_type, r.category]).toEqual([
        'OBJECT',
        'CEILING',
        'SPOT',
        'spot',
      ]);
      // depth = model height − 3 mm flange, below the model height (the S1 CHECKs and `resolveRecessMetadata` admit it).
      expect(r.recess_depth).toBeLessThan(r.bounds_height);
      expect(r.height - r.recess_depth).toBeCloseTo(0.003, 9);
    }
    // The family: Ø100 default, sort order by diameter, SIZE axis, provenance row on the canary batch.
    const fam = objectFamilyIds(REC);
    const members = (
      await db.query(
        'SELECT m.label,m.axis,m.is_default,m.sort_order FROM product_family_members m WHERE m.family_id=$1 ORDER BY m.sort_order',
        [fam.familyId],
      )
    ).rows as Loose[];
    expect(members.map((m) => [m.label, m.axis, m.is_default, m.sort_order])).toEqual([
      ['Ø80 mm', 'SIZE', false, 0],
      ['Ø100 mm', 'SIZE', true, 1],
      ['Ø120 mm', 'SIZE', false, 2],
    ]);
    const anchor = objectIds(loaded.set.records.find((r) => r.assetId === 'spot-rec-100')!);
    expect(
      await one(
        'SELECT batch_id,product_key,anchor_product_id FROM catalog_source_families WHERE id=$1',
        [fam.sourceFamilyId],
      ),
    ).toEqual({
      batch_id: c0.batchId,
      product_key: 'renoda-blender:spot-rec-100',
      anchor_product_id: anchor.productId,
    });
    // record_sha256 of the provenance rows includes the recess field.
    for (const r of loaded.set.records)
      expect(
        (
          await one('SELECT record_sha256 FROM catalog_source_products WHERE product_key=$1', [
            r.productKey,
          ])
        ).record_sha256,
      ).toBe(objectRecordSha256(r));
    expect(
      await one(
        'SELECT kind,selection_sha256,report_sha256,metadata_sha256,counts FROM catalog_import_batches WHERE id=$1',
        [c0.batchId],
      ),
    ).toMatchObject({
      kind: 'BULK_OBJECT',
      selection_sha256: loaded.setSha256,
      report_sha256: loaded.verifyReportSha256,
      metadata_sha256: loaded.set.records[0]!.generator.paramsSha256,
      counts: { canary: true, create: 3, families: [REC], chunk: 0, chunks: 1 },
    });
    // The c1 wave left nothing behind: no c1 product, and no other asset row carries a recess.
    expect(await n("SELECT count(*) AS n FROM products WHERE slug LIKE 'siva-ustu-%'")).toBe(0);
    expect(await n('SELECT count(*) AS n FROM assets_3d WHERE recess_depth IS NOT NULL')).toBe(3);
    evidence.canary = c0.batchId;
  }, 120_000);

  it('the S1 CHECKs hold on the written rows: a positive depth needs a shape; CIRCLE is accepted; a bad shape is refused', async () => {
    const asset = objectIds(loaded.set.records[1]!).assetId;
    for (const [sql, ok] of [
      ['UPDATE assets_3d SET recess_shape=NULL WHERE id=$1', false],
      ["UPDATE assets_3d SET recess_shape='TRIANGLE' WHERE id=$1", false],
      ["UPDATE assets_3d SET recess_shape='CIRCLE' WHERE id=$1", true],
    ] as const) {
      await db.query('BEGIN');
      let failed = false;
      try {
        await db.query(sql, [asset]);
      } catch {
        failed = true;
      }
      await db.query('ROLLBACK');
      expect(failed, sql).toBe(!ok);
    }
  });

  it('a second plan is all NOOP and apply writes nothing; a changed depth is CONFLICT source_revision_changed (exit 3)', async () => {
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
    expect(p.familyCounts).toEqual({ CREATE: 0, NOOP: 1, CONFLICT: 0, BLOCK: 0 });
    const again = await applyCli(p.planSha256);
    expect(again.code, JSON.stringify(again)).toBe(0);
    expect(last(again).chunks).toEqual([]);
    expect(await count('ACTIVE')).toBe(3);
    // The same wave with Ø100 declared 1 mm deeper: a different record_sha256 and set, the product is not silently rewritten.
    const records = structuredClone(loaded.set.records);
    records[1]!.recess!.depth = 0.0655;
    const moved = loadObjectSetUnpinned(
      serializeObjectSet(buildObjectSet(records, undefined, 'rec')),
    );
    const q = await cli(['plan', ...wave], moved);
    expect(q.code).toBe(3);
    expect(last(q).issues).toEqual([
      {
        productKey: 'renoda-blender:spot-rec-100',
        class: 'CONFLICT',
        code: 'source_revision_changed',
      },
    ]);
    expect(
      Number(
        (
          await one('SELECT recess_depth FROM assets_3d WHERE product_id=$1', [
            objectIds(records[1]!).productId,
          ])
        ).recess_depth,
      ),
    ).toBe(0.065);
  });

  it('deactivate --wave: 3 INACTIVE and apply refused object_halted; reactivate --wave restores them', async () => {
    const off = await switchCli('deactivate', loaded.setSha256, ['--wave']);
    expect(off.code, JSON.stringify(off)).toBe(0);
    expect(await count('INACTIVE')).toBe(3);
    // The recess columns stay (a hidden product keeps its asset); only the status moved.
    expect(await n('SELECT count(*) AS n FROM assets_3d WHERE recess_depth IS NOT NULL')).toBe(3);
    const p = await plan();
    expect((await applyCli(p.planSha256)).code).toBe('object_halted');
    const on = await switchCli('reactivate', loaded.setSha256, ['--wave']);
    expect(on.code, JSON.stringify(on)).toBe(0);
    expect(await count('ACTIVE')).toBe(3);
  }, 120_000);

  it('rollback: the family with a member in a saved design is retained whole (exit 3); once the reference is gone the batch rolls back including the recess rows; re-apply restores it', async () => {
    const [batch] = (await batches()).filter((b) => b.status === 'APPLIED');
    const memberIds = ids();
    const user = randomUUID();
    await insert(db, 'users', {
      id: user,
      email: `cv204g-${user.slice(0, 8)}@example.test`,
      password_hash: 'x',
      role: 'END_USER',
      name: 'Design owner',
      email_verified: true,
      updated_at: SQL_NOW,
    });
    const room = randomUUID();
    await db.query(
      "INSERT INTO rooms(id,user_id,name,source,floor_polygon,ceiling_height,document,updated_at) VALUES($1,$2,'Oda','CONFIGURATOR_RECT','[[0,0],[4,0],[4,3],[0,3]]'::jsonb,2.7,'{}'::jsonb,now())",
      [room, user],
    );
    const design = randomUUID();
    await db.query(
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,'Gömme spotlu oda',$4::jsonb,now())",
      [design, user, room, JSON.stringify({ items: [{ id: 'i1', productId: memberIds[2] }] })],
    );
    const kept = await switchCli('rollback', batch!.plan_sha256, ['--batch', batch!.id]);
    expect(kept.code, JSON.stringify(kept)).toBe(3);
    const r1 = kept.out.find((l) => l.batch)!.batch.result;
    expect(r1).toMatchObject({ removed: [], familiesRetained: [objectFamilyIds(REC).familyId] });
    expect([...r1.retained].sort()).toEqual([...memberIds].sort());
    expect(await count()).toBe(3);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [batch!.id])).status,
    ).toBe('APPLIED');
    await db.query('DELETE FROM designs WHERE id=$1', [design]);
    const again = await switchCli('rollback', batch!.plan_sha256, ['--batch', batch!.id]);
    expect(again.code, JSON.stringify(again)).toBe(0);
    const r2 = again.out.find((l) => l.batch)!.batch.result;
    expect([...r2.removed].sort()).toEqual([...memberIds].sort());
    expect(r2.familiesRemoved).toEqual([objectFamilyIds(REC).familyId]);
    expect(await count()).toBe(0);
    expect(await n('SELECT count(*) AS n FROM assets_3d WHERE recess_depth IS NOT NULL')).toBe(0);
    expect(
      await n("SELECT count(*) AS n FROM catalog_source_families WHERE source='renoda-blender'"),
    ).toBe(0);
    expect(
      (await one('SELECT status FROM catalog_import_batches WHERE id=$1', [batch!.id])).status,
    ).toBe('ROLLED_BACK');
    evidence.rollback = { retained: r1, removed: r2 };
    // Re-apply from a fresh plan: the wave is back with its recess metadata.
    const p = await plan();
    expect(p.counts).toEqual({ CREATE: 3, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    const re = await applyCli(p.planSha256, ['--max-chunks', '1']);
    expect(re.code, JSON.stringify(re)).toBe(0);
    expect(await count('ACTIVE')).toBe(3);
    expect(await n('SELECT count(*) AS n FROM assets_3d WHERE recess_depth IS NOT NULL')).toBe(3);
    expect((await plan()).counts).toEqual({ CREATE: 0, NOOP: 3, CONFLICT: 0, BLOCK: 0 });
    // The table the runner and the unit tests share.
    expect(OBJECT_SIZE_TABLE_REC).toHaveLength(3);
  }, 240_000);
});
