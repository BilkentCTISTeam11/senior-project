import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONSENT_POLICY, type ConsentPolicy, type ConsentTexts, type DetectorConsentType, type GrantableConsentType, isConsentRowCurrent } from './consent';
import { ConsentsService } from './consents.service';
import { TrainingPurgeService } from './training-purge';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const SHA = (c: string) => c.repeat(64);
interface Row { id: string; userId: string; type: string; textVersion: number | null; textSha256: string | null; locale: string | null; client: string | null; grantedAt: Date; withdrawnAt: Date | null }

/** In-memory consent table + recording evidence/purge fakes. */
interface EvidenceSet { id: string; uploadedBy: string; live: boolean }
const DEFAULT_TEXTS: Record<string, string> = {
  'DETECTOR:1:tr': SHA('a'), 'OBJECT_PHOTOS:1:tr': SHA('b'), 'OBJECT_PHOTOS_GEN:1:tr': SHA('c'), 'TRAINING:1:tr': SHA('d'),
  'OBJECT_CAPTURE:1:tr': SHA('5'), 'OBJECT_CAPTURE:1:en': SHA('6'),
  // OC-10a part 2c: version 2 was the text the shipped policy let a vendor grant; product photos need it or later.
  'OBJECT_CAPTURE:2:tr': SHA('1'), 'OBJECT_CAPTURE:2:en': SHA('2'),
  // OC-28 §10 (way B, non-material): version 3 is the text the shipped policy lets a vendor grant now.
  'OBJECT_CAPTURE:3:tr': SHA('3'), 'OBJECT_CAPTURE:3:en': SHA('4'),
};
/** The OBJECT_CAPTURE text a client shows under the shipped policy, and its hashes in this file's table. */
const OC_LATEST = DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE;
const OC_SHA = { tr: DEFAULT_TEXTS[`OBJECT_CAPTURE:${OC_LATEST}:tr`]!, en: DEFAULT_TEXTS[`OBJECT_CAPTURE:${OC_LATEST}:en`]! };

