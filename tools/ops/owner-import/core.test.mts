import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  COLUMNS,
  computeQuota,
  generateSql,
  mapCatalog,
  parsePlanCode,
  transform,
  type Bundle,
  type CatalogSnapshot,
} from './core.mts';

const timestamp = '2026-10-24T00:00:00Z';
const document = () => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ],
  ceilingHeight: 2.6,
  openings: [{ id: 'opening-1', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, offset: 1 }],
  capturedObjects: [],
  unknownM8: 'stripped',
});
const item = (
  id = 'item-1',
  productId = 'source-product',
  extra: Record<string, unknown> = {},
) => ({
  id,
  productId,
  variantId: 'old-variant',
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  unknownM8: true,
  ...extra,
});
function fixture(): Bundle {
  return {
    user: {
      id: 'user-1',
      email: 'SYNTHETIC@EXAMPLE.INVALID',
      password_hash: 'synthetic-only-hash',
      role: 'END_USER',
      name: 'Synthetic',
      email_verified: false,
      onboarding_seen: true,
      onboarding_seen_mobile: false,
      locale: 'tr',
      status: 'ACTIVE',
      suspended_until: null,
      status_reason: null,
      status_changed_at: null,
      created_at: timestamp,
      updated_at: timestamp,
      deleted_at: null,
      secretM8: 'stripped',
    },
    consents: [
      {
        id: 'consent-1',
        user_id: 'user-1',
        type: 'PRIVACY',
        granted_at: timestamp,
        withdrawn_at: null,
        text_version: 'stripped',
      },
    ],
    rooms: [
      {
        id: 'room-1',
        user_id: 'user-1',
        name: 'Synthetic room',
        source: 'CONFIGURATOR_RECT',
        origin_class: 'C',
        is_template: false,
        template_key: null,
        floor_polygon: [],
        ceiling_height: 99,
        document: document(),
        schema_version: 99,
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null,
        capture_report: 'stripped',
      },
    ],
    designs: [
      {
        id: 'design-1',
        user_id: 'user-1',
        room_id: 'room-1',
        name: 'Synthetic design',
        scene: { schemaVersion: 1, roomId: 'room-1', items: [item()], unknownM8: true },
        schema_version: 99,
        version: 4,
        item_count: 99,
        thumbnail_url: 'http://localhost/local.jpg',
        created_at: timestamp,
        updated_at: timestamp,
        deleted_at: null,
      },
    ],
    products: [{ id: 'source-product', slug: 'synthetic-product' }],
    variants: [{ id: 'old-variant', product_slug: 'synthetic-product', name: 'Synthetic variant' }],
  };
}
const catalog = (): CatalogSnapshot => ({
  products: [
    {
      id: 'target-product',
      slug: 'synthetic-product',
      assetVersion: 9,
      variants: [{ id: 'new-variant', name: 'Synthetic variant' }],
    },
  ],
  plan: { id: 'plan-1', code: 'user_free', source: 'default', room_quota: 1, design_quota: 1, ai_allowance: 0 },
});

test('transform keeps main parsed values and allowlisted columns', () => {
  const input = fixture(),
    before = structuredClone(input);
  const { bundle, report } = transform(input);
  assert.deepEqual(input, before);
  assert.equal(bundle.user.email, 'synthetic@example.invalid');
  assert.equal(bundle.user.secretM8, undefined);
  assert.equal(bundle.consents[0].text_version, undefined);
  assert.equal(bundle.rooms[0].capture_report, undefined);
  assert.equal(bundle.rooms[0].document.unknownM8, undefined);
  assert.equal(bundle.designs[0].scene.unknownM8, undefined);
  assert.equal(bundle.designs[0].scene.items[0].unknownM8, undefined);
  assert.deepEqual(bundle.rooms[0].floor_polygon, document().floorPolygon);
  assert.equal(bundle.rooms[0].ceiling_height, 2.6);
  assert.equal(bundle.rooms[0].schema_version, 1);
  assert.equal(bundle.designs[0].thumbnail_url, null);
  assert.equal(bundle.designs[0].item_count, 1);
  assert.deepEqual(bundle.openings, [
    {
      id: 'opening-1',
      room_id: 'room-1',
      wall_index: 0,
      type: 'DOOR',
      width: 0.8,
      height: 2,
      sill_height: 0,
      offset: 1,
      swing: 'NONE',
    },
  ]);
  assert.equal(report.rooms_kept, 1);
  assert.equal(report.designs_kept, 1);
  assert.ok(Object.values(report).every((v) => typeof v === 'number'));
});

