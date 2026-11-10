import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insert, insertRecord, transaction, SQL_NOW, type ApplyInput } from './apply.js';
import { rollback } from './rollback.js';
import type { ImportTarget } from './profile.js';

/**
 * CV2-16d1-lite scratch-DB check. Opt-in (`CV216_SCRATCH_DB=1`): it creates its own `keyif_cv216_scratch_<8hex>` database on the local
 * Postgres (credentials from the repo `.env` or the file named by `CV216_SCRATCH_ENV`, never printed), applies every migration, runs the real `insertRecord` and `rollback`, and
 * drops the database. It never touches any other database.
 */
const enabled = process.env.CV216_SCRATCH_DB === '1';
const repo = join(__dirname, '../../../..');
const sha = (c: string) => c.repeat(64);
const nominal = { width: 0.9, height: 2.1 };

describe.skipIf(!enabled)('CV2-16d1-lite openings on a scratch database', () => {
  const name = `keyif_cv216_scratch_${randomBytes(4).toString('hex')}`;
  let admin: pg.Client, db: pg.Client, target: ImportTarget;
  const q = (sql: string, v: unknown[] = []) => db.query(sql, v);
  const count = async (table: string) =>
    ((await q(`SELECT count(*)::int c FROM ${table}`)).rows[0] as { c: number }).c;

  beforeAll(async () => {
    // Only the DATABASE_URL line of the env file is read (no dotenv: the importer lint forbids it); the value is never printed.
    const file = readFileSync(process.env.CV216_SCRATCH_ENV ?? join(repo, '.env'), 'utf8');
    const line = file.split('\n').find((l) => l.startsWith('DATABASE_URL='))!;
    const env = { DATABASE_URL: line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '') };
    const base = new URL(env.DATABASE_URL!);
    base.search = '';
    admin = new pg.Client({ connectionString: new URL('/postgres', base).toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(`/${name}`, base).toString();
    db = new pg.Client({ connectionString: url });
    await db.connect();
    const root = join(repo, 'apps/api/prisma/migrations');
    for (const d of readdirSync(root, { withFileTypes: true })
      .filter((x) => x.isDirectory() && /^\d/.test(x.name))
      .map((x) => x.name)
      .sort())
      await db.query(readFileSync(join(root, d, 'migration.sql'), 'utf8'));
    target = {
      profile: 'scratch',
      databaseUrl: url,
      database: name,
      port: 5432,
      bucket: 'scratch',
      publicUrl: 'http://127.0.0.1:1/scratch',
    };
    await q(
      "INSERT INTO plan_definitions(id,audience,code,name) VALUES ('p1','VENDOR','vendor_free','Free')",
    );
    await q(
      "INSERT INTO users(id,email,password_hash,role,name,email_verified,updated_at) VALUES ('u1','v@x.test','x','VENDOR_USER','V',true,now())",
    );
    await q(
      "INSERT INTO vendor_profiles(id,user_id,company_name,slug,tax_id,status,plan_id,updated_at) VALUES ('v1','u1','V','v','t','APPROVED','p1',now())",
    );
  });
  afterAll(async () => {
    await db?.end().catch(() => {});
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      await admin.end();
    }
  });

  const input = {
    target: { publicUrl: 'http://127.0.0.1:1/scratch' },
    plan: {},
  } as unknown as ApplyInput;
  const licence = {
    id: 'CC0-1.0',
    termsUrl: 'https://example.test/t',
    attribution: 'Renoda',
    changes: 'none',
    author: 'Renoda',
    sourceUrl: 'https://renoda.app/credits',
  };
  function entry(
    key: string,
    categorySlug: string,
    mount: string,
    anchorType: string,
    opening?: object,
  ) {
    const id = () => randomUUID();
    const obj = (k: string) => ({
      key: `products/${key}/${k}`,
      sha256: sha(key.length % 2 ? 'a' : 'b'),
      bytes: 10,
      contentType: 'x',
    });
    return {
      familyOriginalKey: null,
      mobileDerived: false,
      record: {
        productKey: `renoda-fixture:family:${randomBytes(16).toString('hex')}`,
        modelKey: `renoda-fixture:model:${key}`,
        source: 'renoda-fixture',
        modelId: key,
        upstreamItemId: null,
        ids: { productId: id(), assetId: id(), imageIds: [id(), id()] },
        slug: `s-${key}`,
        publicName: `P ${key}`,
        categorySlug,
        mount,
        anchorType,
        fixtureType: 'NONE',
        price: 100,
        dimensions: { width: 1, depth: 0.2, height: 2 },
        scaleEvidence: 'x',
        vendorSlug: 'v',
        primary: { ...obj('p.glb'), triangles: 10, bounds: { min: [0, 0, 0], max: [1, 1, 1] } },
        mobile: obj('m.glb'),
        images: [1, 2].map((n) => ({
          ...obj(`i${n}.png`),
          sha256: sha(String(n)),
          width: 800,
          height: 800,
          role: 'studio_render',
          licence,
        })),
        licence: { model: licence, generator: null, appearance: null, photoProvenance: null },
        recordSha256: sha(key.length % 2 ? 'c' : 'd'),
        ...(opening ? { opening } : {}),
      },
    };
  }
  const staged = { heightMap: {}, mobile: { sha256: sha('e'), bytes: 10 } };
  const write = async (e: ReturnType<typeof entry>, batch: string) => {
    const category = await q('SELECT id FROM categories WHERE slug=$1', [e.record.categorySlug]);
    await insertRecord(db, e as never, batch, 'v1', category.rows[0].id, input, staged as never);
  };
  const newBatch = async () => {
    const id = randomUUID();
    await insert(db, 'catalog_import_batches', {
      id,
      kind: 'SEED',
      status: 'APPLIED',
      profile: 'scratch',
      tool_commit: 'abcdef1',
      plan_sha256: sha('1'),
      upload_plan_sha256: sha('2'),
      manifests_sha256: sha('3'),
      registry_sha256: sha('4'),
      report_sha256: sha('5'),
      selection_sha256: sha('6'),
      metadata_sha256: sha('7'),
      counts: '{}',
    });
    return id;
  };
  void SQL_NOW;

  it('writes the spec row in the same transaction as the product; cam-bolme gets none; a bad record rolls everything back', async () => {
    const batch = await newBatch();
    const door = entry('door1', 'kapi', 'wall', 'WALL', {
      type: 'DOOR',
      operation: 'SINGLE_LEAF',
      nominal,
    });
    const win = entry('win1', 'pencere', 'wall', 'WALL', {
      type: 'WINDOW',
      operation: 'DOUBLE_LEAF',
      nominal,
      sillHeight: 0.9,
    });
    const glass = entry('glass1', 'cam-bolme', 'floor', 'FLOOR');
    await transaction(db, target, async () => {
      await write(door, batch);
      await write(win, batch);
      await write(glass, batch);
    });
    expect(await count('products')).toBe(3);
    expect(
      (
        await q(
          'SELECT product_id,opening_type::text t,operation::text o FROM product_opening_specs ORDER BY operation::text',
        )
      ).rows,
    ).toEqual([
      { product_id: win.record.ids.productId, t: 'WINDOW', o: 'DOUBLE_LEAF' },
      { product_id: door.record.ids.productId, t: 'DOOR', o: 'SINGLE_LEAF' },
    ]);
    expect(
      (
        await q('SELECT 1 FROM product_opening_specs WHERE product_id=$1', [
          glass.record.ids.productId,
        ])
      ).rowCount,
    ).toBe(0);

    // Same transaction: a good door followed by a cam-bolme record that wrongly carries an opening block leaves nothing behind.
    const before = [await count('products'), await count('product_opening_specs')];
    const bad = entry('glass2', 'cam-bolme', 'floor', 'FLOOR', {
      type: 'DOOR',
      operation: 'SINGLE_LEAF',
      nominal,
    });
    await expect(
      transaction(db, target, async () => {
        await write(
          entry('door2', 'kapi', 'wall', 'WALL', {
            type: 'DOOR',
            operation: 'SINGLE_LEAF',
            nominal,
          }),
          batch,
        );
        await write(bad, batch);
      }),
    ).rejects.toThrow('opening_spec_category_unsupported');
    expect([await count('products'), await count('product_opening_specs')]).toEqual(before);
    // A floor-anchored door is refused by the writer (the DB alone would accept it).
    await expect(
      transaction(db, target, () =>
        write(
          entry('door3', 'kapi', 'floor', 'FLOOR', {
            type: 'DOOR',
            operation: 'SINGLE_LEAF',
            nominal,
          }),
          batch,
        ),
      ),
    ).rejects.toThrow('opening_spec_anchor_not_wall');
  });

  it('the OBJECT-only trigger refuses a spec for a non-OBJECT parent', async () => {
    await q('BEGIN');
    try {
      await q(
        `INSERT INTO products(id,kind,vendor_id,category_id,name,slug,description,price,currency,width,depth,height,anchor_type,materials,colours,style_tags,status,is_bundle,updated_at)
         SELECT 'surf1','SURFACE'::"ProductKind",'v1',id,'s','surf1','',1,'TRY',1,1,1,'SURFACE'::"AnchorType",'{}','{}','{}','ACTIVE',false,now() FROM categories LIMIT 1`,
      );
      await expect(
        q(
          `INSERT INTO product_opening_specs(product_id,opening_type,operation) VALUES ('surf1','DOOR','SINGLE_LEAF')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await q('ROLLBACK');
    }
  });

  it('rolling the batch back removes every product and every spec row', async () => {
    const batch = await newBatch();
    await transaction(db, target, async () => {
      await write(
        entry('rdoor', 'kapi', 'wall', 'WALL', { type: 'DOOR', operation: 'SINGLE_LEAF', nominal }),
        batch,
      );
      await write(
        entry('rwin', 'pencere', 'wall', 'WALL', {
          type: 'WINDOW',
          operation: 'FIXED',
          nominal,
          sillHeight: 0.9,
        }),
        batch,
      );
    });
    await q('UPDATE catalog_import_batches SET plan_sha256=$2 WHERE id=$1', [batch, sha('9')]);
    const mine = `(SELECT product_id FROM catalog_source_products WHERE batch_id='${batch}')`;
    expect(
      (await q(`SELECT count(*)::int c FROM product_opening_specs WHERE product_id IN ${mine}`))
        .rows[0].c,
    ).toBe(2);
    const result = await rollback(db, { batchId: batch, planSha256: sha('9'), yes: true, target });
    expect(result.removed).toHaveLength(2);
    expect(result.retained).toEqual([]);
    expect(
      (await q(`SELECT count(*)::int c FROM products WHERE slug IN ('s-rdoor','s-rwin')`)).rows[0]
        .c,
    ).toBe(0);
    expect((await q(`SELECT count(*)::int c FROM product_opening_specs`)).rows[0].c).toBe(2); // only the first test's door1 + win1 remain
    expect(
      (await q('SELECT status FROM catalog_import_batches WHERE id=$1', [batch])).rows[0].status,
    ).toBe('ROLLED_BACK');
  });
});
