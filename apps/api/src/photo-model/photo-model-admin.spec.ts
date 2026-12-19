import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ADMIN_AREA_KEY, adminMayWrite } from '../admin/admin-access';
import { AdminAssetsController } from '../admin/admin-assets.controller';
import type { AuthUser } from '../auth/auth.types';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { AdminRole } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { ReviewObjectError, type StorageService } from '../storage/storage.service';
import type { AuditService } from '../audit/audit.service';
import { AdminAssetPhotoModelController } from './admin-asset-photo-model.controller';
import { acceptedFailsOf, adminChecksOf, adminPhotoModelOf } from './admin-projection';
import { PhotoModelAdminReview } from './photo-model-admin-review';
import type { CorrectionRow, PhotoModelRoundStore, QuestionRow } from './round-store';
import { PHOTO_MODEL_PURGE_GRACE_SECONDS, type PhotoModelRunRow, type PhotoModelRunStore, type PhotoModelVersionRow } from './run-store';
import { photoModelGlbKey, photoModelRenderKey, PHOTO_MODEL_VIEWS } from './storage-keys';
import { turnedDownReasonOf, VENDOR_RUN_REASONS, vendorChecksOf, vendorLimitsOf, vendorRunOf, vendorVersionOf } from './vendor-projection';
import { DEFAULT_CONSENT_POLICY } from '../users/consent';

/**
 * OC-10a part 10: what the admin sees of an accepted photo model (owner answer 3), and who may open its files. The block is
 * built from the run behind the asset only; it carries the check table's machine detail, the acceptance and the rounds.
 */
