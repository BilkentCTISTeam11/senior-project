// Synthetic fixtures only: no real names, addresses or documents.
// Run: node --import apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/core.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeQuota,
  generateRollbackSql,
  generateSql,
  mapCatalog,
  parseExpectDb,
  parsePlanCode,
  scanStorageRefs,
  transform,
  validateSnapshot,
  type Bundle,
  type CatalogSnapshot,
} from './core.mts';

const T = '2026-10-24 10:00:00.123456';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const document = (extra: Record<string, unknown> = {}) => ({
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
  ...extra,
});
const captured = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: 'chair',
  width: 0.5,
  depth: 0.5,
  height: 0.9,
  position: { x: 1, y: 0, z: 1 },
  rotationY: 0,
  ...extra,
});
const item = (id: string, productId: string, extra: Record<string, unknown> = {}) => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  ...extra,
});
const room = (id: string, extra: Row = {}): Row => ({
  id,
  user_id: 'src-user',
  name: 'Room',
  source: 'CONFIGURATOR_RECT',
  origin_class: 'C',
  is_template: false,
  template_key: null,
  floor_polygon: [],
  ceiling_height: 1,
  document: document(),
  capture_status: null,
  capture_report: null,
  schema_version: 1,
  created_at: T,
  updated_at: T,
  deleted_at: null,
  ...extra,
});
const design = (id: string, roomId: string, scene: Row, extra: Row = {}): Row => ({
  id,
  user_id: 'src-user',
  room_id: roomId,
  name: 'Design',
  scene,
  schema_version: 1,
  version: 3,
  item_count: 99,
  thumbnail_url: 'http://localhost:9000/bucket/t.png',
  created_at: T,
  updated_at: T,
  deleted_at: null,
  ...extra,
});
type Row = Record<string, any>;
const scene = (roomId: string, extra: Row = {}) => ({ schemaVersion: 1, roomId, ...extra });

function fixture(): Bundle {
  return {
    sourceUserId: 'src-user',
    rooms: [room('room-1')],
    designs: [design('design-1', 'room-1', scene('room-1', { items: [item('i1', 'p-chair')] }))],
    products: [{ id: 'p-chair', slug: 'chair' }],
    variants: [],
  };
}
const product = (id: string, slug: string, extra: Row = {}) => ({
  id,
  slug,
  kind: 'OBJECT' as const,
  visible: true,
  assetVersion: 4,
  hasSurface: false,
  hasOpening: false,
  variants: [],
  ...extra,
});
const plan = {
  id: uuid(900),
  code: 'user_premium_annual',
  room_quota: 10,
  design_quota: 30,
  capture_enabled: true,
  ai_allowance: 600,
};
const snap = (products = [product(uuid(1), 'chair')]): CatalogSnapshot => ({
  database: 'keyif_owner_rehearsal',
  migrations: ['m1', 'm2'],
  plans: [{ ...plan }, { ...plan, id: uuid(901), code: 'user_premium_monthly', ai_allowance: 50 }],
  products,
});
const sqlOptions = {
  expectDb: 'keyif_owner_rehearsal',
  planCode: 'user_premium_annual',
  migrations: ['m1', 'm2'],
};
const build = (b: Bundle, s = snap(), opts = sqlOptions) => {
  const t = transform(b).bundle;
  return generateSql(mapCatalog(t, s).bundle, s, opts);
};

// ───────────── transform ─────────────

test("transform: drops the source owner id, keeps ids, parses documents with main's schema and rebuilds openings", () => {
  const { bundle, report } = transform(fixture());
  assert.equal(bundle.rooms.length, 1);
  assert.equal(Object.hasOwn(bundle.rooms[0]!, 'user_id'), false);
  assert.equal(Object.hasOwn(bundle.designs[0]!, 'user_id'), false);
  assert.equal(bundle.rooms[0]!.document.unknownM8, undefined);
  assert.deepEqual(bundle.rooms[0]!.floor_polygon, [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ]);
  assert.equal(bundle.rooms[0]!.ceiling_height, 2.6);
  assert.deepEqual(
    bundle.openings!.map((o) => [o.id, o.room_id, o.wall_index, o.sill_height, o.swing]),
    [['opening-1', 'room-1', 0, 0, 'NONE']],
  );
  assert.equal(bundle.designs[0]!.item_count, 1);
  assert.equal(bundle.designs[0]!.thumbnail_url, null);
  assert.equal(bundle.designs[0]!.version, 3);
  assert.equal(report.thumbnails_cleared, 1);
  assert.equal(report.rooms_kept, 1);
});

