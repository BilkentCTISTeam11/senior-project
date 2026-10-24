/** Local-only OPS-01 IO. Personal rows and subprocess output never reach stdout/stderr. */
import { createRequire } from 'node:module';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  COLUMNS,
  MAIN_WORKTREE,
  transform,
  mapCatalog,
  generateSql,
  parsePlanCode,
  computeQuota,
  type Bundle,
  type CatalogSnapshot,
} from './core.mts';

const scratch = '/private/tmp/keyif-ops-import';
const ownerEmail = 'ulascete12@hotmail.com';
const requireMain = createRequire(resolve(MAIN_WORKTREE, 'apps/api/package.json'));
const { Client } = requireMain('pg');
const target = 'keyif_ops_import';
const dbConfig = (database: string) => {
  if (!['keyif_mobile', target].includes(database)) throw new Error('DatabaseForbidden');
  return {
    host: '127.0.0.1',
    port: 5432,
    user: 'keyif',
    password: 'keyif',
    database,
    options: '-c default_transaction_read_only=on',
    application_name: 'ops01_readonly',
  };
};
function secureDir() {
  if (!existsSync(scratch)) mkdirSync(scratch, { mode: 0o700 });
  const s = lstatSync(scratch);
  if (s.isSymbolicLink() || !s.isDirectory() || s.uid !== process.getuid?.())
    throw new Error('ScratchUnsafe');
  chmodSync(scratch, 0o700);
}
function file(name: string) {
  if (!/^[a-z-]+\.(json|sql|log)$/.test(name)) throw new Error('ArtifactNameInvalid');
  return resolve(scratch, name);
}
function save(name: string, value: unknown) {
  const p = file(name),
    fd = openSync(p, 'wx', 0o600);
  try {
    writeFileSync(fd, typeof value === 'string' ? value : JSON.stringify(value));
  } finally {
    closeSync(fd);
  }
}
function load(name: string): any {
  const p = file(name),
    stat = lstatSync(p);
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    (stat.mode & 0o777) !== 0o600 ||
    stat.uid !== process.getuid?.()
  )
    throw new Error('ArtifactUnsafe');
  return JSON.parse(readFileSync(p, 'utf8'));
}
function emit(value: unknown) {
  console.log(JSON.stringify(value));
}
async function readDb(database: string, callback: (db: any) => Promise<any>) {
  const db = new Client(dbConfig(database));
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const guard = await db.query(
      "SELECT current_database() AS db, current_setting('transaction_read_only') AS ro",
    );
    if (guard.rows[0].db !== database || guard.rows[0].ro !== 'on')
      throw new Error('ReadOnlyGuard');
    const result = await callback(db);
    await db.query('COMMIT');
    return result;
  } finally {
    await db.end();
  }
}
async function exportOwner() {
  const bundle: Bundle = await readDb('keyif_mobile', async (db) => {
    const cols = (table: keyof typeof COLUMNS) =>
      COLUMNS[table].map((c) => '"' + c + '"').join(',');
    const users = await db.query(
      `SELECT ${cols('users')} FROM users WHERE lower(email)=$1 AND deleted_at IS NULL`,
      [ownerEmail],
    );
    if (users.rows.length !== 1 || users.rows[0].role !== 'END_USER')
      throw new Error('OwnerAmbiguous');
    const user = users.rows[0];
    user.email = user.email.toLowerCase();
    const consents = (
      await db.query(
        `SELECT ${cols('user_consents')} FROM user_consents WHERE user_id=$1 ORDER BY id`,
        [user.id],
      )
    ).rows;
    const rooms = (
      await db.query(
        `SELECT ${cols('rooms')} FROM rooms WHERE user_id=$1 AND deleted_at IS NULL ORDER BY id`,
        [user.id],
      )
    ).rows;
    const designs = (
      await db.query(
        `SELECT ${cols('designs')} FROM designs WHERE user_id=$1 AND deleted_at IS NULL AND room_id=ANY($2::text[]) ORDER BY id`,
        [user.id, rooms.map((r: any) => r.id)],
      )
    ).rows;
    const items = designs.flatMap((d: any) => (Array.isArray(d.scene?.items) ? d.scene.items : []));
    const productIds = [
      ...new Set(items.map((i: any) => i.productId).filter((i: any) => typeof i === 'string')),
    ];
    const variantIds = [
      ...new Set(items.map((i: any) => i.variantId).filter((i: any) => typeof i === 'string')),
    ];
    const products = (
      await db.query('SELECT id,slug FROM products WHERE id=ANY($1::text[])', [productIds])
    ).rows;
    const variants = (
      await db.query(
        'SELECT v.id,p.slug AS product_slug,v.name FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=ANY($1::text[])',
        [variantIds],
      )
    ).rows;
    return { user, consents, rooms, designs, products, variants };
  });
  save('export.json', bundle);
  emit({
    stage: 'export',
    users: 1,
    consents: bundle.consents.length,
    rooms: bundle.rooms.length,
    designs: bundle.designs.length,
    referenced_products: bundle.products.length,
    referenced_variants: bundle.variants.length,
  });
}
async function catalog() {
  const planCode = parsePlanCode(process.env.KEYIF_IMPORT_PLAN_CODE);
  const snapshot: CatalogSnapshot = await readDb(target, async (db) => {
    let plan: CatalogSnapshot['plan'];
    if (planCode) {
      const plans = (
        await db.query(
          "SELECT id,code,room_quota,design_quota,ai_allowance FROM plan_definitions WHERE code=$1 AND audience='END_USER'",
          [planCode],
        )
      ).rows;
      if (plans.length !== 1) throw new Error('ImportPlanUnknown');
      plan = { ...plans[0], source: 'explicit' as const };
    } else {
      const plans = (
        await db.query(
          "SELECT id,code,room_quota,design_quota,ai_allowance FROM plan_definitions WHERE audience='END_USER' AND is_default",
        )
      ).rows;
      if (plans.length !== 1) throw new Error('DefaultPlanAmbiguous');
      plan = { ...plans[0], source: 'default' as const };
    }
    const products = (
      await db.query(
        `SELECT p.id,p.slug,coalesce(a.version,1) AS "assetVersion",coalesce((SELECT json_agg(json_build_object('id',v.id,'name',v.name) ORDER BY v.id) FROM product_variants v WHERE v.product_id=p.id),'[]'::json) AS variants FROM products p LEFT JOIN LATERAL (SELECT version FROM assets_3d WHERE product_id=p.id AND is_current AND status='VALIDATED' ORDER BY version DESC LIMIT 1) a ON true WHERE p.deleted_at IS NULL ORDER BY p.id`,
      )
    ).rows;
    return { products, plan };
  });
  save('catalog.json', snapshot);
  emit({
    stage: 'snapshot',
    products: snapshot.products.length,
    variants: snapshot.products.reduce((n, p) => n + p.variants.length, 0),
    plan_code: snapshot.plan.code,
    plan_source: snapshot.plan.source,
    room_quota: snapshot.plan.room_quota,
    design_quota: snapshot.plan.design_quota,
    ai_allowance: snapshot.plan.ai_allowance,
  });
}
function build() {
  const transformed = transform(load('export.json'));
  save('transformed.json', transformed.bundle);
  save('transform-report.json', transformed.report);
  const snapshot: CatalogSnapshot = load('catalog.json'),
    mapped = mapCatalog(transformed.bundle, snapshot);
  save('mapped.json', mapped.bundle);
  save('map-report.json', mapped.report);
  save('import.sql', generateSql(mapped.bundle, snapshot));
  emit({ stage: 'transform', ...transformed.report });
  emit({ stage: 'map', ...mapped.report });
  emit(computeQuota(mapped.bundle, snapshot));
}
function child(command: string, args: string[], env = process.env, input?: string) {
  return spawnSync(command, args, {
    cwd: MAIN_WORKTREE,
    env,
    input,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}
async function seed() {
  const { S3Client, HeadBucketCommand } = requireMain('@aws-sdk/client-s3');
  const storage = new S3Client({
    endpoint: 'http://127.0.0.1:9000',
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'keyifadmin', secretAccessKey: 'keyifsecret' },
  });
  try {
    try {
      await storage.send(new HeadBucketCommand({ Bucket: 'keyif-ops-import' }));
      throw new Error('ImportBucketExists');
    } catch (error: any) {
      if (error?.$metadata?.httpStatusCode !== 404) throw error;
    }
  } finally {
    storage.destroy();
  }
  // Explicit overrides prevent dotenv or inherited app settings selecting other DB/storage.
  const env = {
    ...process.env,
    DATABASE_URL: 'postgresql://keyif:keyif@127.0.0.1:5432/keyif_ops_import?schema=public',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_REGION: 'us-east-1',
    S3_FORCE_PATH_STYLE: 'true',
    S3_ACCESS_KEY_ID: 'keyifadmin',
    S3_SECRET_ACCESS_KEY: 'keyifsecret',
    S3_BUCKET: 'keyif-ops-import',
    ASSET_PUBLIC_URL: 'http://127.0.0.1:9000/keyif-ops-import',
    ADMIN_EMAIL: 'ops-admin@example.invalid',
    ADMIN_PASSWORD: randomBytes(32).toString('hex'),
  };
  const result = child('pnpm', ['seed'], env);
  save('seed.log', (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.status !== 0) throw new Error('SeedFailed');
  emit({ stage: 'seed', completed: 1, isolated_bucket: 1 });
}
function apply() {
  // Re-generate from validated protected inputs rather than executing mutable SQL from disk.
  const bundle: Bundle = load('mapped.json'),
    snapshot: CatalogSnapshot = load('catalog.json');
  const sql = generateSql(bundle, snapshot);
  if (sql !== readFileSync(file('import.sql'), 'utf8')) throw new Error('SqlArtifactChanged');
  const result = child(
    'docker',
    [
      'exec',
      '-i',
      'keyif-postgres-1',
      'psql',
      '-X',
      '-q',
      '-U',
      'keyif',
      '-d',
      target,
      '-v',
      'ON_ERROR_STOP=1',
      '--single-transaction',
    ],
    process.env,
    sql,
  );
  save('apply.log', (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.status !== 0) throw new Error('ApplyFailed');
  emit({ stage: 'apply', transactions: 1 });
}
async function verify() {
  const bundle: Bundle = load('mapped.json');
  const snapshot: CatalogSnapshot = load('catalog.json');
  const counts = await readDb(target, async (db) => {
    const out: Record<string, number> = {};
    for (const table of [
      'users',
      'user_consents',
      'rooms',
      'room_openings',
      'designs',
      'user_subscriptions',
    ]) {
      const where =
        table === 'users'
          ? 'id=$1'
          : table === 'room_openings'
            ? 'room_id IN (SELECT id FROM rooms WHERE user_id=$1)'
            : 'user_id=$1';
      out[table] = Number(
        (await db.query(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`, [bundle.user.id]))
          .rows[0].n,
      );
    }
    const expected = {
      users: 1,
      user_consents: bundle.consents.length,
      rooms: bundle.rooms.length,
      room_openings: bundle.openings!.length,
      designs: bundle.designs.length,
      user_subscriptions: 1,
    };
    for (const [k, v] of Object.entries(expected))
      if (out[k] !== v) throw new Error('VerifyCountMismatch');
    const allowance = await db.query(
      'SELECT s.ai_allowance_remaining=p.ai_allowance AS ok FROM user_subscriptions s JOIN plan_definitions p ON p.id=s.plan_id WHERE s.user_id=$1',
      [bundle.user.id],
    );
    if (allowance.rows.length !== 1 || !allowance.rows[0].ok)
      throw new Error('VerifyAllowanceMismatch');
    const planCheck = await db.query(
      'SELECT p.code FROM user_subscriptions s JOIN plan_definitions p ON p.id=s.plan_id WHERE s.user_id=$1',
      [bundle.user.id],
    );
    if (planCheck.rows.length !== 1 || planCheck.rows[0].code !== snapshot.plan.code)
      throw new Error('VerifyPlanMismatch');
    return out;
  });
  const { PrismaClient } = requireMain('./src/generated/prisma/client.ts');
  const { PrismaPg } = requireMain('@prisma/adapter-pg');
  const url = new URL('postgresql://keyif:keyif@127.0.0.1:5432/keyif_ops_import');
  url.searchParams.set('options', '-c default_transaction_read_only=on');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }) });
  const mod = await import(
    pathToFileURL(resolve(MAIN_WORKTREE, 'apps/api/src/rooms/designs.service.ts')).href
  );
  const DesignsService = mod.DesignsService ?? mod.default?.DesignsService;
  const service = new DesignsService(prisma, undefined);
  let evaluated = 0,
    failed = 0,
    blocked = 0,
    issues = 0;
  try {
    for (const design of bundle.designs) {
      try {
        // Exact main GET path: owned/read/parse, room parse, current asset geometry and cost.
        const view = await service.get(bundle.user.id, design.id);
        if (
          view.scene.roomId !== design.room_id ||
          view.itemCount !== view.scene.items.length ||
          view.thumbnailUrl !== null
        )
          throw new Error('VerifyDesignMismatch');
        evaluated++;
        if (!view.validation.ok) blocked++;
        issues += view.validation.issues.length;
      } catch {
        failed++;
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  const report = {
    stage: 'verify',
    ...counts,
    designs_evaluated: evaluated,
    designs_failed: failed,
    designs_geometrically_blocked: blocked,
    geometric_issues: issues,
  };
  save('verify-report.json', report);
  emit(report);
  if (failed) throw new Error('VerifyEvaluationFailed');
  unlinkSync(file('import.sql'));
  emit({ stage: 'cleanup', sql_files_deleted: 1 });
}
secureDir();
const stage = process.argv[2];
try {
  if (stage === 'export') await exportOwner();
  else if (stage === 'seed') await seed();
  else if (stage === 'snapshot') await catalog();
  else if (stage === 'build') build();
  else if (stage === 'apply') apply();
  else if (stage === 'verify') await verify();
  else throw new Error('StageUnknown');
} catch (error: any) {
  emit({
    stage: 'failed',
    failed: 1,
    error_type: /^[A-Za-z0-9_]{1,50}$/.test(error?.name ?? '') ? error.name : 'Error',
    database_code: /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : null,
  });
  process.exitCode = 1;
}