const RUN = '0198a7c2-1111-7222-8333-444455556666';
const V1 = '0198a7c2-2222-7222-8333-444455556666';
const V2 = '0198a7c2-2223-7222-8333-444455556666';
const ASSET = '0198a7c2-9999-7222-8333-444455556666';
const SHA = 'ab'.repeat(32);
const at = new Date('2026-11-15T10:00:00Z');
const checks = [
  { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', independent: 'partly', calibrated: true, question: true, reshoot: false, detail: { pairs: [{ a: 'seat', b: 'leg_1', depthMm: 22 }] } },
  { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', independent: 'yes', calibrated: false, question: false, reshoot: false, detail: { deltaE: 12.4 } },
  { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { handles: 2 } },
  { code: 'GLB_VALIDATION', layer: 'file', level: 'NOT_CHECKED', independent: 'yes', calibrated: true, question: false, reshoot: false, detail: {} },
];
const acceptance = { schemaVersion: 1, acceptedById: 'u1', at: at.toISOString(), fails: [{ code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' }], comparedLayers: ['detail'] };
const runRow = (over: Partial<PhotoModelRunRow> = {}): PhotoModelRunRow => ({
  id: RUN, productId: 'p1', vendorId: 'v1', evidenceId: 'e1', scanAssetId: null, status: 'ACCEPTED', step: 'READY', failureCode: null, roundOrigin: null, roundLayer: null,
  roundId: null, roundsUsed: 1, resumeAt: null, purgeDueAt: new Date('2026-12-10T00:00:00Z'), purgedAt: null, createdAt: at, finishedAt: null, ...over,
});
const versionRow = (n: number, over: Partial<PhotoModelVersionRow> = {}): PhotoModelVersionRow => ({
  id: n === 1 ? V1 : V2, runId: RUN, n, roundId: `round-${n}`, parentVersionId: n === 1 ? null : V1, origin: n === 1 ? 'FIRST' : 'CORRECTION', layer: n === 1 ? null : 'PARTS',
  status: 'READY', failureCode: null, checks, frameCount: 3, glbKey: photoModelGlbKey(RUN, n, SHA),
  renders: PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(RUN, n, SHA, view), bytes: 10 })), assetId: null, acceptedAt: null, acceptedById: null,
  acceptance: null, createdAt: at, renderedAt: at, filesPurged: false, ...over,
});
const accepted = () => versionRow(2, { assetId: ASSET, acceptedAt: at, acceptedById: 'u1', acceptance });
const correction: CorrectionRow = {
  id: 'c1', runId: RUN, roundId: 'round-2', baseVersionId: V1, position: 0, layer: 'PARTS', text: 'Minder havada duruyor', photo: { index: 1, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } },
  render: null, counts: { CUSHIONS: 1 }, createdById: 'u1', createdAt: at,
};
const answered: QuestionRow = {
  id: 'q1', runId: RUN, versionId: V1, position: 0, source: 'MODEL', code: 'MODEL_LEG_COUNT', params: { n: 4 }, kind: 'COUNT', options: [], photoIndex: null, text: 'Kaç ayak var?',
  status: 'ANSWERED', answer: { count: 3 }, answeredAt: at, answeredById: 'u1', answerRoundId: 'round-a', createdAt: at,
};
const block = (over: { run?: Partial<PhotoModelRunRow>; versions?: PhotoModelVersionRow[]; canViewFiles?: boolean } = {}) => adminPhotoModelOf({
  assetId: ASSET, run: runRow(over.run), acceptedVersionId: V2, versions: over.versions ?? [versionRow(1), accepted()], corrections: [correction], questions: [answered],
  filesDueAt: new Date('2026-12-01T00:00:00Z'), canViewFiles: over.canViewFiles ?? true,
});

describe('OC-10a part 10: the admin\'s photo-model block', () => {
  it('the accepted version with its whole check table (machine detail included), its flags, the acceptance, its renders and GLB as admin routes', () => {
    const view = block()!;
    expect(view.acceptedVersion).toMatchObject({ id: V2, n: 2, parentVersionId: V1, acceptedById: 'u1', acceptance, uncheckedLayers: ['detail'] });
    expect(view.acceptedVersion.checks[0]).toEqual({ ...checks[0], independent: 'partly', calibrated: true });
    // The build-time "not validated yet" row of a rendered version reads OK, as the vendor sees it.
    expect(view.acceptedVersion.checks[3]).toMatchObject({ code: 'GLB_VALIDATION', level: 'OK' });
    expect(view.acceptedVersion.flags.map((row) => [row.code, row.level])).toEqual([['PARTS_INTERSECT', 'FAIL'], ['COLOUR_DIFFERS', 'FLAG']]);
    expect(view.acceptedVersion.renders.map((render) => render.view)).toEqual([...PHOTO_MODEL_VIEWS]);
    expect(view.acceptedVersion.renders[0]!.path).toBe(`/api/v1/admin/assets/${ASSET}/photo-model/renders/${PHOTO_MODEL_VIEWS[0]}`);
    expect(view.acceptedVersion.glbPath).toBe(`/api/v1/admin/assets/${ASSET}/photo-model/glb`);
  });

  it('every version with its parent, every round with the vendor\'s sentences, marks, counts and answers, every question with its answer', () => {
    const view = block()!;
    expect(view.versions.map((version) => [version.n, version.parentVersionId, version.assetId])).toEqual([[2, V1, ASSET], [1, null, null]]);
    expect(view.rounds).toEqual([
      expect.objectContaining({ id: 'round-2', origin: 'CORRECTION', state: 'DONE', versionId: V2, points: [{ text: 'Minder havada duruyor', photo: correction.photo, render: null, counts: { CUSHIONS: 1 } }] }),
      expect.objectContaining({ id: 'round-a', origin: 'ANSWER', answers: [{ questionId: 'q1', code: 'MODEL_LEG_COUNT', kind: 'COUNT', answer: { count: 3 }, text: 'Kaç ayak var?' }] }),
    ]);
    expect(view.questions).toEqual([expect.objectContaining({ id: 'q1', text: 'Kaç ayak var?', status: 'ANSWERED', answer: { count: 3 }, params: { n: 4 } })]);
  });

  it('the date the renders are deleted, the purge grace, and after the purge no paths (the asset\'s own copy stays)', () => {
    expect(block()!.run).toMatchObject({ filesDeleteAt: '2026-12-01T00:00:00.000Z', purgeGraceSeconds: PHOTO_MODEL_PURGE_GRACE_SECONDS, filesPurged: false });
    const purged = block({ run: { status: 'EXPIRED', failureCode: 'EVIDENCE_GONE', purgedAt: at, finishedAt: at }, versions: [versionRow(1, { filesPurged: true }), { ...accepted(), filesPurged: true }] })!;
    expect(purged.run.filesPurged).toBe(true);
    expect(purged.acceptedVersion.renders).toEqual([]);
    expect(purged.acceptedVersion.glbPath).toBeNull();
    // The texts and the checks stay.
    expect(purged.acceptedVersion.checks).toHaveLength(4);
    expect(purged.rounds).toHaveLength(2);
  });

  it('says plainly that there is no AI note in this slice; carries no score, draft, build report, key or photo', () => {
    const view = block()!;
    expect(view.aiNote).toEqual({ state: 'NONE', reason: 'NOT_IN_THIS_SLICE' });
    const text = JSON.stringify(view);
    expect(text).not.toMatch(/"score"|draft|buildReport|build_report|review\/photo-model|[0-9a-f]{64}|evidence\//);
  });

  it('null when the accepted version is not among the run\'s versions', () => {
    expect(adminPhotoModelOf({ assetId: ASSET, run: runRow(), acceptedVersionId: 'nope', versions: [versionRow(1)], corrections: [], questions: [], filesDueAt: null, canViewFiles: true })).toBeNull();
  });

  it('rule 12: the vendor\'s projection of the same run carries none of it (no detail, no acceptance, no asset, no flags list)', () => {
    const vendor = vendorRunOf('p1', runRow(), [versionRow(1), accepted()], [], { corrections: [correction], answered: [answered] });
    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { keys.push(key); walk(inner); }
    };
    walk(vendor);
    for (const word of ['detail', 'acceptance', 'acceptedById', 'assetId', 'independent', 'calibrated', 'flags', 'score', 'aiNote']) expect(keys).not.toContain(word);
    expect(JSON.stringify(vendor)).not.toMatch(/leg_1|seat|deltaE|depthMm|PRODUCT_IS_LIKE_THIS|u1/);
  });

  it('adminChecksOf skips rows a vendor would not see either (unknown level, malformed code) and keeps the two readings aligned', () => {
    const rows = adminChecksOf([{ code: 'x y', layer: 'a', level: 'FAIL' }, { code: 'A', layer: 'b', level: 'MAYBE' }, ...checks.slice(0, 1)]);
    expect(rows.map((row) => row.code)).toEqual(['PARTS_INTERSECT']);
    expect(rows[0]!.detail).toEqual(checks[0]!.detail);
  });

  it('a check row carries the vendor\'s closed reason and sources, on exactly the rows the vendor\'s does, beside the raw detail', () => {
    const table = [
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { frameLayer: 'BAR_TOO_THICK', ranAs: 'PARTS' } },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { frameLayer: 'toString' } },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', question: false, reshoot: false, detail: { outcome: 'MEASURED' } },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 2 }] } },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, detail: { count: 1, counted: [] } },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', question: false, reshoot: false, detail: { count: 0, frameBars: { before: 6, after: 4, drafted: true } } },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'OK', question: false, reshoot: false, detail: { count: 0 } },
    ];
    const admin = adminChecksOf(table);
    const vendor = vendorChecksOf(table);
    expect(admin.map((row) => [row.code, row.level, row.reason, row.sources])).toEqual([
      ['FRAME_UNMEASURED', 'NOT_CHECKED', 'NOT_THIN_FRAME', undefined], ['FRAME_UNMEASURED', 'NOT_CHECKED', 'NOT_MEASURED', undefined], ['FRAME_UNMEASURED', 'OK', undefined, undefined],
      ['COUNT_DIFFERS', 'FAIL', undefined, ['SCAN']], ['COUNT_DIFFERS', 'FAIL', undefined, []], ['PARTS_REMOVED', 'FLAG', undefined, ['FRAME_BARS_DRAFTED']], ['PARTS_REMOVED', 'OK', undefined, undefined],
    ]);
    // One implementation: the same keys present, with the same values, as on the vendor's rows; the admin keeps its detail.
    admin.forEach((row, index) => {
      expect('reason' in row).toBe('reason' in vendor[index]!);
      expect('sources' in row).toBe('sources' in vendor[index]!);
      expect(row.reason).toEqual(vendor[index]!.reason);
      expect(row.sources).toEqual(vendor[index]!.sources);
      expect(row.detail).toEqual(table[index]!.detail);
    });
    expect(admin[0]).toMatchObject({ independent: 'no', calibrated: true, detail: { frameLayer: 'BAR_TOO_THICK', ranAs: 'PARTS' } });
  });

  it('a version of layer FRAME, of any status, carries the vendor\'s ranAs; no other version does', () => {
    const asParts = [{ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { frameLayer: 'NO_SCAN', ranAs: 'PARTS' } }];
    const frameAccepted = { ...accepted(), layer: 'FRAME' as const, checks: asParts };
    const failed = versionRow(3, { id: '0198a7c2-2224-7222-8333-444455556666', roundId: 'round-3', layer: 'FRAME', status: 'FAILED', failureCode: 'RENDER_FAILED', frameRanAs: 'PARTS', checks: [] });
    const view = block({ versions: [versionRow(1), frameAccepted, failed] })!;
    expect(view.acceptedVersion.ranAs).toBe('PARTS');
    expect(view.versions.map((version) => [version.n, version.ranAs])).toEqual([[3, 'PARTS'], [2, 'PARTS'], [1, undefined]]);
    expect(view.versions.find((version) => version.n === 1)).not.toHaveProperty('ranAs');
    const asFrame = block({ versions: [versionRow(1), { ...accepted(), layer: 'FRAME', checks }] })!;
    expect(asFrame.acceptedVersion.ranAs).toBe('FRAME');
    expect(block()!.acceptedVersion).not.toHaveProperty('ranAs');
    // The rounds are the vendor's, so a FRAME round says how it ran there too.
    expect(view.rounds.find((round) => round.id === 'round-3')).toMatchObject({ state: 'FAILED', ranAs: 'PARTS' });
  });
});

