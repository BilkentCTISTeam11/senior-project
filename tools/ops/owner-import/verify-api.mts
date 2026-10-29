/**
 * OPS-01b rehearsal check through the real API (HTTP). Rehearsal only: it registers a throw-away account
 * (`register`) and, after the import, signs in as it and reads everything the owner would see (`check`).
 *
 *   OPS_OUT_DIR=... OWNER_EMAIL=... REHEARSAL_PASSWORD=... API_URL=http://127.0.0.1:3181/api/v1 \
 *     node --import <tsx loader> verify-api.mts register|check
 *
 * Refuses any API_URL that is not a loopback address on a port other than the app's dev ports.
 * Prints counts and verdicts only: no names, no tokens, no document contents.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const apiUrl = process.env.API_URL ?? '';
const url = new URL(apiUrl);
if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')
  throw new Error('ApiUrlNotLoopback');
if (['3000', '3100', '5173', '5273', '8081', '8082'].includes(url.port))
  throw new Error('ApiPortForbidden');
const email = process.env.OWNER_EMAIL?.trim().toLowerCase() ?? '';
const password = process.env.REHEARSAL_PASSWORD ?? '';
if (!email || password.length < 12) throw new Error('CredentialsMissing');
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

async function register() {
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
  verdicts.ai_allowance_remaining = ent?.aiAllowanceRemaining ?? null;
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