function harness(over: {
  flagged?: boolean; production?: boolean; approved?: boolean | ((type: string, version: number, locale: string) => boolean); policy?: ConsentPolicy;
  texts?: Record<string, string>; purge?: 'done' | 'pending' | 'throw'; hook?: 'done' | 'pending' | 'throw'; evidenceEnabled?: boolean;
  submissions?: { purgeUser(userId: string): Promise<number> };
} = {}) {
  const rows: Row[] = [];
  let n = 0;
  const events: { event: string; type?: string | null; version?: number | null }[] = [];
  /** For each evidence row: written through the transaction client ('tx'), another client, or none (the default client). */
  const clients: string[] = [];
  const stored: { event: string; type: string | null; at: number }[] = [];
  const policy = over.policy ?? DEFAULT_CONSENT_POLICY;
  const where = (w: { userId: string; type?: string | { in: string[] }; withdrawnAt?: null; textVersion?: { gte: number }; textSha256?: { not: null } }) => (r: Row) =>
    r.userId === w.userId &&
    (w.textSha256 === undefined || (r.textSha256 ?? null) !== null) &&
    (w.type === undefined || (typeof w.type === 'string' ? r.type === w.type : w.type.in.includes(r.type))) &&
    (w.withdrawnAt === undefined || r.withdrawnAt === null) &&
    (w.textVersion === undefined || (r.textVersion ?? 0) >= w.textVersion.gte);
  // The interactive transaction gets its own client object, so a test can tell "in the transaction" from "beside it".
  let inTx = false;
  const locks: unknown[] = [];
  const db = {
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => { locks.push(values[0]); return 0; }),
    consentEvidence: {
      findFirst: vi.fn(async ({ where: w }: { where: { event: { in: string[] }; type?: { in: string[] } } }) =>
        [...stored].reverse().find((e) => w.event.in.includes(e.event) && (!w.type || (e.type !== null && w.type.in.includes(e.type)))) ?? null),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => { inTx = true; try { return await fn(tx); } finally { inTx = false; } }),
    userConsent: {
      count: vi.fn(async ({ where: w }) => rows.filter(where(w)).length),
      findFirst: vi.fn(async ({ where: w }) => rows.filter(where(w)).sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime())[0] ?? null),
      findMany: vi.fn(async ({ where: w, orderBy }: { where: Parameters<typeof where>[0]; orderBy?: { grantedAt?: 'desc' } }) => {
        const hit = rows.filter(where(w));
        return orderBy?.grantedAt === 'desc' ? hit.sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime()) : hit;
      }),
      create: vi.fn(async ({ data }) => { const r = { id: `c${++n}`, grantedAt: new Date(1_700_000_000_000 + n), withdrawnAt: null, ...data } as Row; rows.push(r); return r; }),
      updateMany: vi.fn(async ({ where: w, data }) => { const hit = rows.filter((r) => w.id.in.includes(r.id)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; }),
    },
  };
  const tx = { $executeRaw: db.$executeRaw, consentEvidence: db.consentEvidence, userConsent: db.userConsent };
  const state = {
    required: (type: DetectorConsentType | 'CAPTURE') => policy.required[type],
    isCurrent: vi.fn(async (userId: string, type: string) => rows.some((r) => r.userId === userId && r.type === type && isConsentRowCurrent(type as never, r, policy.required[type as DetectorConsentType]))),
  };
  const evidence = { record: vi.fn(async (e: { event: string; type?: string | null; version?: number | null }, client?: unknown) => { events.push({ event: e.event, type: e.type, version: e.version }); clients.push(client === tx ? 'tx' : client === undefined ? 'none' : 'other'); stored.push({ event: e.event, type: e.type ?? null, at: stored.length }); }), userHashes: () => ['h1'] };
  const gate = { isFlagged: vi.fn(async () => over.flagged ?? true) };
  const crops = { purgeUserBestEffort: vi.fn(async (_user: string, _opts: object) => (over.purge === 'throw' ? undefined : { purge: over.purge ?? 'done' })) };
  const config = { isProduction: over.production ?? false };
  const hook = { purgeTrainingItems: vi.fn(async () => { if (over.hook === 'throw') throw new Error('hook down'); return over.hook ?? 'done'; }) };
  const training = new TrainingPurgeService(db as never, evidence as never, hook);
  const approved = over.approved ?? true;
  const texts: ConsentTexts = {
    approved: (type, version, locale) => (typeof approved === 'function' ? approved(type, version, locale) : approved),
    sha256: (type, version, locale) => (over.texts ?? DEFAULT_TEXTS)[`${type}:${version}:${locale}`],
  };
  // The evidence sets of OC-05 (two users), expired by the OBJECT_CAPTURE withdrawal through CaptureEvidenceService.
  const sets: EvidenceSet[] = [];
  const captureEvidence = {
    enabled: over.evidenceEnabled ?? true,
    expireLiveSetsOfUser: vi.fn(async (client: unknown, userId: string) => {
      expect(client).toBe(tx);
      expect(inTx).toBe(true);
      const hit = sets.filter((x) => x.uploadedBy === userId && x.live);
      hit.forEach((x) => { x.live = false; });
      return hit.length;
    }),
  };
  const service = new ConsentsService(db as never, gate as never, state as never, evidence as never, crops as never, training, config as never, policy, texts, captureEvidence as never, over.submissions ?? { purgeUser: async () => 0 });
  // The text a client shows is the policy's latest (OBJECT_CAPTURE: 2 since OC-10a part 2c; the detector types: 1).
  const latestOf = (type: string) => policy.latest[type as GrantableConsentType] ?? 1;
  const body = (type: string, v = latestOf(type), locale: 'tr' | 'en' = 'tr', sha?: string) =>
    ({ textVersion: v, textSha256: sha ?? (over.texts ?? DEFAULT_TEXTS)[`${type}:${v}:${locale}`] ?? DEFAULT_TEXTS[`${type}:1:${locale}`]!, locale });
  const grant = (type: GrantableConsentType, v = latestOf(type)) => service.grant(USER, type, body(type, v));
  return { service, rows, events, clients, crops, hook, gate, db, body, grant, state, sets, captureEvidence, locks, stored, config };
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

