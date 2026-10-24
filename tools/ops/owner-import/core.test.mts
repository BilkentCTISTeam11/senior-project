import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLUMNS,
  generateSql,
  mapCatalog,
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
  plan: { id: 'plan-1', room_quota: 1, design_quota: 1, ai_allowance: 0 },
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