test('transform: timestamps stay text, never become Date objects', () => {
  const { bundle } = transform(fixture());
  assert.equal(bundle.rooms[0]!.created_at, T);
  assert.equal(bundle.designs[0]!.updated_at, T);
});

test('transform: captured objects, structures and ceiling areas ride in the document; textures are cleared and their keys recorded', () => {
  const b = fixture();
  b.rooms[0]!.source = 'CAPTURE';
  b.rooms[0]!.document = document({
    source: 'CAPTURE',
    capturedObjects: [
      captured('c1', { textureUrl: 'http://localhost:9000/keyif-mobile/rooms/a/tex.png' }),
      captured('c2'),
    ],
    ceilingAreas: [{ id: 'ca1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 }],
  });
  const { bundle, report, cleared } = transform(b);
  assert.equal(report.captured_objects, 2);
  assert.equal(report.textures_cleared, 1);
  assert.equal(report.capture_rooms, 1);
  assert.deepEqual(cleared.textureKeys, ['rooms/a/tex.png']);
  assert.equal(bundle.rooms[0]!.document.capturedObjects[0].textureUrl, undefined);
  assert.deepEqual(scanStorageRefs(bundle.rooms[0]!.document), []);
});

test('transform: capture status and report are kept; pending mode resets them for a re-check', () => {
  const b = fixture();
  b.rooms[0]!.source = 'CAPTURE';
  b.rooms[0]!.document = document({ source: 'CAPTURE', capturedObjects: [captured('c1')] });
  b.rooms[0]!.capture_status = 'VALIDATED';
  b.rooms[0]!.capture_report = { version: 1, rulesVersion: 1, checkedAt: 'x', items: [] };
  assert.equal(transform(b).bundle.rooms[0]!.capture_status, 'VALIDATED');
  assert.equal(transform(b).bundle.rooms[0]!.capture_report.rulesVersion, 1);
  const pending = transform(b, { captureMode: 'pending' }).bundle.rooms[0]!;
  assert.equal(pending.capture_status, 'PENDING');
  assert.equal(pending.capture_report, null);
  b.rooms[0]!.capture_status = null; // pre-M8 scan: stays without status in either mode
  assert.equal(transform(b, { captureMode: 'pending' }).bundle.rooms[0]!.capture_status, null);
  b.rooms[0]!.capture_status = 'BOGUS';
  assert.throws(() => transform(b), /InvalidCaptureStatus/);
});

test('transform: room filter keeps only scans and drops their dependants consistently', () => {
  const b = fixture();
  b.rooms.push(room('room-2', { source: 'CAPTURE', document: document({ source: 'CAPTURE' }) }));
  b.designs.push(design('design-2', 'room-2', scene('room-2')));
  const { bundle, report } = transform(b, { rooms: 'capture' });
  assert.deepEqual(
    bundle.rooms.map((r) => r.id),
    ['room-2'],
  );
  assert.deepEqual(
    bundle.designs.map((d) => d.id),
    ['design-2'],
  );
  assert.equal(report.rooms_skipped_filter, 1);
  assert.equal(report.designs_skipped_missing_room, 1);
});

test('transform: invalid documents, deleted rows, mismatched scenes and foreign owners', () => {
  const b = fixture();
  b.rooms.push(room('room-bad', { document: document({ source: 'NOPE' }) }));
  b.rooms.push(room('room-del', { deleted_at: T }));
  b.designs.push(design('d-bad', 'room-1', { schemaVersion: 2, roomId: 'room-1' }));
  b.designs.push(design('d-mismatch', 'room-1', scene('other-room')));
  b.designs.push(design('d-orphan', 'room-bad', scene('room-bad')));
  b.designs.push(design('d-del', 'room-1', scene('room-1'), { deleted_at: T }));
  const { report } = transform(b);
  assert.equal(report.rooms_skipped_invalid, 1);
  assert.equal(report.rooms_skipped_deleted, 1);
  assert.equal(report.designs_skipped_invalid, 1);
  assert.equal(report.designs_skipped_room_mismatch, 1);
  assert.equal(report.designs_skipped_missing_room, 1);
  assert.equal(report.designs_skipped_deleted, 1);
  assert.equal(report.rooms_kept, 1);
  const foreign = fixture();
  foreign.rooms[0]!.user_id = 'someone-else';
  assert.throws(() => transform(foreign), /SourceOwnershipMismatch/);
  const tpl = fixture();
  tpl.rooms[0]!.is_template = true;
  assert.throws(() => transform(tpl), /OwnerTemplateUnexpected/);
});

test('transform: duplicate ids fail closed', () => {
  const b = fixture();
  b.rooms.push(room('room-1'));
  assert.throws(() => transform(b), /DuplicateOrInvalidIdentifier/);
  const dup = fixture();
  dup.rooms[0]!.document = document({
    openings: [
      { id: 'o', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, offset: 1 },
      { id: 'o', wallIndex: 1, type: 'WINDOW', width: 0.8, height: 1, offset: 1 },
    ],
  });
  assert.throws(() => transform(dup), /DuplicateOrInvalidIdentifier/);
});

// ───────────── catalogue mapping ─────────────

test('map: items go to the live product by slug with the live asset version', () => {
  const b = transform(fixture()).bundle;
  const { bundle, report } = mapCatalog(b, snap());
  const mapped = bundle.designs[0]!.scene.items[0];
  assert.equal(mapped.productId, uuid(1));
  assert.equal(mapped.assetVersion, 4);
  assert.equal(report.items_kept, 1);
  assert.equal(bundle.designs[0]!.item_count, 1);
});

test('map: unknown, wrong-kind, hidden and asset-less products are removed with distinct reasons', () => {
  const b = fixture();
  b.products = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ id: `p-${x}`, slug: x }));
  b.designs[0]!.scene = scene('room-1', {
    items: [
      item('i1', 'p-a'),
      item('i2', 'p-b'),
      item('i3', 'p-c'),
      item('i4', 'p-d'),
      item('i5', 'p-e'),
      item('i6', 'p-ghost'),
    ],
  });
  const s = snap([
    product(uuid(1), 'a'),
    product(uuid(2), 'b', { kind: 'SURFACE', hasSurface: true, assetVersion: null }),
    product(uuid(3), 'c', { visible: false }),
    product(uuid(4), 'd', { assetVersion: null }),
  ]);
  const { bundle, report, unmapped } = mapCatalog(transform(b).bundle, s);
  assert.deepEqual(
    bundle.designs[0]!.scene.items.map((i: any) => i.id),
    ['i1'],
  );
  assert.equal(report.items_removed_not_usable, 3);
  assert.equal(report.items_removed_missing_target, 1); // p-e has a source row but no live product
  assert.equal(report.items_removed_missing_source, 1);
  assert.equal(report.designs_with_removed_items, 1);
  assert.equal(unmapped.find((u) => u.slug === 'e')!.reason, 'missing_target');
});