describe('OC-08 part 4: ConsentsService.grant for OBJECT_CAPTURE', () => {
  it('needs neither the ROOM_DETECTOR flag nor a prerequisite; stores the row and one grant evidence row under the consent lock', async () => {
    const h = harness({ flagged: false });
    const result = await h.service.grant(USER, 'OBJECT_CAPTURE', { ...h.body('OBJECT_CAPTURE'), client: 'mobile' });
    expect(result).toMatchObject({ type: 'OBJECT_CAPTURE', textVersion: OC_LATEST, created: true });
    expect(h.gate.isFlagged).not.toHaveBeenCalled();
    expect(h.state.isCurrent).not.toHaveBeenCalled();
    expect(h.rows).toEqual([expect.objectContaining({ type: 'OBJECT_CAPTURE', textVersion: OC_LATEST, textSha256: OC_SHA.tr, locale: 'tr', client: 'mobile', withdrawnAt: null })]);
    expect(h.events).toEqual([{ event: 'grant', type: 'OBJECT_CAPTURE', version: OC_LATEST }]);
    expect(h.clients).toEqual(['tx']);
    expect(h.locks).toEqual([`consent:${USER}`]);
  });
  it('writes a real grant beside a row the old upload wrote (a version, no text hash): that row is not a grant', async () => {
    const h = harness();
    h.rows.push({ id: 'old', userId: USER, type: 'OBJECT_CAPTURE', textVersion: 1, textSha256: null, locale: null, client: null, grantedAt: new Date(1_600_000_000_000), withdrawnAt: null } as (typeof h.rows)[number]);
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE'))).resolves.toMatchObject({ created: true });
    expect(h.rows.filter((r) => r.type === 'OBJECT_CAPTURE' && r.textSha256 === OC_SHA.tr)).toHaveLength(1);
    expect(h.events).toEqual([{ event: 'grant', type: 'OBJECT_CAPTURE', version: OC_LATEST }]);
  });
  it('accepts the English text with its own hash, and is idempotent', async () => {
    const h = harness();
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE', OC_LATEST, 'en'))).resolves.toMatchObject({ created: true });
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE', OC_LATEST, 'en'))).resolves.toMatchObject({ created: false });
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ locale: 'en', textSha256: OC_SHA.en });
    expect(h.events).toHaveLength(1);
  });
  it('C1: an active row of the latest version in another wording (another sha) does not stop a renewal: a new row and its evidence are written', async () => {
    const h = harness();
    h.rows.push({ id: 'draft', userId: USER, type: 'OBJECT_CAPTURE', textVersion: OC_LATEST, textSha256: SHA('e'), locale: 'tr', client: 'web', grantedAt: new Date(1_600_000_000_000), withdrawnAt: null });
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true, textVersion: OC_LATEST });
    expect(h.rows.filter((r) => r.type === 'OBJECT_CAPTURE' && r.withdrawnAt === null).map((r) => r.textSha256)).toEqual([SHA('e'), OC_SHA.tr]);
    expect(h.events).toEqual([{ event: 'grant', type: 'OBJECT_CAPTURE', version: OC_LATEST }]);
    // Now a row that counts exists: the repeat keeps it.
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: false });
    expect(h.rows).toHaveLength(2);
  });
  it('C1: in production a row in a locale whose text is not released does not count; a grant of the released text is written', async () => {
    const onlyTr = (_type: string, _version: number, locale: string) => locale === 'tr';
    const h = harness({ production: true, approved: onlyTr });
    h.rows.push({ id: 'en', userId: USER, type: 'OBJECT_CAPTURE', textVersion: OC_LATEST, textSha256: OC_SHA.en, locale: 'en', client: 'mobile', grantedAt: new Date(1_600_000_000_000), withdrawnAt: null });
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true });
    expect(h.rows.map((r) => r.locale)).toEqual(['en', 'tr']);
  });
  it('C1: the detector types keep counting a row by its version (their use check does too): a row of another sha is reused', async () => {
    const h = harness();
    h.rows.push({ id: 'd', userId: USER, type: 'DETECTOR', textVersion: 1, textSha256: SHA('e'), locale: 'en', client: 'mobile', grantedAt: new Date(1_600_000_000_000), withdrawnAt: null });
    await expect(h.grant('DETECTOR')).resolves.toMatchObject({ created: false });
    expect(h.rows).toHaveLength(1);
  });
  it('never runs the crop purge of the detector types, even with one pending', async () => {
    const h = harness({ purge: 'pending' });
    await h.grant('DETECTOR');
    await h.service.withdraw(USER, 'DETECTOR'); // leaves purge_pending for the detector chain
    h.crops.purgeUserBestEffort.mockClear();
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true });
    expect(h.crops.purgeUserBestEffort).not.toHaveBeenCalled();
  });
  it('OC-10a part 2c, OC-28 §10: with the shipped policy the text to grant is version 3; version 1 is CONSENT_OUTDATED; a person who holds version 1 gets a second row and keeps the first', async () => {
    expect(DEFAULT_CONSENT_POLICY).toMatchObject({ required: { OBJECT_CAPTURE: 1 }, latest: { OBJECT_CAPTURE: 3 } });
    const h = harness();
    await expect(h.grant('OBJECT_CAPTURE', 1)).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_OUTDATED', details: { requiredVersion: 1, latestVersion: 3 } } });
    // OC-28 §10: version 2 is no longer granted (a grant is made at the latest text only), but a v2 row still counts (below).
    await expect(h.grant('OBJECT_CAPTURE', 2)).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_OUTDATED', details: { latestVersion: 3 } } });
    expect(h.rows).toHaveLength(0);
    // Granted while version 1 was the latest text: still an active grant (scan frames need 1).
    h.rows.push({ id: 'v1', userId: USER, type: 'OBJECT_CAPTURE', textVersion: 1, textSha256: SHA('5'), locale: 'tr', client: 'mobile', grantedAt: new Date(1_700_000_000_000), withdrawnAt: null } as (typeof h.rows)[number]);
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true, textVersion: 3 });
    expect(h.rows.filter((r) => r.type === 'OBJECT_CAPTURE' && r.withdrawnAt === null).map((r) => r.textVersion).sort()).toEqual([1, 3]);
    expect(h.events).toEqual([{ event: 'grant', type: 'OBJECT_CAPTURE', version: 3 }]);
    // Idempotent from here on.
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: false, textVersion: 3 });
    expect(h.rows).toHaveLength(2);
  });
  it('only the latest text: an older version is CONSENT_OUTDATED, a newer one or one without a text is VALIDATION_FAILED', async () => {
    const policy: ConsentPolicy = { required: DEFAULT_CONSENT_POLICY.required, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } };
    const h = harness({ policy, texts: { ...DEFAULT_TEXTS, 'OBJECT_CAPTURE:2:tr': SHA('7'), 'OBJECT_CAPTURE:3:tr': SHA('8') } });
    await expect(h.grant('OBJECT_CAPTURE', 1)).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_OUTDATED', details: { latestVersion: 2 } } });
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', { textVersion: 3, textSha256: SHA('8'), locale: 'tr' })).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', { textVersion: 2, textSha256: SHA('7'), locale: 'en' })).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    expect(h.rows).toHaveLength(0);
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', { textVersion: 2, textSha256: SHA('7'), locale: 'tr' })).resolves.toMatchObject({ created: true, textVersion: 2 });
  });
  it('400 VALIDATION_FAILED when the hash is not the stored text\'s (another type\'s hash included); nothing written', async () => {
    const h = harness();
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE', 1, 'tr', SHA('f')))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE', 1, 'tr', SHA('6')))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    await expect(h.service.grant(USER, 'OBJECT_CAPTURE', h.body('OBJECT_CAPTURE', 1, 'tr', SHA('a')))).rejects.toMatchObject({ status: 400, response: { code: 'VALIDATION_FAILED' } });
    expect(h.rows).toHaveLength(0);
    expect(h.events).toHaveLength(0);
  });
  it('production refuses a draft text (CONSENT_TEXT_NOT_APPROVED); outside production a draft is accepted, as for the detector types', async () => {
    let h = harness({ production: true, approved: false });
    await expect(h.grant('OBJECT_CAPTURE')).rejects.toMatchObject({ status: 400, response: { code: 'CONSENT_TEXT_NOT_APPROVED' } });
    expect(h.rows).toHaveLength(0);
    expect(h.events).toHaveLength(0);
    h = harness({ production: false, approved: false });
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true });
    h = harness({ production: true, approved: true });
    await expect(h.grant('OBJECT_CAPTURE')).resolves.toMatchObject({ created: true });
  });
});

