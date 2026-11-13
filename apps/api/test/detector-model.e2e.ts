import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultDeps, main } from '../src/scripts/detector-register';
import { PrivateObjectExistsError, PrivateStorageService } from '../src/storage/private-storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers several users; the registration throttle is not what this suite tests (detector-model-throttle.e2e.ts is).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.DETECTOR_CONSENT_ENFORCED = 'true';
});

/**
 * M9-1a part 1b (§5, §10): GET /v1/capture/detector-model, the register CLI against the e2e database and the private bucket,
 * and the registry's database rules. The private bucket comes from S3_PRIVATE_BUCKET (keyif-m9-e2e-private in this worktree,
 * keyif-private in CI); without it the suites that need the store are skipped and say so.
 * Only a small random file is ever registered, never a real model. Models active before the run are restored afterwards.
 */
const PRIVATE_BUCKET = process.env.S3_PRIVATE_BUCKET?.trim();
const ROUTE = '/api/v1/capture/detector-model';
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

let t: TestApp;
let admin: string;
const stamp = unique('det').toLowerCase();
const emails: string[] = [];
const dir = mkdtempSync(join(tmpdir(), 'detector-e2e-'));
let previouslyActive: string[] = [];

/** user_free includes capture since 2026-10-29, so "no capture in the plan" needs a plan that really has none. */
let noCapturePlanId: string | undefined;
async function withoutCapturePlan(userId: string) {
  noCapturePlanId ??= (await t.prisma.planDefinition.create({ data: { code: `no-capture-${stamp}`, name: 'No capture', audience: 'END_USER', period: 'MONTHLY', price: 1, captureEnabled: false } })).id;
  await t.prisma.userSubscription.updateMany({ where: { userId }, data: { planId: noCapturePlanId } });
}

/** A customer; `flag` sets ROOM_DETECTOR directly, `capture` moves them to the premium plan (capture on). */
async function customer(options: { flag: boolean; capture: boolean }) {
  const u = await registerUser(t, { name: 'Detector Test' });
  emails.push(u.email);
  const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
  if (options.flag) {
    await t.prisma.user.update({ where: { id: row.id }, data: { features: ['ROOM_DETECTOR'] } });
    // M9-3W: the account gate also needs an active CAPTURE consent.
    await t.prisma.userConsent.create({ data: { userId: row.id, type: 'CAPTURE', textVersion: 3 } });
    // M9-3b: and the DETECTOR consent for the download (the consent endpoints have their own suite).
    await t.prisma.userConsent.create({ data: { userId: row.id, type: 'DETECTOR', textVersion: 1 } });
  }
  if (options.capture) {
    await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
  } else {
    await withoutCapturePlan(row.id);
  }
  return { id: row.id, token: u.accessToken };
}

/** A fake archive (random bytes) and its sidecar in the temp directory. */
function artefact(version: string, overrides: Record<string, unknown> = {}, file = version) {
  const archive = randomBytes(4096);
  const labels = ['chair', 'table', 'ceiling_fan'];
  const archivePath = join(dir, `${file}.aar`);
  const sidecarPath = join(dir, `${file}.json`);
  writeFileSync(archivePath, archive);
  writeFileSync(
    sidecarPath,
    JSON.stringify({
      version,
      archiveSha256: sha256(archive),
      classOrderSha256: sha256(JSON.stringify(labels)),
      labels,
      runId: `e2e-${stamp}`,
      trainingExport: 'e2e/fake-export',
      epoch: 1,
      contract: { input_size: '640x640' },
      ...overrides,
    }),
  );
  return { archive, archivePath, sidecarPath, sha: sha256(archive) };
}

