/**
 * OPS-01b owner import IO. Personal rows and subprocess output never reach stdout/stderr: only counts, safe stage
 * codes and file hashes are printed. The owner's e-mail comes from the environment and is never written to a file.
 *
 *   OPS_OUT_DIR=<abs dir outside the repo> OWNER_EMAIL=... node --import <tsx loader> cli.mts <stage> [flags]
 *
 * Stages: export | snapshot <local-db|file.json> | build | apply | verify-db   (see README.md)
 */
import { createRequire } from 'node:module';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  COLUMNS,
  REPO_ROOT,
  TIMESTAMP_COLUMNS,
  transform,
  mapCatalog,
  generateSql,
  generateRollbackSql,
  parseExpectDb,
  parsePlanCode,
  computeQuota,
  scanStorageRefs,
  validateSnapshot,
  type Bundle,
  type CaptureMode,
  type CatalogSnapshot,
  type RoomFilter,
} from './core.mts';

const requireApi = createRequire(resolve(REPO_ROOT, 'apps/api/package.json'));
const { Client } = requireApi('pg');

const SOURCE_DB = 'keyif_mobile';
const REHEARSAL_DB = 'keyif_owner_rehearsal';
const PG_CONTAINER = 'keyif-postgres-1';
const LIVE_BUCKET = 'renoda-demo';

