#!/usr/bin/env node
// S4.5 Phase C disposable seed (modelled on s34-seed.mjs): ONLY the isolated local database `keyif_ai_rules` (refuses any other host or database).
// Creates two users (owner + a second user for the cross-user check) and TWO designs of the owner:
//   living: the S4.4 corpus room t-shaped-living (corpus 'default' recipe poses) with REAL catalogue products picked by category slug and nearest dims;
//   dense : a tiny room with only seating (protect-seating therefore has nothing to arrange; `free` is recorded, whatever it yields).
// Needs DATABASE_URL in the environment (run through `node --env-file=<repo .env>`; never printed) and the API password module built into apps/api/.s45-dist.
//   node --env-file=.env s45-seed.mjs <out.json>
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { SceneDocumentSchema } from '@keyif/scene-schema';
const buildDir = process.env.S51_SEED === '1' ? '.s51-dist' : '.s45-dist';
const { default: passwordModule } = await import(`../../../api/${buildDir}/auth/password.js`);

const out = process.argv[2];
if (!out) throw Error('usage: s45-seed.mjs <out.json>');
const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1', '::1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw Error('Unexpected DB (expected a local keyif_ai_rules)');
db.search = '';
const literal = (v) => `convert_from(decode('${Buffer.from(String(v)).toString('hex')}','hex'),'UTF8')`;
const psql = (sql) => {
  const r = spawnSync('psql', [db.toString(), '-X', '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw Error(r.stderr.replaceAll(/DETAIL:.*$/gm, 'DETAIL: omitted'));
  return r.stdout.trim();
};
// read-only precondition: the dev table exists (this script never runs a migration)
if (psql(`select to_regclass('public.ai_layout_proposals') is not null;`) !== 't') throw Error('ai_layout_proposals is missing in keyif_ai_rules: apply the S4.5 migration to this database first (this script never migrates)');

// catalogue products by category slug, nearest to the corpus dims (w, d, h)
const WANT = { kanepe: [2.1, 0.95, 0.85], berjer: [0.8, 0.8, 0.85], sehpa: [1.0, 0.55, 0.4], hali: [2.2, 1.6, 0.02], 'tv-unitesi': [1.7, 0.45, 1.25], lambader: [0.35, 0.35, 1.6] };
const pick = {};
for (const [slug, [w, d, h]] of Object.entries(WANT)) {
  const row = psql(`select p.id, p.width, p.depth, p.height from products p join categories c on c.id = p.category_id
    where c.slug = ${literal(slug)} and p.status = 'ACTIVE' and p.anchor_type = 'FLOOR' and p.deleted_at is null
    order by abs(p.width - ${w}) + abs(p.depth - ${d}) + abs(p.height - ${h}), p.id limit 1;`);
  if (!row) throw Error(`No ACTIVE FLOOR product in category slug "${slug}"`);
  const [id, width, depth, height] = row.split('|');
  pick[slug] = { id, width: Number(width), depth: Number(depth), height: Number(height) };
}
const plan = psql(`select id from plan_definitions where code='user_premium_monthly' and ai_enabled and chat_enabled;`);
if (!plan) throw Error('Premium plan not available');

const door = (id, wallIndex, offset, width = 0.9) => ({ id, type: 'DOOR', wallIndex, offset, width, sillHeight: 0, height: 2.05, swing: 'INWARD_LEFT' });
const win = (id, wallIndex, offset, width = 1.2) => ({ id, type: 'WINDOW', wallIndex, offset, width, sillHeight: 0.9, height: 1.2, swing: 'NONE' });
const roomDoc = (floorPolygon, openings) => ({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, floorPolygon, openings, zones: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const placed = (id, productId, x, z, rotationY) => ({ id, productId, anchor: 'FLOOR', assetVersion: 1, variantId: null, position: { x, y: 0, z }, rotationY, origin: 'MANUAL' });
// stored in the schema-DEFAULTED form (what GET returns and what the save path writes), parsed by the same schema the API uses: DB == GET == store
const sceneOf = (roomId, items) => SceneDocumentSchema.parse({ schemaVersion: 1, roomId, items });

const living = roomDoc([[0, 0], [7, 0], [7, 2.6], [4.6, 2.6], [4.6, 5.4], [2.4, 5.4], [2.4, 2.6], [0, 2.6]], [door('door', 4, 0.65), win('window', 0, 2.9, 1.4)]);
const livingItems = (p) => [
  placed('arm-a', p.berjer.id, 3.075, 2.7, Math.PI / 2), placed('coffee', p.sehpa.id, 3.075, 1.35, Math.PI / 2), placed('lamp-a', p.lambader.id, 4.375, 2.625, 0),
  placed('lamp-b', p.lambader.id, 4.375, 3.125, 0), placed('rug', p.hali.id, 1.875, 1.35, Math.PI / 2), placed('sofa', p.kanepe.id, 1.875, 1.35, Math.PI / 2), placed('tv', p['tv-unitesi'].id, 5.18, 1.35, -Math.PI / 2),
];
const dense = roomDoc([[0, 0], [3.2, 0], [3.2, 2.6], [0, 2.6]], [door('door', 2, 1.1)]);
const denseItems = (p) => [placed('sofa', p.kanepe.id, 1.2, 0.6, 0), placed('arm-a', p.berjer.id, 2.7, 0.7, 0), placed('arm-b', p.berjer.id, 2.7, 1.9, Math.PI)];

const mkUser = async (label) => {
  const id = randomUUID(); const email = `s45-${label}-${id.slice(0, 8)}@test.local`; const password = randomBytes(24).toString('hex');
  const hash = await passwordModule.hashPassword(password);
  return { id, email, password, hash, sub: randomUUID() };
};
const owner = await mkUser('owner'); const other = await mkUser('other');
const insertUser = (u, name) => `INSERT INTO users(id,email,password_hash,name,email_verified,onboarding_seen,locale,updated_at) VALUES ('${u.id}',${literal(u.email)},${literal(u.hash)},'${name}',true,true,'tr',now());
INSERT INTO user_subscriptions(id,user_id,plan_id,ai_allowance_remaining,ai_allowance_period_start) SELECT '${u.sub}','${u.id}',id,ai_allowance,now() FROM plan_definitions WHERE id=${literal(plan)};`;
const designs = {};
const sqlParts = [insertUser(owner, 'S45 Owner'), insertUser(other, 'S45 Other')];
for (const [key, room, items, label] of [['living', living, livingItems(pick), 'S45 T-shaped living'], ['dense', dense, denseItems(pick), 'S45 Dense seating']]) {
  const roomId = randomUUID(), designId = randomUUID(), scene = sceneOf(roomId, items);
  designs[key] = { roomId, designId, scene, room };
  sqlParts.push(`INSERT INTO rooms(id,user_id,name,source,origin_class,floor_polygon,ceiling_height,document,updated_at) VALUES ('${roomId}','${owner.id}',${literal(label)},'CONFIGURATOR_RECT','C',${literal(JSON.stringify(room.floorPolygon))}::jsonb,${room.ceilingHeight},${literal(JSON.stringify(room))}::jsonb,now());
INSERT INTO designs(id,user_id,room_id,name,scene,item_count,updated_at) VALUES ('${designId}','${owner.id}','${roomId}',${literal(label)},${literal(JSON.stringify(scene))}::jsonb,${items.length},now());`);
}
psql(`BEGIN;\n${sqlParts.join('\n')}\nCOMMIT;`);
writeFileSync(out, JSON.stringify({ owner: { id: owner.id, email: owner.email, password: owner.password }, other: { id: other.id, email: other.email, password: other.password }, designs, products: pick }), { mode: 0o600 });
console.log('Seeded S4.5 designs: living', designs.living.scene.items.length, 'items, dense', designs.dense.scene.items.length, 'items');
