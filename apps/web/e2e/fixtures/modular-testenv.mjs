#!/usr/bin/env node
/* global process, console, crypto, fetch */
// LOCAL MANUAL-TEST ENVIRONMENT for the modular sofa work (MOD-1a..MOD-4). NOT a Playwright fixture.
//
// Builds, on the `_e2e` database + the `keyif-mod` bucket only: vendor "Stone & Beam (test)", the real Bagley Dove/Linen mobile GLBs
// (downloaded earlier with curl from assets.renoda.app into an untrusted scratch folder, index.json beside them), their products
// and VALIDATED assets, the system "Bagley" (through the admin API), and three test accounts with one room and one design.
//
//   node apps/web/e2e/fixtures/modular-testenv.mjs <glb-dir> <api-base> <lan-origin>
//   e.g. ... /path/to/testenv-glb http://localhost:3301 http://$(ipconfig getifaddr en0)
//
// <lan-origin> is this Mac's current LAN address (machine- and network-specific; it changes between networks). Asset URLs
// embed it, so re-run the script whenever it changes. Secrets/passwords are never hard-coded here:
//   - ADMIN_EMAIL / ADMIN_PASSWORD: env, else the root .env (the local dev seed admin).
//   - TESTENV_USER_PASSWORD / TESTENV_ANALYST_PASSWORD: env; when unset a random one is generated and printed at the end.
//
// Idempotent: it first removes everything it owns (vendor slug `stone-beam-test`, system slug `bagley`, `testenv-*@test.local`
// users). The guard trigger of modular_systems is switched off inside that one transaction, as modular-bagley.sql does.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const [glbDir, API = 'http://localhost:3301', LAN] = process.argv.slice(2);
if (!glbDir || !LAN)
  throw new Error(
    'usage: modular-testenv.mjs <glb-dir> <api-base> <lan-origin, e.g. http://$(ipconfig getifaddr en0)>',
  );
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const requireApi = createRequire(resolve(root, 'apps/api/package.json'));
const DB = 'keyif_mod_e2e';
const BUCKET = 'keyif-mod';
const SLUG = 'bagley';
const PUBLIC = `${LAN}:9000/${BUCKET}`;
// Filled from env or the root .env below (after the .env is read); nothing is hard-coded.
const ADMIN = { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD };
const randomPassword = () => `testenv-${randomBytes(9).toString('base64url')}`;
const ACCOUNTS = [
  {
    email: 'testenv-kullanici@test.local',
    alias: 'test-kullanici@test.local',
    password: process.env.TESTENV_USER_PASSWORD || randomPassword(),
    role: 'END_USER',
    name: 'Test Kullanıcı',
  },
  {
    email: 'testenv-analyst@test.local',
    password: process.env.TESTENV_ANALYST_PASSWORD || randomPassword(),
    role: 'ADMIN',
    name: 'Test Analyst',
  },
];
ACCOUNTS[0].email = 'test-kullanici@test.local';
const VENDOR_EMAIL = 'testenv-vendor@test.local';

// ---- guard: this script only ever touches the e2e database
const envFile = readFileSync(resolve(root, '.env'), 'utf8');
const dbUrl = /^DATABASE_URL=(.*)$/m.exec(envFile)?.[1] ?? '';
if (!new RegExp(`/${DB}(\\?|$)`).test(dbUrl))
  throw new Error(`.env DATABASE_URL must point at ${DB}`);
const fromEnvFile = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(envFile)?.[1]?.trim();
ADMIN.email ??= fromEnvFile('ADMIN_EMAIL');
ADMIN.password ??= fromEnvFile('ADMIN_PASSWORD');
if (!ADMIN.email || !ADMIN.password)
  throw new Error('set ADMIN_EMAIL and ADMIN_PASSWORD (env or root .env)');
const s3 = Object.fromEntries(
  ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].map((k) => [
    k,
    new RegExp(`^${k}=(.*)$`, 'm').exec(envFile)?.[1]?.trim(),
  ]),
);

const psql = (sql) =>
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      'keyif-postgres-1',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
      '-U',
      'keyif',
      '-d',
      DB,
      '-At',
    ],
    { input: sql, encoding: 'utf8' },
  );
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
if (psql('select current_database()').trim() !== DB || !DB.endsWith('_e2e'))
  throw new Error('wrong database');

