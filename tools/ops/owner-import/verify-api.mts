/**
 * OPS-01b rehearsal check through the real API (HTTP). Rehearsal only: it registers a throw-away account
 * (`register`) and, after the import, signs in as it and reads everything the owner would see (`check`).
 *
 *   OPS_OUT_DIR=... OWNER_EMAIL=... REHEARSAL_PASSWORD=... API_URL=http://127.0.0.1:3181/api/v1 \
 *   ALLOW_TARGET_DB=keyif_owner_rehearsal node --import <tsx loader> verify-api.mts register|check
 *
 * Never talks to a host it cannot prove is a rehearsal API. Before any account is created or any login is made it:
 *  1. requires 127.0.0.1 and a port in the allowlist (3181, 3190-3199);
 *  2. requires ALLOW_TARGET_DB to name a scratch database (keyif_owner_rehearsal or keyif_owner_it*);
 *  3. writes a random canary into that database's plan names (docker psql) and demands that the API's public
 *     GET /plans shows it. A tunnel to the live API cannot show a canary written to a scratch database.
 *     The plan name is restored afterwards.
 * Prints counts and verdicts only: no names, no tokens, no document contents.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

function refuse(code: string): never {
  console.log(JSON.stringify({ stage: 'refused', error_type: code }));
  process.exit(2);
}
const apiUrl = process.env.API_URL ?? '';
const url = new URL(apiUrl);
const port = Number(url.port);
if (url.hostname !== '127.0.0.1') refuse('ApiUrlNotLoopback');
if (!(port === 3181 || (port >= 3190 && port <= 3199))) refuse('ApiPortForbidden');
const targetDb = process.env.ALLOW_TARGET_DB ?? '';
if (!/^keyif_owner_(rehearsal|it[a-z0-9_]{0,30})$/.test(targetDb)) refuse('TargetDbNotScratch');
const email = process.env.OWNER_EMAIL?.trim().toLowerCase() ?? '';
const password = process.env.REHEARSAL_PASSWORD ?? '';
if (!email || password.length < 12) refuse('CredentialsMissing');
const outDir = process.env.OPS_OUT_DIR ?? '';
const out = (value: unknown) => console.log(JSON.stringify(value));

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function sql(statement: string): string {
  const r = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      'keyif-postgres-1',
      'psql',
      '-X',
      '-At',
      '-U',
      'keyif',
      '-d',
      targetDb,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error('CanarySqlFailed');
  return r.stdout.trim();
}
/** Proves the API at API_URL is backed by the scratch database named in ALLOW_TARGET_DB. */
async function proveRehearsalTarget() {
  if (sql('SELECT current_database()') !== targetDb) throw new Error('TargetDbMismatch');
  const before = sql("SELECT name FROM plan_definitions WHERE code = 'user_plus_monthly'");
  const canary = `OPS-CANARY-${randomBytes(8).toString('hex')}`;
  sql(`UPDATE plan_definitions SET name = '${canary}' WHERE code = 'user_plus_monthly'`);
  try {
    const plans = await call('GET', '/plans');
    if (plans.status !== 200 || !JSON.stringify(plans.json).includes(canary))
      throw new Error('TargetNotRehearsalApi');
  } finally {
    sql(
      `UPDATE plan_definitions SET name = '${before.replaceAll("'", "''")}' WHERE code = 'user_plus_monthly'`,
    );
  }
}

async function register() {
  await proveRehearsalTarget();
  const r = await call('POST', '/auth/register', undefined, {
    name: 'Rehearsal Owner',
    email,
    password,
    privacyConsent: true,
  });
  out({ stage: 'register', status: r.status });
  if (r.status >= 300) process.exitCode = 1;
}