test('local captured textures are cleared after successful main parse', () => {
  const input = fixture();
  input.rooms[0].document.capturedObjects = [
    {
      id: 'captured',
      category: 'chair',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 1, y: 0, z: 1 },
      rotationY: 0,
      textureUrl: 'http://localhost:9000/private/local.jpg',
    },
  ];
  const { bundle, report } = transform(input);
  assert.equal(report.textures_cleared, 1);
  assert.equal(bundle.rooms[0].document.capturedObjects[0].textureUrl, undefined);
});

test('invalid room enum skips room and dependent design rather than coercing it', () => {
  const input = fixture();
  input.rooms[0].document.originClass = 'NEW_M8_CLASS';
  const { bundle, report } = transform(input);
  assert.equal(bundle.rooms.length, 0);
  assert.equal(bundle.designs.length, 0);
  assert.equal(bundle.openings?.length, 0);
  assert.equal(report.rooms_skipped_invalid, 1);
  assert.equal(report.designs_skipped_missing_room, 1);
});

test('scene parse errors and room mismatch are separately counted', () => {
  const input = fixture();
  input.designs[0].scene.roomId = 'different-room';
  const mismatch = transform(input);
  assert.equal(mismatch.report.designs_skipped_room_mismatch, 1);
  assert.equal(mismatch.bundle.designs.length, 0);
  input.designs[0].scene.roomId = 'room-1';
  input.designs[0].scene.items[0].anchor = 'M8_ANCHOR';
  assert.equal(transform(input).report.designs_skipped_invalid, 1);
  input.rooms[0].document = '{invalid';
  assert.equal(transform(input).report.rooms_skipped_invalid, 1);
});

test('deleted and foreign-owned rows are not imported', () => {
  const input = fixture();
  input.rooms[0].deleted_at = timestamp;
  assert.equal(transform(input).report.rooms_skipped_deleted, 1);
  input.rooms[0].user_id = 'other';
  assert.throws(() => transform(input), /SourceOwnershipMismatch/);
  const design = fixture();
  design.designs[0].user_id = 'other';
  assert.throws(() => transform(design), /SourceOwnershipMismatch/);
  const consent = fixture();
  consent.consents[0].user_id = 'other';
  assert.throws(() => transform(consent), /SourceOwnershipMismatch/);
});

test('duplicate opening ids fail closed', () => {
  const input = fixture();
  input.rooms[0].document.openings.push(structuredClone(input.rooms[0].document.openings[0]));
  assert.throws(() => transform(input), /DuplicateOrInvalidIdentifier/);
});

test('mapping uses slug, variant name and current assetVersion', () => {
  const input = transform(fixture()).bundle;
  const { bundle, report } = mapCatalog(input, catalog());
  assert.equal(input.designs[0].scene.items[0].productId, 'source-product');
  const mapped = bundle.designs[0].scene.items[0];
  assert.equal(mapped.productId, 'target-product');
  assert.equal(mapped.variantId, 'new-variant');
  assert.equal(mapped.assetVersion, 9);
  assert.equal(report.variants_mapped, 1);
});

test('variant mismatch or absent live variant clears id', () => {
  const input = transform(fixture()).bundle;
  input.variants[0].product_slug = 'other-product';
  assert.equal(mapCatalog(input, catalog()).bundle.designs[0].scene.items[0].variantId, null);
  input.variants[0].product_slug = 'synthetic-product';
  const target = catalog();
  target.products[0].variants = [];
  assert.equal(mapCatalog(input, target).report.variants_cleared, 1);
});