// ---- the products
const index = JSON.parse(readFileSync(`${glbDir}/index.json`, 'utf8'));
const typeOf = (p) =>
  p.moduleType.startsWith('CORNER_SOFA')
    ? p.moduleType.includes('arm left')
      ? 'CORNER_SOFA_LEFT'
      : 'CORNER_SOFA_RIGHT'
    : p.moduleType.startsWith('ARM_LEFT')
      ? 'ARM_LEFT'
      : p.moduleType.startsWith('ARM_RIGHT')
        ? 'ARM_RIGHT'
        : p.moduleType;
const LABELS = {
  'armless-chair': 'Kolsuz koltuk',
  'armless-loveseat': 'Kolsuz ikili',
  'armless-sofa': 'Kolsuz üçlü',
  corner: 'Köşe',
  wedge: 'Pah köşe',
  'laf-loveseat': 'Sol kollu ikili',
  'raf-loveseat': 'Sağ kollu ikili',
  'laf-sofa': 'Sol kollu üçlü',
  'raf-sofa': 'Sağ kollu üçlü',
  'laf-sofa-chaise': 'Sol şezlonglu',
  'raf-sofa-chaise': 'Sağ şezlonglu',
  'laf-corner-sofa': 'Sol köşeli kanepe',
  'raf-corner-sofa': 'Sağ köşeli kanepe',
};
const dove = index.filter((p) => p.finish === 'Dove');
// Linen is mapped only where its footprint is within 1 cm of the Dove module (survey footprintDelta_cm).
const linen = index.filter((p) => p.finish === 'Linen' && (p.footprintDelta_cm ?? 99) <= 1.0);

// ---- 1. upload the GLBs to the local bucket (aws cli against the local rustfs)
const awsEnv = {
  ...process.env,
  AWS_ACCESS_KEY_ID: s3.S3_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY: s3.S3_SECRET_ACCESS_KEY,
  AWS_DEFAULT_REGION: 'auto',
};
const keyOf = (p) => `products/${p.id}/assets/${p.assetId}.glb`;
for (const p of [...dove, ...linen]) {
  execFileSync(
    'aws',
    [
      '--endpoint-url',
      'http://localhost:9000',
      's3',
      'cp',
      p.file,
      `s3://${BUCKET}/${keyOf(p)}`,
      '--content-type',
      'model/gltf-binary',
      '--only-show-errors',
    ],
    { env: awsEnv },
  );
}
console.log(`uploaded ${dove.length + linen.length} GLBs to ${BUCKET}`);

