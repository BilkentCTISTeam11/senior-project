#!/usr/bin/env node
// S3.4 disposable fixture seed (adapted from the S3.3 ui-seed): one premium user, room and design in the ISOLATED local database `keyif_ai_rules`
// only (refuses any other host or database). Needs DATABASE_URL in the environment (run through `node --env-file=<repo .env>` so the value is
// never printed) and the API password module built into apps/api/.s34-dist (see s34-run.sh).
//   node --env-file=.env s34-seed.mjs <out.json>
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import passwordModule from '../../../api/.s34-dist/auth/password.js';

const out = process.argv[2];
if (!out) throw Error('usage: s34-seed.mjs <out.json>');
const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1', '::1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw Error('Unexpected DB (expected a local keyif_ai_rules)');
db.search = '';
const fixturePath = fileURLToPath(new URL('../../../api/src/ai/propose/__fixtures__/targeted-closer-capture.json', import.meta.url));
const { room, initialScene, products } = JSON.parse(readFileSync(fixturePath, 'utf8'));
const userId = randomUUID(), roomId = randomUUID(), designId = randomUUID(), subId = randomUUID();
const email = `s34-live-${userId.slice(0, 8)}@test.local`, password = randomBytes(24).toString('hex');
const scene = { ...initialScene, roomId };
const literal = (v) => `convert_from(decode('${Buffer.from(v).toString('hex')}','hex'),'UTF8')`;
const psql = (sql) => {
  const r = spawnSync('psql', [db.toString(), '-X', '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw Error(r.stderr.replaceAll(/DETAIL:.*$/gm, 'DETAIL: omitted'));
  return r.stdout.trim();
};
const productIds = [...new Set(scene.items.map((i) => i.productId))].map(literal).join(',');
if (Number(psql(`select count(*) from products where id in (${productIds});`)) < new Set(scene.items.map((i) => i.productId)).size) throw Error('Missing fixture products');
const plan = psql(`select id from plan_definitions where code='user_premium_monthly' and ai_enabled and chat_enabled;`);
if (!plan) throw Error('Premium plan not available');
const passHash = await passwordModule.hashPassword(password);
psql(`BEGIN;
INSERT INTO users(id,email,password_hash,name,email_verified,onboarding_seen,locale,updated_at) VALUES ('${userId}',${literal(email)},${literal(passHash)},'S34 Validation',true,true,'tr',now());
INSERT INTO user_subscriptions(id,user_id,plan_id,ai_allowance_remaining,ai_allowance_period_start) SELECT '${subId}','${userId}',id,ai_allowance,now() FROM plan_definitions WHERE id=${literal(plan)};
INSERT INTO rooms(id,user_id,name,source,origin_class,floor_polygon,ceiling_height,document,updated_at) VALUES ('${roomId}','${userId}','S34 Capture Replay','CONFIGURATOR_RECT','C',${literal(JSON.stringify(room.floorPolygon))}::jsonb,${room.ceilingHeight},${literal(JSON.stringify(room))}::jsonb,now());
INSERT INTO designs(id,user_id,room_id,name,scene,item_count,updated_at) VALUES ('${designId}','${userId}','${roomId}','S3.4 Live Browser',${literal(JSON.stringify(scene))}::jsonb,${scene.items.length},now());
COMMIT;`);
writeFileSync(out, JSON.stringify({ userId, roomId, designId, email, password, scene, products }), { mode: 0o600 });
console.log('Seeded disposable S3.4 design, item count', scene.items.length);
