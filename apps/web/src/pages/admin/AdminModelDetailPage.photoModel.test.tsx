// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { toErrorText } from '../../lib/errorText';
import { testI18n } from '../../test-i18n';
import { AdminModelDetailPage } from './AdminModelDetailPage';
import { adminPhotoModelFilePath, adminPhotoModelOf } from './model/photoModelAdmin';

/**
 * OC-10a part 10 on the admin model detail: the photo-model card of a TIER3_PHOTO_MODEL version. It decides nothing (OC-00
 * rule 11): the decision bar is the same DOM whatever the card holds, nothing is prefilled, and no number reads as a score.
 */
const mocks = vi.hoisted(() => ({ asset: {} as Record<string, unknown>, apiBlob: vi.fn(), loads: [] as string[] }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: vi.fn(), apiBlob: mocks.apiBlob }));
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<Record<string, unknown>>()), useMutation: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: () => ({ data: mocks.asset, isPending: false, isError: false, isRefetching: false, refetch: vi.fn() }),
  useAssetDecision: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }),
}));
vi.mock('../../admin/judge.api', () => ({ useRejudge: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }) }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: A }) }));
vi.mock('../../admin/components/AdminPage', () => ({ AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: ({ url }: { url: string }) => (mocks.loads.push(url), <div data-canvas data-url={url} />) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = '11111111-1111-4111-8111-111111111111';
const V1 = '55555555-5555-4555-8555-555555555555';
const V2 = '66666666-6666-4666-8666-666666666666';
const PM = en.admin.models.photoModel;
const VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
const base = `/api/v1/admin/assets/${A}/photo-model`;

const photoModel = (extra: Record<string, unknown> = {}, accepted: Record<string, unknown> = {}) => ({
  run: { id: 'run-1', status: 'ACCEPTED', failureCode: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, roundsUsed: 2, filesDeleteAt: '2026-12-15T09:00:00.000Z', purgeGraceSeconds: 1800, filesPurged: false },
  acceptedVersion: {
    id: V2, n: 2, parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS', status: 'READY', failureCode: null, createdAt: '2026-11-15T10:00:00.000Z', renderedAt: null,
    acceptedAt: '2026-11-15T11:00:00.000Z', assetId: A, band: 'GOOD',
    checks: [
      { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, independent: 'partly', calibrated: true, detail: { depthMm: 14.9, parts: ['seat', 'leg_1'], score: 91, costUsd: 0.4 } },
      { code: 'PATTERN_SEAM', layer: 'materials', level: 'FAIL', question: false, reshoot: false, independent: 'yes', calibrated: null, detail: null },
      { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, independent: 'no', calibrated: null, detail: null },
    ],
    uncheckedLayers: ['detail'],
    flags: [],
    acceptance: {
      schemaVersion: 1, acceptedById: 'user-7', at: '2026-11-15T11:00:00.000Z', comparedLayers: ['detail'],
      fails: [{ code: 'PARTS_INTERSECT', by: 'ANSWERED', questionId: 'q1' }, { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' }],
    },
    acceptedById: 'user-7',
    renders: VIEWS.map((view) => ({ view, path: `${base}/renders/${view}` })),
    glbPath: `${base}/glb`,
    ...accepted,
  },
  versions: [
    { id: V2, n: 2, parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS', status: 'READY', createdAt: '2026-11-15T10:00:00.000Z', acceptedAt: '2026-11-15T11:00:00.000Z', assetId: A, band: 'GOOD' },
    { id: V1, n: 1, parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', createdAt: '2026-11-15T09:30:00.000Z', acceptedAt: null, assetId: null, band: 'NEEDS_WORK' },
  ],
  rounds: [{
    id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T09:45:00.000Z', state: 'DONE', reason: null, versionId: V2, versionN: 2,
    points: [{ text: '<img src=x onerror=alert(1)> Üç çubuk halkada birleşiyor.', photo: { index: 1, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }, render: { versionId: V1, view: 'front', rect: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } }, counts: { BARS_AT_MARK: 3 } }],
    answers: [],
  }, {
    id: 'r2', origin: 'ANSWER', layer: null, baseVersionId: V2, createdAt: '2026-11-15T10:30:00.000Z', state: 'DONE', reason: null, versionId: null, versionN: null, points: [],
    answers: [{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: true }, text: null }, { questionId: 'q2', code: 'MODEL_LEGS', kind: 'COUNT', answer: { count: 4 }, text: 'Kaç ayak var?' }],
  }],
  questions: [{ id: 'q1', versionId: V2, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], text: null, params: {}, status: 'ANSWERED', answer: { yes: true }, answeredAt: '2026-11-15T10:30:00.000Z' }],
  aiNote: { state: 'NONE', reason: 'NOT_IN_THIS_SLICE' },
  canViewFiles: true,
  ...extra,
});
const asset = (extra: Record<string, unknown> = {}) => ({
  id: A, productId: 'p', version: 3, tier: 'TIER3_PHOTO_MODEL', status: 'ADMIN_REVIEW', fileSize: 1, triangleCount: 1, createdAt: '2026-11-15T11:00:00.000Z',
  updatedAt: '2026-11-15T11:05:00.000Z', isCurrent: false, boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.8, rejectionReason: null, recessDepth: null, recessShape: null,
  modelRequest: null, comparison: null, versions: [], previewUrl: null, repairReview: undefined,
  product: { id: 'p', name: 'Sandalye', slug: 'sandalye', width: 0.6, depth: 0.5, height: 0.8, anchorType: 'FLOOR', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  aiReview: null,
  aiReviewInfo: { state: 'NONE', reason: 'NOT_A_SCAN', gate: 'ON', failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null },
  photoModel: photoModel(),
  ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
const render = (value: Record<string, unknown>) => {
  mocks.asset = value;
  return act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><AdminModelDetailPage /></MemoryRouter></I18nextProvider>));
};
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const card = () => host.querySelector('[data-testid="photo-model-card"]');
const decisionBar = () => host.querySelector('#a20-note')!.closest('section')!;
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
const blobPaths = () => mocks.apiBlob.mock.calls.map(([path]) => path as string);

beforeAll(async () => {
  i18n = await testI18n('en');
});
const consoleError = vi.spyOn(console, 'error');
beforeEach(() => {
  consoleError.mockClear();
  made = [];
  revoked = [];
  mocks.loads.length = 0;
  mocks.apiBlob.mockReset();
  mocks.apiBlob.mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:admin/${made.length + 1}`), made.at(-1)!)),
    revokeObjectURL: vi.fn((url: string) => void revoked.push(url)),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  expect(consoleError.mock.calls.map((call) => String(call[0]))).toEqual([]);
});

describe('the parser (allow-list)', () => {
  it('file links only of this asset\'s photo model; detail keys that read as a score or a price are dropped; the band is not read', () => {
    expect(adminPhotoModelFilePath(`${base}/renders/front`, A, 'front')).toBe(`/admin/assets/${A}/photo-model/renders/front`);
    expect(adminPhotoModelFilePath(`/api/v1/admin/assets/${V1}/photo-model/renders/front`, A, 'front')).toBeNull();
    expect(adminPhotoModelFilePath('https://evil.test/x.png', A, 'front')).toBeNull();
    expect(adminPhotoModelFilePath(`${base}/glb`, A, 'glb')).toBe(`/admin/assets/${A}/photo-model/glb`);
    const parsed = adminPhotoModelOf(photoModel(), A)!;
    expect(parsed.accepted.checks[0]!.detail).toEqual([{ key: 'depthMm', value: '14.9' }, { key: 'parts', value: 'seat, leg_1' }]);
    expect(JSON.stringify(parsed)).not.toMatch(/GOOD|NEEDS_WORK|score|costUsd|91/);
    expect(adminPhotoModelOf({ run: {} }, A)).toBeNull();
  });
});

describe('PhotoModelCard on the admin model detail', () => {
  it('only for a TIER3_PHOTO_MODEL asset; the scan-photos card stays scan only; a scan has no photo-model card', async () => {
    await render(asset());
    expect(card()).not.toBeNull();
    expect(host.querySelector('[data-testid="evidence-card"]')).toBeNull();
    await render(asset({ tier: 'TIER3_VENDOR_SCAN', photoModel: null }));
    expect(card()).toBeNull();
    expect(host.querySelector('[data-testid="evidence-card"]')).not.toBeNull();
  });

  it('review m7: the tier decides, not the block: a model from photos without its block says so and still offers no "judge again"; a scan with a stray block keeps its own AI card', async () => {
    await render(asset({ photoModel: null }));
    expect(card()).toBeNull();
    expect(host.querySelector('[data-testid="photo-model-missing"]')!.textContent).toBe(PM.missing);
    expect(host.querySelector('[data-testid="ai-note-instead"]')!.textContent).toBe(PM.aiNote);
    expect(button('Judge again')).toBeUndefined();
    await render(asset({ tier: 'TIER3_VENDOR_SCAN' }));
    expect(card()).toBeNull();
    expect(host.querySelector('[data-testid="photo-model-missing"]')).toBeNull();
    expect(host.querySelector('[data-testid="ai-note-instead"]')).toBeNull();
  });

  it('the fixed sentence first; the AI card says there is no AI note for these models (not NOT_A_SCAN) and offers no "judge again"', async () => {
    await render(asset());
    const first = card()!.firstElementChild!;
    expect(first.id).toBe('photo-model-disclaimer');
    expect(first.textContent).toBe(PM.disclaimer);
    expect(card()!.textContent).toContain(PM.aiNote);
    expect(host.querySelector('[data-testid="ai-note-instead"]')!.textContent).toBe(PM.aiNote);
    expect(host.textContent).not.toContain(en.admin.models.ai.info.NONE.NOT_A_SCAN);
    expect(button('Judge again')).toBeUndefined();
    // The tier's label in the report.
    expect(host.textContent).toContain(en.admin.models.tier.TIER3_PHOTO_MODEL);
  });

  it('the renders through the API as blobs, only the view shown; the 3D preview only when opened; every URL revoked on leaving', async () => {
    await render(asset());
    await flush();
    expect(blobPaths()).toEqual([`/admin/assets/${A}/photo-model/renders/front`]);
    const viewer = card()!;
    expect(viewer.querySelectorAll('[role="radio"]')).toHaveLength(6);
    await act(async () => button(PM.view.left)!.click());
    await flush();
    expect(blobPaths()).toContain(`/admin/assets/${A}/photo-model/renders/left`);
    expect(blobPaths().some((path) => path.endsWith('/glb'))).toBe(false);
    await act(async () => button(PM.previewOpen)!.click());
    await flush();
    expect(blobPaths().at(-1)).toBe(`/admin/assets/${A}/photo-model/glb`);
    expect(host.querySelector('[data-canvas]')!.getAttribute('data-url')).toMatch(/^blob:admin\//);
    // A refetch with the same asset loads nothing again.
    const before = mocks.apiBlob.mock.calls.length;
    await render(asset());
    await flush();
    expect(mocks.apiBlob.mock.calls.length).toBe(before);
    act(() => root.unmount());
    expect(new Set(revoked)).toEqual(new Set(made));
    root = createRoot(host);
  });

  it('a read-only role (canViewFiles false): the sentence, and no file is requested', async () => {
    await render(asset({ photoModel: photoModel({ canViewFiles: false }) }));
    await flush();
    expect(host.querySelector('[data-testid="photo-model-role-cannot"]')!.textContent).toBe(PM.roleCannot);
    expect(mocks.apiBlob).not.toHaveBeenCalled();
    expect(button(PM.previewOpen)).toBeUndefined();
  });

  it('the check table with its detail, the accepted FAILs with who cleared them how and when, the ticked layers, versions with parents', async () => {
    await render(asset());
    const row = host.querySelector('[data-check-row="PARTS_INTERSECT"]')!;
    expect(row.textContent).toContain('Failed · Layer: Parts and structure · Independent evidence: partly · Calibrated by measurement');
    expect(row.querySelector('[data-check-detail]')!.textContent).toBe('depthMm14.9partsseat, leg_1');
    const fails = host.querySelector('[data-testid="photo-model-accepted-fails"]')!;
    expect(fails.querySelector('[data-accepted-fail="PARTS_INTERSECT"]')!.textContent).toBe(`PARTS_INTERSECT ${PM.byAnswered.replace('{{answer}}', 'Yes')}`);
    // PATTERN_SEAM is a fault of ours: the satıcı ticked "accept as it is", and the record says so (review of f25b24c6, M2).
    expect(fails.querySelector('[data-accepted-fail="PATTERN_SEAM"]')!.textContent).toBe(`PATTERN_SEAM ${PM.byAcceptedAsIs}`);
    expect(host.querySelector('[data-testid="photo-model-acceptance"]')!.textContent).toContain('Accepted by user: user-7');
    expect(host.querySelector('[data-testid="photo-model-compared-layers"]')!.textContent).toBe(PM.comparedLayers.replace('{{ticked}}', 'Detail'));
    const versions = [...host.querySelectorAll('[data-testid="photo-model-versions"] li')].map((li) => li.textContent);
    expect(versions[0]).toContain('Version 2 · Correction · Parts and structure · Ready · from version 1');
    expect(versions[1]).toContain('Version 1 · First model · Ready');
  });

  it('OC-17 part A5 review (3): a forced revision with unnamed parts changed is flagged in the version list (admin only); other versions say nothing', async () => {
    const flagged = photoModel({
      versions: [
        { id: V2, n: 2, parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS', status: 'READY', createdAt: '2026-11-15T10:00:00.000Z', acceptedAt: '2026-11-15T11:00:00.000Z', assetId: A, band: 'GOOD', unnamedDrift: true },
        { id: V1, n: 1, parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', createdAt: '2026-11-15T09:30:00.000Z', acceptedAt: null, assetId: null, band: 'NEEDS_WORK', unnamedDrift: 'yes' },
      ],
    });
    expect(adminPhotoModelOf(flagged, A)!.versions.map((version) => version.unnamedDrift)).toEqual([true, undefined]);
    await render(asset({ photoModel: flagged }));
    const versions = [...host.querySelectorAll('[data-testid="photo-model-versions"] li')].map((li) => li.textContent);
    expect(versions[0]).toContain(PM.unnamedDrift);
    expect(versions[1]).not.toContain(PM.unnamedDrift);
    expect(tr.admin.models.photoModel.unnamedDrift).toBeTruthy();
  });

  it('OC-00 rule 23 (b): each check row is its code plus the sentence the vendor saw, by the vendor\'s own function, in the admin\'s language; a row without one is the code alone', async () => {
    const VC = en.vendorPhotoModel.version.checks;
    const TC = tr.vendorPhotoModel.version.checks;
    const checks = [
      ...(photoModel().acceptedVersion.checks as Record<string, unknown>[]),
      { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, independent: null, calibrated: null, detail: null },
      { code: 'GLB_VALIDATION', layer: 'file', level: 'OK', question: false, reshoot: false, independent: null, calibrated: null, detail: null },
      { code: 'NEW_CHECK', layer: 'structure', level: 'FAIL', question: false, reshoot: false, independent: null, calibrated: null, detail: null },
      // Part 8's rows.
      // Part 8 review: the admin projection sends the raw detail; the card reads the vendor's sources and reason from it.
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, independent: null, calibrated: null, detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 3 }] } },
      { code: 'FRAME_END_LOOSE', layer: 'frame', level: 'FAIL', question: true, reshoot: false, independent: null, calibrated: null, detail: null },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, independent: null, calibrated: null, detail: { outcome: 'UNMEASURED', frameLayer: 'LANDMARKS_BLOCKED' } },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', question: false, reshoot: false, independent: null, calibrated: null, detail: { count: 0, parts: [], frameBars: { before: 9, after: 7, drafted: true } } },
    ];
    const sentenceOf = (code: string) => host.querySelector(`[data-check-row="${code}"] [data-check-vendor-sentence]`)?.textContent ?? null;
    await render(asset({ photoModel: photoModel({}, { checks }) }));
    // The vendor's version card reads `version.checks.<level>.<code>`: the same text here.
    expect(sentenceOf('PARTS_INTERSECT')).toBe(VC.FAIL.PARTS_INTERSECT);
    expect(sentenceOf('PATTERN_SEAM')).toBe(VC.FAIL.PATTERN_SEAM);
    expect(sentenceOf('DETAIL_UNCHECKED')).toBe(VC.NOT_CHECKED.DETAIL_UNCHECKED);
    expect(sentenceOf('COLOUR_DIFFERS')).toBe(VC.FLAG.COLOUR_DIFFERS);
    expect(sentenceOf('COUNT_DIFFERS')).toBe(VC.source.COUNT_DIFFERS.SCAN);
    expect(sentenceOf('FRAME_END_LOOSE')).toBe(VC.FAIL.FRAME_END_LOOSE);
    // Plan rule 32(f): a stored scan reason (LANDMARKS_BLOCKED) reads "not measured", never a suggestion to scan.
    expect(sentenceOf('FRAME_UNMEASURED')).toBe(VC.reason.FRAME_UNMEASURED.OTHER);
    expect(sentenceOf('PARTS_REMOVED')).toBe(VC.FLAG.PARTS_REMOVED);
    // The code stays the row's first line.
    expect(host.querySelector('[data-check-row="PARTS_INTERSECT"] p')!.textContent).toBe('PARTS_INTERSECT');
    // A pass (the vendor read nothing for it) and a code with no sentence: the code alone, never a key.
    expect(sentenceOf('GLB_VALIDATION')).toBeNull();
    expect(sentenceOf('NEW_CHECK')).toBeNull();
    expect(host.querySelector('[data-check-row="NEW_CHECK"] p')!.textContent).toBe('NEW_CHECK');
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|version\.checks\./);
    // Rule 21: no score, band or cost comes with the sentences.
    expect(card()!.textContent).not.toMatch(/GOOD|NEEDS_WORK|RESHOOT|\b91\b|0\.4|score|cost|puan|maliyet/i);

    // The admin's language: Turkish.
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => { await i18n.changeLanguage('tr'); });
    try {
      await render(asset({ photoModel: photoModel({}, { checks }) }));
      expect(sentenceOf('PARTS_INTERSECT')).toBe(TC.FAIL.PARTS_INTERSECT);
      expect(sentenceOf('DETAIL_UNCHECKED')).toBe(TC.NOT_CHECKED.DETAIL_UNCHECKED);
      expect(sentenceOf('COLOUR_DIFFERS')).toBe(TC.FLAG.COLOUR_DIFFERS);
      expect(sentenceOf('COUNT_DIFFERS')).toBe(TC.source.COUNT_DIFFERS.SCAN);
      expect(sentenceOf('FRAME_UNMEASURED')).toBe(TC.reason.FRAME_UNMEASURED.OTHER);
      expect(sentenceOf('NEW_CHECK')).toBeNull();
      expect(TC.FAIL.PARTS_INTERSECT).not.toBe(VC.FAIL.PARTS_INTERSECT);
    } finally {
      await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it('every round with the satıcı\'s words as plain text, marks, counts and answers (the MODEL question\'s own text)', async () => {
    await render(asset());
    const rounds = host.querySelector('[data-testid="photo-model-rounds"]')!;
    expect(rounds.querySelector('img')).toBeNull();
    expect(rounds.textContent).toContain('<img src=x onerror=alert(1)> Üç çubuk halkada birleşiyor.');
    expect(rounds.textContent).toContain('Mark: on photo 2');
    expect(rounds.textContent).toContain("Mark: on version 1's Front render");
    expect(rounds.textContent).toContain('Bars meeting in the marked region: 3');
    expect(rounds.textContent).toContain('Kaç ayak var? Answer: 4');
    expect(rounds.textContent).toContain('PARTS_INTERSECT Answer: Yes');
  });

  it('the files\' date with the grace as a minimum and the automatic turn-down; "renders deleted" once purged, with no request', async () => {
    await render(asset());
    expect(host.querySelector('[data-testid="photo-model-files-date"]')!.textContent).toMatch(/^The renders and the run's model file are deleted at least 30 minutes after .+\. A model still in review at that date is turned down automatically; decide before then\.$/);
    expect(PM.filesDelete).not.toMatch(/up to|at most/);
    expect(tr.admin.models.photoModel.filesDelete).not.toMatch(/en çok/);
    act(() => root.unmount());
    root = createRoot(host);
    mocks.apiBlob.mockClear();
    await render(asset({ photoModel: photoModel({ run: { ...photoModel().run, filesPurged: true } }, { renders: [], glbPath: null }) }));
    await flush();
    expect(host.querySelector('[data-testid="photo-model-files-date"]')!.textContent).toBe(PM.filesPurged);
    expect(card()!.textContent).toContain(PM.rendersGone);
    expect(mocks.apiBlob).not.toHaveBeenCalled();
  });

  it('no number reads as a score: the band, a score or a cost in the block never reach the page', async () => {
    await render(asset());
    expect(card()!.textContent).not.toMatch(/GOOD|NEEDS_WORK|\b91\b|0\.4|score|cost/i);
  });

  it('an unknown code, status or layer never prints a key', async () => {
    await render(asset({
      photoModel: photoModel({ run: { ...photoModel().run, status: 'SOMETHING_NEW' } }, {
        checks: [{ code: 'NEW_CHECK', layer: 'new_layer', level: 'FLAG', question: false, reshoot: false, independent: 'maybe', calibrated: null, detail: null }],
      }),
    }));
    expect(host.innerHTML).not.toMatch(/admin\.models\.photoModel\./);
    expect(card()!.textContent).toContain('SOMETHING_NEW');
    expect(card()!.textContent).toContain('new_layer');
  });

  it('an unreadable block says so (never silent)', async () => {
    await render(asset({ photoModel: { run: 'x' } }));
    expect(card()!.querySelector('[role="alert"]')!.textContent).toBe(PM.unreadable);
  });

  it('review M2: the stored statement, allow-listed and used as stored: ACCEPTED_AS_IS has its own sentence, PRODUCT_IS_LIKE_THIS reads "the product is like this", anything else neutrally; derived only when none is stored', async () => {
    const fails = [
      { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' },
      { code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' },
      { code: 'DETAIL_UNCHECKED', by: 'CONFIRMED', statement: '<b>SOMETHING_ELSE</b>' },
    ];
    await render(asset({ photoModel: photoModel({}, { acceptance: { ...photoModel().acceptedVersion.acceptance, fails } }) }));
    const line = (code: string) => host.querySelector(`[data-accepted-fail="${code}"]`)!.textContent;
    expect(line('PATTERN_SEAM')).toBe(`PATTERN_SEAM ${PM.byAcceptedAsIs}`);
    expect(line('PARTS_INTERSECT')).toBe(`PARTS_INTERSECT ${PM.byConfirmed}`);
    expect(line('DETAIL_UNCHECKED')).toBe(`DETAIL_UNCHECKED ${PM.byConfirmedOther}`);
    expect(card()!.textContent).not.toContain('SOMETHING_ELSE');
    // The block's own checked list (`acceptedFails`) is read before the record's when the API sends it.
    await render(asset({ photoModel: photoModel({}, { acceptedFails: [{ code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS', questionId: null }] }) }));
    expect(line('PARTS_INTERSECT')).toBe(`PARTS_INTERSECT ${PM.byAcceptedAsIs}`);
    expect(host.querySelector('[data-accepted-fail="PATTERN_SEAM"]')).toBeNull();
    // A stored PRODUCT_IS_LIKE_THIS is not second-guessed, even on a row that is ours.
    await render(asset({ photoModel: photoModel({}, { acceptedFails: [{ code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS', questionId: null }] }) }));
    expect(line('PATTERN_SEAM')).toBe(`PATTERN_SEAM ${PM.byConfirmed}`);
    // None stored (null): derived from the check table, as the API decides TEAM (the row's own action when it has one).
    await render(asset({ photoModel: photoModel({}, { acceptedFails: [{ code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: null, questionId: null }] }) }));
    expect(line('PATTERN_SEAM')).toBe(`PATTERN_SEAM ${PM.byAcceptedAsIs}`);
    await render(asset({ photoModel: photoModel({}, {
      checks: [{ code: 'PATTERN_SEAM', layer: 'materials', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', independent: null, calibrated: null, detail: null }],
      acceptedFails: [{ code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: null, questionId: null }],
    }) }));
    expect(line('PATTERN_SEAM')).toBe(`PATTERN_SEAM ${PM.byConfirmed}`);
  });

  it('review M4: an asset whose version was accepted again (`linked: false`) says it can be neither approved nor retried; a linked one says nothing', async () => {
    await render(asset());
    expect(host.querySelector('[data-testid="photo-model-not-linked"]')).toBeNull();
    await render(asset({ photoModel: photoModel({}, { linked: false }) }));
    expect(host.querySelector('[data-testid="photo-model-not-linked"]')!.textContent).toBe(PM.notLinked);
    expect(adminPhotoModelOf(photoModel({}, { linked: false }), A)!.accepted.linked).toBe(false);
    expect(adminPhotoModelOf(photoModel(), A)!.accepted.linked).toBe(true);
  });

  it('review M4: the refusals of the decision and the retry have their own sentences', () => {
    const t = i18n.t.bind(i18n);
    const refusal = (code: string) => new ApiError({ statusCode: 409, code, message: 'x' });
    expect(toErrorText(t, refusal('PHOTO_MODEL_NOT_LINKED'))).toBe(en.apiErrors.PHOTO_MODEL_NOT_LINKED);
    expect(toErrorText(t, refusal('PHOTO_MODEL_CONSENT_GONE'))).toBe(en.apiErrors.PHOTO_MODEL_CONSENT_GONE);
    expect(toErrorText(t, new ApiError({ statusCode: 503, code: 'PHOTO_MODEL_REVIEW_UNAVAILABLE', message: 'x' }))).toBe(en.apiErrors.PHOTO_MODEL_REVIEW_UNAVAILABLE);
    expect(tr.apiErrors.PHOTO_MODEL_REVIEW_UNAVAILABLE).toBeTruthy();
    // The retry's (admin.errors) sentence is true for all three causes the API has for it.
    expect(apiErrorMessage(t, refusal('ASSET_NOT_RETRYABLE'))).toBe(en.admin.errors.ASSET_NOT_RETRYABLE);
    expect(en.admin.errors.ASSET_NOT_RETRYABLE).toMatch(/repaired/);
    expect(en.admin.errors.ASSET_NOT_RETRYABLE).toMatch(/accept/);
  });

  it('a 404 of a render after the purge says the file is gone', async () => {
    mocks.apiBlob.mockImplementation(async () => { throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' }); });
    await render(asset());
    await flush();
    expect(card()!.querySelector('[data-review-image-gone]')).not.toBeNull();
  });
});

describe('the decision bar decides alone (OC-00 rule 11)', () => {
  const labels = [en.admin.models.approve, en.admin.models.rejectVersion];
  it('is the same DOM, equally enabled and empty, whatever the photo-model block holds (a version accepted again included)', async () => {
    await render(asset({ tier: 'TIER3_VENDOR_SCAN', photoModel: null }));
    const plain = decisionBar().outerHTML;
    // The comparison can fail: the bar it reads is the bar with both decisions in it.
    for (const label of labels) expect(decisionBar().contains(button(label)!), label).toBe(true);
    const states: [string, Record<string, unknown>][] = [
      ['photo model', { photoModel: photoModel() }],
      ['read-only files', { photoModel: photoModel({ canViewFiles: false }) }],
      ['purged', { photoModel: photoModel({ run: { ...photoModel().run, filesPurged: true } }, { renders: [], glbPath: null }) }],
      ['all FAILs confirmed', { photoModel: photoModel({}, { acceptance: { acceptedById: 'u', at: '2026-11-15T11:00:00.000Z', comparedLayers: [], fails: [{ code: 'X', by: 'CONFIRMED' }] } }) }],
      ['no findings', { photoModel: photoModel({}, { checks: [], flags: [], acceptance: { fails: [], comparedLayers: [] } }) }],
      // Review M4: the card says this asset cannot be approved; the bar is left to the API's 409.
      ['accepted again (linked: false)', { photoModel: photoModel({}, { linked: false }) }],
      ['block missing', { photoModel: null }],
      ['unreadable', { photoModel: { run: 'x' } }],
    ];
    for (const [name, extra] of states) {
      await render(asset(extra));
      expect(decisionBar().outerHTML, name).toBe(plain);
      expect((host.querySelector('#a20-note') as HTMLInputElement).value, name).toBe('');
      for (const label of labels) expect(button(label)!.disabled, `${name}: ${label}`).toBe(false);
      if (card()) expect(decisionBar().contains(card()), name).toBe(false);
    }
  });

  it('the comparison above sees a change of the bar: typed into, the same bar differs from its plain DOM', async () => {
    await render(asset({ tier: 'TIER3_VENDOR_SCAN', photoModel: null }));
    const plain = decisionBar().outerHTML;
    const input = host.querySelector<HTMLInputElement>('#a20-note')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'note');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('note');
    expect(decisionBar().outerHTML).not.toBe(plain);
    // And a decided asset has no decisions to compare.
    await render(asset({ id: 'other', status: 'VALIDATED' }));
    expect(button(en.admin.models.approve)).toBeUndefined();
  });
});