test('map: an explicit slug map redirects a retired source slug', () => {
  const b = fixture();
  b.products = [{ id: 'p-chair', slug: 'old-chair' }];
  const out = mapCatalog(transform(b).bundle, snap(), { 'old-chair': 'chair' });
  assert.equal(out.bundle.designs[0]!.scene.items[0].productId, uuid(1));
});

test('map: variants map by name within the same product, otherwise they are cleared', () => {
  const b = fixture();
  b.variants = [
    { id: 'v-old', product_slug: 'chair', name: 'Oak' },
    { id: 'v-other', product_slug: 'table', name: 'Oak' },
  ];
  b.designs[0]!.scene = scene('room-1', {
    items: [
      item('i1', 'p-chair', { variantId: 'v-old' }),
      item('i2', 'p-chair', { variantId: 'v-other' }),
      item('i3', 'p-chair', { variantId: 'v-missing' }),
    ],
  });
  const s = snap([product(uuid(1), 'chair', { variants: [{ id: uuid(50), name: 'Oak' }] })]);
  const { bundle, report } = mapCatalog(transform(b).bundle, s);
  assert.deepEqual(
    bundle.designs[0]!.scene.items.map((i: any) => i.variantId),
    [uuid(50), null, null],
  );
  assert.equal(report.variants_mapped, 1);
  assert.equal(report.variants_cleared, 2);
});