describe('OC-12 "Onaya gönder" (test only): the OBJECT_CAPTURE withdrawal removes the user\'s test submissions', () => {
  it('purgeUser(user) runs after the withdrawal transaction; its failure never fails the withdrawal', async () => {
    const order: string[] = [];
    const purgeUser = vi.fn(async (userId: string) => { order.push(`purge:${userId}`); return 2; });
    const h = harness({ submissions: { purgeUser } });
    await h.grant('OBJECT_CAPTURE');
    (h.db.$transaction as unknown as { mockClear(): void }).mockClear();
    const original = h.db.$transaction as unknown as (fn: unknown) => Promise<unknown>;
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: true, expiredSets: 0 });
    expect(purgeUser).toHaveBeenCalledWith(USER);
    expect(order).toEqual([`purge:${USER}`]);
    void original;
    const failing = harness({ submissions: { purgeUser: vi.fn(async () => { throw new Error('disk'); }) } });
    await failing.grant('OBJECT_CAPTURE');
    await expect(failing.service.withdrawObjectCapture(USER)).resolves.toEqual({ withdrawn: true, expiredSets: 0 });
  });
  it('with an empty store (the switch off: nothing was ever stored) the withdrawal works as before', async () => {
    const h = harness();
    await h.grant('OBJECT_CAPTURE');
    await expect(h.service.withdrawObjectCapture(USER)).resolves.toEqual({ withdrawn: true, expiredSets: 0 });
  });
});