// ---- 2. SQL: purge what this script owns, then create vendor, accounts, products and assets
const argon2 = requireApi('argon2');
for (const a of ACCOUNTS) a.hash = await argon2.hash(a.password);
const vendorUserId = crypto.randomUUID();
const vendorId = crypto.randomUUID();
let sql = `
BEGIN;
DO $fx$ BEGIN
  IF current_database() !~ '_e2e$' THEN RAISE EXCEPTION 'modular-testenv: % is not an e2e database', current_database(); END IF;
  ALTER TABLE modular_systems DISABLE TRIGGER modular_systems_guard_trg;
  DELETE FROM modular_systems WHERE vendor_id IN (SELECT id FROM vendor_profiles WHERE slug = 'stone-beam-test');
  ALTER TABLE modular_systems ENABLE TRIGGER modular_systems_guard_trg;
  DELETE FROM designs WHERE room_id IN (SELECT id FROM rooms WHERE user_id IN (SELECT id FROM users WHERE email IN (${ACCOUNTS.map((a) => q(a.email)).join(',')})));
  DELETE FROM rooms WHERE user_id IN (SELECT id FROM users WHERE email IN (${ACCOUNTS.map((a) => q(a.email)).join(',')}));
  DELETE FROM products WHERE vendor_id IN (SELECT id FROM vendor_profiles WHERE slug = 'stone-beam-test');
  DELETE FROM vendor_profiles WHERE slug = 'stone-beam-test';
  DELETE FROM admin_members WHERE user_id IN (SELECT id FROM users WHERE email IN (${ACCOUNTS.map((a) => q(a.email)).join(',')}));
  DELETE FROM users WHERE email IN (${[...ACCOUNTS.map((a) => a.email), VENDOR_EMAIL].map(q).join(',')});
END $fx$;
INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at) VALUES (${q(vendorUserId)}, ${q(VENDOR_EMAIL)}, '!no-login', 'VENDOR_USER', 'Stone & Beam (test)', true, now());
INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, status, plan_id, updated_at)
  SELECT ${q(vendorId)}, ${q(vendorUserId)}, 'Stone & Beam (test)', 'stone-beam-test', '0000000000', 'APPROVED', (SELECT plan_id FROM vendor_profiles WHERE status = 'APPROVED' AND slug <> 'stone-beam-test' LIMIT 1), now();
`;
for (const a of ACCOUNTS) {
  sql += `INSERT INTO users (id, email, password_hash, role, name, email_verified, onboarding_seen, updated_at) VALUES (gen_random_uuid()::text, ${q(a.email)}, ${q(a.hash)}, ${q(a.role)}, ${q(a.name)}, true, true, now());\n`;
}
sql += `INSERT INTO admin_members (user_id, role, status, updated_at) SELECT id, 'ANALYST', 'ACTIVE', now() FROM users WHERE email = 'testenv-analyst@test.local';\n`;
for (const p of [...dove, ...linen]) {
  const slug = `bagley-${p.moduleKey}-${p.finish.toLowerCase()}`;
  const name = `Stone & Beam Bagley ${LABELS[p.moduleKey]} — ${p.finish} (${p.moduleKey})`;
  const { w, d, h } = p.bbox_m;
  const url = `${PUBLIC}/${keyOf(p)}`;
  sql += `INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, width, depth, height, status, updated_at, content_version, moderated_version, moderated_at, kind)
  VALUES (${q(p.id)}, ${q(vendorId)}, (SELECT id FROM categories WHERE slug = 'moduler-kanepe'), ${q(name)}, ${q(slug)}, ${q(`Bagley modüler kanepe parçası, ${p.finish} (test verisi, canlı katalog ölçüleri).`)}, ${p.price}, ${w}, ${d}, ${h}, 'ACTIVE', now(), 1, 1, now(), 'OBJECT');
INSERT INTO assets_3d (id, product_id, tier, source_format, glb_object_key, glb_url, mobile_glb_url, triangle_count, file_size, bounds_width, bounds_depth, bounds_height, version, status, is_current, updated_at)
  VALUES (${q(p.assetId)}, ${q(p.id)}, 'TIER1_TEAM', 'GLB', ${q(keyOf(p))}, ${q(url)}, ${q(url)}, 20000, ${p.bytes}, ${w}, ${d}, ${h}, 1, 'VALIDATED', true, now());\n`;
}
sql += 'COMMIT;\n';
psql(sql);
console.log(
  `created vendor, ${dove.length + linen.length} products with VALIDATED assets, ${ACCOUNTS.length} accounts`,
);