test('map: removed items take their SURFACE children, lighting references and replacement edits with them', () => {
  const b = fixture();
  b.products = [
    { id: 'p-chair', slug: 'chair' },
    { id: 'p-lamp', slug: 'lamp' },
    { id: 'p-gone', slug: 'gone' },
  ];
  b.rooms[0]!.source = 'CAPTURE';
  b.rooms[0]!.document = document({
    source: 'CAPTURE',
    capturedObjects: [captured('c1'), captured('c2')],
  });
  b.designs[0]!.scene = scene('room-1', {
    items: [
      item('table', 'p-gone'),
      item('vase', 'p-chair', { anchor: 'SURFACE', parentItemId: 'table' }),
      item('bowl', 'p-chair', { anchor: 'SURFACE', parentItemId: 'vase' }),
      item('lamp', 'p-lamp'),
      item('chair', 'p-chair'),
    ],
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: 'table',
      fixtures: [{ itemId: 'table' }, { itemId: 'lamp' }],
    },
    capturedEdits: [
      { capturedId: 'c1', replacedByItemId: 'table' },
      { capturedId: 'c2', replacedByItemId: 'chair' },
    ],
  });
  const s = snap([product(uuid(1), 'chair'), product(uuid(2), 'lamp')]);
  const { bundle, report } = mapCatalog(transform(b).bundle, s);
  const out = bundle.designs[0]!.scene;
  assert.deepEqual(
    out.items.map((i: any) => i.id),
    ['lamp', 'chair'],
  );
  assert.equal(report.items_removed_surface_cascade, 2);
  assert.equal(out.lighting.fixtureItemId, null);
  assert.deepEqual(
    out.lighting.fixtures.map((f: any) => f.itemId),
    ['lamp'],
  );
  assert.deepEqual(
    out.capturedEdits.map((e: any) => e.capturedId),
    ['c2'],
  );
  assert.equal(report.captured_edits_dropped, 1);
});

test('map: material and opening product references are remapped by kind, or dropped back to the material key', () => {
  const b = fixture();
  b.products = [
    { id: 'p-paint', slug: 'paint' },
    { id: 'p-door', slug: 'door' },
    { id: 'p-chair', slug: 'chair' },
    { id: 'p-gone', slug: 'gone' },
  ];
  b.designs[0]!.scene = scene('room-1', {
    floor: { key: 'floor/oak-light', productId: uuid(700) },
    defaultWall: { key: 'wall/paint-white', productId: uuid(701) },
    ceiling: { key: 'wall/paint-white', productId: uuid(702) },
    walls: [{ wallIndex: 0, material: { key: 'wall/paint-white', productId: uuid(703) } }],
    openings: [
      { openingId: 'opening-1', productId: uuid(704) },
      { openingId: 'x', productId: uuid(705) },
    ],
  });
  // Source ids are uuids in material refs.
  b.products = [
    { id: uuid(700), slug: 'paint' },
    { id: uuid(701), slug: 'chair' },
    { id: uuid(702), slug: 'gone' },
    { id: uuid(703), slug: 'paint' },
    { id: uuid(704), slug: 'door' },
    { id: uuid(705), slug: 'paint' },
  ];
  const s = snap([
    product(uuid(10), 'paint', { kind: 'SURFACE', hasSurface: true, assetVersion: null }),
    product(uuid(11), 'door', { hasOpening: true }),
    product(uuid(12), 'chair'),
  ]);
  const { bundle, report } = mapCatalog(transform(b).bundle, s);
  const out = bundle.designs[0]!.scene;
  assert.equal(out.floor.productId, uuid(10));
  assert.equal(out.defaultWall.productId, undefined); // an OBJECT is not a surface
  assert.equal(out.defaultWall.key, 'wall/paint-white');
  assert.equal(out.ceiling.productId, undefined);
  assert.equal(out.walls[0].material.productId, uuid(10));
  assert.equal(out.openings[0].productId, uuid(11));
  assert.equal(out.openings[1].productId, undefined); // a surface is not an opening product
  assert.equal(report.material_refs_kept, 2);
  assert.equal(report.material_refs_dropped, 2);
  assert.equal(report.opening_refs_kept, 1);
  assert.equal(report.opening_refs_dropped, 1);
});

