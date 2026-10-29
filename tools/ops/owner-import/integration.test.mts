// Opt-in integration test: executes the GENERATED SQL against a scratch database. Not part of CI.
//
//   OPS_IT=1 node --import ./apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/integration.test.mts
//
// Needs docker with `keyif-postgres-1` (local dev Postgres). It creates its own database `keyif_owner_it<random>`,
// migrates it with this checkout's migrations, runs main's bootstrap, and drops it afterwards. It never touches another
// database. All data is synthetic (an `@example.invalid` owner, invented products and rooms).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  REPO_ROOT,
  generateRollbackSql,
  generateSql,
  mapCatalog,
  transform,
  validateSnapshot,
  type Bundle,
} from './core.mts';

const enabled = process.env.OPS_IT === '1';
const DB = `keyif_owner_it${randomBytes(3).toString('hex')}`;
const OWNER = 'it-owner@example.invalid';
const CONTAINER = 'keyif-postgres-1';
const T = '2026-10-20 09:00:00.123';

function psql(database: string, input: string, args: string[] = []) {
  const r = spawnSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-X', '-q', '-U', 'keyif', '-d', database, ...args],
    { encoding: 'utf8', input },
  );
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const sql = (statement: string) => {
  const r = psql(DB, statement, ['-At', '-v', 'ON_ERROR_STOP=1']);
  assert.equal(r.status, 0, r.out);
  return r.out.trim();
};
const run = (file: string, owner = OWNER) =>
  psql(DB, file, ['-v', `owner_email=${owner}`, '-f', '-']);
const count = (q: string) => Number(sql(q));