test('unmapped roots remove transitive SURFACE children and lighting references', () => {
  const input = fixture();
  input.designs[0].scene.items = [
    item('root', 'not-present'),
    item('child', 'source-product', { anchor: 'SURFACE', parentItemId: 'root' }),
    item('grandchild', 'source-product', { anchor: 'SURFACE', parentItemId: 'child' }),
    item('survivor'),
  ];
  input.designs[0].scene.lighting = {
    preset: 'DAYLIGHT',
    fixtureItemId: 'root',
    fixtures: [
      { itemId: 'child' },
      { itemId: 'grandchild' },
      { itemId: 'survivor' },
      { itemId: 'preexisting-dangling' },
    ],
  };
  const { bundle, report } = mapCatalog(transform(input).bundle, catalog());
  assert.equal(report.items_removed_unmapped, 1);
  assert.equal(report.items_removed_surface, 2);
  assert.equal(report.lighting_references_removed, 4);
  assert.equal(bundle.designs[0].item_count, 1);
  assert.equal(bundle.designs[0].scene.lighting.fixtureItemId, null);
  assert.deepEqual(
    bundle.designs[0].scene.lighting.fixtures.map((f: any) => f.itemId),
    ['survivor'],
  );
});

test('missing target products and orphan surfaces are counted separately', () => {
  const input = fixture();
  input.products.push({ id: 'unmapped-product', slug: 'not-seeded' });
  input.designs[0].scene.items.push(
    item('removed', 'unmapped-product'),
    item('orphan', 'source-product', { anchor: 'SURFACE', parentItemId: 'absent' }),
  );
  const { report } = mapCatalog(transform(input).bundle, catalog());
  assert.equal(report.items_removed_missing_target, 1);
  assert.equal(report.items_removed_surface, 1);
});

test('ambiguous catalog names/slugs and invalid versions fail closed', () => {
  const input = transform(fixture()).bundle;
  const target = catalog();
  target.products[0].variants.push({ id: 'duplicate', name: 'Synthetic variant' });
  assert.throws(() => mapCatalog(input, target), /DuplicateOrInvalidIdentifier/);
  const badVersion = catalog();
  badVersion.products[0].assetVersion = 0;
  assert.throws(() => mapCatalog(input, badVersion), /InvalidCatalogAssetVersion/);
});

test('SQL uses plain INSERTs, strict local guards and table count assertions', () => {
  const bundle = mapCatalog(transform(fixture()).bundle, catalog()).bundle;
  const sql = generateSql(bundle, catalog());
  assert.equal(sql.includes('ON CONFLICT'), false);
  assert.equal(sql.includes('COMMIT;'), false);
  assert.match(sql, /current_database\(\) <> 'keyif_ops_import'/);
  assert.match(sql, /ImportEmailExists/);
  assert.match(sql, /ImportDefaultPlanAmbiguous/);
  assert.match(sql, /INTO STRICT v_plan_id, v_allowance/);
  assert.match(sql, /gen_random_uuid\(\)/);
  assert.match(sql, /CURRENT_TIMESTAMP, NULL, v_allowance/);
  assert.equal((sql.match(/ImportCountMismatch/g) ?? []).length, 6);
  for (const table of ['users', 'rooms', 'designs'])
    assert.match(sql, new RegExp(`INSERT INTO "${table}" \\([^\\n]+"updated_at"`));
  for (const table of ['user_consents', 'room_openings', 'user_subscriptions'])
    assert.equal(
      sql
        .split('\n')
        .find(
          (line) =>
            line.startsWith(`INSERT INTO "${table}"`) || line.startsWith(`INSERT INTO ${table} `),
        )
        ?.includes('updated_at'),
      false,
    );
  assert.equal(sql.includes('secretM8'), false);
  assert.equal(sql.includes('capture_report'), false);
  assert.equal(sql.includes('text_version'), false);
});

test('SQL escapes quotes/backslashes and avoids dollar-delimiter collisions', () => {
  const input = fixture();
  input.user.name = "O'Reilly\\name $ops_import$";
  input.user.password_hash = "synthetic'\\hash";
  const bundle = mapCatalog(transform(input).bundle, catalog()).bundle;
  const sql = generateSql(bundle, catalog());
  assert.ok(sql.includes("E'O''Reilly\\\\name $ops_import$'"));
  assert.match(sql, /DO \$ops_import_1\$/);
  assert.ok(sql.includes("E'synthetic''\\\\hash'"));
  assert.equal((sql.match(/\$ops_import_1\$/g) ?? []).length, 2);
});

