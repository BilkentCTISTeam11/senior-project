'use strict';
/**
 * Rehearsal of scripts/cleanup-demo-data.sql on a SCRATCH database (created and dropped by run-catalog-import.cjs).
 * Seeds the same shape the owner's keyif_catalog has (267 demo products on 2 vendors, 45 legacy products on 3 vendors,
 * 1267 events, 9 demo designs and rooms, decoys with the same names under other owners) and runs the real script
 * through the postgres container's psql. Negative cases must abort without deleting anything; the positive case must
 * delete exactly the demo set. Skipped (reported) when docker or the container is not available.
 */
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');

const SQL = readFileSync(join(__dirname, '..', 'scripts', 'cleanup-demo-data.sql'), 'utf8');
const CONTAINER = process.env.CV2_PG_CONTAINER || 'keyif-postgres-1';

module.exports = async function rehearse(db, name) {
  const probe = spawnSync('docker', ['exec', CONTAINER, 'psql', '--version'], { encoding: 'utf8' });
  if (probe.status !== 0) return { skipped: 'docker or container unavailable' };
  const q = async (sql, args) => (await db.query(sql, args)).rows;
  const one = async (sql, args) => Object.values((await q(sql, args))[0])[0];
  // A migration-only scratch database has no reference rows (the legacy seed provides them on e2e/dev): add minimal ones.
  let plan = (await q("SELECT id FROM plan_definitions WHERE code='vendor_free'"))[0]?.id;
  if (!plan) {
    plan = randomUUID();
    const labels = await q(
      "SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN information_schema.columns c ON c.udt_name=t.typname WHERE c.table_name='plan_definitions' AND c.column_name='audience' ORDER BY e.enumsortorder",
    );
    const audience =
      labels.map((r) => r.enumlabel).find((l) => l === 'VENDOR') ?? labels[0].enumlabel;
    await q(
      "INSERT INTO plan_definitions(id,audience,code,name) VALUES($1,$2,'vendor_free','vendor free')",
      [plan, audience],
    );
  }
  let category = (await q('SELECT id FROM categories LIMIT 1'))[0]?.id;
  if (!category) {
    category = randomUUID();
    await q("INSERT INTO categories(id,name,slug) VALUES($1,'rehearsal','rehearsal')", [category]);
  }
  const eventType = await one(
    "SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='InteractionType' ORDER BY enumsortorder LIMIT 1",
  );
  const newUser = async (email, role = 'VENDOR_USER') => {
    const id = randomUUID();
    await q(
      "INSERT INTO users(id,email,password_hash,role,name,email_verified,updated_at) VALUES($1,$2,'x',$3,$2,true,(now() AT TIME ZONE 'UTC'))",
      [id, email, role],
    );
    return id;
  };
  const newVendor = async (slug, email) => {
    const user = await newUser(email);
    const id = randomUUID();
    await q(
      "INSERT INTO vendor_profiles(id,user_id,company_name,slug,tax_id,description,status,plan_id,contact_prefs,updated_at) VALUES($1,$2,$3,$3,$1,'','APPROVED',$4,'{}',(now() AT TIME ZONE 'UTC'))",
      [id, user, slug, plan],
    );
    return { id, user };
  };
  const newProduct = async (vendor, slug) => {
    const id = randomUUID();
    await q(
      "INSERT INTO products(id,kind,vendor_id,category_id,name,slug,description,price,currency,width,depth,height,anchor_type,fixture_type,materials,colours,style_tags,status,is_bundle,updated_at) VALUES($1,'OBJECT',$2,$3,$4,$4,'',1,'TRY',1,1,1,'FLOOR','NONE','{}','{}','{}','ACTIVE',false,(now() AT TIME ZONE 'UTC'))",
      [id, vendor, category, slug],
    );
    await q(
      'INSERT INTO product_images(id,product_id,url,object_key,width,height,sort_order) VALUES($1,$2,$3,$3,10,10,0)',
      [randomUUID(), id, `products/${id}/images/1.jpg`],
    );
    return id;
  };
  const newRoom = async (owner, roomName, template = false) => {
    const id = randomUUID();
    await q(
      "INSERT INTO rooms(id,user_id,name,source,floor_polygon,ceiling_height,document,is_template,updated_at) VALUES($1,$2,$3,'CONFIGURATOR_RECT','[[0,0],[4,0],[4,4],[0,4]]',3,'{}',$4,(now() AT TIME ZONE 'UTC'))",
      [id, owner, roomName, template],
    );
    return id;
  };
  const newDesign = async (owner, room, designName) => {
    await q(
      "INSERT INTO designs(id,user_id,room_id,name,scene,updated_at) VALUES($1,$2,$3,$4,'{\"items\":[]}',(now() AT TIME ZONE 'UTC'))",
      [randomUUID(), owner, room, designName],
    );
  };

  // ---- seed ----
  const a = await newVendor('renoda-acik-katalog', 'renoda-acik-katalog@renoda.invalid');
  const b = await newVendor('renoda-studyo', 'renoda-studyo@renoda.invalid');
  const demo = [];
  for (let i = 0; i < 267; i++) demo.push(await newProduct(i < 212 ? a.id : b.id, `demo-${i}`));
  for (const slug of ['lal-ev', 'mera-form', 'odak-nesne']) {
    const v = await newVendor(slug, `${slug}@renoda.local`);
    for (let i = 0; i < 15; i++) await newProduct(v.id, `${slug}-${i}`);
  }
  const legacyProduct = await one("SELECT id FROM products WHERE slug='lal-ev-0'");
  await q(
    'INSERT INTO interaction_events(id,product_id,type) SELECT gen_random_uuid()::text, $1, $2::"InteractionType" FROM generate_series(1,5)',
    [legacyProduct, eventType],
  );
  await q(
    'INSERT INTO interaction_events(id,product_id,type) SELECT gen_random_uuid()::text, p, $2::"InteractionType" FROM unnest($1::text[]) p, generate_series(1, 5) WHERE true LIMIT 1267',
    [demo, eventType],
  );
  const owner = await newUser('demo@renoda.local', 'END_USER');
  const other = await newUser('someone@example.test', 'END_USER');
  for (let i = 0; i < 7; i++)
    await newDesign(
      owner,
      await newRoom(owner, 'Renoda Vitrin'),
      'Renoda Vitrin — tüm seed ürünler',
    );
  for (let i = 0; i < 2; i++)
    await newDesign(
      owner,
      await newRoom(owner, 'Renoda Örnek Daire'),
      'Renoda Örnek Daire — oturma',
    );
  // decoys: same names, other owners / a platform template / an unrelated room of the owner
  await newDesign(other, await newRoom(other, 'Renoda Vitrin'), 'Renoda Vitrin — somebody else');
  await newRoom(null, 'Renoda Vitrin', true);
  await newRoom(owner, 'My own room');
  const state = async () => ({
    products: Number(await one('SELECT count(*) FROM products')),
    designs: Number(await one('SELECT count(*) FROM designs')),
    rooms: Number(await one('SELECT count(*) FROM rooms')),
    users: Number(await one('SELECT count(*) FROM users')),
    vendors: Number(await one('SELECT count(*) FROM vendor_profiles')),
    events: Number(await one('SELECT count(*) FROM interaction_events')),
    images: Number(await one('SELECT count(*) FROM product_images')),
  });
  const run = (options = {}) =>
    spawnSync(
      'docker',
      [
        'exec',
        '-i',
        CONTAINER,
        'psql',
        '-U',
        'keyif',
        '-d',
        name,
        '-v',
        'ON_ERROR_STOP=1',
        '-v',
        `expect_db=${options.expectDb ?? name}`,
        '-v',
        `ids=${(options.ids ?? demo).join(',')}`,
        '-f',
        '-',
      ],
      { input: SQL, encoding: 'utf8' },
    );
  const before = await state();
  const results = { seeded: before };
  const mustAbort = async (label, options, pattern) => {
    const r = run(options);
    const after = await state();
    results[label] = {
      exit: r.status,
      matched: pattern.test(r.stderr),
      unchanged: JSON.stringify(before) === JSON.stringify(after),
    };
    if (
      r.status === 0 ||
      !pattern.test(r.stderr) ||
      JSON.stringify(before) !== JSON.stringify(after)
    )
      throw new Error(
        `cleanup rehearsal: ${label} did not abort cleanly: ${r.stderr.slice(0, 300)}`,
      );
  };
  await mustAbort('wrong_database', { expectDb: 'keyif_catalog' }, /wrong database/);
  await mustAbort('ids_missing_one', { ids: demo.slice(1) }, /ids file: 266/);
  await mustAbort(
    'ids_foreign_extra',
    { ids: [...demo.slice(1), randomUUID()] },
    /not demo products|missing from the ids file/,
  );
  const fav = randomUUID();
  await q('INSERT INTO favorites(id,user_id,product_id) VALUES($1,$2,$3)', [fav, owner, demo[3]]);
  await mustAbort('cascade_favorite', {}, /unexpected references: favorites/);
  await q('DELETE FROM favorites WHERE product_id=$1', [demo[3]]);
  await q('INSERT INTO vendor_members(id,vendor_id,user_id) VALUES($1,$2,$3)', [
    randomUUID(),
    a.id,
    owner,
  ]);
  await mustAbort('cascade_vendor_member', {}, /unexpected references: vendor_members/);
  await q('DELETE FROM vendor_members WHERE vendor_id=$1', [a.id]);
  // ---- the real thing ----
  const ok = run();
  const after = await state();
  results.positive = { exit: ok.status, committed: /cleanup committed/.test(ok.stdout), after };
  const expected = {
    products: before.products - 267,
    designs: before.designs - 9,
    rooms: before.rooms - 9,
    users: before.users - 2,
    vendors: before.vendors - 2,
    events: before.events - 1267,
    images: before.images - 267,
  };
  if (ok.status !== 0 || JSON.stringify(after) !== JSON.stringify(expected))
    throw new Error(
      `cleanup rehearsal: positive run wrong: ${ok.stderr.slice(0, 300)} ${JSON.stringify(after)}`,
    );
  results.decoysIntact = {
    otherDesign: Number(await one('SELECT count(*) FROM designs WHERE user_id=$1', [other])),
    templateRoom: Number(
      await one("SELECT count(*) FROM rooms WHERE is_template AND name='Renoda Vitrin'"),
    ),
    ownRoom: Number(await one("SELECT count(*) FROM rooms WHERE name='My own room'")),
    demoOwner: Number(await one("SELECT count(*) FROM users WHERE email='demo@renoda.local'")),
    legacyProducts: Number(await one('SELECT count(*) FROM products')),
    legacyEvents: Number(await one('SELECT count(*) FROM interaction_events')),
  };
  const d = results.decoysIntact;
  if (
    d.otherDesign !== 1 ||
    d.templateRoom !== 1 ||
    d.ownRoom !== 1 ||
    d.demoOwner !== 1 ||
    d.legacyProducts !== 45 ||
    d.legacyEvents !== 5
  )
    throw new Error('cleanup rehearsal: decoys or legacy rows were touched ' + JSON.stringify(d));
  return results;
};
