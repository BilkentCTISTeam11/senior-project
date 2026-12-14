import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiClient } from '../src/ai/ai.client';
import { AiError } from '../src/ai/ai.errors';
import type { AiRequest } from '../src/ai/ai.types';
import { CaptureJudgeRunner } from '../src/capture-ai/capture-judge.runner';
import { CaptureJudgeService, JUDGE_REVIEW_READER } from '../src/capture-ai/capture-judge.service';
import { manifest, renderPng } from '../src/capture-ai/__fixtures__/judge';
import type { StoredJudgement } from '../src/capture-ai/judge-answer';
import { JUDGE_PROMPT_VERSION } from '../src/capture-ai/judge-prompt';
import { CaptureJudgeStore } from '../src/capture-ai/judge-store';
import { Prisma } from '../src/generated/prisma/client';
import { EvidenceStorage } from '../src/storage/evidence-storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';
import { grantObjectCapture } from './helpers/consents';

vi.hoisted(() => {
  // The judge on, with ceilings above 0 (the capture ceiling may not exceed the whole-app one) and a private review bucket set
  // (only its name: reads go through the fake reader below, presigning is local). No upload throttle in this file.
  process.env.CAPTURE_JUDGE_ENABLED = 'true';
  process.env.AI_MONTHLY_BUDGET_USD = '20';
  process.env.AI_CAPTURE_MONTHLY_BUDGET_USD = '10';
  process.env.AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD = '5';
  process.env.S3_REVIEW_BUCKET = 'keyif-e2e-review-private';
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.OBJECT_CAPTURE_SCAN_ENABLED = 'true'; // OC-19: these routes are the phone scan's (off by default).
});

/**
 * OC-08 08b-1 through the whole app and the real schema: enrolment, the claim, a call to a fake AiClient (nothing leaves the
 * process), the stored judgement, both projections, the admin re-judge, the lineage rule, the partial unique indexes and the
 * cascade. The evidence bucket is in memory (EvidenceStorage overridden) and the review renders come from a fake reader whose
 * PNGs hash to the manifests' sha256. The runner's timer is off under NODE_ENV=test; the test calls `runOnce`.
 *
 * Robust to rows an interrupted earlier run left behind: `beforeAll` drains whatever is due, and every assertion is scoped to
 * the rows and calls of the assets this file creates (calls are matched by their operation id `judge-<row id>`, scripted
 * failures by the product name in the call's task).
 */