/** The real CLI (Prisma + the private bucket) with explicit env; output captured. */
async function cli(argv: string[], env: NodeJS.ProcessEnv = process.env) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { ...env }, { ...defaultDeps, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const version = (label: string) => `e2e-${stamp}-${label}`;

beforeAll(async () => {
  t = await createTestApp();
  admin = await adminToken(t);
  // The endpoint serves the one active row: park whatever was active in this database and restore it afterwards.
  previouslyActive = (await t.prisma.detectorModel.findMany({ where: { active: true }, select: { id: true } })).map((r) => r.id);
  await t.prisma.detectorModel.updateMany({ where: { id: { in: previouslyActive } }, data: { active: false } });
});

afterAll(async () => {
  if (!t) return;
  const rows = await t.prisma.detectorModel.findMany({ where: { version: { startsWith: `e2e-${stamp}` } }, select: { storageKey: true } });
  const storage = t.app.get(PrivateStorageService);
  if (storage.enabled) for (const row of rows) await storage.delete(row.storageKey);
  await t.prisma.detectorModel.deleteMany({ where: { version: { startsWith: `e2e-${stamp}` } } });
  if (previouslyActive.length) await t.prisma.detectorModel.updateMany({ where: { id: { in: previouslyActive } }, data: { active: true } });
  await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
  rmSync(dir, { recursive: true, force: true });
  await t.close();
});

describe('GET /v1/capture/detector-model — access', () => {
  it('is for signed-in customers only', async () => {
    await t.http().get(ROUTE).expect(401);
    const v = await registerVendor(t);
    emails.push(v.email);
    expect((await t.http().get(ROUTE).set(bearer(v.accessToken)).expect(403)).body.code).toBe('ROLE_FORBIDDEN');
    expect((await t.http().get(ROUTE).set(bearer(admin)).expect(403)).body.code).toBe('ROLE_FORBIDDEN');
  });

  it('DETECTOR_DISABLED without the flag or without capture in the plan', async () => {
    for (const options of [
      { flag: false, capture: true },
      { flag: true, capture: false },
      { flag: false, capture: false },
    ]) {
      const u = await customer(options);
      expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code, JSON.stringify(options)).toBe('DETECTOR_DISABLED');
    }
  });

  it('a suspended or deleted account is refused although flagged (re-read on every call)', async () => {
    const u = await customer({ flag: true, capture: true });
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED', suspendedUntil: null } });
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(403)).body.code).toBe('ACCOUNT_SUSPENDED');
    // A suspension whose end has passed no longer applies.
    await t.prisma.user.update({ where: { id: u.id }, data: { suspendedUntil: new Date(Date.now() - 1000) } });
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'ACTIVE', suspendedUntil: null, deletedAt: new Date() } });
    // M9-3D: a deleted account says so. The test sets deleted_at itself, so ACCOUNT_DELETED is the guard working, not a bug.
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(401)).body.code).toBe('ACCOUNT_DELETED');
  });

  it('regression: a live account never gets ACCOUNT_DELETED (active, suspended, a suspension that ended); only deleted_at does', async () => {
    const u = await customer({ flag: true, capture: true });
    const codes = async () => {
      const res = await t.http().get(ROUTE).set(bearer(u.token));
      return res.body.code as string;
    };
    expect(await codes()).not.toBe('ACCOUNT_DELETED');
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED', suspendedUntil: new Date(Date.now() + 3_600_000) } });
    expect(await codes()).toBe('ACCOUNT_SUSPENDED');
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'ACTIVE', suspendedUntil: null } });
    expect(await codes()).not.toBe('ACCOUNT_DELETED');
    expect((await t.http().get('/api/v1/users/me').set(bearer(u.token)).expect(200)).body.id).toBe(u.id);
    // An id that does not exist is an ordinary expiry, not a deletion.
    await t.prisma.user.delete({ where: { id: u.id } });
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(401)).body.code).toBe('TOKEN_INVALID');
  });

  it('a flagged account with the DETECTOR consent but no CAPTURE row reaches the model (fresh accounts must be able to download it)', async () => {
    const u = await registerUser(t, { name: 'No capture row' });
    emails.push(u.email);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    await t.prisma.user.update({ where: { id: row.id }, data: { features: ['ROOM_DETECTOR'] } });
    await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    expect((await t.http().get(ROUTE).set(bearer(u.accessToken)).expect(403)).body.code).toBe('DETECTOR_CONSENT_REQUIRED');
    await t.prisma.userConsent.create({ data: { userId: row.id, type: 'DETECTOR', textVersion: 1 } });
    expect((await t.http().get(ROUTE).set(bearer(u.accessToken)).expect(404)).body.code).toBe('DETECTOR_NONE');
  });

  it('DETECTOR_NONE when no model is active', async () => {
    const u = await customer({ flag: true, capture: true });
    expect(await t.prisma.detectorModel.count({ where: { active: true } })).toBe(0);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
  });
});