async function check() {
  await proveRehearsalTarget();
  const mapped = JSON.parse(readFileSync(resolve(outDir, 'mapped.json'), 'utf8'));
  const options = JSON.parse(readFileSync(resolve(outDir, 'build-options.json'), 'utf8'));
  const login = await call('POST', '/auth/login', undefined, { email, password });
  if (login.status !== 200) throw new Error(`LoginFailed${login.status}`);
  const token: string = login.json.accessToken;
  const verdicts: Record<string, unknown> = { stage: 'api-check' };
  let ok = true;
  const expect = (name: string, pass: boolean) => {
    verdicts[name] = pass;
    ok &&= pass;
  };

  const me = await call('GET', '/users/me', token);
  const ent = me.json?.entitlements ?? me.json;
  verdicts.plan_code = ent?.plan?.code ?? null;
  verdicts.rooms_used = ent?.rooms?.used ?? null;
  verdicts.rooms_limit = ent?.rooms?.limit ?? null;
  verdicts.designs_used = ent?.designs?.used ?? null;
  verdicts.designs_limit = ent?.designs?.limit ?? null;
  verdicts.capture_enabled = ent?.captureEnabled ?? null;
  // S6: the proposal allowance is the credit pool now.
  verdicts.credits_total = ent?.credits?.total ?? null;
  expect('plan_is_premium', ent?.plan?.code === options.planCode);
  expect('capture_enabled_ok', ent?.captureEnabled === true);
  expect(
    'quota_counts_match',
    ent?.rooms?.used === mapped.rooms.length && ent?.designs?.used === mapped.designs.length,
  );

  const list = await call('GET', '/rooms', token);
  const rooms: any[] = Array.isArray(list.json) ? list.json : (list.json?.items ?? []);
  expect('rooms_list_count', rooms.length === mapped.rooms.length);
  expect(
    'rooms_list_ids',
    isDeepStrictEqual(rooms.map((r) => r.id).sort(), mapped.rooms.map((r: any) => r.id).sort()),
  );

  let roomsOk = 0;
  let statusOk = 0;
  let capturedObjects = 0;
  for (const room of mapped.rooms) {
    const r = await call('GET', `/rooms/${room.id}`, token);
    if (r.status === 200 && isDeepStrictEqual(r.json.document, room.document)) roomsOk++;
    if (
      r.status === 200 &&
      (r.json.captureStatus ?? null) === (room.capture_status ?? null) &&
      (room.capture_report === null || (r.json.captureReport ?? null) !== null)
    )
      statusOk++;
    if (r.status === 200) capturedObjects += r.json.document.capturedObjects.length;
  }
  verdicts.rooms_opened = roomsOk;
  verdicts.rooms_capture_status_equal = statusOk;
  verdicts.captured_objects_seen = capturedObjects;
  expect('rooms_open_with_equal_document', roomsOk === mapped.rooms.length);
  expect('rooms_capture_status_equal_all', statusOk === mapped.rooms.length);

  const dl = await call('GET', '/designs', token);
  const designs: any[] = Array.isArray(dl.json) ? dl.json : (dl.json?.items ?? []);
  expect('designs_list_count', designs.length === mapped.designs.length);
  let scenesOk = 0;
  let blocked = 0;
  let issues = 0;
  let items = 0;
  for (const design of mapped.designs) {
    const d = await call('GET', `/designs/${design.id}`, token);
    if (
      d.status === 200 &&
      isDeepStrictEqual(d.json.scene, design.scene) &&
      d.json.roomId === design.room_id
    )
      scenesOk++;
    if (d.status === 200) {
      if (d.json.validation && d.json.validation.ok === false) blocked++;
      issues += d.json.validation?.issues?.length ?? 0;
      items += d.json.scene.items.length;
    }
  }
  verdicts.designs_opened = scenesOk;
  verdicts.designs_geometrically_blocked = blocked;
  verdicts.geometry_issues = issues;
  verdicts.placed_items = items;
  expect('designs_open_with_equal_scene', scenesOk === mapped.designs.length);
  verdicts.ok = ok;
  out(verdicts);
  if (!ok) process.exitCode = 1;
}

const stage = process.argv[2];
try {
  if (stage === 'register') await register();
  else if (stage === 'check') await check();
  else throw new Error('StageUnknown');
} catch (error: any) {
  out({
    stage: 'failed',
    error_type: /^[A-Za-z0-9_]{1,60}$/.test(error?.message ?? '') ? error.message : 'Error',
  });
  process.exitCode = 1;
}