test('map: ambiguous snapshots fail closed', () => {
  const b = transform(fixture()).bundle;
  assert.throws(
    () => mapCatalog(b, snap([product(uuid(1), 'chair'), product(uuid(2), 'chair')])),
    /DuplicateOrInvalidIdentifier/,
  );
  assert.throws(
    () =>
      validateSnapshot({
        database: 'x',
        migrations: [],
        plans: [],
        products: [
          { id: 'a', slug: 'b', kind: 'WHAT', visible: true, variants: [], assetVersion: null },
        ],
      }),
    /SnapshotInvalid/,
  );
});

// ───────────── storage references ─────────────

test('scanStorageRefs reports paths only, never values', () => {
  const found = scanStorageRefs(
    { a: 'http://x/y', b: [{ c: 's3://bucket/key' }], d: 'plain' },
    'doc',
  );
  assert.deepEqual(found, ['doc.a', 'doc.b[0].c']);
  assert.equal(JSON.stringify(found).includes('bucket'), false);
});

// ───────────── SQL ─────────────

test('SQL: self-contained transaction, no e-mail, no password, owner resolved at apply time', () => {
  const sql = build(fixture());
  assert.match(sql, /^-- OPS-01b/);
  assert.match(
    sql,
    /\\set ON_ERROR_STOP on\nBEGIN;\nSELECT set_config\('import\.owner_email', :'owner_email', true\) AS owner_email_set \\gset\n/,
  );
  assert.match(sql, /COMMIT;\n$/);
  assert.equal(/@/.test(sql.replace(/-- .*\n/g, '')), false);
  assert.equal(/password/i.test(sql), false);
  assert.match(sql, /FROM users WHERE lower\(email\) = lower\(v_email\)/);
  assert.match(sql, /ImportOwnerAccountMissing/);
  assert.match(sql, /VALUES \([^)]*, v_user, /); // rooms/designs carry the resolved live user
  assert.equal(/INSERT INTO "users"/.test(sql), false);
  assert.equal(/INSERT INTO "user_consents"/.test(sql), false);
  assert.equal(/ON CONFLICT/.test(sql), false);
});

test('SQL: database, migration, rerun, collision and catalogue-drift guards come before the first insert', () => {
  const sql = build(fixture());
  const firstInsert = sql.indexOf('INSERT INTO');
  for (const guard of [
    "current_database() <> E'keyif_owner_rehearsal'",
    'ImportMigrationsMismatch',
    'ImportOwnerNotEmpty',
    'ImportIdCollision: rooms',
    'ImportIdCollision: room_openings',
    'ImportIdCollision: designs',
    'ImportCatalogDrift: a mapped product',
    'ImportOverQuota',
  ])
    assert.ok(sql.indexOf(guard) > -1 && sql.indexOf(guard) < firstInsert, guard);
  assert.match(sql, /ImportCounts/);
  assert.match(sql, /'before'/);
  assert.match(sql, /'after'/);
});

test('SQL: premium plan is granted like switchUserPlan: cancel active, insert one active with the plan allowance', () => {
  const sql = build(fixture());
  assert.match(
    sql,
    /UPDATE user_subscriptions SET status = 'CANCELLED' WHERE user_id = v_user AND status = 'ACTIVE'/,
  );
  assert.match(
    sql,
    /INSERT INTO user_subscriptions .* VALUES \(gen_random_uuid\(\), v_user, v_plan_id, 'ACTIVE', \(now\(\) AT TIME ZONE 'UTC'\), NULL, v_allowance\)/,
  );
  assert.match(sql, /AND code = E'user_premium_annual' AND audience = 'END_USER'/);
  const monthly = build(fixture(), snap(), { ...sqlOptions, planCode: 'user_premium_monthly' });
  assert.match(monthly, /code = E'user_premium_monthly'/);
});