describe('detector_models database rules', () => {
  const row = (label: string, extra: Record<string, unknown> = {}) => ({
    version: version(label),
    sha256: 'a'.repeat(64),
    bytes: 10,
    storageKey: `models/detector/${version(label)}.aar`,
    classOrderSha256: 'b'.repeat(64),
    labelsCount: 3,
    runId: 'r',
    trainingExport: 'e',
    ...extra,
  });

  it('at most one row is active (partial unique index)', async () => {
    await t.prisma.detectorModel.create({ data: row('idx-a', { active: true }) });
    await expect(t.prisma.detectorModel.create({ data: row('idx-b', { active: true }) })).rejects.toThrow(/Unique constraint/);
    // Any number of inactive rows.
    await t.prisma.detectorModel.create({ data: row('idx-c') });
    await t.prisma.detectorModel.create({ data: row('idx-d') });
    await expect(t.prisma.detectorModel.update({ where: { version: version('idx-c') }, data: { active: true } })).rejects.toThrow(/Unique constraint/);
    expect(await t.prisma.detectorModel.count({ where: { active: true } })).toBe(1);
    await t.prisma.detectorModel.deleteMany({ where: { version: { in: ['idx-a', 'idx-c', 'idx-d'].map(version) } } });
  });

  it('the version, digests, size and storage key keep their shape (CHECKs)', async () => {
    const bad = [
      row('Upper', { version: `E2E-${stamp}`, storageKey: `models/detector/E2E-${stamp}.aar` }),
      row('slash', { version: `e2e-${stamp}/x`, storageKey: `models/detector/e2e-${stamp}/x.aar` }),
      row('long', { version: `e2e-${stamp}-${'x'.repeat(64)}`, storageKey: `models/detector/e2e-${stamp}-${'x'.repeat(64)}.aar` }),
      row('sha', { sha256: 'A'.repeat(64) }),
      row('class-sha', { classOrderSha256: 'b'.repeat(63) }),
      row('bytes', { bytes: 64 * 1024 * 1024 + 1 }),
      row('zero', { bytes: 0 }),
      row('labels', { labelsCount: 0 }),
      row('key', { storageKey: `models/detector/other.aar` }),
      row('units', { computeUnits: 'ane' }),
      row('units-case', { computeUnits: 'cpuandgpu' }),
    ];
    for (const data of bad) await expect(t.prisma.detectorModel.create({ data }), data.version).rejects.toThrow();
    expect(await t.prisma.detectorModel.count({ where: { version: { startsWith: `e2e-${stamp}` } } })).toBe(0);
  });

  it('M9-1g: compute_units is nullable and limited to the Core ML names', async () => {
    for (const [label, computeUnits] of [['cu-null', null], ['cu-all', 'all'], ['cu-gpu', 'cpuAndGPU'], ['cu-cpu', 'cpuOnly'], ['cu-ane', 'cpuAndNeuralEngine']] as const) {
      await t.prisma.detectorModel.create({ data: row(label, { computeUnits }) });
    }
    expect((await t.prisma.detectorModel.findUniqueOrThrow({ where: { version: version('cu-null') } })).computeUnits).toBeNull();
    await t.prisma.detectorModel.deleteMany({ where: { version: { in: ['cu-null', 'cu-all', 'cu-gpu', 'cu-cpu', 'cu-ane'].map(version) } } });
  });
});

