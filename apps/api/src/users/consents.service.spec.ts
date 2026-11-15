import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONSENT_POLICY, type ConsentPolicy, type ConsentTexts, type DetectorConsentType, isConsentRowCurrent } from './consent';
import { ConsentsService } from './consents.service';
import { TrainingPurgeService } from './training-purge';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const SHA = (c: string) => c.repeat(64);
interface Row { id: string; userId: string; type: string; textVersion: number | null; textSha256: string | null; locale: string | null; client: string | null; grantedAt: Date; withdrawnAt: Date | null }

/** In-memory consent table + recording evidence/purge fakes. */
function harness(over: { flagged?: boolean; production?: boolean; approved?: boolean; policy?: ConsentPolicy; texts?: Record<string, string>; purge?: 'done' | 'pending' | 'throw'; hook?: 'done' | 'pending' | 'throw' } = {}) {
  const rows: Row[] = [];
  let n = 0;
  const events: { event: string; type?: string | null; version?: number | null }[] = [];
  const stored: { event: string; type: string | null; at: number }[] = [];
  const policy = over.policy ?? DEFAULT_CONSENT_POLICY;
  const where = (w: { userId: string; type?: string | { in: string[] }; withdrawnAt?: null; textVersion?: { gte: number } }) => (r: Row) =>
    r.userId === w.userId &&
    (w.type === undefined || (typeof w.type === 'string' ? r.type === w.type : w.type.in.includes(r.type))) &&
    (w.withdrawnAt === undefined || r.withdrawnAt === null) &&
    (w.textVersion === undefined || (r.textVersion ?? 0) >= w.textVersion.gte);
  const db = {
    $executeRaw: vi.fn(async () => 0),
    consentEvidence: {
      findFirst: vi.fn(async ({ where: w }: { where: { event: { in: string[] }; type?: { in: string[] } } }) =>
        [...stored].reverse().find((e) => w.event.in.includes(e.event) && (!w.type || (e.type !== null && w.type.in.includes(e.type)))) ?? null),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)),
    userConsent: {
      count: vi.fn(async ({ where: w }) => rows.filter(where(w)).length),
      findFirst: vi.fn(async ({ where: w }) => rows.filter(where(w)).sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime())[0] ?? null),
      findMany: vi.fn(async ({ where: w }) => rows.filter(where(w))),
      create: vi.fn(async ({ data }) => { const r = { id: `c${++n}`, grantedAt: new Date(1_700_000_000_000 + n), withdrawnAt: null, ...data } as Row; rows.push(r); return r; }),
      updateMany: vi.fn(async ({ where: w, data }) => { const hit = rows.filter((r) => w.id.in.includes(r.id)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; }),
    },
  };
  const state = {
    required: (type: DetectorConsentType | 'CAPTURE') => policy.required[type],
    isCurrent: vi.fn(async (userId: string, type: string) => rows.some((r) => r.userId === userId && r.type === type && isConsentRowCurrent(type as never, r, policy.required[type as DetectorConsentType]))),
  };
  const evidence = { record: vi.fn(async (e: { event: string; type?: string | null; version?: number | null }) => { events.push({ event: e.event, type: e.type, version: e.version }); stored.push({ event: e.event, type: e.type ?? null, at: stored.length }); }), userHashes: () => ['h1'] };
  const gate = { isFlagged: vi.fn(async () => over.flagged ?? true) };
  const crops = { purgeUserBestEffort: vi.fn(async (_user: string, _opts: object) => (over.purge === 'throw' ? undefined : { purge: over.purge ?? 'done' })) };
  const config = { isProduction: over.production ?? false };
  const hook = { purgeTrainingItems: vi.fn(async () => { if (over.hook === 'throw') throw new Error('hook down'); return over.hook ?? 'done'; }) };
  const training = new TrainingPurgeService(db as never, evidence as never, hook);
  const texts: ConsentTexts = { approved: () => over.approved ?? true, sha256: (type, version, locale) => (over.texts ?? { [`DETECTOR:1:tr`]: SHA('a'), [`OBJECT_PHOTOS:1:tr`]: SHA('b'), [`OBJECT_PHOTOS_GEN:1:tr`]: SHA('c'), [`TRAINING:1:tr`]: SHA('d') })[`${type}:${version}:${locale}`] };
  const service = new ConsentsService(db as never, gate as never, state as never, evidence as never, crops as never, training, config as never, policy, texts);
  const body = (type: string, v = 1, locale: 'tr' | 'en' = 'tr', sha?: string) => ({ textVersion: v, textSha256: sha ?? ({ DETECTOR: SHA('a'), OBJECT_PHOTOS: SHA('b'), OBJECT_PHOTOS_GEN: SHA('c'), TRAINING: SHA('d') } as Record<string, string>)[type]!, locale });
  const grant = (type: DetectorConsentType, v = 1) => service.grant(USER, type, body(type, v));
  return { service, rows, events, crops, hook, gate, db, body, grant, state };
}