function fail(code: string): never {
  throw new Error(code);
}
const outDir = (() => {
  const dir = process.env.OPS_OUT_DIR;
  if (!dir || !isAbsolute(dir)) return null;
  const rel = relative(REPO_ROOT, dir);
  if (!rel.startsWith('..') && !isAbsolute(rel)) fail('OutDirInsideRepo'); // artefacts hold personal data
  return dir;
})();
function secureDir(): string {
  if (!outDir) fail('OpsOutDirRequired');
  if (!existsSync(outDir)) mkdirSync(outDir, { mode: 0o700, recursive: true });
  const s = lstatSync(outDir);
  if (s.isSymbolicLink() || !s.isDirectory() || s.uid !== process.getuid?.()) fail('OutDirUnsafe');
  chmodSync(outDir, 0o700);
  return outDir;
}
const file = (name: string) => {
  if (!/^[a-z0-9-]+\.(json|sql|log)$/.test(name)) fail('ArtifactNameInvalid');
  return resolve(secureDir(), name);
};
/** Artefacts are rewritten by a later run (a fresh snapshot, a new build); the mode stays 0600 and `load` checks it. */
function save(name: string, value: unknown, overwrite = true) {
  const p = file(name);
  const fd = openSync(p, overwrite ? 'w' : 'wx', 0o600);
  try {
    writeFileSync(fd, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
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
    fail('ArtifactUnsafe');
  return JSON.parse(readFileSync(p, 'utf8'));
}
const emit = (value: unknown) => console.log(JSON.stringify(value));
/** Belt and braces: whatever psql prints, the owner's address is replaced before a log is written. */
const redact = (text: string) => {
  const email = process.env.OWNER_EMAIL?.trim();
  return email
    ? text.replace(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<owner email>')
    : text;
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const ownerEmail = () => {
  const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('OwnerEmailRequired');
  return email;
};
function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) fail('FlagInvalid');
    const [k, v] = a.slice(2).split('=');
    out[k!] = v ?? argv[++i] ?? fail('FlagValueMissing');
  }
  return out;
}

// ───────────────────────────── export (source, read only) ─────────────────────────────

const selectList = (table: keyof typeof COLUMNS) =>
  COLUMNS[table]
    .map((c) => (TIMESTAMP_COLUMNS.has(c) ? `"${c}"::text AS "${c}"` : `"${c}"`))
    .join(',');

async function exportOwner() {
  const email = ownerEmail();
  const db = new Client({
    host: '127.0.0.1',
    port: 5432,
    user: 'keyif',
    password: 'keyif', // local dev container credentials (.env.example)
    database: SOURCE_DB,
    options: '-c default_transaction_read_only=on',
    application_name: 'ops01b_readonly',
  });
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const guard = await db.query(
      "SELECT current_database() AS db, current_setting('transaction_read_only') AS ro",
    );
    if (guard.rows[0].db !== SOURCE_DB || guard.rows[0].ro !== 'on') fail('ReadOnlyGuard');
    const users = await db.query(
      'SELECT id, role FROM users WHERE lower(email)=$1 AND deleted_at IS NULL',
      [email],
    );
    if (users.rows.length !== 1 || users.rows[0].role !== 'END_USER') fail('OwnerAmbiguous');
    const uid: string = users.rows[0].id;
    const rooms = (
      await db.query(
        `SELECT ${selectList('rooms')} FROM rooms WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at, id`,
        [uid],
      )
    ).rows;
    const designs = (
      await db.query(
        `SELECT ${selectList('designs')} FROM designs WHERE user_id=$1 AND deleted_at IS NULL AND room_id=ANY($2::text[]) ORDER BY created_at, id`,
        [uid, rooms.map((r: any) => r.id)],
      )
    ).rows;
    const items = designs.flatMap((d: any) => collectRefs(d.scene));
    const productIds = [...new Set(items.map((i: any) => i.productId))];
    const variantIds = [...new Set(items.map((i: any) => i.variantId).filter(Boolean))];
    const products = (
      await db.query('SELECT id,slug FROM products WHERE id=ANY($1::text[])', [productIds])
    ).rows;
    const variants = (
      await db.query(
        'SELECT v.id,p.slug AS product_slug,v.name FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=ANY($1::text[])',
        [variantIds],
      )
    ).rows;
    // Counts of what this tool deliberately does not move (numbers only).
    const count = async (sql: string) => Number((await db.query(sql, [uid])).rows[0].n);
    const notMoved = {
      soft_deleted_rooms: await count(
        'SELECT count(*) n FROM rooms WHERE user_id=$1 AND deleted_at IS NOT NULL',
      ),
      soft_deleted_designs: await count(
        'SELECT count(*) n FROM designs WHERE user_id=$1 AND deleted_at IS NOT NULL',
      ),
      consents: await count('SELECT count(*) n FROM user_consents WHERE user_id=$1'),
      favorites: await count('SELECT count(*) n FROM favorites WHERE user_id=$1'),
      interaction_events: await count('SELECT count(*) n FROM interaction_events WHERE user_id=$1'),
      inquiry_threads: await count('SELECT count(*) n FROM inquiry_threads WHERE user_id=$1'),
      product_reviews: await count('SELECT count(*) n FROM product_reviews WHERE user_id=$1'),
      store_reviews: await count('SELECT count(*) n FROM store_reviews WHERE user_id=$1'),
      product_questions: await count('SELECT count(*) n FROM product_questions WHERE user_id=$1'),
      sessions_refresh_tokens: await count(
        'SELECT count(*) n FROM refresh_tokens WHERE user_id=$1',
      ),
      user_tokens: await count('SELECT count(*) n FROM user_tokens WHERE user_id=$1'),
    };
    await db.query('COMMIT');
    const bundle: Bundle = { sourceUserId: uid, rooms, designs, products, variants };
    save('export.json', bundle);
    save('not-moved.json', notMoved);
    emit({
      stage: 'export',
      rooms: rooms.length,
      capture_rooms: rooms.filter((r: any) => r.source === 'CAPTURE').length,
      designs: designs.length,
      referenced_products: products.length,
      referenced_variants: variants.length,
      not_moved: notMoved,
    });
  } finally {
    await db.end();
  }
}
/** Every product/variant reference of a stored scene (items, material refs, opening finishes). */
function collectRefs(scene: any): { productId: string; variantId?: string | null }[] {
  const s = typeof scene === 'string' ? JSON.parse(scene) : scene;
  if (!s || typeof s !== 'object') return [];
  const refs: any[] = [
    ...(Array.isArray(s.items) ? s.items : []),
    s.floor,
    s.defaultWall,
    s.ceiling,
    ...(Array.isArray(s.walls) ? s.walls.map((w: any) => w?.material) : []),
    ...(Array.isArray(s.structureFinishes) ? s.structureFinishes.map((f: any) => f?.material) : []),
    ...(Array.isArray(s.openings) ? s.openings : []),
  ];
  return refs.filter((r) => r && typeof r.productId === 'string');
}

// ───────────────────────────── snapshot (target catalogue) ─────────────────────────────

function dockerPsql(database: string, args: string[], input: string) {
  return spawnSync(
    'docker',
    ['exec', '-i', PG_CONTAINER, 'psql', '-X', '-U', 'keyif', '-d', database, ...args],
    { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 },
  );
}
function snapshotStage(source?: string) {
  if (!source) fail('SnapshotSourceRequired');
  let text: string;
  if (source.endsWith('.json')) {
    text = readFileSync(resolve(source), 'utf8');
  } else {
    if (source !== REHEARSAL_DB) fail('SnapshotDatabaseForbidden');
    const r = dockerPsql(
      source,
      ['-At', '-v', 'ON_ERROR_STOP=1'],
      readFileSync(resolve(REPO_ROOT, 'tools/ops/owner-import/snapshot.sql'), 'utf8'),
    );
    if (r.status !== 0) fail('SnapshotQueryFailed');
    text = r.stdout;
  }
  // psql output is `BEGIN`, one JSON line, `ROLLBACK`; a saved snapshot is the JSON alone (maybe pretty-printed).
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const line = text.split('\n').find((l) => l.startsWith('{')) ?? fail('SnapshotEmpty');
    parsed = JSON.parse(line);
  }
  const snapshot = validateSnapshot(parsed);
  save('catalog.json', snapshot);
  emit({
    stage: 'snapshot',
    database: snapshot.database,
    migrations: snapshot.migrations.length,
    products: snapshot.products.length,
    objects: snapshot.products.filter((p) => p.kind === 'OBJECT').length,
    surfaces: snapshot.products.filter((p) => p.kind === 'SURFACE').length,
    plans: snapshot.plans.map((p) => p.code),
  });
}