describe('OC-08 part 4: ConsentsService.withdrawObjectCapture', () => {
  function withSets(h: ReturnType<typeof harness>) {
    h.sets.push({ id: 's1', uploadedBy: USER, live: true }, { id: 's2', uploadedBy: USER, live: true }, { id: 's3', uploadedBy: USER, live: false });
    h.sets.push({ id: 'o1', uploadedBy: 'other-user', live: true });
  }

  it('withdraws the row and expires the user\'s live sets in the same transaction, never another user\'s; no purge of any kind', async () => {
    const h = harness();
    await h.grant('OBJECT_CAPTURE');
    await h.grant('DETECTOR');
    withSets(h);
    h.events.length = 0;
    h.clients.length = 0;
    h.locks.length = 0;
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: true, expiredSets: 2 });
    expect(h.db.$transaction).toHaveBeenCalledTimes(3); // two grants and this withdrawal: one transaction
    expect(h.captureEvidence.expireLiveSetsOfUser).toHaveBeenCalledWith(expect.anything(), USER); // the harness asserts tx and inTx
    expect(h.sets.map((x) => `${x.id}:${x.live}`)).toEqual(['s1:false', 's2:false', 's3:false', 'o1:true']);
    expect(h.rows.find((r) => r.type === 'OBJECT_CAPTURE')!.withdrawnAt).toBeInstanceOf(Date);
    expect(h.rows.find((r) => r.type === 'DETECTOR')!.withdrawnAt).toBeNull();
    expect(h.events).toEqual([{ event: 'withdraw', type: 'OBJECT_CAPTURE', version: OC_LATEST }]);
    expect(h.clients).toEqual(['tx']);
    expect(h.locks).toEqual([`consent:${USER}`]);
    expect(h.crops.purgeUserBestEffort).not.toHaveBeenCalled();
    expect(h.hook.purgeTrainingItems).not.toHaveBeenCalled();
  });
  it('OC-10a part 2c: a person who holds version 1 and the latest version has both rows withdrawn, one evidence row each, and every live set expired (scan frames and product photos alike)', async () => {
    const h = harness();
    h.rows.push({ id: 'v1', userId: USER, type: 'OBJECT_CAPTURE', textVersion: 1, textSha256: SHA('5'), locale: 'tr', client: 'mobile', grantedAt: new Date(1_700_000_000_000), withdrawnAt: null } as (typeof h.rows)[number]);
    await h.grant('OBJECT_CAPTURE');
    withSets(h); // the expiry is by uploader, whatever the set's purpose (capture-evidence.service.spec.ts, the purpose db check)
    h.events.length = 0;
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: true, expiredSets: 2 });
    expect(h.rows.filter((r) => r.type === 'OBJECT_CAPTURE').every((r) => r.withdrawnAt instanceof Date)).toBe(true);
    expect(h.events).toEqual([{ event: 'withdraw', type: 'OBJECT_CAPTURE', version: 1 }, { event: 'withdraw', type: 'OBJECT_CAPTURE', version: OC_LATEST }]);
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: false, expiredSets: 0 });
  });
  it('is idempotent: a repeat withdraws nothing, expires nothing and records nothing', async () => {
    const h = harness();
    await h.grant('OBJECT_CAPTURE');
    withSets(h);
    await h.service.withdrawObjectCapture(USER);
    const n = h.events.length;
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: false, expiredSets: 0 });
    expect(h.events).toHaveLength(n);
    expect(h.sets.find((x) => x.id === 'o1')!.live).toBe(true);
  });
  it('a person without an active row still has live sets expired (stored before this route) and gets no evidence row', async () => {
    const h = harness();
    withSets(h);
    expect(await h.service.withdrawObjectCapture(USER)).toEqual({ withdrawn: false, expiredSets: 2 });
    expect(h.events).toHaveLength(0);
    expect(h.sets.find((x) => x.id === 'o1')!.live).toBe(true);
  });
  it('a failing expiry fails the withdrawal (one transaction: the caller sees the error, nothing is reported as done)', async () => {
    const h = harness();
    await h.grant('OBJECT_CAPTURE');
    h.captureEvidence.expireLiveSetsOfUser.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.withdrawObjectCapture(USER)).rejects.toThrow('db down');
  });
});