test('SQL rejects missing timestamps and noncanonical documents', () => {
  const bundle = mapCatalog(transform(fixture()).bundle, catalog()).bundle;
  delete bundle.user.updated_at;
  assert.throws(() => generateSql(bundle, catalog()), /MissingRequiredSqlColumn/);
  const invalid = mapCatalog(transform(fixture()).bundle, catalog()).bundle;
  invalid.rooms[0].document.unknownM8 = true;
  assert.throws(() => generateSql(invalid, catalog()), /CanonicalBundleRequired/);
});

test('allowlists exclude sessions and copied subscription rows', () => {
  assert.equal(Object.keys(COLUMNS).includes('user_subscriptions'), false);
  assert.equal(Object.keys(COLUMNS).includes('refresh_tokens'), false);
  const input = fixture();
  input.user.deleted_at = timestamp;
  assert.throws(() => transform(input), /InvalidOwner/);
  const consent = fixture();
  consent.consents[0].type = 'OTHER';
  assert.throws(() => transform(consent), /InvalidConsentType/);
});


test('explicit plan SQL contains id+code+audience check and no is_default predicate', () => {
  const snap = catalog();
  snap.plan = {
    id: 'plan-premium',
    code: 'user_premium_annual',
    source: 'explicit',
    room_quota: 10,
    design_quota: 30,
    ai_allowance: 100,
  };
  const bundle = mapCatalog(transform(fixture()).bundle, snap).bundle;
  const sql = generateSql(bundle, snap);
  assert.match(sql, /WHERE id = .+plan-premium.+ AND code = .+user_premium_annual.+ AND audience = 'END_USER'/);
  assert.equal(sql.includes('is_default'), false);
  assert.equal(sql.includes('ImportDefaultPlanAmbiguous'), false);
  assert.match(sql, /INTO STRICT v_plan_id, v_allowance/);
  assert.equal(sql.includes('ON CONFLICT'), false);
});