describe('OC-17 part A5 review (3): the admin sees a forced revision\'s unnamed drift', () => {
  it('a version row flagged unnamedDrift shows the flag in the admin\'s version view; others carry no such key; the vendor view never does', () => {
    const flagged = versionRow(3, { id: '0198a7c2-2225-7222-8333-444455556666', roundId: 'round-3', origin: 'CORRECTION', layer: 'PARTS', unnamedDrift: true });
    const view = block({ versions: [versionRow(1), accepted(), flagged] })!;
    expect(view.versions.find((version) => version.n === 3)).toMatchObject({ unnamedDrift: true });
    expect(view.versions.find((version) => version.n === 1)).not.toHaveProperty('unnamedDrift');
    expect(JSON.stringify(vendorVersionOf('p1', flagged, true, 0))).not.toContain('unnamedDrift');
  });
});

describe('OC-10a part 10: PhotoModelAdminReview', () => {
  const stores = (over: { found?: { run: PhotoModelRunRow; versionId: string } | null; versions?: PhotoModelVersionRow[] } = {}) => {
    const runs = {
      photoSetOfAcceptedAsset: vi.fn(async () => 'e1'),
      readyAfterRejection: vi.fn(async () => RUN),
      runOfAcceptedAsset: vi.fn(async () => (over.found === undefined ? { run: runRow(), versionId: V2 } : over.found)),
      versionsOfRunUnscoped: vi.fn(async () => over.versions ?? [versionRow(1), accepted()]),
      filesDueAt: vi.fn(async () => new Date('2026-12-01T00:00:00Z')),
    };
    const rounds = { correctionsOfRunUnscoped: vi.fn(async () => [correction]), questionsOfRunUnscoped: vi.fn(async () => [answered]) };
    const getPhotoModelObject = vi.fn(async (key: string) => (key.endsWith('.glb') ? { data: Buffer.from('glTF'), contentType: 'model/gltf-binary' } : { data: Buffer.from('png'), contentType: 'image/png' }));
    const review = new PhotoModelAdminReview(runs as unknown as PhotoModelRunStore, rounds as unknown as PhotoModelRoundStore, { getPhotoModelObject } as unknown as StorageService);
    return { review, runs, rounds, getPhotoModelObject };
  };
  const tx = {} as never;

  it('only an asset of tier TIER3_PHOTO_MODEL reaches a run; a scan, a team or a parametric model reads nothing', async () => {
    for (const tier of ['TIER3_VENDOR_SCAN', 'TIER1_TEAM', 'TIER2_PARAMETRIC']) {
      const f = stores();
      expect(await f.review.photoSetForApproval(tx, { id: ASSET, tier, repairSourceAssetId: null })).toBeNull();
      expect(await f.review.afterRejection(tx, { id: ASSET, tier })).toBeNull();
      expect(await f.review.detail({ id: ASSET, tier }, true)).toBeNull();
      for (const fn of [...Object.values(f.runs), ...Object.values(f.rounds)]) expect(fn).not.toHaveBeenCalled();
    }
    const f = stores();
    expect(await f.review.photoSetForApproval(tx, { id: ASSET, tier: 'TIER3_PHOTO_MODEL', repairSourceAssetId: null })).toBe('e1');
    expect(f.runs.photoSetOfAcceptedAsset).toHaveBeenCalledWith(ASSET, tx);
    expect(await f.review.afterRejection(tx, { id: ASSET, tier: 'TIER3_PHOTO_MODEL' })).toBe(RUN);
    expect(f.runs.readyAfterRejection).toHaveBeenCalledWith(ASSET, tx);
  });

  it('the detail reaches the run only through the asset (runOfAcceptedAsset); an asset no version names has no block', async () => {
    const f = stores();
    const view = await f.review.detail({ id: ASSET, tier: 'TIER3_PHOTO_MODEL' }, false);
    expect(f.runs.runOfAcceptedAsset).toHaveBeenCalledWith(ASSET);
    expect(f.runs.versionsOfRunUnscoped).toHaveBeenCalledWith(RUN);
    expect(view).toMatchObject({ canViewFiles: false, acceptedVersion: { id: V2 } });
    expect(await stores({ found: null }).review.detail({ id: ASSET, tier: 'TIER3_PHOTO_MODEL' }, true)).toBeNull();
  });

  it('a file: the accepted version\'s own key, bound to its run and number; 404 when purged, not READY, an unknown view, nothing accepted; 503 when storage cannot answer', async () => {
    const f = stores();
    await f.review.readFile(ASSET, { render: 'front' });
    expect(f.getPhotoModelObject).toHaveBeenCalledWith(photoModelRenderKey(RUN, 2, SHA, 'front'), { runId: RUN, n: 2 });
    await f.review.readFile(ASSET, 'glb');
    expect(f.getPhotoModelObject).toHaveBeenLastCalledWith(photoModelGlbKey(RUN, 2, SHA), { runId: RUN, n: 2 });
    for (const failing of [
      stores({ found: null }), stores({ found: { run: runRow({ purgedAt: at, status: 'EXPIRED' }), versionId: V2 } }),
      stores({ versions: [{ ...accepted(), filesPurged: true }] }), stores({ versions: [{ ...accepted(), renders: [] }] }),
    ]) {
      await expect(failing.review.readFile(ASSET, { render: 'front' })).rejects.toBeInstanceOf(NotFoundException);
      expect(failing.getPhotoModelObject).not.toHaveBeenCalled();
    }
    const down = stores();
    down.getPhotoModelObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_STORAGE_UNAVAILABLE'); });
    await expect(down.review.readFile(ASSET, 'glb')).rejects.toBeInstanceOf(ServiceUnavailableException);
    down.getPhotoModelObject.mockImplementationOnce(async () => { throw new ReviewObjectError('REVIEW_OBJECT_MISSING'); });
    await expect(down.review.readFile(ASSET, 'glb')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OC-10a review: the admin\'s gates on a photo model (M1, M3) and its own record (minor 1)', () => {
  const facts = (over: Record<string, unknown> = {}) => ({
    acceptId: 'a', runId: RUN, evidenceId: 'e1', linked: true, runLive: true, setLive: true, uploaderId: 'u-up', acceptedById: 'u-acc', otherOnItsWay: false,
    consentsHold: true, ...over,
  });
  /** `decisions` answers the calls in turn (the last one repeats): the read before the consent locks, then the one under them. */
  const review = (decision: unknown, ...later: unknown[]) => {
    const answers = [decision, ...later];
    let call = 0;
    const decisionFacts = vi.fn(async (..._args: unknown[]) => { order.push(`facts:${call}`); return answers[Math.min(call++, answers.length - 1)]; });
    const instance = new PhotoModelAdminReview({} as PhotoModelRunStore, {} as PhotoModelRoundStore, {} as StorageService, { decisionFacts } as never, DEFAULT_CONSENT_POLICY);
    return Object.assign(instance, { decisionFacts });
  };
  const order: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => { order.push(strings.join('?').includes('FROM products') ? 'lock:product' : 'query'); return [{ kind: 'OBJECT' }]; }),
    $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => { order.push(`lock:${String(values[0])}`); return 1; }),
  } as never;
  const photoAsset = { id: ASSET, tier: 'TIER3_PHOTO_MODEL', productId: 'p1' };

  it('approval: refused with PHOTO_MODEL_NOT_LINKED when no accept made it or its version names another asset; else the set and who must hold a consent', async () => {
    for (const decision of [null, facts({ linked: false })]) {
      await expect(review(decision).approvalFacts(tx, ASSET)).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_NOT_LINKED' } });
    }
    const linked = review(facts());
    expect(await linked.approvalFacts(tx, ASSET)).toEqual({ evidenceId: 'e1', consentHolders: ['u-up', 'u-acc'], setLive: true, runId: RUN, acceptId: 'a' });
    // Review of 82ad7418: the run row is locked (the third argument) in the approve's transaction.
    expect(linked.decisionFacts).toHaveBeenCalledWith(ASSET, tx, true);
    expect((await review(facts({ uploaderId: null })).approvalFacts(tx, ASSET)).setLive).toBe(false);
  });

  it('retry: only linked, with a live run and set, and nothing else of the run on its way; other tiers are not asked', async () => {
    await expect(review(facts()).assertRetryable(tx, photoAsset)).resolves.toBeUndefined();
    for (const over of [{ linked: false }, { runLive: false }, { setLive: false }, { otherOnItsWay: true }]) {
      await expect(review(facts(over)).assertRetryable(tx, photoAsset), JSON.stringify(over)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
      expect(await review(facts(over)).retryable(ASSET)).toBe(false);
    }
    await expect(review(null).assertRetryable(tx, { ...photoAsset, tier: 'TIER3_VENDOR_SCAN' })).resolves.toBeUndefined();
    expect(await review(facts()).retryable(ASSET)).toBe(true);
  });

  it('review of 82ad7418 (m2): the retry takes the product lock, the run row, the consent locks of uploader and accepter (id order), then reads the facts and both grants again', async () => {
    order.length = 0;
    const r = review(facts());
    await r.assertRetryable(tx, photoAsset);
    expect(order).toEqual(['lock:product', 'facts:0', 'lock:consent:u-acc', 'lock:consent:u-up', 'facts:1']);
    expect(r.decisionFacts).toHaveBeenNthCalledWith(1, ASSET, tx, true);
    expect(r.decisionFacts).toHaveBeenNthCalledWith(2, ASSET, tx, false, 2);
    // Live before the locks, gone under them (the accepting user withdrew meanwhile; the set does not expire for that): refused.
    for (const gone of [{ consentsHold: false }, { setLive: false }, { linked: false }]) {
      await expect(review(facts(), facts(gone)).assertRetryable(tx, photoAsset), JSON.stringify(gone)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
    }
    // The costs page's flag reads the grants too.
    expect(await review(facts({ consentsHold: false })).retryable(ASSET)).toBe(false);
    // Without the policy (a hand-built review) nothing is retryable: it fails closed.
    const bare = new PhotoModelAdminReview({} as PhotoModelRunStore, {} as PhotoModelRoundStore, {} as StorageService, { decisionFacts: vi.fn(async () => facts()) } as never);
    await expect(bare.assertRetryable(tx, photoAsset)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
    expect(await bare.retryable(ASSET)).toBe(false);
  });

  it('minor 1: an asset the version no longer names keeps ITS acceptance in the block, and says it is not linked', () => {
    const own = { schemaVersion: 1, acceptedById: 'u0', fails: [{ code: 'PARTS_INTERSECT', by: 'CONFIRMED' }], comparedLayers: [] };
    const view = adminPhotoModelOf({
      assetId: 'old-asset', run: runRow(), acceptedVersionId: V2, versions: [versionRow(1), accepted()], corrections: [], questions: [], filesDueAt: null, canViewFiles: true,
      accept: { linked: false, acceptance: own, acceptedById: 'u0' },
    })!;
    expect(view.acceptedVersion).toMatchObject({ linked: false, acceptance: own, acceptedById: 'u0' });
  });

  it('coordinator\'s item: the block lists each accepted FAIL with the statement stored for it (ACCEPTED_AS_IS for a fault of ours), checked entry by entry', () => {
    const own = {
      schemaVersion: 1, fails: [
        { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' }, { code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' },
        { code: 'PART_FLOATS', by: 'ANSWERED', questionId: 'q1' }, { code: 'X', by: 'CONFIRMED', statement: 'SOMETHING_ELSE' }, { code: 'bad code', by: 'CONFIRMED' }, 'junk',
      ],
    };
    const view = adminPhotoModelOf({
      assetId: 'old-asset', run: runRow(), acceptedVersionId: V2, versions: [versionRow(1), accepted()], corrections: [], questions: [], filesDueAt: null, canViewFiles: true,
      accept: { linked: true, acceptance: own, acceptedById: 'u0' },
    })!;
    expect(view.acceptedVersion.acceptedFails).toEqual([
      { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS', questionId: null },
      { code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS', questionId: null },
      { code: 'PART_FLOATS', by: 'ANSWERED', statement: null, questionId: 'q1' },
      // An unknown word is never shown as a known statement.
      { code: 'X', by: 'CONFIRMED', statement: null, questionId: null },
    ]);
    expect(acceptedFailsOf(null)).toEqual([]);
    expect(acceptedFailsOf({ fails: 'x' })).toEqual([]);
  });

  it('review of 82ad7418 (P1, P2): `canCorrect` is false while the model is in review or approved; an approved model\'s live run cannot be cancelled', () => {
    const ready = [versionRow(1)];
    // The fixture run's files are due for purge on 2026-12-10; read the caps at the fixture's own time, not the clock's,
    // or the run counts as purged once that day has passed and `canCorrect` is false for that reason alone.
    const base = { roundsLeft: 3, start: { ok: true } as never, spendUsedUp: false, run: runRow({ status: 'ACCEPTED' }), versions: ready, now: at };
    expect(vendorLimitsOf(base).canCorrect).toBe(true);
    expect(vendorLimitsOf({ ...base, inReview: true }).canCorrect).toBe(false);
    expect(vendorLimitsOf({ ...base, approved: true }).canCorrect).toBe(false);
    const run = runRow({ status: 'ACCEPTED' });
    expect(vendorRunOf('p1', run, ready, [], { corrections: [], answered: [], inReview: false, acceptedModelStatus: 'VALIDATED' }).canCancel).toBe(false);
    expect(vendorRunOf('p1', run, ready, [], { corrections: [], answered: [], inReview: true, acceptedModelStatus: 'ADMIN_REVIEW' }).canCancel).toBe(false);
    expect(vendorRunOf('p1', run, ready, [], { corrections: [], answered: [], inReview: false, acceptedModelStatus: 'REJECTED' }).canCancel).toBe(true);
  });

  it('rule 23 (a): a turned-down model reads its cause (team, file checks, photos or consent gone); MODEL_TURNED_DOWN when the cause is not known', () => {
    const ready = [versionRow(1)];
    const history = { corrections: [], answered: [], inReview: false, acceptedModelStatus: 'REJECTED' };
    for (const status of ['READY', 'ACCEPTED'] as const) {
      const run = runRow({ status });
      expect(vendorRunOf('p1', run, ready, [], { ...history, acceptedModelTurnedDownBy: 'TEAM' })).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN_BY_TEAM' });
      expect(vendorRunOf('p1', run, ready, [], { ...history, acceptedModelTurnedDownBy: 'CHECKS' })).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN_BY_CHECKS' });
      expect(vendorRunOf('p1', run, ready, [], { ...history, acceptedModelTurnedDownBy: 'CONSENT_GONE' })).toMatchObject({ status: 'READY', reason: 'MODEL_TURNED_DOWN_CONSENT_GONE' });
      expect(vendorRunOf('p1', run, ready, [], { ...history, acceptedModelTurnedDownBy: null }).reason).toBe('MODEL_TURNED_DOWN');
      expect(vendorRunOf('p1', run, ready, [], history).reason).toBe('MODEL_TURNED_DOWN');
    }
    // The cause says nothing unless the model is REJECTED: a model in review, approved or not processed reads as before.
    const run = runRow({ status: 'ACCEPTED' });
    expect(vendorRunOf('p1', run, ready, [], { ...history, acceptedModelStatus: 'FAILED', acceptedModelTurnedDownBy: 'TEAM' }).reason).toBe('MODEL_NOT_PROCESSED');
    expect(vendorRunOf('p1', run, ready, [], { ...history, inReview: true, acceptedModelStatus: 'ADMIN_REVIEW', acceptedModelTurnedDownBy: 'TEAM' }).reason).toBeNull();
    // A stored code (a later round's failure) still comes first.
    expect(vendorRunOf('p1', runRow({ status: 'READY', failureCode: 'RENDER_FAILED' }), ready, [], { ...history, acceptedModelTurnedDownBy: 'TEAM' }).reason).toBe('COULD_NOT_RENDER');
    expect(turnedDownReasonOf(undefined)).toBe('MODEL_TURNED_DOWN');
    for (const reason of ['MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE', 'MODEL_TURNED_DOWN'] as const) expect(VENDOR_RUN_REASONS).toContain(reason);
  });

  it('a failed round never reads the run\'s END code as its reason (an approval, the photos\' end)', () => {
    const failedRound: CorrectionRow = { ...correction, roundId: 'round-x', createdAt: new Date(at.getTime() + 60_000) };
    for (const code of ['MODEL_APPROVED', 'EVIDENCE_GONE']) {
      const view = vendorRunOf('p1', runRow({ status: 'EXPIRED', failureCode: code, finishedAt: at }), [versionRow(1)], [], { corrections: [failedRound], answered: [] });
      expect(view.rounds.find((round) => round.id === 'round-x')).toMatchObject({ state: 'FAILED', reason: null });
    }
    // The run's own reason after an approval is the closed word MODEL_APPROVED (minor 3).
    expect(vendorRunOf('p1', runRow({ status: 'EXPIRED', failureCode: 'MODEL_APPROVED', finishedAt: at }), [versionRow(1)], []).reason).toBe('MODEL_APPROVED');
  });
});

describe('OC-10a part 10: the admin\'s file routes and the detail', () => {
  const admin = (adminRole: AdminRole) => ({ id: 'a1', role: 'ADMIN', adminRole }) as unknown as AuthUser;
  const res = () => {
    const headers: Record<string, unknown> = {};
    return { headers, removeHeader: vi.fn(), setHeader: (name: string, value: unknown) => { headers[name] = value; }, end: vi.fn(), statusCode: 0 };
  };

  it('catalog admins; the files only for the roles that may decide on models (the scan photos\' rule), checked by the GET itself', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminAssetPhotoModelController)).toEqual(['ADMIN']);
    expect(Reflect.getMetadata(ADMIN_AREA_KEY, AdminAssetPhotoModelController)).toEqual(['catalog']);
    const readFile = vi.fn(async (_id: string, file: unknown) => (file === 'glb' ? { data: Buffer.from('glTF'), contentType: 'model/gltf-binary' } : { data: Buffer.from('png'), contentType: 'image/png' }));
    const controller = new AdminAssetPhotoModelController({ readFile } as unknown as PhotoModelAdminReview);
    for (const role of [AdminRole.ANALYST, AdminRole.CONTENT_EDITOR]) {
      await expect(controller.render(ASSET, 'front', admin(role), res() as never)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(controller.glb(ASSET, admin(role), res() as never)).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(readFile).not.toHaveBeenCalled();
    for (const role of [AdminRole.MODERATOR, AdminRole.VENDOR_OPS, AdminRole.SUPER_ADMIN]) {
      const image = res();
      await controller.render(ASSET, 'front', admin(role), image as never);
      expect(image.headers).toMatchObject({ 'Cache-Control': 'private, no-store', 'Content-Type': 'image/png' });
      const model = res();
      await controller.glb(ASSET, admin(role), model as never);
      expect(model.headers).toMatchObject({ 'Cache-Control': 'private, no-store', 'Content-Type': 'model/gltf-binary' });
    }
    await expect(controller.render(ASSET, 'top-secret', admin(AdminRole.MODERATOR), res() as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the asset detail carries `photoModel` (null for other assets) and tells whether the caller may open the files', async () => {
    const detail = vi.fn(async (_asset: unknown, canViewFiles: boolean) => ({ canViewFiles }));
    const asset = {
      id: ASSET, productId: 'p1', tier: 'TIER3_PHOTO_MODEL', boundsWidth: 1, boundsDepth: 1, boundsHeight: 1, glbObjectKey: null, rawObjectKey: 'raw', glbUrl: null, mobileGlbUrl: null,
      product: { id: 'p1', kind: 'OBJECT', name: 'Koltuk', slug: 'k', width: 1, depth: 1, height: 1, anchorType: 'FLOOR', fixtureType: null, vendor: { id: 'v1', companyName: 'V' } },
    };
    const prisma = {
      asset3D: { findUnique: vi.fn(async () => asset), findMany: vi.fn(async () => []) },
      modelRequest: { findUnique: vi.fn(async () => null) },
    } as unknown as PrismaService;
    const controller = new AdminAssetsController(prisma, {} as AuditService, { presignGet: vi.fn(), presignReviewGet: vi.fn() } as unknown as StorageService, undefined, undefined, { detail } as unknown as PhotoModelAdminReview);
    expect((await controller.detail(ASSET, admin(AdminRole.ANALYST))).photoModel).toEqual({ canViewFiles: false });
    expect((await controller.detail(ASSET, admin(AdminRole.VENDOR_OPS))).photoModel).toEqual({ canViewFiles: true });
    expect(detail).toHaveBeenCalledWith(expect.objectContaining({ id: ASSET, tier: 'TIER3_PHOTO_MODEL' }), true);
    expect(adminMayWrite(AdminRole.ANALYST, ['catalog'])).toBe(false);
  });
});
