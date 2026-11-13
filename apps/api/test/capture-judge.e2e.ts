import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiClient } from '../src/ai/ai.client';
import type { AiRequest } from '../src/ai/ai.types';
import { CaptureJudgeRunner } from '../src/capture-ai/capture-judge.runner';
import { JUDGE_REVIEW_READER } from '../src/capture-ai/capture-judge.service';
import { manifest, renderPng } from '../src/capture-ai/__fixtures__/judge';
import type { StoredJudgement } from '../src/capture-ai/judge-answer';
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
});

/**
 * OC-08 08b-1 through the whole app and the real schema: enrolment, the claim, a call to a fake AiClient (nothing leaves the
 * process), the stored judgement, both projections, the admin re-judge, the lineage rule, the partial unique indexes and the
 * cascade. The evidence bucket is in memory (EvidenceStorage overridden) and the review renders come from a fake reader whose
 * PNGs hash to the manifests' sha256. The runner's timer is off under NODE_ENV=test; the test calls `runOnce`.
 */
describe('OC-08 capture judge', () => {
  let t: TestApp;
  let admin: string;
  let vendor: string;
  let vendorId: string;
  let categoryId: string;
  let runner: CaptureJudgeRunner;
  const stamp = unique('oc08');
  const emails: string[] = [];
  let frame: Buffer;

  const ANSWER = {
    score: 64, layout: 70, detail: 60, materials: 58,
    flaws: [{ code: 'SURROUNDINGS_FUSED', view: 'bottom', severity: 'major' }, { code: 'BAKED_HIGHLIGHT', view: 'top', severity: 'minor' }],
    advice: [{ code: 'RESHOOT_CLEAR_SURROUNDINGS', part: null }, { code: 'ADD_CLOSEUP', part: 'HANDLE' }],
    noteTr: 'Biçim ve oranlar doğru. Tabanda zemin parçası kalmış.',
  };
  const calls: AiRequest<StoredJudgement>[] = [];
  const ai = {
    generate: vi.fn(async (request: AiRequest<StoredJudgement>) => {
      calls.push(request);
      return { data: request.parse(ANSWER), callId: `call-${calls.length}`, model: 'claude-opus-5-5', durationMs: 10 };
    }),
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

  async function newProduct(name: string): Promise<string> {
    return (await t.http().post('/api/v1/vendor/products').set(bearer(vendor)).send({ name, categoryId, price: 100, width: 1.2, depth: 0.5, height: 1.9, anchorType: 'FLOOR' }).expect(201)).body.id as string;
  }
  async function scan(productId: string, version = 1): Promise<string> {
    const asset = await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW', version } });
    await t.prisma.asset3D.update({ where: { id: asset.id }, data: { repairMetadata: { schemaVersion: 1, state: 'ANALYSED', before: manifest(asset.id, 'before') } } });
    return asset.id;
  }
  async function upload(productId: string, assetId: string, frames = 3): Promise<string> {
    let request = t.http().post(`/api/v1/vendor/products/${productId}/capture-evidence`).set(bearer(vendor)).field('assetId', assetId);
    for (let i = 0; i < frames; i++) request = request.attach('frames', frame, `frame-${i}.jpg`);
    return (await request.expect(201)).body.id as string;
  }
  const rows = (assetId: string) => t.prisma.captureJudgement.findMany({ where: { assetId }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    t = await createTestApp([
      { token: EvidenceStorage, useValue: evidenceStore },
      { token: AiClient, useValue: ai },
      { token: JUDGE_REVIEW_READER, useValue: reader },
    ]);
    runner = t.app.get(CaptureJudgeRunner);
    admin = await adminToken(t);
    categoryId = (await t.prisma.category.create({ data: { name: `Dolap ${stamp}`, slug: `dolap-${stamp}`, depth: 2 } })).id;
    frame = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#9a8f80' } }).jpeg().toBuffer();
    const v = await registerVendor(t, `Judge Vendor ${stamp}`);
    emails.push(v.email);
    vendorId = (await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200)).body.id as string;
    await t.http().post(`/api/v1/admin/vendors/${vendorId}/approve`).set(bearer(admin)).send({}).expect(201);
    vendor = await loginAs(t, v.email, v.password);
    await grantObjectCapture(t, vendor);
  });

  afterAll(async () => {
    await t.prisma.captureEvidence.deleteMany({ where: { vendorId } });
    // Repair children first (their source link is ON DELETE RESTRICT); then products cascade to assets, assets to judgements.
    await t.prisma.asset3D.deleteMany({ where: { repairSourceAssetId: { not: null }, product: { vendorId } } });
    await t.prisma.product.deleteMany({ where: { vendorId } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('enrols, claims, calls the judge once and stores the answer; both projections read it', async () => {
    const productId = await newProduct(`Gardırop ${stamp}`);
    const assetId = await scan(productId);
    const evidenceId = await upload(productId, assetId);

    const result = await runner.runOnce();
    expect(result).toMatchObject({ gate: 'ON', enrolled: 1, claimed: 1, outcomes: ['done'] });
    const [row] = await rows(assetId);
    expect(row).toMatchObject({
      status: 'DONE', trigger: 'AUTO', rootAssetId: assetId, evidenceId, attempts: 1, promptVersion: 'judge-v1', operationId: `judge-${row!.id}`,
      score: 64, layout: 70, detail: 60, materials: 58, model: 'claude-opus-5-5', aiCallId: 'call-1', leaseToken: null, leaseUntil: null, skipReason: null,
    });
    expect(row!.inputsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row!.advice).toEqual([{ code: 'RESHOOT_CLEAR_SURROUNDINGS', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }]);
    expect(row!.finishedAt).not.toBeNull();

    // The call: the vendor's own judge lease, 3 frames and 6 renders, the product's facts in mm.
    const request = calls.at(-1)!;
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

    // One AUTO row per (asset, set, prompt): the next run enrols nothing and calls nothing.
    const before = ai.generate.mock.calls.length;
    expect(await runner.runOnce()).toMatchObject({ enrolled: 0, claimed: 0 });
    expect(ai.generate.mock.calls.length).toBe(before);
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
    expect(await runner.runOnce()).toMatchObject({ outcomes: ['done'] });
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
    expect((await runner.runOnce()).enrolled).toBe(0);
    expect(await rows(rootId)).toHaveLength(0);
    // The child comes into review with its before (the root's) and after renders: it alone is enrolled and judged.
    await t.prisma.asset3D.update({
      where: { id: childId },
      data: { status: 'ADMIN_REVIEW', repairMetadata: { schemaVersion: 1, state: 'COMPLETED', before: manifest(rootId, 'before'), after: manifest(childId, 'after') } },
    });
    expect(await runner.runOnce()).toMatchObject({ enrolled: 1, outcomes: ['done'] });
    expect(await rows(rootId)).toHaveLength(0);
    expect((await rows(childId))[0]).toMatchObject({ status: 'DONE', rootAssetId: rootId });
    const labels = calls.at(-1)!.messages[0]!.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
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
    const before = ai.generate.mock.calls.length;
    await runner.runOnce();
    const statuses = (await rows(rootId)).map((row) => [row.trigger, row.status, row.skipReason]);
    expect(statuses).toContainEqual(['ADMIN', 'SKIPPED', 'SUPERSEDED']);
    expect((await rows(child.id))[0]).toMatchObject({ status: 'DONE' });
    // Only the child was sent.
    expect(ai.generate.mock.calls.length - before).toBe(1);
  });

  it('a withdrawn evidence set: the waiting row is SKIPPED/EVIDENCE_GONE and nothing is sent', async () => {
    const productId = await newProduct(`Sandalye ${stamp}`);
    const assetId = await scan(productId);
    const evidenceId = await upload(productId, assetId);
    await t.http().post(`/api/v1/admin/assets/${assetId}/judge`).set(bearer(admin)).expect(201);
    await t.prisma.captureEvidence.update({ where: { id: evidenceId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const before = ai.generate.mock.calls.length;
    await runner.runOnce();
    expect((await rows(assetId)).map((row) => [row.status, row.skipReason])).toEqual([['SKIPPED', 'EVIDENCE_GONE']]);
    expect(ai.generate.mock.calls.length).toBe(before);
  });

  it('a failed call is booked by the table: a refusal is FAILED at once and the admin sees its reason', async () => {
    const productId = await newProduct(`Raf ${stamp}`);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    const { AiError } = await import('../src/ai/ai.errors');
    ai.generate.mockRejectedValueOnce(new AiError('AI_REFUSAL'));
    expect(await runner.runOnce()).toMatchObject({ outcomes: ['failed'] });
    expect(await rows(assetId)).toEqual([expect.objectContaining({ status: 'FAILED', failureCode: 'AI_REFUSAL', attempts: 1, leaseToken: null })]);
    const detail = (await t.http().get(`/api/v1/admin/assets/${assetId}`).set(bearer(admin)).expect(200)).body;
    expect(detail.aiReview).toMatchObject({ status: 'FAILED', failureCode: 'AI_REFUSAL', result: null });
    const mine = (await t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(vendor)).expect(200)).body;
    expect(mine.aiReview).toBeNull();
  });

  it('a transient failure is retried once after 15 minutes; a busy lease gives the attempt back', async () => {
    const productId = await newProduct(`Vitrin ${stamp}`);
    const assetId = await scan(productId);
    await upload(productId, assetId);
    const { AiError } = await import('../src/ai/ai.errors');
    ai.generate.mockRejectedValueOnce(new AiError('AI_BUSY'));
    expect(await runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    const busy = (await rows(assetId))[0]!;
    expect(busy).toMatchObject({ status: 'PENDING', attempts: 0, failureCode: 'AI_BUSY', leaseToken: null, leaseUntil: null });
    expect(busy.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 30_000);

    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() - interval '1 second' WHERE asset_id = ${assetId}`;
    ai.generate.mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    expect(await runner.runOnce()).toMatchObject({ outcomes: ['delayed'] });
    const timedOut = (await rows(assetId))[0]!;
    expect(timedOut).toMatchObject({ status: 'PENDING', attempts: 1, failureCode: 'AI_TIMEOUT', leaseToken: null });
    expect(timedOut.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    // Not due yet: nothing is claimed.
    expect(await runner.runOnce()).toMatchObject({ claimed: 0 });

    await t.prisma.$executeRaw`UPDATE capture_judgements SET next_attempt_at = now() - interval '1 second' WHERE asset_id = ${assetId}`;
    expect(await runner.runOnce()).toMatchObject({ outcomes: ['done'] });
    expect((await rows(assetId))[0]).toMatchObject({ status: 'DONE', attempts: 2, failureCode: null, inputsHash: timedOut.inputsHash });
  });

  it('costs show the capture spend per feature; the status page counts judgements waiting over 10 minutes', async () => {
    const costs = (await t.http().get('/api/v1/admin/costs').set(bearer(admin)).expect(200)).body;
    expect(Object.keys(costs.captureLedger.byFeatureMicroUsd).sort()).toEqual(['capture-build', 'capture-judge', 'capture-precheck', 'capture-review']);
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
    await runner.runOnce();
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
});