const PRE_R2_DEFAULT_SQL =
  '-- OPS-01: apply only with psql -v ON_ERROR_STOP=1 --single-transaction.\n' +
  'SET LOCAL standard_conforming_strings = on;\n' +
  'DO $ops_import$\n' +
  'DECLARE v_plan_id text; v_allowance integer;\n' +
  'BEGIN\n' +
  "IF current_database() <> 'keyif_ops_import' THEN RAISE EXCEPTION 'ImportDatabaseForbidden'; END IF;\n" +
  "IF EXISTS (SELECT 1 FROM users WHERE lower(email) = E'synthetic@example.invalid') THEN RAISE EXCEPTION 'ImportEmailExists'; END IF;\n" +
  "IF (SELECT count(*) FROM plan_definitions WHERE audience = 'END_USER' AND is_default) <> 1 THEN RAISE EXCEPTION 'ImportDefaultPlanAmbiguous'; END IF;\n" +
  "SELECT id, ai_allowance INTO STRICT v_plan_id, v_allowance FROM plan_definitions WHERE id = E'plan-1' AND audience = 'END_USER' AND is_default;\n" +
  'INSERT INTO "users" ("id", "email", "password_hash", "role", "name", "email_verified", "onboarding_seen", "onboarding_seen_mobile", "locale", "status", "suspended_until", "status_reason", "status_changed_at", "created_at", "updated_at", "deleted_at") VALUES (E\'user-1\', E\'synthetic@example.invalid\', E\'synthetic-only-hash\', E\'END_USER\', E\'Synthetic\', FALSE, TRUE, FALSE, E\'tr\', E\'ACTIVE\', NULL, NULL, NULL, E\'2026-10-24T00:00:00Z\', E\'2026-10-24T00:00:00Z\', NULL);\n' +
  'INSERT INTO "user_consents" ("id", "user_id", "type", "granted_at", "withdrawn_at") VALUES (E\'consent-1\', E\'user-1\', E\'PRIVACY\', E\'2026-10-24T00:00:00Z\', NULL);\n' +
  'INSERT INTO "rooms" ("id", "user_id", "name", "source", "origin_class", "is_template", "template_key", "floor_polygon", "ceiling_height", "document", "schema_version", "created_at", "updated_at", "deleted_at") VALUES (E\'room-1\', E\'user-1\', E\'Synthetic room\', E\'CONFIGURATOR_RECT\', E\'C\', FALSE, NULL, E\'[[0,0],[4,0],[4,4],[0,4]]\'::jsonb, 2.6, E\'{"schemaVersion":1,"source":"CONFIGURATOR_RECT","originClass":"C","floorPolygon":[[0,0],[4,0],[4,4],[0,4]],"ceilingHeight":2.6,"openings":[{"id":"opening-1","wallIndex":0,"type":"DOOR","width":0.8,"height":2,"sillHeight":0,"offset":1,"swing":"NONE"}],"capturedObjects":[],"raisedAreas":[],"ceilingAreas":[]}\'::jsonb, 1, E\'2026-10-24T00:00:00Z\', E\'2026-10-24T00:00:00Z\', NULL);\n' +
  'INSERT INTO "room_openings" ("id", "room_id", "wall_index", "type", "width", "height", "sill_height", "offset", "swing") VALUES (E\'opening-1\', E\'room-1\', 0, E\'DOOR\', 0.8, 2, 0, 1, E\'NONE\');\n' +
  'INSERT INTO "designs" ("id", "user_id", "room_id", "name", "scene", "schema_version", "version", "item_count", "thumbnail_url", "created_at", "updated_at", "deleted_at") VALUES (E\'design-1\', E\'user-1\', E\'room-1\', E\'Synthetic design\', E\'{"schemaVersion":1,"roomId":"room-1","items":[{"id":"item-1","productId":"target-product","variantId":"new-variant","assetVersion":9,"position":{"x":2,"y":0,"z":2},"rotationY":0,"anchor":"FLOOR","origin":"MANUAL"}],"floor":{"key":"floor/oak-light"},"defaultWall":{"key":"wall/paint-white"},"walls":[],"openings":[],"lighting":{"preset":"DAYLIGHT","fixtureItemId":null}}\'::jsonb, 1, 4, 1, NULL, E\'2026-10-24T00:00:00Z\', E\'2026-10-24T00:00:00Z\', NULL);\n' +
  "INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, ai_allowance_remaining) VALUES (gen_random_uuid(), E'user-1', v_plan_id, 'ACTIVE', CURRENT_TIMESTAMP, NULL, v_allowance);\n" +
  "IF (SELECT count(*) FROM \"users\" WHERE id = E'user-1') <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  "IF (SELECT count(*) FROM \"user_consents\" WHERE user_id = E'user-1') <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  "IF (SELECT count(*) FROM \"rooms\" WHERE user_id = E'user-1') <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  "IF (SELECT count(*) FROM \"room_openings\" WHERE room_id IN (SELECT id FROM rooms WHERE user_id = E'user-1')) <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  "IF (SELECT count(*) FROM \"designs\" WHERE user_id = E'user-1') <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  "IF (SELECT count(*) FROM \"user_subscriptions\" WHERE user_id = E'user-1') <> 1 THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n" +
  'END;\n' +
  '$ops_import$;\n';

const PRE_R2_DEFAULT_SQL_SHA256 =
  '74cc4f7cb837e953f8c2e78446fdd122b552d7aa7d223dd1924722a7ddf7bb71';

test('default plan SQL is byte-identical to pre-R2 golden SQL (git 47fc97e)', () => {
  const snap = catalog();
  assert.equal(snap.plan.source, 'default');
  const bundle = mapCatalog(transform(fixture()).bundle, snap).bundle;
  const sql = generateSql(bundle, snap);
  assert.equal(sql, PRE_R2_DEFAULT_SQL);
  assert.equal(
    createHash('sha256').update(sql).digest('hex'),
    PRE_R2_DEFAULT_SQL_SHA256,
  );
});

test('parsePlanCode validates plan codes or throws ImportPlanCodeInvalid', () => {
  // undefined returns undefined
  assert.equal(parsePlanCode(undefined), undefined);

  // valid values return the string
  assert.equal(parsePlanCode('user_free'), 'user_free');
  assert.equal(parsePlanCode('user_premium_annual'), 'user_premium_annual');
  assert.equal(parsePlanCode('a'), 'a');
  assert.equal(parsePlanCode('plan_123'), 'plan_123');
  assert.equal(parsePlanCode('a'.repeat(64)), 'a'.repeat(64));

  // empty
  assert.throws(() => parsePlanCode(''), /ImportPlanCodeInvalid/);

  // quote
  assert.throws(() => parsePlanCode("user'; DROP TABLE"), /ImportPlanCodeInvalid/);
  assert.throws(() => parsePlanCode('user"plan'), /ImportPlanCodeInvalid/);

  // semicolon
  assert.throws(() => parsePlanCode('user;plan'), /ImportPlanCodeInvalid/);

  // uppercase
  assert.throws(() => parsePlanCode('UPPER_CASE'), /ImportPlanCodeInvalid/);
  assert.throws(() => parsePlanCode('User_Free'), /ImportPlanCodeInvalid/);

  // 65-character
  assert.throws(() => parsePlanCode('a'.repeat(65)), /ImportPlanCodeInvalid/);

  // unicode
  assert.throws(() => parsePlanCode('plan_ü'), /ImportPlanCodeInvalid/);
  assert.throws(() => parsePlanCode('plan_ö'), /ImportPlanCodeInvalid/);
  assert.throws(() => parsePlanCode('plan_🚀'), /ImportPlanCodeInvalid/);

  // non-string
  assert.throws(() => parsePlanCode(123), /ImportPlanCodeInvalid/);
  assert.throws(() => parsePlanCode(null), /ImportPlanCodeInvalid/);
});

test('computeQuota computes correctly for explicit plan', () => {
  const snap = catalog();
  snap.plan = {
    id: 'plan-premium',
    code: 'user_premium_annual',
    source: 'explicit',
    room_quota: 10,
    design_quota: 30,
    ai_allowance: 100,
  };
  const bundle = mapCatalog(transform(fixture()).bundle, snap).bundle;
  const report = computeQuota(bundle, snap);
  assert.deepEqual(report, {
    stage: 'quota',
    plan_code: 'user_premium_annual',
    rooms: 1,
    room_quota: 10,
    rooms_over_quota: 0,
    designs: 1,
    design_quota: 30,
    designs_over_quota: 0,
  });
});

test('computeQuota computes correctly for default plan', () => {
  const snap = catalog();
  const bundle = mapCatalog(transform(fixture()).bundle, snap).bundle;
  const report = computeQuota(bundle, snap);
  assert.deepEqual(report, {
    stage: 'quota',
    plan_code: 'user_free',
    rooms: 1,
    room_quota: 1,
    rooms_over_quota: 0,
    designs: 1,
    design_quota: 1,
    designs_over_quota: 0,
  });
});

test('computeQuota treats null quotas as unlimited (0 over quota)', () => {
  const plan: CatalogSnapshot['plan'] = {
    id: 'plan-unlimited',
    code: 'user_unlimited',
    source: 'explicit',
    room_quota: null,
    design_quota: null,
    ai_allowance: 1000,
  };
  const bundle = {
    rooms: Array.from({ length: 9 }, (_, i) => ({ id: `r-${i}` })),
    designs: Array.from({ length: 9 }, (_, i) => ({ id: `d-${i}` })),
  };
  const report = computeQuota(bundle, plan);
  assert.deepEqual(report, {
    stage: 'quota',
    plan_code: 'user_unlimited',
    rooms: 9,
    room_quota: null,
    rooms_over_quota: 0,
    designs: 9,
    design_quota: null,
    designs_over_quota: 0,
  });
});

test('computeQuota computes over_quota counts when limits are exceeded', () => {
  const plan: CatalogSnapshot['plan'] = {
    id: 'plan-free',
    code: 'user_free',
    source: 'default',
    room_quota: 1,
    design_quota: 1,
    ai_allowance: 0,
  };
  const bundle = {
    rooms: Array.from({ length: 9 }, (_, i) => ({ id: `r-${i}` })),
    designs: Array.from({ length: 9 }, (_, i) => ({ id: `d-${i}` })),
  };
  const report = computeQuota(bundle, plan);
  assert.deepEqual(report, {
    stage: 'quota',
    plan_code: 'user_free',
    rooms: 9,
    room_quota: 1,
    rooms_over_quota: 8,
    designs: 9,
    design_quota: 1,
    designs_over_quota: 8,
  });
});