const document = (source: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  source,
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
  ceilingHeight: 2.5,
  openings: [{ id: 'op-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2, offset: 1 }],
  capturedObjects: [],
  ...extra,
});
const bundle = (): Bundle => ({
  sourceUserId: 'src-user',
  rooms: [
    {
      id: 'it-room-scan',
      user_id: 'src-user',
      name: 'Scan',
      source: 'CAPTURE',
      origin_class: 'A',
      is_template: false,
      template_key: null,
      floor_polygon: [],
      ceiling_height: 1,
      schema_version: 1,
      created_at: T,
      updated_at: T,
      capture_status: 'VALIDATED',
      capture_report: { version: 1, rulesVersion: 1, checkedAt: T, items: [] },
      document: document('CAPTURE', {
        capturedObjects: [
          {
            id: 'c1',
            category: 'chair',
            width: 0.5,
            depth: 0.5,
            height: 0.9,
            position: { x: 1, y: 0, z: 1 },
            rotationY: 0,
          },
        ],
      }),
    },
    {
      id: 'it-room-rect',
      user_id: 'src-user',
      name: 'Rect',
      source: 'CONFIGURATOR_RECT',
      origin_class: 'C',
      is_template: false,
      template_key: null,
      floor_polygon: [],
      ceiling_height: 1,
      schema_version: 1,
      created_at: T,
      updated_at: T,
      capture_status: null,
      capture_report: null,
      document: document('CONFIGURATOR_RECT', { originClass: 'C', openings: [] }),
    },
  ],
  designs: [
    {
      id: 'it-design-scan',
      user_id: 'src-user',
      room_id: 'it-room-scan',
      name: 'D1',
      version: 2,
      item_count: 0,
      thumbnail_url: null,
      schema_version: 1,
      created_at: T,
      updated_at: T,
      scene: { schemaVersion: 1, roomId: 'it-room-scan' },
    },
    {
      id: 'it-design-rect',
      user_id: 'src-user',
      room_id: 'it-room-rect',
      name: 'D2',
      version: 1,
      item_count: 1,
      thumbnail_url: null,
      schema_version: 1,
      created_at: T,
      updated_at: T,
      scene: {
        schemaVersion: 1,
        roomId: 'it-room-rect',
        items: [
          {
            id: 'i1',
            productId: 'src-chair',
            variantId: null,
            assetVersion: 1,
            position: { x: 2, y: 0, z: 1.5 },
            rotationY: 0,
            anchor: 'FLOOR',
          },
        ],
      },
    },
  ],
  products: [{ id: 'src-chair', slug: 'it-chair' }],
  variants: [],
});

let importSql = '';
let rollbackSql = '';
let wrongDbSql = '';

test('integration: generated SQL against a scratch database', { skip: !enabled }, async (t) => {
  try {
    // ── scratch database: this checkout's migrations + main's bootstrap + synthetic fixtures ──
    const r0 = psql('postgres', `CREATE DATABASE ${DB}`, ['-v', 'ON_ERROR_STOP=1']);
    assert.equal(r0.status, 0, r0.out);
    const env = {
      ...process.env,
      DATABASE_URL: `postgresql://keyif:keyif@127.0.0.1:5432/${DB}?schema=public`,
    };
    execFileSync('pnpm', ['prisma:deploy'], {
      cwd: resolve(REPO_ROOT, 'apps/api'),
      env,
      stdio: 'ignore',
    });
    execFileSync('pnpm', ['seed:bootstrap', '--expect-database', DB], {
      cwd: resolve(REPO_ROOT, 'apps/api'),
      env,
      stdio: 'ignore',
    });
    sql(`
      DO $$ DECLARE v_plan text; v_u text := gen_random_uuid()::text; v_v text := gen_random_uuid()::text; BEGIN
        SELECT id INTO v_plan FROM plan_definitions WHERE code = 'vendor_free';
        INSERT INTO users (id,email,password_hash,name,role,updated_at) VALUES (v_u,'it-vendor@example.invalid','x','V','VENDOR_USER',now());
        INSERT INTO vendor_profiles (id,user_id,company_name,slug,tax_id,plan_id,status,updated_at) VALUES (v_v,v_u,'IT','it-vendor','0',v_plan,'APPROVED',now());
        INSERT INTO products (id,vendor_id,category_id,name,slug,price,width,depth,height,status,anchor_type,updated_at)
          VALUES (gen_random_uuid()::text,v_v,(SELECT id FROM categories WHERE slug='sandalye'),'Chair','it-chair',10,0.45,0.5,0.9,'ACTIVE','FLOOR',now());
        INSERT INTO assets_3d (id,product_id,tier,source_format,status,is_current,version,glb_url,bounds_width,bounds_depth,bounds_height,updated_at)
          SELECT gen_random_uuid()::text,id,'TIER1_TEAM','GLB','VALIDATED',true,3,'http://x.invalid/a.glb',width,depth,height,now() FROM products WHERE slug='it-chair';
        INSERT INTO users (id,email,password_hash,name,role,updated_at) VALUES (gen_random_uuid()::text,'${OWNER}','x','Owner','END_USER',now());
        INSERT INTO user_subscriptions (id,user_id,plan_id,status,ai_allowance_remaining)
          SELECT gen_random_uuid(), u.id, p.id, 'ACTIVE', 0 FROM users u, plan_definitions p WHERE u.email='${OWNER}' AND p.code='user_free';
      END $$;`);

    // ── snapshot.sql, transform, map, generate ──
    const snap = psql(
      DB,
      readFileSync(resolve(REPO_ROOT, 'tools/ops/owner-import/snapshot.sql'), 'utf8'),
      ['-At', '-v', 'ON_ERROR_STOP=1'],
    );
    assert.equal(snap.status, 0, snap.out);
    const snapshot = validateSnapshot(
      JSON.parse(snap.out.split('\n').find((l) => l.startsWith('{'))!),
    );
    const migrations = readdirSync(resolve(REPO_ROOT, 'apps/api/prisma/migrations'), {
      withFileTypes: true,
    })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    assert.deepEqual(snapshot.migrations, migrations);
    const mapped = mapCatalog(transform(bundle()).bundle, snapshot);
    assert.equal(
      mapped.bundle.designs[1]!.scene.items.length,
      1,
      'the invented chair maps by slug',
    );
    const options = { expectDb: DB, planCode: 'user_premium_annual', migrations };
    importSql = generateSql(mapped.bundle, snapshot, options);
    rollbackSql = generateRollbackSql(mapped.bundle, { expectDb: DB });
    wrongDbSql = generateSql(mapped.bundle, snapshot, {
      ...options,
      expectDb: 'keyif_owner_rehearsal',
    });

    await t.test('refusals leave nothing behind: missing owner, wrong database', () => {
      let r = run(importSql, 'nobody@example.invalid');
      assert.notEqual(r.status, 0);
      assert.match(r.out, /ImportOwnerAccountMissing/);
      r = run(wrongDbSql);
      assert.notEqual(r.status, 0);
      assert.match(r.out, /ImportDatabaseForbidden/);
      assert.equal(count(`SELECT count(*) FROM rooms WHERE user_id IS NOT NULL`), 0);
    });

    await t.test('apply: counts, premium plan, no address in the output (F1)', () => {
      const r = run(importSql);
      assert.equal(r.status, 0, r.out);
      assert.equal(
        r.out.toLowerCase().includes('example.invalid'),
        false,
        'the owner address must not appear in psql output',
      );
      assert.match(r.out, /ImportCounts \{"phase" : "before"|ImportCounts \{"phase":"before"/);
      assert.match(r.out, /"owner_active_plan"\s*:\s*"user_premium_annual"/);
      assert.equal(
        count(
          `SELECT count(*) FROM rooms r JOIN users u ON u.id = r.user_id WHERE u.email = '${OWNER}'`,
        ),
        2,
      );
      assert.equal(count(`SELECT count(*) FROM designs`), 2);
      assert.equal(count(`SELECT count(*) FROM room_openings WHERE room_id = 'it-room-scan'`), 1);
      assert.equal(
        sql(
          `SELECT p.code FROM user_subscriptions s JOIN plan_definitions p ON p.id = s.plan_id JOIN users u ON u.id = s.user_id WHERE u.email = '${OWNER}' AND s.status = 'ACTIVE'`,
        ),
        'user_premium_annual',
      );
      assert.equal(
        count(
          `SELECT count(*) FROM user_subscriptions s JOIN users u ON u.id = s.user_id WHERE u.email = '${OWNER}' AND s.status = 'ACTIVE'`,
        ),
        1,
      );
    });

    await t.test('rerun is refused and changes nothing', () => {
      const r = run(importSql);
      assert.notEqual(r.status, 0);
      assert.match(r.out, /ImportOwnerNotEmpty/);
      assert.equal(count(`SELECT count(*) FROM designs`), 2);
    });

    await t.test(
      'rollback refuses after an edit, a new design, or a share (F2); nothing is deleted',
      () => {
        const expectRefusal = (code: RegExp) => {
          const r = run(rollbackSql);
          assert.notEqual(r.status, 0);
          assert.match(r.out, code);
          assert.equal(r.out.toLowerCase().includes('example.invalid'), false);
          assert.equal(count(`SELECT count(*) FROM rooms WHERE id LIKE 'it-room-%'`), 2);
          assert.equal(count(`SELECT count(*) FROM designs`), 2);
        };
        sql(`UPDATE designs SET version = version + 1 WHERE id = 'it-design-scan'`);
        expectRefusal(/RollbackDesignsChanged/);
        sql(`UPDATE designs SET version = version - 1 WHERE id = 'it-design-scan'`);

        sql(
          `UPDATE rooms SET updated_at = updated_at + interval '1 second' WHERE id = 'it-room-rect'`,
        );
        expectRefusal(/RollbackRoomsChanged/);
        sql(
          `UPDATE rooms SET updated_at = updated_at - interval '1 second' WHERE id = 'it-room-rect'`,
        );

        sql(`UPDATE rooms SET capture_status = 'NEEDS_USER' WHERE id = 'it-room-scan'`);
        expectRefusal(/RollbackRoomsChanged/);
        sql(`UPDATE rooms SET capture_status = 'VALIDATED' WHERE id = 'it-room-scan'`);

        sql(
          `INSERT INTO designs (id,user_id,room_id,name,scene,updated_at) SELECT 'it-design-new', user_id, 'it-room-rect', 'new', '{}'::jsonb, now() FROM rooms WHERE id = 'it-room-rect'`,
        );
        let r = run(rollbackSql);
        assert.match(r.out, /RollbackWouldDeleteNewWork/);
        sql(`DELETE FROM designs WHERE id = 'it-design-new'`);

        sql(
          `INSERT INTO design_shares (id,design_id,token_hash,created_by_id) SELECT gen_random_uuid()::text, 'it-design-scan', 'th', user_id FROM designs WHERE id = 'it-design-scan'`,
        );
        r = run(rollbackSql);
        assert.match(r.out, /RollbackDesignReferenced/);
        sql(`DELETE FROM design_shares WHERE token_hash = 'th'`);
        assert.equal(count(`SELECT count(*) FROM designs`), 2);
      },
    );

    await t.test('clean rollback restores the pre-import state and the free plan', () => {
      const r = run(rollbackSql);
      assert.equal(r.status, 0, r.out);
      assert.equal(r.out.toLowerCase().includes('example.invalid'), false);
      assert.equal(count(`SELECT count(*) FROM rooms WHERE id LIKE 'it-room-%'`), 0);
      assert.equal(count(`SELECT count(*) FROM designs`), 0);
      assert.equal(count(`SELECT count(*) FROM room_openings WHERE room_id LIKE 'it-room-%'`), 0);
      assert.equal(
        sql(
          `SELECT p.code FROM user_subscriptions s JOIN plan_definitions p ON p.id = s.plan_id JOIN users u ON u.id = s.user_id WHERE u.email = '${OWNER}' AND s.status = 'ACTIVE'`,
        ),
        'user_free',
      );
    });

    await t.test(
      'drift between snapshot and apply is refused (F4): vendor suspended, product no longer active',
      () => {
        sql(`UPDATE vendor_profiles SET status = 'SUSPENDED' WHERE slug = 'it-vendor'`);
        let r = run(importSql);
        assert.notEqual(r.status, 0);
        assert.match(r.out, /ImportCatalogDrift/);
        sql(`UPDATE vendor_profiles SET status = 'APPROVED' WHERE slug = 'it-vendor'`);
        sql(`UPDATE products SET status = 'DRAFT' WHERE slug = 'it-chair'`);
        r = run(importSql);
        assert.match(r.out, /ImportCatalogDrift/);
        sql(`UPDATE products SET status = 'ACTIVE' WHERE slug = 'it-chair'`);
        sql(
          `UPDATE assets_3d SET version = 4 WHERE product_id IN (SELECT id FROM products WHERE slug = 'it-chair')`,
        );
        r = run(importSql);
        assert.match(r.out, /ImportCatalogDrift/);
        sql(
          `UPDATE assets_3d SET version = 3 WHERE product_id IN (SELECT id FROM products WHERE slug = 'it-chair')`,
        );
        assert.equal(count(`SELECT count(*) FROM rooms WHERE id LIKE 'it-room-%'`), 0);
      },
    );

    await t.test('after the drift is repaired the import applies again', () => {
      const r = run(importSql);
      assert.equal(r.status, 0, r.out);
      assert.equal(count(`SELECT count(*) FROM rooms WHERE id LIKE 'it-room-%'`), 2);
    });
  } finally {
    const r = psql('postgres', `DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, [
      '-v',
      'ON_ERROR_STOP=1',
    ]);
    assert.equal(r.status, 0, r.out);
  }
});