describe.skipIf(!PRIVATE_BUCKET)(`register CLI and the download (private bucket ${PRIVATE_BUCKET ?? 'unset: skipped'})`, () => {
  let u: { id: string; token: string };
  let first: ReturnType<typeof artefact>;

  beforeAll(async () => {
    u = await customer({ flag: true, capture: true });
    first = artefact(version('m1'));
  });

  it('health reports the private store on', async () => {
    expect((await t.http().get('/api/v1/health').expect(200)).body.privateStorage).toBe('on');
  });

  it('the store honours If-None-Match: * (security F3): a second conditional put leaves the first object alone', async () => {
    const storage = t.app.get(PrivateStorageService);
    const key = `models/detector/${version('probe')}.aar`;
    try {
      await storage.put(key, Buffer.from('first'), 'application/octet-stream', { metadata: { sha256: sha256('first') }, ifNoneMatch: true });
      await expect(storage.put(key, Buffer.from('second!'), 'application/octet-stream', { ifNoneMatch: true })).rejects.toThrow(PrivateObjectExistsError);
      expect(await storage.head(key)).toMatchObject({ bytes: 5, metadata: { sha256: sha256('first') } });
    } finally {
      await storage.delete(key);
    }
  });

  it('refuses without explicit DATABASE_URL or S3_PRIVATE_BUCKET, and a sidecar whose archiveSha256 is not the archive', async () => {
    for (const name of ['DATABASE_URL', 'S3_PRIVATE_BUCKET']) {
      const r = await cli([first.archivePath, first.sidecarPath, '--yes'], { ...process.env, [name]: '' });
      expect(r.code).toBe(1);
      expect(r.err).toContain(`set ${name} explicitly`);
    }
    const mismatch = artefact(version('mismatch'), { archiveSha256: sha256('another archive') });
    const r = await cli([mismatch.archivePath, mismatch.sidecarPath, '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain("does not match the sidecar's archiveSha256");
    expect(await t.prisma.detectorModel.count({ where: { version: version('mismatch') } })).toBe(0);
  });

  it('a dry run writes neither the object nor the row', async () => {
    const r = await cli([first.archivePath, first.sidecarPath, '--activate']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`plan: upload models/detector/${version('m1')}.aar to ${PRIVATE_BUCKET}`);
    expect(r.out).toContain('dry run: nothing written');
    expect(await t.prisma.detectorModel.count({ where: { version: version('m1') } })).toBe(0);
    expect(await t.app.get(PrivateStorageService).head(`models/detector/${version('m1')}.aar`)).toBeNull();
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
  });

  it('--yes --activate uploads and activates; the endpoint returns a 300 s presigned link to exactly those bytes', async () => {
    const r = await cli([first.archivePath, first.sidecarPath, '--activate', '--yes']);
    expect(r.code, r.err).toBe(0);
    const row = await t.prisma.detectorModel.findUniqueOrThrow({ where: { version: version('m1') } });
    expect(row).toMatchObject({ sha256: first.sha, bytes: 4096, storageKey: `models/detector/${version('m1')}.aar`, labelsCount: 3, licenceStatus: 'INTERNAL_TEST_ONLY', active: true });

    const res = await t.http().get(ROUTE).set(bearer(u.token)).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.body).sort()).toEqual(['bytes', 'classOrderSha256', 'expiresAt', 'sha256', 'url', 'version']);
    expect(res.body).toMatchObject({ version: version('m1'), sha256: first.sha, bytes: 4096, classOrderSha256: sha256('["chair","table","ceiling_fan"]') });
    const url = new URL(res.body.url);
    // expiresAt is exactly the link's own expiry: X-Amz-Date (whole seconds) + X-Amz-Expires (code review finding 3).
    const amzDate = url.searchParams.get('X-Amz-Date')!.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z');
    expect(Date.parse(res.body.expiresAt)).toBe(Date.parse(amzDate) + 300_000);
    expect(Date.parse(res.body.expiresAt)).toBeGreaterThan(Date.now() + 298_000);
    expect(url.pathname).toBe(`/${PRIVATE_BUCKET}/models/detector/${version('m1')}.aar`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    const download = await fetch(url);
    expect(download.status).toBe(200);
    expect(sha256(new Uint8Array(await download.arrayBuffer()))).toBe(first.sha);
    // The same object without the signature is refused: the bucket is not public.
    expect((await fetch(`${url.origin}${url.pathname}`)).status).toBe(403);
  });

  it('removing the flag answers DETECTOR_DISABLED on the very next call, with the same access token (security F2)', async () => {
    await t.http().get(ROUTE).set(bearer(u.token)).expect(200);
    await t.http().put(`/api/v1/admin/users/${u.id}/features`).set(bearer(admin)).send({ features: [] }).expect(200);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_DISABLED');
    await t.http().put(`/api/v1/admin/users/${u.id}/features`).set(bearer(admin)).send({ features: ['ROOM_DETECTOR'] }).expect(200);
    await t.http().get(ROUTE).set(bearer(u.token)).expect(200);
    // Losing capture in the plan works the same way.
    await withoutCapturePlan(u.id);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_DISABLED');
    await t.http().post('/api/v1/users/me/plan').set(bearer(u.token)).send({ planCode: 'user_premium_monthly' }).expect(201);
    await t.http().get(ROUTE).set(bearer(u.token)).expect(200);
  });

  it('a new version with --activate replaces the active one; --deactivate turns the download off; the old archive re-activates', async () => {
    const second = artefact(version('m2'));
    expect((await cli([second.archivePath, second.sidecarPath, '--activate', '--yes'])).code).toBe(0);
    expect((await t.prisma.detectorModel.findMany({ where: { active: true }, select: { version: true } })).map((r) => r.version)).toEqual([version('m2')]);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(200)).body).toMatchObject({ version: version('m2'), sha256: second.sha });

    // Versions are immutable: another archive under m1 is refused.
    const clash = artefact(version('m1'), {}, 'm1-clash');
    const refused = await cli([clash.archivePath, clash.sidecarPath, '--activate', '--yes']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('versions are immutable');

    expect((await cli(['--deactivate', version('m2')])).code).toBe(0);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(200)).body.version).toBe(version('m2'));
    const off = await cli(['--deactivate', version('m2'), '--yes']);
    expect(off.code, off.err).toBe(0);
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');

    // Rollback: the first archive again, with --activate, uploads nothing and serves m1.
    const back = await cli([first.archivePath, first.sidecarPath, '--activate', '--yes']);
    expect(back.code, back.err).toBe(0);
    expect(back.out).toContain('already registered with this archive');
    expect(back.out).not.toContain('plan: upload');
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(200)).body.version).toBe(version('m1'));
  });

  it('M9-1g: a model with computeUnits serves it only to a build that sends caps=computeUnits; the rollback by version drops it again', async () => {
    const gpu = artefact(version('m3'), { computeUnits: 'cpuAndGPU' });
    const registered = await cli([gpu.archivePath, gpu.sidecarPath, '--activate', '--yes']);
    expect(registered.code, registered.err).toBe(0);
    expect(registered.out).toContain('computeUnits cpuAndGPU');
    expect((await t.prisma.detectorModel.findUniqueOrThrow({ where: { version: version('m3') } })).computeUnits).toBe('cpuAndGPU');
    // An older build (no `caps=computeUnits`) would run it on the Neural Engine: it gets the "none" answer, never the model or its link.
    expect((await t.http().get(ROUTE).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
    expect((await t.http().get(ROUTE).query({ caps: 'other' }).set(bearer(u.token)).expect(404)).body.code).toBe('DETECTOR_NONE');
    expect((await t.http().get(ROUTE).query({ caps: 'x,computeUnits' }).set(bearer(u.token)).expect(200)).body.version).toBe(version('m3'));
    const served = await t.http().get(ROUTE).query({ caps: 'computeUnits' }).set(bearer(u.token)).expect(200);
    expect(served.body).toMatchObject({ version: version('m3'), sha256: gpu.sha, computeUnits: 'cpuAndGPU' });
    expect(Object.keys(served.body).sort()).toEqual(['bytes', 'classOrderSha256', 'computeUnits', 'expiresAt', 'sha256', 'url', 'version']);

    // Rollback with only the version: the stored object is checked, nothing is uploaded; the old model has no field.
    const dry = await cli(['--activate-version', version('m1')]);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain('dry run');
    expect((await t.http().get(ROUTE).query({ caps: 'computeUnits' }).set(bearer(u.token)).expect(200)).body.version).toBe(version('m3'));
    const back = await cli(['--activate-version', version('m1'), '--yes']);
    expect(back.code, back.err).toBe(0);
    const old = await t.http().get(ROUTE).set(bearer(u.token)).expect(200);
    expect(old.body.version).toBe(version('m1'));
    expect(old.body).not.toHaveProperty('computeUnits');
    // A row without computeUnits is served with or without the marker (the old model is unchanged for every build).
    expect((await t.http().get(ROUTE).query({ caps: 'computeUnits' }).set(bearer(u.token)).expect(200)).body.version).toBe(version('m1'));
  });

  it('--expect-database refuses another database', async () => {
    // A name no real database carries: CI runs on a database called `keyif`, so that name would be the right one there.
    const r = await cli(['--deactivate', version('m1'), '--expect-database', 'keyif_not_this_database', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('expected "keyif_not_this_database"');
    expect(await t.prisma.detectorModel.count({ where: { version: version('m1'), active: true } })).toBe(1);
  });

  it('with the private store off the endpoint answers DETECTOR_NONE although a model is active', async () => {
    expect(await t.prisma.detectorModel.count({ where: { active: true } })).toBe(1);
    const off = await createTestApp([{ token: PrivateStorageService, useValue: new PrivateStorageService(null) }]);
    try {
      expect((await off.http().get('/api/v1/health').expect(200)).body.privateStorage).toBe('off');
      const token = await loginAs(off, (await t.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).email, 'password123');
      expect((await off.http().get(ROUTE).set(bearer(token)).expect(404)).body.code).toBe('DETECTOR_NONE');
    } finally {
      await off.close();
    }
  });
});