// ---- 3. the system, through the admin API
const call = async (method, path, token, body) => {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
};
const login = async (c) => {
  const r = await call('POST', '/auth/login', null, { email: c.email, password: c.password });
  if (r.status !== 200 && r.status !== 201)
    throw new Error(`login ${c.email}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.accessToken;
};
const must = (r, ok, what) => {
  if (!ok.includes(r.status))
    throw new Error(`${what}: ${r.status} ${JSON.stringify(r.json).slice(0, 1500)}`);
  return r.json;
};

const admin = await login(ADMIN);
const vendors = must(
  await call('GET', '/admin/vendors?q=Stone%20%26%20Beam', admin),
  [200],
  'vendors',
);
const vid = vendors.items.find((v) => v.slug === 'stone-beam-test').id;
const find = (nodes) => {
  for (const n of nodes) {
    if (n.slug === 'moduler-kanepe') return n.id;
    const h = find(n.children ?? []);
    if (h) return h;
  }
  return '';
};
const categoryId = find(must(await call('GET', '/categories?sparse=1'), [200], 'categories'));
const system = must(
  await call('POST', '/admin/modular-systems', admin, {
    vendorId: vid,
    name: 'Bagley',
    slug: SLUG,
    categoryId,
  }),
  [201],
  'create system',
);

const { defaultConnectors } = createRequire(resolve(root, 'apps/api/package.json'))(
  '@keyif/scene-engine',
);
const modules = dove.map((p) => {
  const type = typeOf(p);
  const footprint = { w: p.bbox_m.w, d: p.bbox_m.d };
  return {
    key: p.moduleKey,
    moduleType: type,
    labelTr: LABELS[p.moduleKey],
    labelEn: p.moduleKey,
    footprint,
    connectors: defaultConnectors(type, footprint),
  };
});
const payload = {
  payloadVersion: 1,
  modules,
  finishes: [
    { key: 'dove', labelTr: 'Dove', labelEn: 'Dove', colourHex: '#d9d4cc' },
    { key: 'linen', labelTr: 'Keten', labelEn: 'Linen', colourHex: '#c9b99a' },
  ],
  presets: [
    {
      key: 'duz',
      labelTr: 'Düz',
      shape: 'STRAIGHT',
      chain: ['laf-loveseat', 'armless-loveseat', 'raf-loveseat'],
    },
    {
      key: 'l-sag',
      labelTr: 'L sağ',
      shape: 'L_RIGHT',
      chain: ['laf-loveseat', 'corner', 'raf-loveseat'],
    },
    {
      key: 'l-sol',
      labelTr: 'L sol',
      shape: 'L_LEFT',
      chain: ['raf-loveseat', 'corner', 'laf-loveseat'],
    },
    {
      key: 'kose-kanepe-sag',
      labelTr: 'Köşeli kanepe L sağ',
      shape: 'L_RIGHT',
      chain: ['laf-corner-sofa', 'raf-loveseat'],
    },
    {
      key: 'kose-kanepe-sol',
      labelTr: 'Köşeli kanepe L sol',
      shape: 'L_LEFT',
      chain: ['raf-corner-sofa', 'laf-loveseat'],
    },
    {
      key: 'pah-l',
      labelTr: 'Pah köşeli L',
      shape: 'L_RIGHT',
      chain: ['laf-loveseat', 'wedge', 'raf-loveseat'],
    },
  ],
  rules: { maxModules: 8, openEnd: 'WARN' },
};
must(
  await call('POST', `/admin/modular-systems/${system.id}/revisions`, admin, {
    baseRev: null,
    payload,
  }),
  [201],
  'revision',
);

const cands = [];
for (let page = 1; page < 6; page++) {
  const r = must(
    await call(
      'GET',
      `/admin/modular-systems/${system.id}/candidates?q=Bagley&page=${page}`,
      admin,
    ),
    [200],
    'candidates',
  );
  cands.push(...r.items);
  if (r.items.length < 20) break;
}
const byProduct = new Map(cands.map((c) => [c.id, c]));
const set = [...dove.map((p) => [p, 'dove']), ...linen.map((p) => [p, 'linen'])].map(
  ([p, finishKey]) => {
    if (!byProduct.has(p.id)) throw new Error(`candidate missing for ${p.moduleKey} ${finishKey}`);
    return { moduleKey: p.moduleKey, finishKey, productId: p.id, variantId: null };
  },
);
let detail = must(await call('GET', `/admin/modular-systems/${system.id}`, admin), [200], 'detail');
must(
  await call('PUT', `/admin/modular-systems/${system.id}/mapping`, admin, {
    contentVersion: detail.contentVersion,
    set,
    remove: [],
  }),
  [200],
  'mapping',
);
detail = must(await call('GET', `/admin/modular-systems/${system.id}`, admin), [200], 'detail');
must(
  await call('PATCH', `/admin/modular-systems/${system.id}`, admin, {
    contentVersion: detail.contentVersion,
    status: 'ACTIVE',
  }),
  [200],
  'activate',
);
const validate = must(
  await call('POST', `/admin/modular-systems/${system.id}/validate`, admin),
  [200, 201],
  'validate',
);
console.log('validate:', JSON.stringify(validate).slice(0, 1200));
console.log('public:', (await call('GET', `/modular-systems/${SLUG}`)).status);

// ---- 4. the end user's room and design
const user = await login(ACCOUNTS[0]);
const room = must(
  await call('POST', '/rooms/rect', user, {
    name: 'Salon (test)',
    width: 6,
    depth: 5,
    ceilingHeight: 2.7,
  }),
  [201],
  'room',
);
const design = must(
  await call('POST', '/designs', user, { roomId: room.id, name: 'Bagley deneme tasarımı' }),
  [201],
  'design',
);
console.log(
  'test accounts (local test DB only):',
  ACCOUNTS.map((x) => `${x.email} / ${x.password}`).join(', '),
);
console.log(
  JSON.stringify({
    systemId: system.id,
    vendorId: vid,
    roomId: room.id,
    designId: design.id,
    sampleProductSlug: `bagley-laf-loveseat-dove`,
  }),
);
