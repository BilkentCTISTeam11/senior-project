#!/usr/bin/env node
// S4.5 local-DB helper for the browser spec (read/tamper of ai_layout_proposals). Refuses anything but a local keyif_ai_rules. Uses the BUILT API digests
// (apps/api/.s45-dist) so a re-digested row matches the server's own sha256/canonicalJson exactly.
//   node --env-file=.env s45-tamper.mjs row <proposalId>                 print the row as JSON (status, ids, candidates summary)
//   node --env-file=.env s45-tamper.mjs digest-break <proposalId>        change a candidate item pose WITHOUT re-digesting          -> approve: ALT_TAMPERED
//   node --env-file=.env s45-tamper.mjs unsafe <proposalId> <candidateId> move an item onto another one AND re-digest everything   -> approve: ALT_UNSAFE (or ALT_TAMPERED)
//   node --env-file=.env s45-tamper.mjs design <designId>                print version and scene of a design
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../api/.s45-dist/ai/propose/input-hash.js';
import { sceneDigestOf } from '../../../api/.s45-dist/ai/propose/action-plan.js';

const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1', '::1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw Error('Unexpected DB (expected a local keyif_ai_rules)');
db.search = '';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const psql = (sql) => {
  const r = spawnSync('psql', [db.toString(), '-X', '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw Error('db statement failed');
  return r.stdout.trim();
};
const sha256 = (v) => createHash('sha256').update(canonicalJson(v)).digest('hex');
const hex = (s) => `convert_from(decode('${Buffer.from(s).toString('hex')}','hex'),'UTF8')::jsonb`;
const [mode, id, cid] = process.argv.slice(2);
if (!uuid.test(id ?? '')) throw Error('id must be a uuid');
const load = () => JSON.parse(psql(`select candidates_json::text from ai_layout_proposals where id='${id}';`));
const save = (c) => psql(`update ai_layout_proposals set candidates_json=${hex(JSON.stringify(c))} where id='${id}';`);
if (mode === 'row') {
  console.log(psql(`select row_to_json(t)::text from (select id, user_id, design_id, status, base_version, preset, accepted_candidate_id, accepted_version, undone_version from ai_layout_proposals where id='${id}') t;`));
} else if (mode === 'design') {
  console.log(psql(`select json_build_object('version', version, 'scene', scene)::text from designs where id='${id}';`));
} else if (mode === 'digest-break') {
  const c = load(); c.list[0].scene.items[0].position.x += 0.37; save(c); console.log('digest-break: candidate 0 pose changed, digests untouched');
} else if (mode === 'unsafe') {
  const c = load(); const cand = c.list.find((x) => x.candidateId === cid); if (!cand) throw Error('candidate not found');
  const [a, b] = cand.scene.items; a.position.x = b.position.x; a.position.z = b.position.z; // two items on the same spot
  cand.sceneDigest = sceneDigestOf(cand.scene); c.digest = sha256(c.list); save(c); console.log('unsafe: candidate scene overlaps two items, all stored digests recomputed');
} else throw Error('unknown mode');