test('SQL: refuses unknown databases, plans, over-quota content and empty migration lists', () => {
  assert.throws(
    () => build(fixture(), snap(), { ...sqlOptions, expectDb: 'keyif_mobile' }),
    /ImportExpectDbInvalid/,
  );
  assert.throws(
    () => build(fixture(), snap(), { ...sqlOptions, expectDb: 'keyif_catalog' }),
    /ImportExpectDbInvalid/,
  );
  assert.throws(
    () => build(fixture(), snap(), { ...sqlOptions, planCode: 'user_free_x' }),
    /ImportPlanUnknown/,
  );
  assert.throws(
    () => build(fixture(), snap(), { ...sqlOptions, planCode: 'user_free' }),
    /ImportPlanUnknown/,
  );
  assert.throws(
    () => build(fixture(), snap(), { ...sqlOptions, migrations: [] }),
    /ImportMigrationsMissing/,
  );
  const tight = snap();
  tight.plans[0]!.room_quota = 0;
  assert.throws(() => build(fixture(), tight), /ImportOverRoomQuota/);
  assert.deepEqual(
    ['keyif', 'keyif_owner_rehearsal', 'keyif_restore_rehearsal'].map(parseExpectDb),
    ['keyif', 'keyif_owner_rehearsal', 'keyif_restore_rehearsal'],
  );
});

test('SQL: quotes, backslashes and dollar delimiters in data cannot break out', () => {
  const b = fixture();
  b.rooms[0]!.name = "It's a \\ $ops_import$ room";
  const sql = build(b);
  assert.ok(sql.includes("E'It''s a \\\\ $ops_import$ room'"));
  assert.match(sql, /DO \$ops_import_1\$/);
});

test('SQL: ids, timestamps and jsonb are written as given; designs keep version and cleared thumbnail', () => {
  const sql = build(fixture());
  assert.match(sql, /INSERT INTO "rooms" \("id", "user_id", "name", "source"/);
  assert.ok(sql.includes(`E'${T}'`));
  assert.match(sql, /INSERT INTO "designs" .*"version".*, 3, 1, NULL, /s);
  assert.match(sql, /INSERT INTO "room_openings"/);
});

test('SQL: the used products are re-verified with slug, kind and asset version inside the transaction', () => {
  const sql = build(fixture());
  assert.ok(sql.includes(`(E'${uuid(1)}', E'chair', E'OBJECT', 4, false, false)`));
});

test('plan and quota helpers', () => {
  assert.equal(parsePlanCode(undefined), 'user_premium_annual');
  assert.equal(parsePlanCode('user_premium_monthly'), 'user_premium_monthly');
  for (const bad of ['', "a'b", 'a;b', 'UPPER', 'x'.repeat(65), 'ü'])
    assert.throws(() => parsePlanCode(bad), /ImportPlanCodeInvalid/);
  assert.deepEqual(computeQuota({ rooms: [{}, {}] as any, designs: [{}] as any }, plan), {
    stage: 'quota',
    plan_code: 'user_premium_annual',
    rooms: 2,
    room_quota: 10,
    designs: 1,
    design_quota: 30,
  });
});

test('rollback SQL: guarded, deletes only the imported ids, refuses to eat new work, restores the default plan', () => {
  const b = mapCatalog(transform(fixture()).bundle, snap()).bundle;
  const sql = generateRollbackSql(b, { expectDb: 'keyif_owner_rehearsal' });
  assert.match(
    sql,
    /\\set ON_ERROR_STOP on\nBEGIN;\nSELECT set_config\('import\.owner_email', :'owner_email', true\) AS owner_email_set \\gset\n/,
  );
  assert.match(sql, /COMMIT;\n$/);
  assert.match(sql, /RollbackDatabaseForbidden/);
  assert.match(sql, /RollbackWouldDeleteNewWork/);
  assert.match(sql, /RollbackRoomsChanged/);
  assert.match(sql, /RollbackDesignsChanged/);
  assert.match(sql, /RollbackDesignReferenced/);
  assert.match(sql, /FROM design_shares WHERE design_id IN/);
  assert.match(sql, /FROM design_copy_invites WHERE design_id IN/);
  assert.match(sql, /FROM messages WHERE attached_design_id IN/);
  assert.match(sql, /version = 3 AND updated_at = E'2026-10-24 10:00:00\.123456'/);
  assert.match(sql, /DELETE FROM designs WHERE user_id = v_user AND id IN \(E'design-1'\)/);
  assert.match(sql, /DELETE FROM rooms WHERE user_id = v_user AND id IN \(E'room-1'\)/);
  assert.match(sql, /is_default/);
  assert.equal(/hotmail|password/i.test(sql), false);
  assert.throws(
    () => generateRollbackSql(b, { expectDb: 'keyif_mobile' }),
    /ImportExpectDbInvalid/,
  );
});

test('F1: the owner address is set through \\gset so psql never prints it; no bare SELECT set_config anywhere', () => {
  const b = mapCatalog(transform(fixture()).bundle, snap()).bundle;
  for (const sql of [
    build(fixture()),
    generateRollbackSql(b, { expectDb: 'keyif_owner_rehearsal' }),
  ]) {
    const lines = sql.split('\n').filter((l) => l.includes('set_config'));
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /\\gset$/);
  }
});