describe('OC-08 part 4: ConsentsService.objectCaptureStatus (GET /users/me)', () => {
  it('reads required and latest from the policy, and `enabled` from evidence storage', () => {
    const policy: ConsentPolicy = { required: { ...DEFAULT_CONSENT_POLICY.required, OBJECT_CAPTURE: 2 }, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 3 } };
    const texts = { ...DEFAULT_TEXTS, 'OBJECT_CAPTURE:3:tr': SHA('9') };
    expect(harness({ policy, texts }).service.objectCaptureStatus('tr')).toEqual({ required: 2, latest: 3, enabled: true, grantable: true, scanFrames: 'NONE', productPhotos: 'NONE' });
    // The shipped policy (OC-10a part 2c, OC-28 §10): scan frames still need version 1, the text to grant is version 3.
    expect(harness({ evidenceEnabled: false }).service.objectCaptureStatus('tr')).toEqual({ required: 1, latest: 3, enabled: false, grantable: true, scanFrames: 'NONE', productPhotos: 'NONE' });
  });
  it('C2: the state per purpose, from the person\'s rows, as every use decides it (CURRENT / OUTDATED / NONE)', () => {
    const row = (over: Partial<Row>): Row => ({ id: 'r', userId: USER, type: 'OBJECT_CAPTURE', textVersion: OC_LATEST, textSha256: OC_SHA.tr, locale: 'tr', client: 'web', grantedAt: new Date(1_700_000_000_000), withdrawnAt: null, ...over });
    const status = (rows: Row[], over: Parameters<typeof harness>[0] = {}) => {
      const s = harness(over).service.objectCaptureStatus('tr', rows);
      return [s.scanFrames, s.productPhotos];
    };
    expect(status([])).toEqual(['NONE', 'NONE']);
    // A grant of the latest text covers both purposes.
    expect(status([row({})])).toEqual(['CURRENT', 'CURRENT']);
    // Version 1 (still released) covers scan frames only; product photos need version 2.
    expect(status([row({ textVersion: 1, textSha256: SHA('5') })])).toEqual(['CURRENT', 'OUTDATED']);
    // The same version in another wording (a draft granted before its release changed it): outdated for both.
    expect(status([row({ textSha256: SHA('e') })])).toEqual(['OUTDATED', 'OUTDATED']);
    // A locale whose text is not released in production: outdated; outside production the draft counts.
    const onlyTr = (_type: string, _version: number, locale: string) => locale === 'tr';
    expect(status([row({ locale: 'en', textSha256: OC_SHA.en })], { production: true, approved: onlyTr })).toEqual(['OUTDATED', 'OUTDATED']);
    expect(status([row({ locale: 'en', textSha256: OC_SHA.en })], { production: false, approved: onlyTr })).toEqual(['CURRENT', 'CURRENT']);
    // A withdrawn grant, a row without the text hash, and another type are not grants of this consent.
    expect(status([row({ withdrawnAt: new Date() })])).toEqual(['NONE', 'NONE']);
    expect(status([row({ textSha256: null })])).toEqual(['NONE', 'NONE']);
    expect(status([row({ type: 'DETECTOR', textVersion: 1, textSha256: SHA('a') })])).toEqual(['NONE', 'NONE']);
  });
  it('OC-28 §10 (way B, non-material v3): a version 2 grant stays CURRENT for both purposes, so nobody is asked again', () => {
    expect(DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE).toBe(3);
    const row = (over: Partial<Row>): Row => ({ id: 'r', userId: USER, type: 'OBJECT_CAPTURE', textVersion: 2, textSha256: SHA('1'), locale: 'tr', client: 'web', grantedAt: new Date(1_700_000_000_000), withdrawnAt: null, ...over });
    const status = (rows: Row[], over: Parameters<typeof harness>[0] = {}) => {
      const s = harness(over).service.objectCaptureStatus('tr', rows);
      return [s.scanFrames, s.productPhotos];
    };
    // v2 (tr and en, each with its own hash): current for scan frames and product photos.
    expect(status([row({})])).toEqual(['CURRENT', 'CURRENT']);
    expect(status([row({ locale: 'en', textSha256: SHA('2') })])).toEqual(['CURRENT', 'CURRENT']);
    // v3: current too.
    expect(status([row({ textVersion: 3, textSha256: SHA('3') })])).toEqual(['CURRENT', 'CURRENT']);
    // v1 still covers scan frames only (unchanged).
    expect(status([row({ textVersion: 1, textSha256: SHA('5') })])).toEqual(['CURRENT', 'OUTDATED']);
    // Production with both drafts approved (the lawyer's release): v2 and v3 count; with only v3 released, v2 is outdated.
    expect(status([row({})], { production: true, approved: true })).toEqual(['CURRENT', 'CURRENT']);
    const onlyV3 = (_type: string, version: number) => version === 3;
    expect(status([row({})], { production: true, approved: onlyV3 })).toEqual(['OUTDATED', 'OUTDATED']);
    expect(status([row({ textVersion: 3, textSha256: SHA('3') })], { production: true, approved: onlyV3 })).toEqual(['CURRENT', 'CURRENT']);
  });
  it('outside production a draft text is grantable; in production only an approved one', () => {
    expect(harness({ production: false, approved: false }).service.objectCaptureStatus('tr').grantable).toBe(true);
    expect(harness({ production: true, approved: false }).service.objectCaptureStatus('tr').grantable).toBe(false);
    expect(harness({ production: true, approved: true }).service.objectCaptureStatus('tr').grantable).toBe(true);
  });
  it('without a text at the latest version it is not grantable, in production or outside it', () => {
    const policy: ConsentPolicy = { required: DEFAULT_CONSENT_POLICY.required, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 4 } };
    for (const production of [false, true]) {
      expect(harness({ policy, production }).service.objectCaptureStatus('tr').grantable).toBe(false);
    }
  });
  it('agrees with grant: grantable exactly when a grant of the latest text in that locale is not refused for its text', async () => {
    for (const production of [false, true]) {
      for (const approved of [false, true]) {
        const h = harness({ production, approved });
        const grantable = h.service.objectCaptureStatus('tr').grantable;
        const outcome = await h.grant('OBJECT_CAPTURE').then(() => true, () => false);
        expect(outcome, `production=${production} approved=${approved}`).toBe(grantable);
      }
    }
  });
  it('looks the text up in the person\'s locale, falling back to tr when that locale has none (as the clients do)', () => {
    const onlyTr = (_type: string, _version: number, locale: string) => locale === 'tr';
    // An English user sees the English text, which is still a draft in production: not grantable.
    expect(harness({ production: true, approved: onlyTr }).service.objectCaptureStatus('en').grantable).toBe(false);
    // A locale without a text falls back to tr, which is approved.
    expect(harness({ production: true, approved: onlyTr }).service.objectCaptureStatus('de').grantable).toBe(true);
    // English user without an English text: tr decides.
    const trOnlyTexts = { ...DEFAULT_TEXTS };
    delete trOnlyTexts[`OBJECT_CAPTURE:${OC_LATEST}:en`];
    expect(harness({ production: true, approved: onlyTr, texts: trOnlyTexts }).service.objectCaptureStatus('en').grantable).toBe(true);
  });
});