describe('ConsentsService.grant', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('stores version, sha256, locale and client, and records one grant evidence row', async () => {
    const result = await h.service.grant(USER, 'DETECTOR', { ...h.body('DETECTOR'), client: 'mobile' });
    expect(result).toMatchObject({ type: 'DETECTOR', textVersion: 1, created: true });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ type: 'DETECTOR', textVersion: 1, textSha256: SHA('a'), locale: 'tr', client: 'mobile' });
    expect(h.events).toEqual([{ event: 'grant', type: 'DETECTOR', version: 1 }]);
  });
  it('is idempotent: a repeat writes no second row and no second evidence', async () => {
    await h.grant('DETECTOR');
    const again = await h.grant('DETECTOR');
    expect(again.created).toBe(false);
    expect(h.rows).toHaveLength(1);
    expect(h.events).toHaveLength(1);
  });
  it('403 DETECTOR_DISABLED without the flag, for every type including TRAINING', async () => {
    h = harness({ flagged: false });
    for (const type of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const) {
      await expect(h.grant(type)).rejects.toMatchObject({ status: 403, response: { code: 'DETECTOR_DISABLED' } });
    }
    expect(h.rows).toHaveLength(0);
  });
  it('400 VALIDATION_FAILED for an unknown version, an unknown locale (no en text yet) and a hash that is not the stored one', async () => {
    await expect(h.grant('DETECTOR', 2)).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.grant(USER, 'DETECTOR', h.body('DETECTOR', 1, 'en'))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.grant(USER, 'DETECTOR', h.body('DETECTOR', 1, 'tr', SHA('f')))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    expect(h.rows).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });
  it('a version newer than `latest` is unknown even when the table has it; one below `required` is CONSENT_OUTDATED', async () => {
    const policy: ConsentPolicy = { required: { ...DEFAULT_CONSENT_POLICY.required, DETECTOR: 2 }, latest: { ...DEFAULT_CONSENT_POLICY.latest, DETECTOR: 2 } };
    h = harness({ policy, texts: { 'DETECTOR:1:tr': SHA('a'), 'DETECTOR:2:tr': SHA('e'), 'DETECTOR:3:tr': SHA('9') } });
    await expect(h.grant('DETECTOR', 3)).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    await expect(h.grant('DETECTOR', 1)).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_OUTDATED', details: { requiredVersion: 2 } } });
    await expect(h.service.grant(USER, 'DETECTOR', { textVersion: 2, textSha256: SHA('e'), locale: 'tr' })).resolves.toMatchObject({ created: true, textVersion: 2 });
  });
  it('409 CONSENT_PREREQUISITE: OBJECT_PHOTOS needs DETECTOR, GEN needs OBJECT_PHOTOS; TRAINING needs nothing', async () => {
    await expect(h.grant('OBJECT_PHOTOS')).rejects.toMatchObject({ status: 409, response: { code: 'CONSENT_PREREQUISITE', details: { requires: 'DETECTOR' } } });
    await expect(h.grant('OBJECT_PHOTOS_GEN')).rejects.toMatchObject({ status: 409, response: { details: { requires: 'OBJECT_PHOTOS' } } });
    await expect(h.grant('TRAINING')).resolves.toMatchObject({ created: true });
    await h.grant('DETECTOR');
    await h.grant('OBJECT_PHOTOS');
    await expect(h.grant('OBJECT_PHOTOS_GEN')).resolves.toMatchObject({ created: true });
  });
  it('a re-consent at the newer version adds a row (and evidence) while the older stays as history; only the newest text can be granted', async () => {
    const policy: ConsentPolicy = { required: DEFAULT_CONSENT_POLICY.required, latest: { ...DEFAULT_CONSENT_POLICY.latest, DETECTOR: 2 } };
    h = harness({ policy, texts: { 'DETECTOR:1:tr': SHA('a'), 'DETECTOR:2:tr': SHA('e') } });
    h.rows.push({ id: 'old', userId: USER, type: 'DETECTOR', textVersion: 1, textSha256: SHA('a'), locale: 'tr', client: null, grantedAt: new Date(1), withdrawnAt: null });
    await expect(h.grant('DETECTOR', 1)).rejects.toMatchObject({ response: { code: 'CONSENT_OUTDATED', details: { latestVersion: 2 } } }); // v1 is not the newest text
    await expect(h.service.grant(USER, 'DETECTOR', { textVersion: 2, textSha256: SHA('e'), locale: 'tr' })).resolves.toMatchObject({ created: true, textVersion: 2 });
    expect(h.rows.map((r) => r.textVersion)).toEqual([1, 2]);
    expect(h.events.map((e) => e.version)).toEqual([2]);
  });
  it('production refuses a draft text (not approved or no effective date); development accepts it', async () => {
    h = harness({ production: true, approved: false });
    await expect(h.grant('DETECTOR')).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_TEXT_NOT_APPROVED' } });
    expect(h.rows).toHaveLength(0);
    h = harness({ production: false, approved: false });
    await expect(h.grant('DETECTOR')).resolves.toMatchObject({ created: true });
    h = harness({ production: true, approved: true });
    await expect(h.grant('DETECTOR')).resolves.toMatchObject({ created: true });
  });
  it('a pending purge from an earlier withdrawal is retried before a new grant; if it still cannot finish the grant is a 409', async () => {
    h = harness({ purge: 'pending' });
    await h.grant('DETECTOR');
    await h.service.withdraw(USER, 'DETECTOR'); // leaves purge_pending
    h.crops.purgeUserBestEffort.mockClear();
    await expect(h.grant('DETECTOR')).rejects.toMatchObject({ status: 409, response: { code: 'PURGE_PENDING' } });
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledTimes(1);
    expect(h.rows.filter((r) => r.withdrawnAt === null)).toHaveLength(0);
    h.crops.purgeUserBestEffort.mockResolvedValue({ purge: 'done' });
    await expect(h.grant('DETECTOR')).resolves.toMatchObject({ created: true });
    expect(h.events.at(-2)).toMatchObject({ event: 'purge_done' });
    // done now: the next grant does not purge again
    h.crops.purgeUserBestEffort.mockClear();
    await h.service.withdraw(USER, 'DETECTOR');
    h.crops.purgeUserBestEffort.mockClear();
    await h.grant('DETECTOR');
    expect(h.crops.purgeUserBestEffort).not.toHaveBeenCalled();
  });
  it('the retry keeps the scope of the withdrawal that left it: a pending GEN withdrawal retries only the GEN data', async () => {
    h = harness({ purge: 'pending' });
    for (const t of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'] as const) await h.grant(t);
    await h.service.withdraw(USER, 'OBJECT_PHOTOS_GEN');
    h.crops.purgeUserBestEffort.mockClear();
    await expect(h.grant('OBJECT_PHOTOS_GEN')).rejects.toMatchObject({ status: 409 });
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, { kinds: ['GEN'] });
  });
  it('a withdrawn consent can be granted again as a new row', async () => {
    await h.grant('DETECTOR');
    await h.service.withdraw(USER, 'DETECTOR');
    await expect(h.grant('DETECTOR')).resolves.toMatchObject({ created: true });
    expect(h.rows).toHaveLength(2);
    expect(h.rows.filter((r) => r.withdrawnAt === null)).toHaveLength(1);
  });
});

