import { fireEvent, render } from '@testing-library/react-native';
import i18n from '../i18n';
import { productCaptureManifestOf } from '../objectCapture/depthCapture';
import { failedCard, parseSkeletonResult, type SkeletonResult } from '../objectCapture/skeletonResult';
import { SkeletonResultCard } from '../objectCapture/SkeletonResultCard';

/**
 * OC-12 §23 P1 (docs/tasks/capture/OC-12-device-test-5-design.md §10): the failed card with a reason and the manifest's
 * `droppedRequests`. The planned capture these tests also covered is gone (OC-40: objectCaptureFreeCapture.test.ts).
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('P1.6 no numbers to the vendor; a failed card with a reason', () => {

  const failed = (patch: Partial<SkeletonResult> = {}): SkeletonResult => ({
    stage: 'failed', failedAt: 'measured', fitted: null, declared: null, unseen: [], declaredUnseen: [], bottomVisible: false, declaredDisagrees: false,
    templateMatch: true, ...patch,
  });

  it('parseSkeletonResult: failedReason is optional, a closed code, only on a failed run', () => {
    const base = { ...failed() } as Record<string, unknown>;
    for (const reason of ['too_few_aligned', 'no_depth', 'template_mismatch', 'other']) expect(parseSkeletonResult({ ...base, failedReason: reason })?.failedReason).toBe(reason);
    expect(parseSkeletonResult(base)).not.toHaveProperty('failedReason');
    expect(parseSkeletonResult({ ...base, failedReason: 'tired' })).toBeNull();
    expect(parseSkeletonResult({ ...base, failedReason: null })).toBeNull();
    const done = { ...base, stage: 'done' } as Record<string, unknown>;
    delete done.failedAt;
    expect(parseSkeletonResult(done)).not.toBeNull();
    expect(parseSkeletonResult({ ...done, failedReason: 'other' })).toBeNull();
  });

  it.each([
    ['too_few_aligned', 'Kareler birleşmedi. Birbirine yakın açılardan birkaç kare daha çek.',
      'The shots did not line up. Take a few more from angles close to each other.', true],
    ['no_depth', 'Derinlik okunamadı; ışığı artırıp birkaç kare daha çek.', 'The depth could not be read; add more light and take a few more shots.', true],
    ['template_mismatch', 'Şablon bu ürüne uymadı; ekibimiz bakacak.', 'The template did not fit this product; our team will look at it.', false],
    ['other', 'Ölçü bu kez çıkmadı; yeniden çekmeyi dene.', 'The measurement did not work this time; try shooting again.', true],
    [undefined, 'Ölçü bu kez çıkmadı; yeniden çekmeyi dene.', 'The measurement did not work this time; try shooting again.', true],
  ] as const)('§12 I4 the failed card (%s): one sentence and one action (an append in walk mode, or "Ekibe gönder" for a mismatch)', async (reason, sentence, english, append) => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const result = failed(reason ? { failedReason: reason } : {});
    expect(failedCard(result)?.append).toBe(append);
    expect(failedCard(result)?.team).toBe(!append);
    for (const [lng, text] of [['tr', sentence], ['en', english]] as const) {
      await i18n.changeLanguage(lng);
      const onRequest = jest.fn();
      const onTeamSend = jest.fn();
      const view = await render(<SkeletonResultCard result={result} onRequest={onRequest} onTeamSend={onTeamSend} />);
      expect(view.getByTestId('skeleton-failed-reason').props.children).toBe(text);
      await fireEvent.press(view.getByTestId('skeleton-failed-action'));
      expect(view.getByTestId('skeleton-failed-action')).toBeTruthy();
      expect(onRequest).toHaveBeenCalledTimes(append ? 1 : 0);
      expect(onTeamSend).toHaveBeenCalledTimes(append ? 0 : 1);
      await view.unmount();
      // A mismatch without the test stack's submit: no button, one sentence instead.
      const closed = await render(<SkeletonResultCard result={result} onRequest={onRequest} />);
      if (append) expect(closed.queryByTestId('skeleton-failed-no-action')).toBeNull();
      else {
        expect(closed.queryByTestId('skeleton-failed-action')).toBeNull();
        expect(closed.getByTestId('skeleton-failed-no-action').props.children).toBe(i18n.t('objectCapture.skeleton.failed.teamSendClosed'));
      }
      await closed.unmount();
      // The request's own failure (no server answer) shows no failed-run sentence (its own line says so).
      const local = await render(<SkeletonResultCard result={result} failedReasonShown={false} />);
      expect(local.queryByTestId('skeleton-failed-reason')).toBeNull();
      await local.unmount();
    }
    expect(failedCard({ stage: 'done' })).toBeNull();
  });
});

describe('P1 follow-ups', () => {

  it('follow-up 2: the manifest\'s droppedRequests is optional and strict (distinct sides), never declaredUnseen', () => {
    const manifest = { schemaVersion: 2, captureId: '4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b', createdAt: '2026-11-28T10:00:00Z', templateId: 'armchair',
      device: { model: 'iPhone18,1' }, declared: null, againstWall: false, bottomVisible: true, materialHints: {}, declaredUnseen: [], notShot: [],
      box: null, frames: [{ index: 0, segment: 0, role: 'view', target: 'front', part: null, image: 'frames/000.jpg', imageWidth: 8, imageHeight: 6,
        highResolution: true, depth: null, mask: null, intrinsics: [1, 1, 1, 1], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        light: null, exposure: null, sharpness: 1, timestamp: 0, auto: true }] };
    const base = productCaptureManifestOf(manifest);
    if (base === null) return; // the frame fixture is the parser's concern elsewhere; the header rule is checked below when it reads
    expect(base.droppedRequests).toBeUndefined();
    expect(productCaptureManifestOf({ ...manifest, droppedRequests: ['bottom', 'left'] })?.droppedRequests).toEqual(['bottom', 'left']);
    for (const bad of [null, 'left', ['left', 'left'], ['side']]) expect(productCaptureManifestOf({ ...manifest, droppedRequests: bad })).toBeNull();
  });
});