describe('OC-08 capture judge', () => {
  let t: TestApp;
  let admin: string;
  let vendor: string;
  let vendorId: string;
  let categoryId: string;
  let runner: CaptureJudgeRunner;
  let store: CaptureJudgeStore;
  let required: number;
  const stamp = unique('oc08');
  const emails: string[] = [];
  const vendorIds: string[] = [];
  let frame: Buffer;

  const ANSWER = {
    score: 64, layout: 70, detail: 60, materials: 58,
    flaws: [{ code: 'SURROUNDINGS_FUSED', view: 'bottom', severity: 'major' }, { code: 'BAKED_HIGHLIGHT', view: 'top', severity: 'minor' }],
    advice: [{ code: 'RESHOOT_CLEAR_SURROUNDINGS', part: null }, { code: 'ADD_CLOSEUP', part: 'HANDLE' }],
    noteTr: 'Biçim ve oranlar doğru. Tabanda zemin parçası kalmış.',
  };
  const calls: AiRequest<StoredJudgement>[] = [];
  /** Scripted failures, by a product name the call's task carries; consumed one per call. */
  const failFor = new Map<string, AiError[]>();
  const ai = {
    generate: vi.fn(async (request: AiRequest<StoredJudgement>) => {
      calls.push(request);
      const task = JSON.stringify(request.messages[0]!.content.at(-1));
      for (const [name, errors] of failFor) if (task.includes(name) && errors.length > 0) throw errors.shift()!;
      return { data: request.parse(ANSWER), callId: `call-${calls.length}`, model: 'claude-opus-5-5', durationMs: 10 };
    }),
    // M1: the client's look-ahead; no ceiling is crossed unless a test says so.
    captureCeilings: vi.fn(async (_feature: string, _vendorId: string) => ({ app: false, capture: false, vendor: false })),
  };
  const reader = {
    reviewStorageConfigured: true,
    getReviewObject: vi.fn(async (key: string) => {
      const [, , owner, phase, file] = key.split('/');
      return { data: renderPng(owner!, phase as 'before' | 'after', file!.slice(65, -4)), width: 256, height: 256 };
    }),
  };
  const objects = new Map<string, Buffer>();
  const evidenceStore = {
    enabled: true, configured: true, state: 'ready', whenReady: async () => true, recheck: async () => true, onModuleInit: () => undefined,
    putEvidence: async (id: string, index: number, body: Buffer) => { objects.set(`${id}/${index}`, body); },
    getEvidence: async (id: string, index: number) => objects.get(`${id}/${index}`)!,
    deleteEvidence: async (id: string, index: number) => { objects.delete(`${id}/${index}`); },
  };

  /** A registered, approved vendor with OBJECT_CAPTURE granted. */
  async function newVendor(label: string): Promise<{ token: string; id: string }> {
    const v = await registerVendor(t, `${label} ${stamp}`);
    emails.push(v.email);
    const id = (await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200)).body.id as string;
    vendorIds.push(id);
    await t.http().post(`/api/v1/admin/vendors/${id}/approve`).set(bearer(admin)).send({}).expect(201);
    const token = await loginAs(t, v.email, v.password);
    await grantObjectCapture(t, token);
    return { token, id };
  }
  async function newProduct(name: string, token = vendor): Promise<string> {
    return (await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({ name, categoryId, price: 100, width: 1.2, depth: 0.5, height: 1.9, anchorType: 'FLOOR' }).expect(201)).body.id as string;
  }
  async function scan(productId: string, version = 1): Promise<string> {
    const asset = await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW', version } });
    await t.prisma.asset3D.update({ where: { id: asset.id }, data: { repairMetadata: { schemaVersion: 1, state: 'ANALYSED', before: manifest(asset.id, 'before') } } });
    return asset.id;
  }
  async function upload(productId: string, assetId: string, frames = 3, token = vendor): Promise<string> {
    let request = t.http().post(`/api/v1/vendor/products/${productId}/capture-evidence`).set(bearer(token)).field('assetId', assetId);
    for (let i = 0; i < frames; i++) request = request.attach('frames', frame, `frame-${i}.jpg`);
    return (await request.expect(201)).body.id as string;
  }
  const rows = (assetId: string) => t.prisma.captureJudgement.findMany({ where: { assetId }, orderBy: { createdAt: 'asc' } });
  /** The calls made for the judgements of these assets. */
  async function callsFor(...assetIds: string[]): Promise<AiRequest<StoredJudgement>[]> {
    const ops = new Set((await t.prisma.captureJudgement.findMany({ where: { assetId: { in: assetIds } }, select: { operationId: true } })).map((row) => row.operationId));
    return calls.filter((request) => ops.has(request.operationId));
  }
  /** Runs until nothing is claimed or enrolled (rows of earlier, interrupted runs included). */
  async function drain(): Promise<void> {
    for (let i = 0; i < 40; i++) {
      const result = await runner.runOnce();
      if (result.claimed === 0 && result.enrolled === 0) return;
    }
  }
  /** A finished AUTO row written directly (the caps' and indexes' cases); `yesterday` = one second before today's UTC midnight. */
  async function insertRow(assetId: string, status: 'FAILED' | 'SKIPPED', o: { evidenceId?: string | null; promptVersion?: string; yesterday?: boolean; attempts?: number } = {}): Promise<void> {
    const id = randomUUID();
    const createdAt = o.yesterday ? Prisma.sql`((date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 second')` : Prisma.sql`now()`;
    await t.prisma.$executeRaw`
      INSERT INTO capture_judgements (id, asset_id, root_asset_id, evidence_id, "trigger", status, skip_reason, prompt_version, operation_id, attempts, finished_at, created_at)
      VALUES (${id}, ${assetId}, ${assetId}, ${o.evidenceId ?? null}, 'AUTO', ${status}::"CaptureJudgementStatus",
              ${status === 'SKIPPED' ? 'NOT_REVIEWABLE' : null}::"CaptureJudgementSkipReason", ${o.promptVersion ?? JUDGE_PROMPT_VERSION}, ${`judge-${id}`},
              ${o.attempts ?? 1}::int, now(), ${createdAt})`;
  }

  beforeAll(async () => {
    t = await createTestApp([
      { token: EvidenceStorage, useValue: evidenceStore },
      { token: AiClient, useValue: ai },
      { token: JUDGE_REVIEW_READER, useValue: reader },
    ]);
    runner = t.app.get(CaptureJudgeRunner);
    store = t.app.get(CaptureJudgeStore);
    required = t.app.get(CaptureJudgeService).requiredConsentVersion;
    admin = await adminToken(t);
    categoryId = (await t.prisma.category.create({ data: { name: `Dolap ${stamp}`, slug: `dolap-${stamp}`, depth: 2 } })).id;
    frame = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#9a8f80' } }).jpeg().toBuffer();
    const v = await registerVendor(t, `Judge Vendor ${stamp}`);
    emails.push(v.email);
    vendorId = (await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200)).body.id as string;
    vendorIds.push(vendorId);
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    vendor = await loginAs(t, v.email, v.password);
    await grantObjectCapture(t, vendor);
    // Whatever an interrupted earlier run left due is judged (by the fake) now, not in the middle of a test below.
    await drain();
  });

  afterAll(async () => {
    await t.prisma.captureEvidence.deleteMany({ where: { vendorId: { in: vendorIds } } });
    // Repair children first (their source link is ON DELETE RESTRICT); then products cascade to assets, assets to judgements.
    await t.prisma.asset3D.deleteMany({ where: { repairSourceAssetId: { not: null }, product: { vendorId: { in: vendorIds } } } });
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('enrols, claims, calls the judge once and stores the answer; both projections read it', async () => {
    const productId = await newProduct(`Gardırop ${stamp}`);
    const assetId = await scan(productId);
    const evidenceId = await upload(productId, assetId);

    // m11: no row yet, but one is expected: the vendor already sees PENDING.
    expect((await t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(vendor)).expect(200)).body.aiReview).toEqual({ status: 'PENDING' });

    const result = await runner.runOnce();
    expect(result.gate).toBe('ON');
    const [row] = await rows(assetId);
    expect(row).toMatchObject({
      status: 'DONE', trigger: 'AUTO', rootAssetId: assetId, evidenceId, attempts: 1, promptVersion: 'judge-v2', operationId: `judge-${row!.id}`,
      score: 64, layout: 70, detail: 60, materials: 58, model: 'claude-opus-5-5', leaseToken: null, leaseUntil: null, skipReason: null,
    });
    expect(row!.aiCallId).toMatch(/^call-\d+$/);
    expect(row!.inputsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row!.advice).toEqual([{ code: 'RESHOOT_CLEAR_SURROUNDINGS', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }]);
    expect(row!.finishedAt).not.toBeNull();

    // The call: the vendor's own judge lease, 3 frames and 6 renders, the product's facts in mm.
    const mine0 = await callsFor(assetId);
    expect(mine0).toHaveLength(1);
    const request = mine0[0]!;
    expect(request).toMatchObject({ feature: 'capture-judge', vendorId, leaseScope: 'judge', operationId: `judge-${row!.id}`, effort: 'medium', maxTokens: 6000, timeoutMs: 100_000 });
    expect(request.messages[0]!.content.filter((block) => block.type === 'image')).toHaveLength(9);
    expect(JSON.stringify(request.messages[0]!.content.at(-1))).toContain('width 1200 mm, depth 500 mm, height 1900 mm');

    // Vendor: advice codes only.
    const mine = (await t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(vendor)).expect(200)).body;
    expect(mine.aiReview).toEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_CLEAR_SURROUNDINGS', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    const listed = (await t.http().get(`/api/v1/vendor/products/${productId}/assets`).set(bearer(vendor)).expect(200)).body;
    const vendorJson = JSON.stringify(listed);
    expect(listed.assets[0].aiReview).toEqual(mine.aiReview);
    for (const secret of ['score', 'SURROUNDINGS_FUSED', 'flaws', 'noteTr', 'zemin', 'skipReason', 'failureCode', 'claude-opus']) expect(vendorJson).not.toContain(secret);

    // Admin: scores, flaws, note.
    const detail = (await t.http().get(`/api/v1/admin/assets/${assetId}`).set(bearer(admin)).expect(200)).body;
    expect(detail.aiReview).toMatchObject({
      status: 'DONE', trigger: 'AUTO', waiting: null,
      result: { score: 64, layout: 70, detail: 60, materials: 58, noteTr: ANSWER.noteTr, flaws: [{ code: 'SURROUNDINGS_FUSED', view: 'bottom', severity: 'major' }, { code: 'BAKED_HIGHLIGHT', view: 'top', severity: 'minor' }] },
    });
    const page = (await t.http().get('/api/v1/admin/assets').query({ vendorId, limit: 50 }).set(bearer(admin)).expect(200)).body;
    expect(page.items.find((item: { id: string }) => item.id === assetId).aiReview.result.score).toBe(64);

    // One AUTO row per (asset, set, prompt): the next run enrols nothing for it and calls nothing for it.
    await runner.runOnce();
    expect(await rows(assetId)).toHaveLength(1);
    expect(await callsFor(assetId)).toHaveLength(1);
  });

  it('an admin re-judge: an ADMIN row with an audit record; one waiting row per asset; the vendor sees PENDING, then the new advice; nothing after approval', async () => {
    const productId = await newProduct(`Komodin ${stamp}`);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    await runner.runOnce();

    const res = await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    expect(res.body.aiReview).toMatchObject({ status: 'PENDING', trigger: 'ADMIN', result: { score: 64 } });
    expect((await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(409)).body.code).toBe('JUDGEMENT_PENDING');
    const audit = await t.prisma.adminAuditLog.findMany({ where: { action: 'asset.judge_request', targetId: assetId } });
    expect(audit).toHaveLength(1);
    expect((await rows(assetId)).map((row) => [row.trigger, row.status])).toEqual([['AUTO', 'DONE'], ['ADMIN', 'PENDING']]);
    expect((await rows(assetId))[1]!.requestedById).not.toBeNull();

    // The database itself refuses a second PENDING row for the asset.
    const pending = (await rows(assetId))[1]!;
    await expect(t.prisma.$executeRaw`
      INSERT INTO capture_judgements (id, asset_id, root_asset_id, "trigger", status, prompt_version, operation_id)
      VALUES (${`${pending.id.slice(0, -4)}ffff`}, ${assetId}, ${assetId}, 'ADMIN', 'PENDING', 'judge-v1', ${`judge-${pending.id.slice(0, -4)}ffff`})`).rejects.toThrow();

    const mine = () => t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(vendor)).expect(200);
    expect((await mine()).body.aiReview).toEqual({ status: 'PENDING' });
    await runner.runOnce();
    expect((await rows(assetId))[1]).toMatchObject({ trigger: 'ADMIN', status: 'DONE' });
    expect((await mine()).body.aiReview.status).toBe('DONE');

    await t.http().post(`/api/v1/admin/assets/${assetId}/approve`).set(bearer(admin)).send({}).expect(201);
    expect((await mine()).body.aiReview).toBeNull();
    // Approved: a re-judge is refused, and the asset's judgements stay as a record.
    expect((await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(409)).body).toMatchObject({ code: 'JUDGE_NOT_ELIGIBLE', details: { reason: 'ASSET_DECIDED' } });
  });

  it('one judgement per lineage: a repair child is judged with before and after, its root\'s waiting row is superseded', async () => {
    const productId = await newProduct(`Kanepe ${stamp}`);
    const rootId = await scan(productId);
    await upload(productId, rootId);
    // A repair child still processing: the root is not enrolled.
    const childId = (await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'CONVERTING', version: 2, repairSourceAssetId: rootId } })).id;
    await runner.runOnce();
    expect(await rows(rootId)).toHaveLength(0);
    // The child comes into review with its before (the root's) and after renders: it alone is enrolled and judged.
    await t.prisma.asset3D.update({
      where: { id: childId },
      data: { status: 'ADMIN_REVIEW', repairMetadata: { schemaVersion: 1, state: 'COMPLETED', before: manifest(rootId, 'before'), after: manifest(childId, 'after') } },
    });
    await runner.runOnce();
    expect(await rows(rootId)).toHaveLength(0);
    expect((await rows(childId))[0]).toMatchObject({ status: 'DONE', rootAssetId: rootId });
    const [childCall] = await callsFor(childId);
    const labels = childCall!.messages[0]!.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    expect(labels.filter((label) => label.startsWith('Reference photo'))).toHaveLength(3);
    expect(labels.filter((label) => label.startsWith('Render before repair'))).toHaveLength(6);
    expect(labels.filter((label) => label.startsWith('Render after repair'))).toHaveLength(6);
    // The root shows no judgement of its own; the child carries it.
    expect((await t.http().get(`/api/v1/admin/assets/${rootId}`).set(bearer(admin)).expect(200)).body.aiReview).toBeNull();
    expect((await t.http().get(`/api/v1/admin/assets/${childId}`).set(bearer(admin)).expect(200)).body.aiReview.result.score).toBe(64);
  });

  it('a root\'s waiting row is SKIPPED/SUPERSEDED once its child is enrolled, and is never sent', async () => {
    const productId = await newProduct(`Masa ${stamp}`);
    const rootId = await scan(productId);
    await upload(productId, rootId);
    // Enrol the root as an admin would (the root alone qualifies now).
    await t.http().post(`/api/v1/admin/assets/${rootId}/judge`).set(bearer(admin)).expect(201);
    const child = await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW', version: 2, repairSourceAssetId: rootId } });
    await t.prisma.asset3D.update({ where: { id: child.id }, data: { repairMetadata: { schemaVersion: 1, before: manifest(rootId, 'before'), after: manifest(child.id, 'after') } } });
    await runner.runOnce();
    const statuses = (await rows(rootId)).map((row) => [row.trigger, row.status, row.skipReason]);
    expect(statuses).toContainEqual(['ADMIN', 'SKIPPED', 'SUPERSEDED']);
    expect((await rows(child.id))[0]).toMatchObject({ status: 'DONE' });
    // Only the child was sent.
    expect(await callsFor(rootId)).toHaveLength(0);
    expect(await callsFor(child.id)).toHaveLength(1);
  });

  it('a withdrawn evidence set: the waiting row is SKIPPED/EVIDENCE_GONE and nothing is sent', async () => {
    const productId = await newProduct(`Sandalye ${stamp}`);
    const assetId = await scan(productId);
    const evidenceId = await upload(productId, assetId);
    await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    await t.prisma.captureEvidence.update({ where: { id: evidenceId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await runner.runOnce();
    expect((await rows(assetId)).map((row) => [row.status, row.skipReason])).toEqual([['SKIPPED', 'EVIDENCE_GONE']]);
    expect(await callsFor(assetId)).toHaveLength(0);
  });

  it('a failed call is booked by the table: a refusal is FAILED at once and the admin sees its reason', async () => {
    const name = `Raf ${stamp}`;
    const productId = await newProduct(name);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    failFor.set(name, [new AiError('AI_REFUSAL')]);
    await runner.runOnce();
    expect(await rows(assetId)).toEqual([expect.objectContaining({ status: 'FAILED', failureCode: 'AI_REFUSAL', attempts: 1, leaseToken: null })]);
    const detail = (await t.http().get(`/api/v1/admin/assets/${assetId}`).set(bearer(admin)).expect(200)).body;
    expect(detail.aiReview).toMatchObject({ status: 'FAILED', failureCode: 'AI_REFUSAL', result: null });
    const mine = (await t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(vendor)).expect(200)).body;
    expect(mine.aiReview).toBeNull();
  });

  it('a transient failure is retried once after 15 minutes; a busy lease gives the attempt back', async () => {
    const name = `Vitrin ${stamp}`;
    const productId = await newProduct(name);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    failFor.set(name, [new AiError('AI_BUSY'), new AiError('AI_TIMEOUT')]);
    await runner.runOnce();
    const busy = (await rows(assetId))[0]!;
    expect(busy).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'AI_BUSY', leaseToken: null, leaseUntil: null });
    expect(busy.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 30_000);

    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() - interval '1 second' WHERE asset_id = ${assetId}`;
    await runner.runOnce();
    const timedOut = (await rows(assetId))[0]!;
    expect(timedOut).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'AI_TIMEOUT', leaseToken: null });
    expect(timedOut.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    // Not due yet: nothing is claimed for it.
    await runner.runOnce();
    expect(await callsFor(assetId)).toHaveLength(2);

    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() - interval '1 second' WHERE asset_id = ${assetId}`;
    await runner.runOnce();
    expect((await rows(assetId))[0]).toMatchObject({ status: 'DONE', attempts: 2, failureCode: null, inputsHash: timedOut.inputsHash });
  });

  it('costs show the capture spend per feature; the status page counts judgements waiting over 10 minutes that are due and not leased', async () => {
    const costs = (await t.http().get('/api/v1/admin/costs').set(bearer(admin)).expect(200)).body;
    expect(Object.keys(costs.captureLedger.byFeatureMicroUsd).sort()).toEqual(['capture-build', 'capture-judge', 'capture-precheck', 'capture-refine', 'capture-review']);
    expect(costs.captureLedger.spendMicroUsd).toMatch(/^\d+$/);

    const productId = await newProduct(`Lamba ${stamp}`);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    await t.prisma.$executeRaw`UPDATE capture_judgements SET created_at = now() - interval '11 minutes' WHERE asset_id = ${assetId} AND status = 'PENDING'`;
    const status = (await t.http().get('/api/v1/admin/system/status').set(bearer(admin)).expect(200)).body;
    const judge = status.services.find((service: { key: string }) => service.key === 'captureJudge');
    expect(judge).toMatchObject({ state: 'degraded', metrics: { gate: 'ON' } });
    expect(judge.metrics.stalePending).toBeGreaterThanOrEqual(1);
    // m10: the same row delayed on purpose, or under a live lease, is not stale.
    const stale = () => t.app.get(CaptureJudgeService).stalePendingCount();
    const withIt = await stale();
    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() + interval '1 hour' WHERE asset_id = ${assetId} AND status = 'PENDING'`;
    expect(await stale()).toBe(withIt - 1);
    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = NULL, lease_until = now() + interval '1 minute', lease_token = 'e2e' WHERE asset_id = ${assetId} AND status = 'PENDING'`;
    expect(await stale()).toBe(withIt - 1);
    await t.prisma.$executeRaw`UPDATE capture_judgements SET lease_until = NULL, lease_token = NULL WHERE asset_id = ${assetId} AND status = 'PENDING'`;
    await runner.runOnce();
    expect((await rows(assetId))[0]).toMatchObject({ status: 'DONE' });
  });

  it('deleting the asset deletes its judgements', async () => {
    const productId = await newProduct(`Ayna ${stamp}`);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    await runner.runOnce();
    expect(await rows(assetId)).toHaveLength(1);
    await t.prisma.captureEvidence.deleteMany({ where: { assetId } });
    await t.prisma.asset3D.delete({ where: { id: assetId } });
    expect(await t.prisma.captureJudgement.count({ where: { assetId } })).toBe(0);
  });

  it('the claim: two at once take two rows; a lapsed lease is reclaimed at attempt 1; a stale token changes nothing; the lease is renewed only while live', async () => {
    const productId = await newProduct(`Koltuk ${stamp}`);
    const first = await scan(productId);
    const firstSet = await upload(productId, first);
    const second = await scan(productId, 2);
    const secondSet = await upload(productId, second);
    for (const assetId of [first, second]) await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    const own = new Set([...(await rows(first)), ...(await rows(second))].map((row) => row.id));

    const [a, b] = await Promise.all([store.claim(), store.claim()]);
    expect(a && b).toBeTruthy();
    expect(a!.id).not.toBe(b!.id);
    expect(own.has(a!.id) && own.has(b!.id)).toBe(true);
    expect([a!.attempts, b!.attempts]).toEqual([1, 1]);
    expect([a!.childWaitOver, b!.childWaitOver]).toEqual([false, false]);
    // Both are leased now: a third claim takes neither.
    const third = await store.claim();
    expect(third === null || !own.has(third.id)).toBe(true);

    // a's lease lapses (the process died mid-call): the row is claimed again, with its second attempt and a new token.
    await t.prisma.$executeRaw`UPDATE capture_judgements SET lease_until = now() - interval '1 second' WHERE id = ${a!.id}`;
    const again = await store.claim();
    expect(again).toMatchObject({ id: a!.id, attempts: 2 });
    expect(again!.leaseToken).not.toBe(a!.leaseToken);

    // The first holder's token is stale: none of its writes changes the row.
    const before = await t.prisma.captureJudgement.findUniqueOrThrow({ where: { id: a!.id } });
    const answer = { score: 1, layout: null, detail: null, materials: null, flaws: [], advice: [], noteTr: '' };
    expect(await store.finish(a!, answer, 'm', 'c')).toBe(false);
    expect(await store.fail(a!, 'E2E')).toBe(false);
    expect(await store.skip(a!, 'EVIDENCE_GONE')).toBe(false);
    expect(await store.release(a!, { countAttempt: false, afterMs: 60_000, code: 'E2E' })).toBe(false);
    expect(await store.setInputsHash(a!, 'f'.repeat(64))).toBe(false);
    expect(await store.deferToNextMonth(a!)).toBe(false);
    expect(await t.prisma.captureJudgement.findUniqueOrThrow({ where: { id: a!.id } })).toEqual(before);

    // m1: the holder renews its lease with the inputs hash (300 s from now), but not once the lease has lapsed.
    await t.prisma.$executeRaw`UPDATE capture_judgements SET lease_until = now() + interval '10 seconds' WHERE id = ${a!.id}`;
    expect(await store.setInputsHash(again!, 'a'.repeat(64))).toBe(true);
    const renewed = await t.prisma.captureJudgement.findUniqueOrThrow({ where: { id: a!.id } });
    expect(renewed.leaseUntil!.getTime()).toBeGreaterThan(Date.now() + 250_000);
    expect(renewed.inputsHash).toBe('a'.repeat(64));
    await t.prisma.$executeRaw`UPDATE capture_judgements SET lease_until = now() - interval '1 second' WHERE id = ${b!.id}`;
    expect(await store.setInputsHash(b!, 'b'.repeat(64))).toBe(false);

    // M1: a row deferred for its vendor's ceiling is due at the next UTC month's start, its attempt given back.
    expect(await store.deferToNextMonth(again!)).toBe(true);
    const deferred = await t.prisma.captureJudgement.findUniqueOrThrow({ where: { id: a!.id } });
    const now = new Date();
    expect(deferred).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'VENDOR_BUDGET', leaseToken: null, leaseUntil: null });
    expect(deferred.nextAttemptAt!.toISOString()).toBe(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString());

    // Out of the way of the tests below: both rows end, both sets expire.
    await t.prisma.$executeRaw`UPDATE capture_judgements SET status = 'FAILED', failure_code = 'E2E', finished_at = now(), lease_until = NULL, lease_token = NULL, next_attempt_at = NULL WHERE id IN (${a!.id}, ${b!.id})`;
    await t.prisma.captureEvidence.updateMany({ where: { id: { in: [firstSet, secondSet] } }, data: { expiresAt: new Date(Date.now() - 1000) } });
  });

  it('m9: the claim says whether 20 minutes passed since enrolment, on the database clock', async () => {
    const productId = await newProduct(`Tabure ${stamp}`);
    const assetId = await scan(productId);
    const setId = await upload(productId, assetId);
    await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    await t.prisma.$executeRaw`UPDATE capture_judgements SET created_at = now() - interval '21 minutes' WHERE asset_id = ${assetId}`;
    const claimed = await store.claim();
    expect(claimed).toMatchObject({ assetId, childWaitOver: true });
    expect(await store.fail(claimed!, 'E2E')).toBe(true);
    await t.prisma.captureEvidence.update({ where: { id: setId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  });

  it('the daily caps across UTC midnight: rows of yesterday and SKIPPED rows do not count, FAILED rows do', async () => {
    const other = await newVendor('Caps Vendor');
    const productId = await newProduct(`Dresuar ${stamp}`, other.token);
    const assets: string[] = [];
    for (let i = 1; i <= 5; i++) assets.push(await scan(productId, i));
    const setId = await upload(productId, assets[4]!, 3, other.token);
    const otherSet = await upload(productId, assets[2]!, 3, other.token);
    // Yesterday, one second before UTC midnight: 3 FAILED rows of the product (its whole cap, if they counted).
    for (const assetId of assets.slice(0, 3)) await insertRow(assetId, 'FAILED', { yesterday: true });
    // Today: 1 SKIPPED (not counted) and 2 FAILED (counted).
    await insertRow(assets[3]!, 'SKIPPED');
    await insertRow(assets[0]!, 'FAILED');
    await insertRow(assets[1]!, 'FAILED');
    const enrol = (assetId: string) => store.enrol({ assetId, rootAssetId: assetId, evidenceId: setId, trigger: 'AUTO', promptVersion: JUDGE_PROMPT_VERSION, vendorId: other.id, productId });
    const candidateIds = async () => (await store.candidates(JUDGE_PROMPT_VERSION, required, 1000)).map((row) => row.id);
    // Two counted rows today: the product is open, in candidates and in enrol.
    expect(await candidateIds()).toContain(assets[2]);
    const inserted = await enrol(assets[4]!);
    expect(inserted.kind).toBe('INSERTED');
    // The third counted row of today (a FAILED one) closes the product for the day: refused in enrol and left out of candidates.
    await t.prisma.$executeRaw`UPDATE capture_judgements SET status = 'FAILED', failure_code = 'E2E', finished_at = now() WHERE asset_id = ${assets[4]!} AND status = 'PENDING'`;
    expect(await enrol(assets[3]!)).toEqual({ kind: 'CAPPED' });
    expect(await candidateIds()).not.toContain(assets[2]);
    await t.prisma.captureEvidence.updateMany({ where: { id: { in: [setId, otherSet] } }, data: { expiresAt: new Date(Date.now() - 1000) } });
  });

  it('the candidates query leaves out a set below the required consent version, a deleted product, a vendor not approved, a capped vendor (which no longer blocks another) and a vendor at its own ceiling', async () => {
    const fresh = await newVendor('Candidates Vendor');
    const suspended = await newVendor('Suspended Vendor');
    const capped = await newVendor('Capped Vendor');
    const candidates = async (o: { required?: number; limit?: number; after?: string | null } = {}) =>
      (await store.candidates(JUDGE_PROMPT_VERSION, o.required ?? required, o.limit ?? 1000, o.after ?? null)).map((row) => row.id);

    // A scan of a vendor that is then suspended.
    const suspendedProduct = await newProduct(`Sehpa ${stamp}`, suspended.token);
    const ofSuspended = await scan(suspendedProduct);
    await upload(suspendedProduct, ofSuspended, 3, suspended.token);
    await t.prisma.vendorProfile.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });
    // A scan of a product that is then deleted.
    const deletedProduct = await newProduct(`Puf ${stamp}`, fresh.token);
    const ofDeleted = await scan(deletedProduct);
    await upload(deletedProduct, ofDeleted, 3, fresh.token);
    await t.prisma.product.update({ where: { id: deletedProduct }, data: { deletedAt: new Date() } });
    // A good scan, then (in creation order) a capped vendor's two scans and another good scan right after them.
    const goodProduct = await newProduct(`Berjer ${stamp}`, fresh.token);
    const good = await scan(goodProduct);
    await upload(goodProduct, good, 3, fresh.token);
    const cappedFirst = await scan(await newProduct(`Konsol ${stamp}`, capped.token));
    const cappedProduct = await newProduct(`Dolap2 ${stamp}`, capped.token);
    const cappedSecond = await scan(cappedProduct);
    await upload(cappedProduct, cappedSecond, 3, capped.token);
    const nextProduct = await newProduct(`Paravan ${stamp}`, fresh.token);
    const next = await scan(nextProduct);
    await upload(nextProduct, next, 3, fresh.token);

    let ids = await candidates();
    expect(ids).toEqual(expect.arrayContaining([good, next, cappedSecond]));
    expect(ids).not.toContain(ofSuspended);
    expect(ids).not.toContain(ofDeleted);
    // A requirement above the version the good scan's set was uploaded under leaves it out. That version is the uploader's
    // granted one, which may be above `required` (OBJECT_CAPTURE: required 1, latest 2), so it is read from the row.
    const goodSet = await t.prisma.captureEvidence.findFirstOrThrow({ where: { assetId: good }, select: { consentVersion: true } });
    expect(await candidates({ required: goodSet.consentVersion })).toContain(good);
    expect(await candidates({ required: goodSet.consentVersion + 1 })).not.toContain(good);

    // The capped vendor reaches its 10 AUTO rows of today (FAILED counts) on its first scan: its second is left out, and a page
    // of one that starts after the first scan goes straight to the other vendor's scan.
    for (let i = 0; i < 10; i++) await insertRow(cappedFirst, 'FAILED');
    ids = await candidates();
    expect(ids).not.toContain(cappedSecond);
    expect(await candidates({ limit: 1, after: cappedFirst })).toEqual([next]);

    // M1 on the real tables: the fresh vendor at its own ceiling. The runner defers its scan to the next month and the
    // candidates query leaves the vendor's other scans out until that row is due.
    ai.captureCeilings.mockImplementation(async (_feature: string, id: string) => ({ app: false, capture: false, vendor: id === fresh.id }));
    try {
      await runner.runOnce();
      const deferred = (await rows(good))[0]!;
      expect(deferred).toMatchObject({ status: 'PENDING', trigger: 'AUTO', attempts: 0, failureCode: 'VENDOR_BUDGET' });
      expect(deferred.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
      expect(await callsFor(good)).toHaveLength(0);
      const later = await scan(nextProduct, 2);
      await upload(nextProduct, later, 3, fresh.token);
      expect(await candidates()).not.toContain(later);
      // The month turns for the vendor's deferred rows: its scans are candidates again.
      await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() - interval '1 second' WHERE asset_id IN (${good}, ${next}) AND failure_code = 'VENDOR_BUDGET'`;
      expect(await candidates()).toContain(later);
    } finally {
      ai.captureCeilings.mockImplementation(async () => ({ app: false, capture: false, vendor: false }));
    }
    await drain();
  });

  it('the indexes and checks on their own: one AUTO row per (asset, set, prompt) by a direct insert; attempts above 2 refused', async () => {
    const productId = await newProduct(`Etajer ${stamp}`);
    const assetId = await scan(productId);
    const setId = await upload(productId, assetId);
    await t.prisma.captureEvidence.update({ where: { id: setId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await insertRow(assetId, 'FAILED', { evidenceId: setId, promptVersion: 'judge-e2e-index' });
    await expect(insertRow(assetId, 'FAILED', { evidenceId: setId, promptVersion: 'judge-e2e-index' })).rejects.toThrow();
    // Another prompt version is another key.
    await insertRow(assetId, 'FAILED', { evidenceId: setId, promptVersion: 'judge-e2e-index-2' });
    // capture_judgements_attempts_check: 2 is the most a row is ever billed.
    await insertRow(assetId, 'FAILED', { promptVersion: 'judge-e2e-check', attempts: 2 });
    await expect(insertRow(assetId, 'FAILED', { promptVersion: 'judge-e2e-check', attempts: 3 })).rejects.toThrow();
    expect(await t.prisma.captureJudgement.count({ where: { assetId } })).toBe(3);
  });
});