describe('ConsentsService.withdraw', () => {
  async function all(h: ReturnType<typeof harness>) {
    for (const t of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const) await h.grant(t);
    h.events.length = 0;
    h.crops.purgeUserBestEffort.mockClear();
  }
  const active = (h: ReturnType<typeof harness>) => h.rows.filter((r) => r.withdrawnAt === null).map((r) => r.type).sort();

  it('DETECTOR cascades to OBJECT_PHOTOS and GEN, leaves TRAINING, purges everything and records the evidence', async () => {
    const h = harness();
    await all(h);
    expect(await h.service.withdraw(USER, 'DETECTOR')).toEqual({ purge: 'done' });
    expect(active(h)).toEqual(['TRAINING']);
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, {});
    expect(h.events.map((e) => `${e.event}:${e.type}`)).toEqual([
      'withdraw:DETECTOR', 'withdraw:OBJECT_PHOTOS', 'withdraw:OBJECT_PHOTOS_GEN', 'purge_request:DETECTOR', 'purge_done:DETECTOR',
    ]);
    expect(h.hook.purgeTrainingItems).not.toHaveBeenCalled();
  });
  it('OBJECT_PHOTOS cascades to GEN and keeps DETECTOR', async () => {
    const h = harness();
    await all(h);
    await h.service.withdraw(USER, 'OBJECT_PHOTOS');
    expect(active(h)).toEqual(['DETECTOR', 'TRAINING']);
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, {});
  });
  it('GEN alone purges only the generation photos and models (kinds: GEN) and keeps the others', async () => {
    const h = harness();
    await all(h);
    await h.service.withdraw(USER, 'OBJECT_PHOTOS_GEN');
    expect(active(h)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'TRAINING']);
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, { kinds: ['GEN'] });
  });
  it('TRAINING withdraws only itself, calls the training hook (not the crop purge) and records the training events', async () => {
    const h = harness();
    await all(h);
    expect(await h.service.withdraw(USER, 'TRAINING')).toEqual({ purge: 'done' });
    expect(active(h)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(h.crops.purgeUserBestEffort).not.toHaveBeenCalled();
    expect(h.hook.purgeTrainingItems).toHaveBeenCalledWith('h1', { reason: 'training_withdrawn' });
    expect(h.events.map((e) => e.event)).toEqual(['withdraw', 'training_purge_request', 'training_purge_done']);
  });
  it('a pending purge answers pending, records purge_pending, and the same call can be repeated to finish', async () => {
    const h = harness({ purge: 'pending' });
    await all(h);
    expect(await h.service.withdraw(USER, 'DETECTOR')).toEqual({ purge: 'pending' });
    expect(h.events.at(-1)).toMatchObject({ event: 'purge_pending' });
    h.events.length = 0;
    expect(await h.service.withdraw(USER, 'DETECTOR')).toEqual({ purge: 'pending' }); // nothing left to withdraw, the purge runs again
    expect(h.events.map((e) => e.event)).toEqual(['purge_request', 'purge_pending']);
  });
  it('a purge that throws is pending, never a failure of the withdrawal; a throwing training hook is pending too', async () => {
    const h = harness({ purge: 'throw', hook: 'throw' });
    await all(h);
    expect(await h.service.withdraw(USER, 'OBJECT_PHOTOS')).toEqual({ purge: 'pending' });
    expect(await h.service.withdraw(USER, 'TRAINING')).toEqual({ purge: 'pending' });
    expect(h.events.map((e) => e.event)).toContain('training_purge_pending');
  });
  it('S4: a DETECTOR withdrawal nulls the stored detection summaries and strips the surface copies in the same transaction, after the consent update; the other types do not', async () => {
    const h = harness();
    await all(h);
    const calls: string[] = [];
    (h.db.$executeRaw as unknown as { mockImplementation: (f: (q: unknown) => Promise<number>) => void }).mockImplementation(async (q: unknown) => { calls.push(String((q as string[]).join('?')).trim().split(/\s+/).slice(0, 3).join(' ')); return 0; });
    const update = h.db.userConsent.updateMany.getMockImplementation()!;
    h.db.userConsent.updateMany.mockImplementationOnce(async (a: unknown) => { calls.push('consent update'); return update(a as never); });
    h.db.$transaction.mockClear();
    await h.service.withdraw(USER, 'DETECTOR');
    expect(calls.filter((c) => !c.startsWith('SELECT')).slice(0, 4)).toEqual(['consent update', 'UPDATE rooms SET', 'UPDATE room_match_runs SET', 'UPDATE room_match_design_state s']);
    expect(h.db.$transaction).toHaveBeenCalledTimes(1); // one transaction for the consent rows and the summaries
    const joined = calls.join('|');
    h.db.$executeRaw.mockClear();
    calls.length = 0;
    await h.service.withdraw(USER, 'TRAINING');
    await h.service.withdraw(USER, 'OBJECT_PHOTOS');
    expect(joined).toContain('UPDATE rooms SET');
    expect(calls.join('|')).not.toMatch(/rooms|room_match/);
  });
  it('S4: a repeat of the DETECTOR withdrawal, and a person without any consent row, still purge the summaries (data can outlive a half-finished withdrawal)', async () => {
    const h = harness();
    h.db.$executeRaw.mockClear();
    await h.service.withdraw(USER, 'DETECTOR');
    const sql = (h.db.$executeRaw.mock.calls as unknown as unknown[][]).map((c) => String((c[0] as string[]).join('?')));
    expect(sql.some((q) => q.includes('UPDATE rooms SET detection_summary = NULL'))).toBe(true);
    expect(sql.some((q) => q.includes("proposal - 'surface'"))).toBe(true);
    expect(h.events).toHaveLength(0); // still no evidence for someone who never held it
  });
  it('a person who never held the consents still gets the purge (data can exist without a row) but no evidence', async () => {
    const h = harness();
    expect(await h.service.withdraw(USER, 'DETECTOR')).toEqual({ purge: 'done' });
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, {});
    expect(await h.service.withdraw(USER, 'OBJECT_PHOTOS_GEN')).toEqual({ purge: 'done' });
    expect(h.crops.purgeUserBestEffort).toHaveBeenLastCalledWith(USER, { kinds: ['GEN'] });
    expect(h.events).toHaveLength(0);
    const failing = harness({ purge: 'pending' });
    expect(await failing.service.withdraw(USER, 'DETECTOR')).toEqual({ purge: 'pending' });
  });
  it('a repeated withdrawal with nothing left to change writes no duplicate purge evidence; a pending one is recorded again', async () => {
    const h = harness();
    await all(h);
    await h.service.withdraw(USER, 'OBJECT_PHOTOS');
    const n = h.events.length;
    await h.service.withdraw(USER, 'OBJECT_PHOTOS');
    expect(h.events).toHaveLength(n);
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledTimes(2); // the purge itself still runs
  });
  it('an evidence write that fails never stops the purge or the withdrawal', async () => {
    const h = harness();
    await all(h);
    h.crops.purgeUserBestEffort.mockClear();
    (h as unknown as { service: { evidence: { record: (e: unknown, db?: unknown) => Promise<void> } } }).service.evidence.record = vi.fn(async (_e: unknown, db?: unknown) => { if (!db) throw new Error('evidence db down'); });
    expect(await h.service.withdraw(USER, 'OBJECT_PHOTOS')).toEqual({ purge: 'done' });
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledTimes(1);
    expect(h.rows.filter((r) => r.type === 'OBJECT_PHOTOS')[0]!.withdrawnAt).not.toBeNull();
  });
  it('the CAPTURE alias withdraws the CAPTURE row, purges everything, records evidence, and still purges without a row', async () => {
    const h = harness();
    h.rows.push({ id: 'cap', userId: USER, type: 'CAPTURE', textVersion: 3, textSha256: null, locale: null, client: null, grantedAt: new Date(), withdrawnAt: null });
    await h.service.withdrawCapture(USER);
    expect(h.rows[0]!.withdrawnAt).not.toBeNull();
    expect(h.crops.purgeUserBestEffort).toHaveBeenCalledWith(USER, {});
    expect(h.events.map((e) => `${e.event}:${e.type}`)).toEqual(['withdraw:CAPTURE', 'purge_request:CAPTURE', 'purge_done:CAPTURE']);
    const none = harness();
    await none.service.withdrawCapture(USER);
    expect(none.crops.purgeUserBestEffort).toHaveBeenCalled();
    expect(none.events).toHaveLength(0);
  });
});