// ───────────────────────────── build ─────────────────────────────

const repoMigrations = () =>
  readdirSync(resolve(REPO_ROOT, 'apps/api/prisma/migrations'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

function build(argv: string[]) {
  const f = flags(argv);
  const expectDb = parseExpectDb(f['expect-db']);
  const planCode = parsePlanCode(f['plan']);
  const rooms = (f['rooms'] ?? 'all') as RoomFilter;
  const captureMode = (f['capture-status'] ?? 'keep') as CaptureMode;
  if (!['all', 'capture'].includes(rooms) || !['keep', 'pending'].includes(captureMode))
    fail('FlagInvalid');
  const slugMap: Record<string, string> = f['slug-map']
    ? JSON.parse(readFileSync(resolve(f['slug-map']), 'utf8'))
    : {};
  const snapshot: CatalogSnapshot = validateSnapshot(load('catalog.json'));
  const migrations = repoMigrations();
  if (snapshot.database !== expectDb) fail('SnapshotDatabaseMismatch');
  if (JSON.stringify(snapshot.migrations) !== JSON.stringify(migrations))
    fail('SnapshotMigrationMismatch');

  const transformed = transform(load('export.json'), { rooms, captureMode });
  if (transformed.semantic.length) {
    // Same validators as RoomsService: a room the API would reject on edit is not moved. Codes and ids only.
    save('semantic-issues.json', transformed.semantic);
    fail('RoomSemanticInvalid');
  }
  const mapped = mapCatalog(transformed.bundle, snapshot, slugMap);
  // Storage: nothing in a room or scene may point at a bucket any more.
  const refs = [
    ...mapped.bundle.rooms.flatMap((r) => scanStorageRefs(r.document, `room.${r.id}`)),
    ...mapped.bundle.designs.flatMap((d) => scanStorageRefs(d.scene, `design.${d.id}`)),
  ];
  if (refs.length) {
    save('storage-refs.json', refs, true);
    fail('UnexpectedStorageReference');
  }
  const sql = generateSql(mapped.bundle, snapshot, { expectDb, planCode, migrations });
  const plan = snapshot.plans.find((p) => p.code === planCode)!;
  save('transformed.json', transformed.bundle);
  save('transform-report.json', transformed.report);
  save('mapped.json', mapped.bundle);
  save('map-report.json', mapped.report);
  save('unmapped-products.json', mapped.unmapped);
  save('import.sql', sql);
  save('rollback.sql', generateRollbackSql(mapped.bundle, { expectDb }));
  save('build-options.json', { expectDb, planCode, rooms, captureMode, slugMap: !!f['slug-map'] });
  save('upload-manifest.json', {
    targetBucket: LIVE_BUCKET,
    entries: [],
    note: 'Raw scans stay on the device and are never uploaded by the app; thumbnails and texture URLs are cleared. Nothing to upload.',
    cleared: {
      design_thumbnails: transformed.report.thumbnails_cleared,
      captured_object_textures: transformed.cleared.textureKeys,
    },
  });
  emit({ stage: 'transform', ...transformed.report });
  emit({ stage: 'map', ...mapped.report, unmapped_distinct: mapped.unmapped.length });
  emit(computeQuota(mapped.bundle, plan));
  emit({
    stage: 'sql',
    expect_db: expectDb,
    plan: planCode,
    bytes: sql.length,
    sha256: sha256(sql),
    upload_entries: 0,
  });
}

// ───────────────────────────── apply / verify (local rehearsal database only) ─────────────────────────────

function apply() {
  const opts = load('build-options.json');
  if (opts.expectDb !== REHEARSAL_DB) fail('ApplyOnlyOnRehearsal');
  const bundle: Bundle = load('mapped.json');
  const snapshot: CatalogSnapshot = load('catalog.json');
  const sql = generateSql(bundle, snapshot, {
    expectDb: opts.expectDb,
    planCode: opts.planCode,
    migrations: repoMigrations(),
  });
  if (sql !== readFileSync(file('import.sql'), 'utf8')) fail('SqlArtifactChanged');
  const email = ownerEmail();
  // The e-mail is a psql variable of this one process; it is not in the SQL file.
  const result = dockerPsql(REHEARSAL_DB, ['-q', '-v', `owner_email=${email}`, '-f', '-'], sql);
  let n = 1;
  while (existsSync(file(`apply-${n}.log`))) n++;
  const log = redact((result.stdout ?? '') + (result.stderr ?? ''));
  save(`apply-${n}.log`, log);
  const counts = [...log.matchAll(/ImportCounts (\{.*\})/g)].map((m) => JSON.parse(m[1]!));
  const error = /(Import[A-Za-z]+)/.exec(log)?.[1] ?? null;
  emit({
    stage: 'apply',
    attempt: n,
    exit: result.status,
    refusal: result.status === 0 ? null : error,
    counts,
  });
  if (result.status !== 0) process.exitCode = 1;
}

function rollback() {
  const opts = load('build-options.json');
  if (opts.expectDb !== REHEARSAL_DB) fail('RollbackOnlyOnRehearsal');
  const bundle: Bundle = load('mapped.json');
  const sql = generateRollbackSql(bundle, { expectDb: opts.expectDb });
  if (sql !== readFileSync(file('rollback.sql'), 'utf8')) fail('SqlArtifactChanged');
  const result = dockerPsql(
    REHEARSAL_DB,
    ['-q', '-v', `owner_email=${ownerEmail()}`, '-f', '-'],
    sql,
  );
  const log = redact((result.stdout ?? '') + (result.stderr ?? ''));
  let n = 1;
  while (existsSync(file(`rollback-${n}.log`))) n++;
  save(`rollback-${n}.log`, log);
  const counts = [...log.matchAll(/RollbackCounts (\{.*\})/g)].map((m) => JSON.parse(m[1]!));
  const error = /(Rollback[A-Za-z]+)/.exec(log)?.[1] ?? null;
  emit({
    stage: 'rollback',
    exit: result.status,
    refusal: result.status === 0 ? null : error,
    counts,
  });
  if (result.status !== 0) process.exitCode = 1;
}

async function verifyDb() {
  const bundle: Bundle = load('mapped.json');
  const opts = load('build-options.json');
  const sql = `
SELECT json_build_object(
  'rooms', (SELECT count(*) FROM rooms WHERE id = ANY($1::text[])),
  'openings', (SELECT count(*) FROM room_openings WHERE room_id = ANY($1::text[])),
  'designs', (SELECT count(*) FROM designs WHERE id = ANY($2::text[])),
  'active_plan', (SELECT p.code FROM user_subscriptions s JOIN plan_definitions p ON p.id=s.plan_id JOIN users u ON u.id=s.user_id WHERE lower(u.email)=$3 AND s.status='ACTIVE'),
  'active_subs', (SELECT count(*) FROM user_subscriptions s JOIN users u ON u.id=s.user_id WHERE lower(u.email)=$3 AND s.status='ACTIVE'),
  'owner_matches', (SELECT count(*) FROM rooms r JOIN users u ON u.id=r.user_id WHERE lower(u.email)=$3 AND r.id = ANY($1::text[]))
)::text AS j`;
  if (opts.expectDb !== REHEARSAL_DB) fail('VerifyDbOnlyOnRehearsal');
  const db = new Client({
    host: '127.0.0.1',
    port: 5432,
    user: 'keyif',
    password: 'keyif',
    database: REHEARSAL_DB,
    options: '-c default_transaction_read_only=on',
  });
  await db.connect();
  try {
    const r = JSON.parse(
      (
        await db.query(sql, [
          bundle.rooms.map((x) => x.id),
          bundle.designs.map((x) => x.id),
          ownerEmail(),
        ])
      ).rows[0].j,
    );
    const ok =
      r.rooms === bundle.rooms.length &&
      r.owner_matches === bundle.rooms.length &&
      r.openings === bundle.openings!.length &&
      r.designs === bundle.designs.length &&
      r.active_subs === 1 &&
      r.active_plan === opts.planCode;
    emit({ stage: 'verify-db', ...r, ok });
    if (!ok) process.exitCode = 1;
  } finally {
    await db.end();
  }
}

const stage = process.argv[2];
try {
  if (stage === 'export') await exportOwner();
  else if (stage === 'snapshot') snapshotStage(process.argv[3]);
  else if (stage === 'build') build(process.argv.slice(3));
  else if (stage === 'apply') apply();
  else if (stage === 'rollback') rollback();
  else if (stage === 'verify-db') await verifyDb();
  else fail('StageUnknown');
} catch (error: any) {
  // OPS_DEBUG=1 prints the raw message to stderr for the operator at the keyboard (may contain row detail).
  if (process.env.OPS_DEBUG === '1') console.error(error?.stack ?? error);
  emit({
    stage: 'failed',
    failed: 1,
    error_type: /^[A-Za-z0-9_]{1,50}$/.test(error?.message ?? '') ? error.message : 'Error',
    database_code: /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : null,
  });
  process.exitCode = 1;
}