test('F4: the drift guard re-checks vendor approval, spec rows and variant names', () => {
  const b = fixture();
  b.products = [
    { id: 'p-chair', slug: 'chair' },
    { id: uuid(700), slug: 'paint' },
  ];
  b.variants = [{ id: 'v-old', product_slug: 'chair', name: 'Oak' }];
  b.designs[0]!.scene = scene('room-1', {
    items: [item('i1', 'p-chair', { variantId: 'v-old' })],
    floor: { key: 'floor/oak-light', productId: uuid(700) },
  });
  const s = snap([
    product(uuid(1), 'chair', { variants: [{ id: uuid(50), name: 'Oak' }] }),
    product(uuid(10), 'paint', { kind: 'SURFACE', hasSurface: true, assetVersion: null }),
  ]);
  const sql = build(b, s);
  assert.match(sql, /JOIN vendor_profiles vp ON vp\.id = p\.vendor_id/);
  assert.match(sql, /vp\.status = 'APPROVED'/);
  assert.match(sql, /FROM product_surface_specs s WHERE s\.product_id = p\.id/);
  assert.match(sql, /FROM product_opening_specs o WHERE o\.product_id = p\.id/);
  assert.ok(sql.includes(`(E'${uuid(10)}', E'paint', E'SURFACE', NULL, true, false)`));
  assert.ok(sql.includes(`(E'${uuid(1)}', E'chair', E'OBJECT', 4, false, false)`));
  assert.ok(sql.includes(`(E'${uuid(50)}', E'${uuid(1)}', E'Oak')`));
  assert.match(sql, /v\.name = pv\.name/);
});

test('F6: the RoomsService semantic validators run; a room they reject is reported, not moved silently', () => {
  const ok = transform(fixture());
  assert.deepEqual(ok.semantic, []);
  assert.equal(ok.report.rooms_semantic_issues, 0);
  const b = fixture();
  b.rooms[0]!.document = document({
    openings: [{ id: 'o1', wallIndex: 9, type: 'DOOR', width: 0.8, height: 2, offset: 1 }],
  });
  assert.deepEqual(transform(b).semantic, [{ roomId: 'room-1', codes: ['OPENING_WALL'] }]);
  const wide = fixture();
  wide.rooms[0]!.document = document({
    openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', width: 3.9, height: 2, offset: 1 }],
  });
  assert.deepEqual(transform(wide).semantic[0]!.codes, ['OPENING_TOO_WIDE']);
  const overlap = fixture();
  overlap.rooms[0]!.document = document({
    openings: [
      { id: 'o1', wallIndex: 0, type: 'DOOR', width: 1, height: 2, offset: 1 },
      { id: 'o2', wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1.5 },
    ],
  });
  assert.deepEqual(transform(overlap).semantic[0]!.codes, ['OPENING_OVERLAP']);
  const bowtie = fixture();
  bowtie.rooms[0]!.document = document({
    floorPolygon: [
      [0, 0],
      [4, 4],
      [4, 0],
      [0, 4],
    ],
    openings: [],
  });
  assert.match(transform(bowtie).semantic[0]!.codes[0]!, /^POLYGON:/);
});
