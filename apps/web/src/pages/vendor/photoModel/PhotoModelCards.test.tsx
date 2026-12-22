// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { PHOTO_ROUTE_SIZE_SENTENCE_RELEASED } from '../../../lib/unreadSentences';
import type * as Client from '../../../api/client';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { type AcceptRequirements, type PhotoModelCheck, photoModelOf, type PhotoModelState } from '../../../vendor/photoModel.api';
import { acceptItems } from './PhotoModelAccept';
import { changedChecks } from './PhotoModelHistory';
import { PhotoModelRunCard } from './PhotoModelRunCard';
import { PhotoModelVersionCard } from './PhotoModelVersionCard';
import { checkRowSentence, photoModelErrorText, photoModelText, type PhotoModelText } from './photoModelText';

const mocks = vi.hoisted(() => ({ apiBlob: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), apiBlob: mocks.apiBlob }));
vi.mock('../../../components/catalog/ModelCanvas', () => ({
  default: ({ url, onError }: { url: string; onError?: (error: unknown) => void }) => <button type="button" data-testid="model-canvas" data-url={url} onClick={() => onError?.(new Error('broken'))} />,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V = '55555555-5555-4555-8555-555555555555';
const base = `/api/v1/vendor/products/${P}/photo-model/versions/${V}`;
const VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
const EN = en.vendorPhotoModel;
const TR = tr.vendorPhotoModel;

const check = (code: string, level: string, layer = 'structure', flags: { question?: boolean; reshoot?: boolean } = {}) => ({ code, layer, level, question: flags.question === true, reshoot: flags.reshoot === true });
const wireVersion = (extra: Record<string, unknown> = {}) => ({
  id: V, n: 1, origin: 'FIRST', layer: null, createdAt: '2026-11-15T09:05:00.000Z', band: 'NEEDS_WORK',
  checks: [check('PARTS_INTERSECT', 'FAIL', 'structure', { question: true }), check('BUILDER', 'OK'), check('DETAIL_UNCHECKED', 'NOT_CHECKED', 'detail'), check('SIZE_UNCHECKED', 'NOT_CHECKED', 'size')],
  uncheckedLayers: ['detail', 'size'],
  renders: VIEWS.map((view) => ({ view, path: `${base}/renders/${view}` })),
  glbPath: `${base}/glb`, accepted: false, ...extra,
});
const wireRun = (extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-14T09:00:00.000Z',
  filesPurged: false, canCancel: true, versions: [wireVersion()],
  questions: [{ id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } }],
  ...extra,
});
const stateOf = (run: Record<string, unknown> | null, canStart = run === null): PhotoModelState => photoModelOf({ run, roundsLeft: 6, canStart });

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
const body = () => host.textContent ?? '';
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name);
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  made = [];
  revoked = [];
  mocks.apiBlob.mockReset();
  mocks.apiBlob.mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:test/${made.length + 1}`), made.at(-1)!)),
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
});

describe('PhotoModelRunCard: every state of a run, in the vendor\'s terms', () => {
  const handlers = () => ({ onStart: vi.fn(), onCancel: vi.fn() });
  const show = (state: PhotoModelState, props: Partial<Parameters<typeof PhotoModelRunCard>[0]> = {}, instance = i18n) =>
    act(async () => root.render(
      <I18nextProvider i18n={instance}>
        <PhotoModelRunCard state={state} needs={[]} starting={false} startError={null} onStart={vi.fn()} cancelling={false} cancelError={null} onCancel={vi.fn()} {...props} />
      </I18nextProvider>,
    ));

  it('no run: the start is a button, and nothing has started by itself', async () => {
    const { onStart } = handlers();
    await show(stateOf(null), { onStart });
    expect(host.querySelector('[data-run-status="NONE"]')).not.toBeNull();
    expect(button('Build my model')!.disabled).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
    await click(button('Build my model'));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(button('Cancel the run')).toBeUndefined();
  });

  it('while something is missing the start is disabled and says why', async () => {
    const { onStart } = handlers();
    await show(stateOf(null), { onStart, needs: ['Upload the photos.', 'Enter the product\'s size.'] });
    const start = button('Build my model')!;
    expect(start.disabled).toBe(true);
    expect(start.getAttribute('aria-describedby')).toBe('photo-model-needs');
    expect([...host.querySelectorAll('[data-testid="photo-model-start"] li')].map((li) => li.textContent)).toEqual(['Upload the photos.', 'Enter the product\'s size.']);
    await click(start);
    expect(onStart).not.toHaveBeenCalled();
  });

  it.each([
    ['PREPARING', EN.run.step.PREPARING], ['DRAFTING', EN.run.step.DRAFTING], ['BUILDING', EN.run.step.BUILDING], ['RENDERING', EN.run.step.RENDERING],
  ])('WORKING at %s: the step in the vendor\'s words, as a status', async (step, sentence) => {
    await show(stateOf(wireRun({ status: 'WORKING', step, versions: [], questions: [] })));
    const status = host.querySelector('[data-testid="photo-model-working"]')!;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe(`${EN.run.working}${sentence}${EN.run.workingNote}`);
    // No start beside a live run, and nothing of how the model is made.
    expect(button('Build my model')).toBeUndefined();
    expect(body()).not.toMatch(/claude|prompt|token|draft|call|PREPARE|DRAFT|BUILD|RENDER/);
  });

  it('WORKING without a step this build knows: the working line alone (MEASURING, the size against a scan, is gone with plan rule 32(f))', async () => {
    for (const step of ['THINKING', 'MEASURING']) {
      await show(stateOf(wireRun({ status: 'WORKING', step, versions: [], questions: [] })));
      expect(host.querySelector('[data-testid="photo-model-working"]')!.textContent).toBe(`${EN.run.working}${EN.run.workingNote}`);
    }
  });

  it('WAITING_BUDGET: the date it goes on, never an amount or a reason', async () => {
    await show(stateOf(wireRun({ status: 'WAITING_BUDGET', step: 'DRAFTING', resumeAt: '2026-12-01T00:00:00.000Z', versions: [], questions: [], budget: 20, spent: 19.8, waiting: 'VENDOR_CEILING' })));
    const line = host.querySelector('[data-testid="photo-model-waiting"]')!;
    expect(line.getAttribute('role')).toBe('status');
    expect(line.textContent).toMatch(/^The model run is waiting right now\. It goes on by itself on .*(December|November).*\.$/);
    expect(body()).not.toMatch(/budget|ceiling|USD|\$|19\.8|\b20\b|VENDOR/i);
    await show(stateOf(wireRun({ status: 'WAITING_BUDGET', resumeAt: null, versions: [], questions: [] })));
    expect(host.querySelector('[data-testid="photo-model-waiting"]')!.textContent).toBe(EN.run.WAITING_BUDGET);
  });

  it('WAITING_ANSWER, READY and ACCEPTED: one line each, with the date the files are deleted', async () => {
    await show(stateOf(wireRun({ status: 'WAITING_ANSWER', step: 'PREPARING' })));
    expect(body()).toContain(EN.run.WAITING_ANSWER);
    await show(stateOf(wireRun()));
    expect(body()).toContain(EN.run.READY);
    // Review of f25b24c6: the date is when accepting stops and the run ends; the files go after it, never "at the latest" on it.
    expect(host.querySelector('[data-testid="photo-model-expires"]')!.textContent).toMatch(/^If you accept a version, accept it below before .*December.*2026\. The run ends on that date, or earlier if the photos are deleted or replaced before; its images and model file are deleted after that\.$/);
    await show(stateOf(wireRun({ status: 'ACCEPTED' })));
    expect(body()).toContain(EN.run.ACCEPTED);
  });

  it('READY after a later round failed: the earlier model stands, with the reason', async () => {
    await show(stateOf(wireRun({ reason: 'COULD_NOT_RENDER' })));
    expect(body()).toContain(`${EN.run.lastRoundFailed} ${EN.run.reason.COULD_NOT_RENDER}`);
  });

  const REASONS = ['CANCELLED_BY_VENDOR', 'PHOTOS_REPLACED', 'PHOTOS_GONE', 'CONSENT_WITHDRAWN', 'PRODUCT_GONE', 'ENDED_BY_TEAM', 'NOT_READY', 'PHOTOS_UNREADABLE', 'PHOTOS_CHANGED', 'COULD_NOT_BUILD', 'COULD_NOT_RENDER', 'PRODUCT_LIMIT', 'SERVICE_UNAVAILABLE', 'INTERNAL'] as const;
  it.each(REASONS)('an ended run says why: %s has its own sentence in both languages', async (reason) => {
    for (const status of ['FAILED', 'CANCELLED', 'EXPIRED'] as const) {
      await show(stateOf(wireRun({ status, reason, canCancel: false, finishedAt: '2026-11-15T10:00:00.000Z', versions: [], questions: [] }), true));
      const ended = host.querySelector('[data-testid="photo-model-ended"]')!;
      expect(ended.getAttribute('role')).toBe('alert');
      // OC-27 (owner-approved 2026-12-20): COULD_NOT_BUILD reads with the sentence that does not blame the photos.
      expect(ended.textContent).toBe(`${EN.run[status]}${reason === 'COULD_NOT_BUILD' ? EN.run.buildFailure.couldNotBuild : EN.run.reason[reason]}`);
      // An ended run can be started again, and has nothing to cancel.
      expect(button('Build my model')!.disabled).toBe(false);
      expect(button('Cancel the run')).toBeUndefined();
    }
    expect(TR.run.reason[reason]).toMatch(/\.$/);
    expect(new Set(REASONS.map((each) => EN.run.reason[each])).size).toBe(REASONS.length);
    expect(new Set(REASONS.map((each) => TR.run.reason[each])).size).toBe(REASONS.length);
  });

  it('a reason this build has no sentence for: the neutral sentence without the code, never nothing and never a key', async () => {
    await show(stateOf(wireRun({ status: 'FAILED', reason: 'MOON_PHASE', canCancel: false, versions: [], questions: [] }), true));
    expect(host.querySelector('[data-testid="photo-model-ended"]')!.textContent).toBe(`${EN.run.FAILED}${EN.run.reason.unknown}`);
    expect(body()).not.toContain('MOON_PHASE');
    // An ended run without a reason still says that it ended.
    await show(stateOf(wireRun({ status: 'EXPIRED', reason: null, canCancel: false, filesPurged: true, versions: [], questions: [] }), true));
    expect(host.querySelector('[data-testid="photo-model-ended"]')!.textContent).toBe(EN.run.EXPIRED);
    expect(body()).toContain(EN.run.purged);
    expect(host.querySelector('[data-testid="photo-model-expires"]')).toBeNull();
  });

  describe('review of f25b24c6 (M1): what became of the accepted model, never as a failed attempt and never with a code', () => {
    const outcome = () => host.querySelector('[data-testid="photo-model-outcome"]');
    it('MODEL_APPROVED: the run ended with it; its own heading (not "expired"), its sentence, nothing to go on with', async () => {
      await show(stateOf(wireRun({ status: 'EXPIRED', reason: 'MODEL_APPROVED', canCancel: false, finishedAt: '2026-11-16T10:00:00.000Z', versions: [], questions: [] }), true), { photos: 'gone' });
      const ended = host.querySelector('[data-testid="photo-model-ended"]')!;
      expect(ended.getAttribute('role')).toBe('status');
      expect(ended.textContent).toBe(`${EN.run.APPROVED}${EN.run.reason.MODEL_APPROVED}`);
      expect(body()).not.toContain(EN.run.EXPIRED);
      expect(body()).not.toContain(EN.run.lastRoundFailed);
      expect(body()).not.toContain(EN.run.modelNext.gone);
      expect(body()).not.toContain('MODEL_APPROVED');
    });
    it('MODEL_TURNED_DOWN with the photos still there: READY again, "you can go on", no "last attempt" prefix', async () => {
      await show(stateOf(wireRun({ status: 'READY', reason: 'MODEL_TURNED_DOWN' })), { photos: 'live' });
      expect(outcome()!.textContent).toBe(`${EN.run.reason.MODEL_TURNED_DOWN}${EN.run.modelNext.live}`);
      expect(body()).not.toContain(EN.run.lastRoundFailed);
      expect(body()).not.toContain('MODEL_TURNED_DOWN');
      // The base sentence is true whoever turned it down: it does not say our team did.
      expect(EN.run.reason.MODEL_TURNED_DOWN).toContain('may have been');
    });
    it('MODEL_TURNED_DOWN with the photos gone (withdrawn, expired): no "go on from this page", the run ends; nothing extra while the set is unknown', async () => {
      await show(stateOf(wireRun({ status: 'READY', reason: 'MODEL_TURNED_DOWN' })), { photos: 'gone' });
      expect(outcome()!.textContent).toBe(`${EN.run.reason.MODEL_TURNED_DOWN}${EN.run.modelNext.gone}`);
      expect(body()).not.toContain(EN.run.modelNext.live);
      await show(stateOf(wireRun({ status: 'READY', reason: 'MODEL_TURNED_DOWN' })), { photos: 'unknown' });
      expect(outcome()!.textContent).toBe(EN.run.reason.MODEL_TURNED_DOWN);
    });
    it('MODEL_NOT_PROCESSED: its own sentence, then what the set allows', async () => {
      await show(stateOf(wireRun({ status: 'READY', reason: 'MODEL_NOT_PROCESSED' })), { photos: 'live' });
      expect(outcome()!.textContent).toBe(`${EN.run.reason.MODEL_NOT_PROCESSED}${EN.run.modelNext.live}`);
      expect(body()).not.toContain(EN.run.lastRoundFailed);
      expect(body()).not.toContain('MODEL_NOT_PROCESSED');
    });
    // OC-00 rule 23 (a): the API names the cause of a turned-down model; each has its own sentence, then the set's line.
    it.each(['MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE'] as const)('%s: READY again, its own sentence, then what the set allows; no code, no "last attempt"', async (reason) => {
      await show(stateOf(wireRun({ status: 'READY', reason })), { photos: 'live' });
      expect(outcome()!.getAttribute('data-reason')).toBe(reason);
      expect(outcome()!.textContent).toBe(`${EN.run.reason[reason]}${EN.run.modelNext.live}`);
      expect(body()).not.toContain(EN.run.lastRoundFailed);
      expect(body()).not.toContain(reason);
      // Not the neutral sentence that lists every cause.
      expect(body()).not.toContain(EN.run.reason.MODEL_TURNED_DOWN);
      await show(stateOf(wireRun({ status: 'READY', reason })), { photos: 'gone' });
      expect(outcome()!.textContent).toBe(`${EN.run.reason[reason]}${EN.run.modelNext.gone}`);
      // In Turkish, the same sentence of the cause and the same follow-up line.
      const trI18n = await captureTestI18n({ lng: 'tr' });
      await show(stateOf(wireRun({ status: 'READY', reason })), { photos: 'live' }, trI18n);
      expect(outcome()!.textContent).toBe(`${TR.run.reason[reason]}${TR.run.modelNext.live}`);
    });
    it('the three causes read three different sentences, none of them the neutral one, in tr and en', () => {
      for (const locale of [EN, TR]) {
        const sentences = ['MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE', 'MODEL_TURNED_DOWN'].map((reason) => locale.run.reason[reason as 'MODEL_TURNED_DOWN']);
        expect(new Set(sentences).size).toBe(4);
      }
      expect(EN.run.reason.MODEL_TURNED_DOWN_BY_TEAM).toContain('Our team');
      expect(TR.run.reason.MODEL_TURNED_DOWN_BY_TEAM).toContain('ekibimiz');
      expect(EN.run.reason.MODEL_TURNED_DOWN_BY_CHECKS).toContain('automatic file checks');
      expect(TR.run.reason.MODEL_TURNED_DOWN_BY_CHECKS).toContain('otomatik dosya kontrollerinden');
      expect(EN.run.reason.MODEL_TURNED_DOWN_CONSENT_GONE).toContain('no longer valid');
      expect(TR.run.reason.MODEL_TURNED_DOWN_CONSENT_GONE).toContain('artık geçerli olmadığı');
    });
    it.each(['MODEL_APPROVED', 'MODEL_TURNED_DOWN', 'MODEL_NOT_PROCESSED', 'MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE'] as const)('%s has its own sentence in tr and en', (reason) => {
      expect(EN.run.reason[reason]).toMatch(/\.$/);
      expect(TR.run.reason[reason]).toMatch(/\.$/);
      expect(TR.run.reason[reason]).not.toBe(TR.run.reason.unknown);
    });
  });

  it('a run whose accepted model is in review offers no new start, even when the API says canStart', async () => {
    await show(stateOf(wireRun({ status: 'ACCEPTED', inReview: true }), true));
    expect(host.querySelector('[data-testid="photo-model-start"]')).toBeNull();
    expect(button('Build my model')).toBeUndefined();
  });

  it.each(['PHOTO_MODEL_RUN_ENDING', 'PHOTO_MODEL_IN_REVIEW'] as const)('a cancel refused with 409 %s has its own sentence in tr and en', (code) => {
    const sentence = photoModelErrorText((key, options) => photoModelText(i18n, key, options), 'en', new ApiError({ statusCode: 409, code, message: 'x' }), 'cancel');
    expect(sentence).toBe(EN.errors.cancel[code]);
    expect(TR.errors.cancel[code]).toMatch(/\.$/);
  });

  it('cancel asks first: nothing is cancelled until the vendor confirms', async () => {
    const { onCancel } = handlers();
    await show(stateOf(wireRun({ status: 'WORKING', step: 'BUILDING', versions: [], questions: [] })), { onCancel });
    await click(button('Cancel the run'));
    expect(onCancel).not.toHaveBeenCalled();
    const dialog = host.querySelector('[data-testid="cancel-confirm"]')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain(EN.run.cancelWarn);
    await click(button('Keep it'));
    expect(onCancel).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="cancel-confirm"]')).toBeNull();
    await click(button('Cancel the run'));
    await click(button('Yes, cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('a refused start or cancel is shown as an alert', async () => {
    await show(stateOf(null), { startError: 'Start refused.' });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Start refused.');
    await show(stateOf(wireRun()), { cancelError: 'Cancel refused.' });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Cancel refused.');
  });

  it('every control is at least 44 px high by its class', async () => {
    await show(stateOf(wireRun()));
    for (const control of host.querySelectorAll('button')) expect(control.className, control.textContent ?? '').toMatch(/min-h-11|h-12/);
  });

  it('a missing text never prints a key', async () => {
    const bare = await captureTestI18n({ lng: 'en', missing: ['vendorPhotoModel.run.step.DRAFTING', 'vendorPhotoModel.run.workingNote', 'vendorPhotoModel.run.reason.INTERNAL', 'vendorPhotoModel.run.reason.unknown', 'vendorPhotoModel.run.expires', 'vendorPhotoModel.run.title'] });
    await show(stateOf(wireRun({ status: 'WORKING', step: 'DRAFTING', versions: [], questions: [] })), {}, bare);
    expect(body()).toBe(`${EN.run.working}${EN.run.cancel}`);
    await show(stateOf(wireRun({ status: 'FAILED', reason: 'INTERNAL', canCancel: false, versions: [], questions: [] }), true), {}, bare);
    expect(body()).not.toMatch(/vendorPhotoModel|run\.|INTERNAL/);
    expect(body()).toContain(EN.run.FAILED);
  });
});

describe('PhotoModelVersionCard: the first model as its vendor sees it', () => {
  const show = (run: Record<string, unknown>, instance = i18n, actions?: React.ReactNode) => {
    const parsed = photoModelOf({ run }).run!;
    return act(async () => root.render(
      <I18nextProvider i18n={instance}>
        <PhotoModelVersionCard version={parsed.versions[0]!} questions={parsed.questions} actions={actions} />
      </I18nextProvider>,
    ));
  };
  const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const images = () => [...host.querySelectorAll<HTMLImageElement>('[data-testid="photo-model-renders"] img')];
  const fetched = () => mocks.apiBlob.mock.calls.map(([path]) => String(path).split('/versions/')[1]);

  it('the title, the band from the checks, and six views of which only the shown one is fetched', async () => {
    await show(wireRun());
    await flush();
    expect(host.querySelector('section')!.getAttribute('aria-label')).toBe('Model, version 1');
    expect(host.querySelector('[data-capture-band]')!.textContent).toBe('Needs work');
    expect(radios().map((radio) => radio.textContent)).toEqual(['Front', 'Front left', 'Front right', 'Left', 'From above', 'Back left']);
    expect(radios()[0]!.getAttribute('aria-checked')).toBe('true');
    expect(fetched()).toEqual([`${V}/renders/front`]);
    expect(images()).toHaveLength(1);
    expect(images()[0]!.getAttribute('src')).toBe('blob:test/1');
    expect(images()[0]!.alt).toBe('Image of the model, Front');
    // Never the API path or a storage link as an image source.
    expect(host.innerHTML).not.toContain('/api/v1');
    for (const radio of radios()) expect(radio.className).toContain('min-h-11');
  });

  it('a view is fetched when first chosen and kept: going back loads nothing', async () => {
    await show(wireRun());
    await flush();
    await click(radios()[3]);
    await flush();
    expect(fetched()).toEqual([`${V}/renders/front`, `${V}/renders/left`]);
    expect(images().map((image) => [image.alt, image.hidden])).toEqual([['Image of the model, Front', true], ['Image of the model, Left', false]]);
    await click(radios()[0]);
    await flush();
    expect(fetched()).toHaveLength(2);
    expect(revoked).toEqual([]);
    expect(images().map((image) => image.hidden)).toEqual([false, true]);
  });

  it('arrow keys move the view', async () => {
    await show(wireRun());
    await flush();
    await act(async () => { radios()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    expect(radios()[1]!.getAttribute('aria-checked')).toBe('true');
    await act(async () => { radios()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
    expect(radios()[5]!.getAttribute('aria-checked')).toBe('true');
  });

  it('a poll that brings the same version again loads nothing; leaving revokes every object URL', async () => {
    await show(wireRun());
    await flush();
    await click(radios()[1]);
    await flush();
    for (let poll = 0; poll < 3; poll += 1) await show(wireRun());
    await flush();
    expect(mocks.apiBlob).toHaveBeenCalledTimes(2);
    expect(revoked).toEqual([]);
    act(() => root.unmount());
    expect([...revoked].sort()).toEqual(['blob:test/1', 'blob:test/2']);
    root = createRoot(host);
  });

  it('a render that cannot be loaded says so and offers a retry', async () => {
    mocks.apiBlob.mockRejectedValueOnce(new ApiError({ statusCode: 503, code: 'PHOTO_MODEL_FILE_UNAVAILABLE', message: 'x' }));
    await show(wireRun());
    await flush();
    expect(host.querySelector('[data-render-state="failed"] [role="alert"]')!.textContent).toBe(EN.version.loadFailed);
    expect(images()).toHaveLength(0);
    await click(button('Try again'));
    await flush();
    expect(images()).toHaveLength(1);
  });

  it('files gone: no renders and no preview are said, not hidden', async () => {
    await show(wireRun({ versions: [wireVersion({ renders: [], glbPath: null })] }));
    expect(body()).toContain(EN.version.noRenders);
    expect(body()).toContain(EN.version.preview.none);
    expect(mocks.apiBlob).not.toHaveBeenCalled();
  });

  it('the 3D preview: the GLB is fetched only when opened, shown through a blob URL, and revoked on leaving', async () => {
    await show(wireRun());
    await flush();
    expect(fetched()).not.toContain(`${V}/glb`);
    await click(button('Open the 3D preview'));
    await flush();
    await flush();
    expect(fetched()).toContain(`${V}/glb`);
    const canvas = host.querySelector('[data-testid="model-canvas"]')!;
    expect(canvas.getAttribute('data-url')).toBe('blob:test/2');
    // The viewer could not read the file: said, with a retry.
    await click(canvas);
    expect(host.querySelector('[data-testid="photo-model-preview"] [role="alert"]')!.textContent).toBe(EN.version.preview.failed);
    act(() => root.unmount());
    expect(revoked).toContain('blob:test/2');
    root = createRoot(host);
  });

  it('checks become sentences: FAIL and FLAG rows the vendor can act on, OK rows nothing', async () => {
    await show(wireRun({
      versions: [wireVersion({
        band: 'RESHOOT',
        checks: [
          check('PARTS_INTERSECT', 'FAIL', 'structure', { question: true }), check('PART_FLOATS', 'OK'), check('COLOUR_DIFFERS', 'FLAG', 'materials'),
          check('SWATCH_TOO_SMALL', 'FLAG', 'materials', { reshoot: true }), check('SLOT_MISSING', 'FLAG', 'photos', { reshoot: true }), check('GLB_VALIDATION', 'OK', 'file'), check('PARTS_INTERSECT', 'FAIL'),
        ],
        uncheckedLayers: [],
      })],
    }));
    expect([...host.querySelectorAll('[data-testid="photo-model-checks"] li')].map((li) => li.textContent)).toEqual([
      EN.version.checks.FAIL.PARTS_INTERSECT, EN.version.checks.FLAG.COLOUR_DIFFERS, EN.version.checks.FLAG.SWATCH_TOO_SMALL, EN.version.checks.FLAG.SLOT_MISSING,
    ]);
    expect(host.querySelector('[data-capture-band]')!.textContent).toBe('Re-shoot recommended');
    expect(host.querySelector('[data-testid="photo-model-unchecked"]')).toBeNull();
    expect(body()).not.toContain(EN.version.checks.other);
    // Codes and levels are never printed.
    expect(body()).not.toMatch(/PARTS_INTERSECT|FAIL|FLAG|GLB_VALIDATION|structure|materials/);
  });

  it('NOT_CHECKED is never a silent pass: the layers are named, with what the vendor can do', async () => {
    await show(wireRun({
      versions: [wireVersion({
        band: 'GOOD',
        checks: [check('BUILDER', 'OK'), check('SIZE_UNCHECKED', 'NOT_CHECKED', 'size'), check('FRAME_UNMEASURED', 'NOT_CHECKED', 'frame'), check('DETAIL_UNCHECKED', 'NOT_CHECKED', 'detail'), check('PATTERN_SEAM', 'NOT_CHECKED', 'materials')],
        uncheckedLayers: ['size', 'frame', 'detail', 'materials', 'hologram'],
      })],
      questions: [],
    }));
    expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${EN.version.checks.title}${EN.version.checks.none}`);
    const unchecked = host.querySelector('[data-testid="photo-model-unchecked"]')!;
    expect(unchecked.textContent).toContain(EN.version.unchecked.intro);
    // The layers this build knows, in the order sent; an unknown layer is left out.
    expect(unchecked.textContent).toContain('Size, Thin metal frame, Details, Colour and surface');
    expect(unchecked.textContent).not.toContain('hologram');
    // Plan rule 32(f), rule 29: the size row's rewritten sentence is held back until the owner reads it (the layer is still named above).
    const size = PHOTO_ROUTE_SIZE_SENTENCE_RELEASED ? [EN.version.checks.NOT_CHECKED.SIZE_UNCHECKED] : [];
    expect([...unchecked.querySelectorAll('li')].map((li) => li.textContent)).toEqual([...size, EN.version.checks.NOT_CHECKED.FRAME_UNMEASURED, EN.version.checks.NOT_CHECKED.DETAIL_UNCHECKED]);
    expect(EN.version.checks.NOT_CHECKED.SIZE_UNCHECKED).not.toMatch(/scan/i);
    expect(host.querySelector('[data-capture-band]')!.textContent).toBe('Good');
  });

  it('an unknown code is left out; when it is a finding, one neutral line says more needs a look', async () => {
    await show(wireRun({ versions: [wireVersion({ checks: [check('NEW_ON_SERVER', 'FAIL'), check('ANOTHER_NEW', 'FLAG'), check('THIRD_NEW', 'NOT_CHECKED')], uncheckedLayers: [] })], questions: [] }));
    expect(host.querySelectorAll('[data-testid="photo-model-checks"] li')).toHaveLength(0);
    expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${EN.version.checks.title}${EN.version.checks.other}`);
    expect(body()).not.toMatch(/NEW_ON_SERVER|ANOTHER_NEW|THIRD_NEW/);
    // An unknown flag that asks for nothing is simply left out.
    await show(wireRun({ versions: [wireVersion({ checks: [check('ANOTHER_NEW', 'FLAG')], uncheckedLayers: [] })], questions: [] }));
    expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${EN.version.checks.title}${EN.version.checks.none}`);
  });

  it('a row\'s action: TEAM says our team looks at it, ANSWER points to its listed question, CORRECT has no "coming" note any more', async () => {
    const acted = (code: string, level: string, action: string, layer = 'structure', flags: { question?: boolean } = {}) => ({ ...check(code, level, layer, flags), action });
    await show(wireRun({
      versions: [wireVersion({
        checks: [
          acted('PATTERN_SEAM', 'FAIL', 'TEAM', 'materials'), acted('PARTS_INTERSECT', 'FAIL', 'ANSWER', 'structure', { question: true }),
          acted('PART_FLOATS', 'FAIL', 'ANSWER', 'structure', { question: true }), acted('COLOUR_DIFFERS', 'FLAG', 'CORRECT', 'materials'),
          acted('A_BUILDER_CODE_NEW_HERE', 'FAIL', 'TEAM'), acted('DETAIL_UNCHECKED', 'NOT_CHECKED', 'NONE', 'detail'),
        ],
        uncheckedLayers: ['detail'],
      })],
      // Only PARTS_INTERSECT's question is open: PART_FLOATS gets no pointer to a question that is not there.
      questions: [{ id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: {} }],
    }));
    const items = [...host.querySelectorAll('[data-testid="photo-model-checks"] li')];
    expect(items.map((li) => li.textContent)).toEqual([
      `${EN.version.checks.FAIL.PATTERN_SEAM}${EN.version.checks.action.TEAM}`,
      `${EN.version.checks.FAIL.PARTS_INTERSECT}${EN.version.checks.action.ANSWER}`,
      EN.version.checks.FAIL.PART_FLOATS,
      // Without `onCorrect` (no correction can be sent) the row is its sentence alone.
      EN.version.checks.FLAG.COLOUR_DIFFERS,
    ]);
    expect(host.querySelector('[data-check-note]')?.textContent).not.toMatch(/coming/);
    // The unknown TEAM row: the team line, not the "needs a look" line, and never its code.
    const checks = host.querySelector('[data-testid="photo-model-checks"]')!.textContent!;
    expect(checks).toContain(EN.version.checks.teamOther);
    expect(checks).not.toContain(EN.version.checks.other);
    expect(body()).not.toMatch(/A_BUILDER_CODE|TEAM|ANSWER|CORRECT/);
  });

  it('the codes of the correction rounds have sentences already (PARTS_REMOVED, CHANGED_OUTSIDE_LAYER)', async () => {
    await show(wireRun({ versions: [wireVersion({ checks: [check('PARTS_REMOVED', 'FAIL'), check('CHANGED_OUTSIDE_LAYER', 'FAIL')], uncheckedLayers: [] })], questions: [] }));
    // Part 13: what happened, said plainly, with both ways out.
    expect([...host.querySelectorAll('[data-testid="photo-model-checks"] li')].map((li) => li.textContent)).toEqual([
      `${EN.version.checks.FAIL.PARTS_REMOVED}${EN.version.checks.explain.PARTS_REMOVED}`,
      `${EN.version.checks.FAIL.CHANGED_OUTSIDE_LAYER}${EN.version.checks.explain.CHANGED_OUTSIDE_LAYER}`,
    ]);
  });

  describe('part 8: the frame layer\'s rows', () => {
    const acted = (code: string, level: string, action: string, layer: string, flags: { question?: boolean } = {}) => ({ ...check(code, level, layer, flags), action });

    it('COUNT_DIFFERS FAIL is its own sentence with the correction way out; its OK says nothing', async () => {
      await show(wireRun({ versions: [wireVersion({ layer: 'FRAME', checks: [acted('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts')], uncheckedLayers: [] })], questions: [] }));
      expect([...host.querySelectorAll('[data-testid="photo-model-checks"] li')].map((li) => li.textContent)).toEqual([EN.version.checks.FAIL.COUNT_DIFFERS]);
      expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).not.toContain(EN.version.checks.other);
      expect(body()).not.toMatch(/COUNT_DIFFERS|counts|FRAME/);
      expect(TR.version.checks.FAIL.COUNT_DIFFERS).toBeTruthy();
      await show(wireRun({ versions: [wireVersion({ layer: 'FRAME', checks: [acted('COUNT_DIFFERS', 'OK', 'NONE', 'counts')], uncheckedLayers: [] })], questions: [] }));
      expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${EN.version.checks.title}${EN.version.checks.none}`);
    });

    it('FRAME_END_LOOSE FAIL with question: true and no question opened: its sentence, no question pointer, no empty question box', async () => {
      await show(wireRun({ versions: [wireVersion({ layer: 'FRAME', checks: [acted('FRAME_END_LOOSE', 'FAIL', 'CORRECT', 'frame', { question: true })], uncheckedLayers: [] })], questions: [] }));
      const items = [...host.querySelectorAll('[data-testid="photo-model-checks"] li')];
      expect(items.map((li) => li.textContent)).toEqual([EN.version.checks.FAIL.FRAME_END_LOOSE]);
      expect(host.querySelector('[data-check-note]')).toBeNull();
      expect(host.querySelector('[data-testid="photo-model-questions"]')).toBeNull();
      expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).not.toContain(EN.version.checks.other);
    });

    it('FRAME_UNMEASURED NOT_CHECKED on a FRAME version: the one sentence, and the frame named among what was not checked', async () => {
      await show(wireRun({ versions: [wireVersion({ layer: 'FRAME', band: 'GOOD', checks: [acted('FRAME_UNMEASURED', 'NOT_CHECKED', 'NONE', 'frame')], uncheckedLayers: ['frame'] })], questions: [] }));
      const unchecked = host.querySelector('[data-testid="photo-model-unchecked"]')!;
      expect(unchecked.textContent).toContain(EN.version.layer.frame);
      expect([...unchecked.querySelectorAll('li')].map((li) => li.textContent)).toEqual([EN.version.checks.NOT_CHECKED.FRAME_UNMEASURED]);
    });
  });

  describe('part 8 review: the sentence by what a row found, and which round made the version', () => {
    const row = (code: string, level: string, action: string, layer: string, extra: Record<string, unknown> = {}) => ({ ...check(code, level, layer), action, ...extra });
    const C = EN.version.checks;
    const findings = () => [...host.querySelectorAll('[data-testid="photo-model-checks"] li')].map((li) => li.firstChild!.textContent);
    const showWith = (version: Record<string, unknown>, handlers: { onCorrect?: (layer: string) => void; onConfirm?: (code: string) => void } = {}) => {
      const parsed = photoModelOf({ run: wireRun({ versions: [wireVersion({ uncheckedLayers: [], ...version })], questions: [] }) }).run!;
      return act(async () => root.render(
        <I18nextProvider i18n={i18n}>
          <PhotoModelVersionCard version={parsed.versions[0]!} questions={[]} {...handlers} />
        </I18nextProvider>,
      ));
    };

    it('COUNT_DIFFERS: the stated count, the scan, both or none sent each read a sentence that is true for it', async () => {
      const cases: [unknown, string][] = [[['STATED'], C.source.COUNT_DIFFERS.STATED], [['SCAN'], C.source.COUNT_DIFFERS.SCAN], [['STATED', 'SCAN'], C.FAIL.COUNT_DIFFERS], [undefined, C.FAIL.COUNT_DIFFERS], [['NEW_SOURCE'], C.FAIL.COUNT_DIFFERS]];
      for (const [sources, sentence] of cases) {
        await showWith({ layer: 'FRAME', origin: 'CORRECTION', parentVersionId: 'p', checks: [row('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts', sources === undefined ? {} : { sources })] });
        expect(findings(), JSON.stringify(sources)).toEqual([sentence]);
      }
      expect(C.FAIL.COUNT_DIFFERS).not.toBe(C.source.COUNT_DIFFERS.STATED);
    });

    it('PARTS_REMOVED as a FLAG on a first version: its sentence, the correction leads to the frame, no "taken away" and no "confirm"', async () => {
      const corrected: string[] = [];
      const confirmed: string[] = [];
      await showWith({ checks: [row('PARTS_REMOVED', 'FLAG', 'CORRECT', 'structure', { sources: ['FRAME_BARS_DRAFTED'] })], band: 'GOOD' }, { onCorrect: (layer) => corrected.push(layer), onConfirm: (code) => confirmed.push(code) });
      expect(findings()).toEqual([C.FLAG.PARTS_REMOVED]);
      expect(host.querySelector('[data-check-explain]')).toBeNull();
      expect(host.querySelector('[data-check-confirm]')).toBeNull();
      await click(button(C.correct));
      expect(corrected).toEqual(['frame']);
      expect(confirmed).toEqual([]);
    });

    it('PARTS_REMOVED FAIL: fewer frame bars alone reads its own sentence and keeps "confirm" without "a part was taken away"; with a part gone, both sentences', async () => {
      const corrected: string[] = [];
      await showWith({ layer: 'FRAME', origin: 'CORRECTION', parentVersionId: 'p', checks: [row('PARTS_REMOVED', 'FAIL', 'CORRECT', 'structure', { sources: ['FRAME_BARS'] })] }, { onCorrect: (layer) => corrected.push(layer), onConfirm: () => {} });
      expect(findings()).toEqual([C.source.PARTS_REMOVED.FRAME_BARS]);
      expect(host.querySelector('[data-check-explain]')).toBeNull();
      expect(host.querySelector('[data-check-confirm]')).not.toBeNull();
      await click(button(C.correct));
      expect(corrected).toEqual(['frame']);
      await showWith({ layer: 'PARTS', origin: 'CORRECTION', parentVersionId: 'p', checks: [row('PARTS_REMOVED', 'FAIL', 'CORRECT', 'structure', { sources: ['PARTS', 'FRAME_BARS'] })] }, { onCorrect: (layer) => corrected.push(layer), onConfirm: () => {} });
      expect(findings()).toEqual([`${C.FAIL.PARTS_REMOVED} ${C.source.PARTS_REMOVED.FRAME_BARS}`]);
      expect(host.querySelector('[data-check-explain]')!.textContent).toBe(C.explain.PARTS_REMOVED);
      await click(button(C.correct));
      expect(corrected).toEqual(['frame', 'structure']);
    });

    it('FRAME_UNMEASURED by its reason; plan rule 32(f): no sentence suggests a scan, and the old scan reasons read "not measured"', async () => {
      const cases: [string | undefined, string][] = [
        ['NO_SCAN', C.NOT_CHECKED.FRAME_UNMEASURED], ['SCAN_UNUSABLE', C.NOT_CHECKED.FRAME_UNMEASURED], ['NOT_THIN_FRAME', C.reason.FRAME_UNMEASURED.NOT_THIN_FRAME],
        ['FEET_UNMATCHED', C.reason.FRAME_UNMEASURED.FEET_UNMATCHED], ['BUDGET', C.reason.FRAME_UNMEASURED.OTHER], ['NOT_MEASURED', C.reason.FRAME_UNMEASURED.OTHER],
        ['SOMETHING_NEW', C.NOT_CHECKED.FRAME_UNMEASURED], [undefined, C.NOT_CHECKED.FRAME_UNMEASURED],
      ];
      for (const [reason, sentence] of cases) {
        await showWith({ layer: 'FRAME', origin: 'CORRECTION', parentVersionId: 'p', uncheckedLayers: ['frame'], checks: [row('FRAME_UNMEASURED', 'NOT_CHECKED', 'NONE', 'frame', reason ? { reason } : {})] });
        expect([...host.querySelectorAll('[data-testid="photo-model-unchecked"] li')].map((li) => li.textContent), String(reason)).toEqual([sentence]);
      }
      for (const own of Object.values(C.reason.FRAME_UNMEASURED)) expect(own).not.toMatch(/scan the product|new scan/i);
    });

    it('the version says which round and layer made it, and a frame correction run as parts says so', async () => {
      await showWith({});
      expect(host.querySelector('[data-testid="photo-model-version-origin"]')!.textContent).toBe(EN.history.first);
      expect(host.querySelector('[data-testid="photo-model-version-ran-as"]')).toBeNull();
      await showWith({ n: 3, origin: 'CORRECTION', layer: 'FRAME', parentVersionId: 'p', ranAs: 'PARTS' });
      expect(host.querySelector('[data-testid="photo-model-version-origin"]')!.textContent).toBe(`${EN.history.origin.CORRECTION} · ${EN.round.layer.FRAME.title}`);
      expect(host.querySelector('[data-testid="photo-model-version-ran-as"]')!.textContent).toBe(EN.version.ranAsParts);
      await showWith({ n: 3, origin: 'CORRECTION', layer: 'FRAME', parentVersionId: 'p', ranAs: 'FRAME' });
      expect(host.querySelector('[data-testid="photo-model-version-ran-as"]')).toBeNull();
      await showWith({ n: 4, origin: 'ANSWER', layer: null, parentVersionId: 'p' });
      expect(host.querySelector('[data-testid="photo-model-version-origin"]')!.textContent).toBe(EN.history.origin.ANSWER);
    });

    it('item 8: unknown FAIL codes in the accept step read the numbered neutral line, with or without a row; the history says other checks changed', () => {
      const text: PhotoModelText = (key, options) => photoModelText(i18n, key, options);
      const items = acceptItems(text, { confirm: [{ code: 'NEW_ONE', team: false }, { code: 'COUNT_DIFFERS', team: false }, { code: 'NEW_TWO', team: false }], layers: [], answered: [] } as unknown as AcceptRequirements, [
        { ...row('NEW_ONE', 'FAIL', 'CORRECT', 'structure') }, { ...row('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts'), sources: ['SCAN'] },
      ] as PhotoModelCheck[]);
      expect(items.map((item) => item.sentence)).toEqual([EN.accept.failOther.replace('{{n}}', '1'), C.source.COUNT_DIFFERS.SCAN, EN.accept.failOther.replace('{{n}}', '2')]);
      const changed = changedChecks(text, [], [row('NEW_FLAG', 'FLAG', 'CORRECT', 'structure') as PhotoModelCheck]);
      expect(changed).toEqual({ added: [], resolved: [], other: true });
      // A finding whose source changed is a change (new and fixed), not "no change".
      const before = [{ ...row('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts'), sources: ['STATED'] }] as PhotoModelCheck[];
      const after = [{ ...row('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts'), sources: ['SCAN'] }] as PhotoModelCheck[];
      expect(changedChecks(text, before, after)).toEqual({ added: [C.source.COUNT_DIFFERS.SCAN], resolved: [C.source.COUNT_DIFFERS.STATED], other: false });
    });

    it('review of bee8df2b (M1): the history compares what a finding found, source by source; a finding still there is never "fixed"', () => {
      const text: PhotoModelText = (key, options) => photoModelText(i18n, key, options);
      const counts = (...sources: string[]) => ({ ...row('COUNT_DIFFERS', 'FAIL', 'CORRECT', 'counts'), sources }) as PhotoModelCheck;
      const parts = (level: string, ...sources: string[]) => ({ ...row('PARTS_REMOVED', level, 'CORRECT', 'structure'), sources }) as PhotoModelCheck;
      // Version 2 found the stated count, version 3 the stated count and the scan: the scan's finding is new, nothing is fixed.
      expect(changedChecks(text, [counts('STATED')], [counts('STATED', 'SCAN')])).toEqual({ added: [C.source.COUNT_DIFFERS.SCAN], resolved: [], other: false });
      // The reverse: the scan's finding is gone, the stated count's stays.
      expect(changedChecks(text, [counts('STATED', 'SCAN')], [counts('SCAN')])).toEqual({ added: [], resolved: [C.source.COUNT_DIFFERS.STATED], other: false });
      // A part still gone, and now fewer frame bars too: only the frame bars are new.
      expect(changedChecks(text, [parts('FAIL', 'PARTS')], [parts('FAIL', 'PARTS', 'FRAME_BARS')])).toEqual({ added: [C.source.PARTS_REMOVED.FRAME_BARS], resolved: [], other: false });
      // Two atoms that read the same sentence (the drafted frame's, in a FAIL and then in a FLAG): neither new nor fixed; the part
      // that came back is.
      expect(changedChecks(text, [parts('FAIL', 'PARTS', 'FRAME_BARS_DRAFTED')], [parts('FLAG', 'FRAME_BARS_DRAFTED')])).toEqual({ added: [], resolved: [C.FAIL.PARTS_REMOVED], other: false });
      // The same finding on both sides: no change.
      expect(changedChecks(text, [counts('STATED', 'SCAN')], [counts('SCAN', 'STATED')])).toEqual({ added: [], resolved: [], other: false });
    });

    it('review of bee8df2b (m2): PARTS_REMOVED with sources of which none is known reads a neutral line, never "a part was taken away"', async () => {
      const text: PhotoModelText = (key, options) => photoModelText(i18n, key, options);
      expect(checkRowSentence(text, { code: 'PARTS_REMOVED', level: 'FAIL', sources: [] })).toBe(C.source.PARTS_REMOVED.UNKNOWN);
      expect(checkRowSentence(text, { code: 'PARTS_REMOVED', level: 'FLAG', sources: [] })).toBe(C.source.PARTS_REMOVED.UNKNOWN);
      // None sent: the level's own sentence, as before.
      expect(checkRowSentence(text, { code: 'PARTS_REMOVED', level: 'FAIL' })).toBe(C.FAIL.PARTS_REMOVED);
      // On the card: the neutral line, without the explanation.
      await showWith({ layer: 'PARTS', origin: 'CORRECTION', parentVersionId: 'p', checks: [{ ...row('PARTS_REMOVED', 'FAIL', 'CORRECT', 'structure'), sources: [] }] }, { onConfirm: () => {} });
      expect(findings()).toEqual([C.source.PARTS_REMOVED.UNKNOWN]);
      expect(host.querySelector('[data-check-explain]')).toBeNull();
    });

    it('an unknown FLAG that asks a correction of the vendor is not dropped silently: the neutral line', async () => {
      await showWith({ checks: [row('A_NEW_FLAG', 'FLAG', 'CORRECT', 'structure')] });
      expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${C.title}${C.other}`);
      // One that asks nothing stays silent (the builder's own repairs).
      await showWith({ checks: [row('A_NEW_FLAG', 'FLAG', 'NONE', 'structure')] });
      expect(host.querySelector('[data-testid="photo-model-checks"]')!.textContent).toBe(`${C.title}${C.none}`);
    });
  });

  it('a render storage no longer has (404) says so, without a retry; a 429 waits for its Retry-After before the retry', async () => {
    vi.useFakeTimers();
    try {
      mocks.apiBlob.mockImplementation(async (path: string) => {
        if (path.endsWith('/front')) throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'gone' });
        throw new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'slow' }, { retryAfterSeconds: 7 });
      });
      await show(wireRun());
      await flush();
      const front = host.querySelector('[data-render-state]')!;
      expect(front.getAttribute('data-render-state')).toBe('gone');
      expect(front.textContent).toBe(EN.version.fileGone);
      expect(front.querySelector('button')).toBeNull();
      await click(radios()[1]);
      await flush();
      const left = host.querySelector('[data-render-state="failed"]')!;
      expect(left.querySelector('[role="alert"]')!.textContent).toBe('Too many attempts. Try again in 7 seconds.');
      expect(left.querySelector('button')!.disabled).toBe(true);
      await act(async () => { vi.advanceTimersByTime(7_000); });
      expect(left.querySelector('button')!.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unknown action word is read as no action', () => {
    const state = photoModelOf({ run: wireRun({ versions: [wireVersion({ checks: [{ ...check('PART_FLOATS', 'FAIL'), action: 'SHRUG' }, { ...check('PATTERN_SEAM', 'FAIL'), action: 'TEAM' }] })] }), roundsLeft: 6, canStart: false });
    expect(state.run!.versions[0]!.checks.map((row) => row.action)).toEqual([null, 'TEAM']);
  });

  it('open questions are listed read-only, with the line that answering is coming', async () => {
    await show(wireRun({
      questions: [
        { id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: 'ignored', params: { count: 2 } },
        { id: 'q2', versionId: V, source: 'CHECK', code: 'BAR_END', kind: 'CHOICE', options: [], photoIndex: null, text: null, params: {} },
        { id: 'q3', versionId: V, source: 'MODEL', code: 'MATERIAL', kind: 'CHOICE', options: ['Meşe', 'Ceviz'], photoIndex: 2, text: 'Ayaklar metal mi?', params: {} },
        { id: 'q4', versionId: 'another-version', source: 'MODEL', code: 'X', kind: 'TEXT', options: [], photoIndex: null, text: 'Başka sürümün sorusu', params: {} },
        { id: 'q5', versionId: null, source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: {} },
      ],
    }));
    const items = [...host.querySelectorAll('[data-testid="photo-model-questions"] li')];
    expect(items.map((li) => li.textContent)).toEqual([
      EN.version.questions.CHECK.PARTS_INTERSECT, EN.version.questions.unknown, 'Ayaklar metal mi?Photo 3Meşe · Ceviz', EN.version.questions.CHECK.SIZE_MISMATCH,
    ]);
    expect(items[2]!.querySelector('[lang="tr"]')!.textContent).toBe('Ayaklar metal mi?');
    // Read-only: no field, no button to answer.
    expect(host.querySelectorAll('[data-testid="photo-model-questions"] input, [data-testid="photo-model-questions"] button, textarea, select')).toHaveLength(0);
    // Part 10: the "accepting is coming" line is gone; without `actions` the card ends with the questions.
    expect(host.querySelector('[data-testid="photo-model-soon"]')).toBeNull();
  });

  it('the model\'s own sentence is text, never markup', async () => {
    await show(wireRun({
      questions: [{ id: 'm', versionId: V, source: 'MODEL', code: 'X', kind: 'TEXT', options: ['<script>alert(1)</script>'], photoIndex: null, text: '<img src=x onerror="alert(1)"> vendorPhotoModel.run.title', params: {} }],
    }));
    const list = host.querySelector('[data-testid="photo-model-questions"]')!;
    expect(list.querySelector('img, script')).toBeNull();
    expect(list.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(list.textContent).toContain('<script>alert(1)</script>');
  });

  it('parts 12 and 13 take the seam: `actions` replaces the "coming" line', async () => {
    await show(wireRun(), i18n, <button type="button">Mark a region</button>);
    expect(host.querySelector('[data-testid="photo-model-soon"]')).toBeNull();
    expect(button('Mark a region')).toBeDefined();
  });

  it('a missing text never prints a key', async () => {
    const bare = await captureTestI18n({
      lng: 'en',
      missing: [
        'vendorPhotoModel.version.checks.FAIL.PARTS_INTERSECT', 'vendorPhotoModel.version.checks.NOT_CHECKED.DETAIL_UNCHECKED', 'vendorPhotoModel.version.layer.detail', 'vendorPhotoModel.version.view.left',
        'vendorPhotoModel.version.questions.CHECK.PARTS_INTERSECT', 'vendorPhotoModel.version.questions.unknown', 'vendorPhotoModel.version.title', 'captureAdvice.band.NEEDS_WORK',
        'vendorPhotoModel.version.preview.title', 'vendorPhotoModel.version.alt',
      ],
    });
    await show(wireRun(), bare);
    await flush();
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|captureAdvice\.|captureReview\./);
    // The view without a label has no button; the failing check without a sentence becomes the neutral line.
    expect(radios().map((radio) => radio.textContent)).toEqual(['Front', 'Front left', 'Front right', 'From above', 'Back left']);
    expect(body()).toContain(EN.version.checks.other);
    expect(host.querySelector('[data-capture-band]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-model-questions"]')).toBeNull();
    expect(images()[0]!.alt).toBe('Front');
  });
});

describe('OC-00 rule 12: nothing but check results, a band and sentences reaches the page', () => {
  it('a response carrying a score, a cost, a model name and a draft at every level shows none of them', async () => {
    const extra = { score: 87.5, layoutScore: 71, cost: 1.42, costUsd: '1.42 USD', spentUsd: 4.2, model: 'claude-fable-5-2-20261001', promptVersion: 'pm-draft-v3', draft: { parts: [{ id: 'SECRET_PART_seat' }] }, buildReport: { triangles: 41234 }, tokens: 31999, operationId: 'pm-run-1', failureCode: 'AI_MAX_TOKENS' };
    const version = wireVersion(extra);
    version.checks = [
      { ...check('PARTS_INTERSECT', 'FAIL', 'structure', { question: true }), ...extra, detail: { parts: ['SECRET_PART_seat', 'SECRET_PART_leg'], depthMm: 14.9, count: 2 } },
      { ...check('COLOUR_DIFFERS', 'FLAG', 'materials'), ...extra, detail: { deltaE: 23.7, material: 'SECRET_MATERIAL' } },
      { ...check('DETAIL_UNCHECKED', 'NOT_CHECKED', 'detail'), ...extra, detail: { handles: 4 } },
    ] as never;
    const run = wireRun({
      ...extra, status: 'READY', reason: 'COULD_NOT_BUILD', versions: [version],
      questions: [
        { id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: ['SECRET_OPTION'], photoIndex: null, text: 'SECRET_CHECK_TEXT', params: { count: 2, part: 'SECRET_PART_seat' }, ...extra },
      ],
    });
    const state = photoModelOf({ run, roundsLeft: 6, canStart: false, ...extra });
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoModelRunCard state={state} needs={[]} starting={false} startError={null} onStart={vi.fn()} cancelling={false} cancelError={null} onCancel={vi.fn()} />
        <PhotoModelVersionCard version={state.run!.versions[0]!} questions={state.run!.questions} />
      </I18nextProvider>,
    ));
    await flush();
    const html = host.innerHTML;
    for (const leak of ['87.5', '71', '1.42', '4.2', 'USD', 'claude', 'fable', 'pm-draft', 'SECRET', '41234', '31999', 'pm-run-1', 'AI_MAX_TOKENS', '14.9', '23.7', 'score', 'cost', 'draft', 'token', 'prompt']) {
      expect(html.toLowerCase(), leak).not.toContain(leak.toLowerCase());
    }
    // What is there: the band, the sentences of the checks, the question from its code.
    expect(host.querySelector('[data-capture-band]')!.textContent).toBe('Needs work');
    expect(body()).toContain(EN.version.checks.FAIL.PARTS_INTERSECT);
    expect(body()).toContain(EN.version.checks.FLAG.COLOUR_DIFFERS);
    expect(body()).toContain(EN.version.questions.CHECK.PARTS_INTERSECT);
  });

  type Tree = { [key: string]: string | Tree };
  const leaves = (tree: Tree, prefix = ''): [string, string][] => Object.entries(tree).flatMap(([key, value]) => (typeof value === 'string' ? [[`${prefix}${key}`, value] as [string, string]] : leaves(value, `${prefix}${key}.`)));

  it.each([['tr', TR], ['en', EN]] as const)('%s: no text of the page names a score, a cost, a model or the provider', (_lang, tree) => {
    for (const [key, value] of leaves(tree as unknown as Tree)) {
      expect(value, key).not.toMatch(/puan|skor|score|claude|anthropic|sonnet|opus|haiku|gpt|gemini|yapay zek|\bAI\b|dolar|USD|\$|ücret|maliyet|\bcost|bütçe|budget|token|prompt/i);
      expect(value.trim(), key).not.toBe('');
      expect(value, key).not.toMatch(/!|—|(?<!\d)–|–(?!\d)/);
    }
  });

  it('review of f25b24c6: "ask our team" names the 3D support page by its own title', () => {
    for (const [tree, root] of [[TR, tr], [EN, en]] as const) {
      expect(tree.limits.option.ASK_TEAM.toLowerCase()).toContain(root.vendor3d.title.toLowerCase());
      expect(tree.limits.askTeamLink.toLowerCase()).toContain(root.vendor3d.title.toLowerCase());
    }
  });

  it('tr and en hold the same keys', () => {
    expect(leaves(TR as unknown as Tree).map(([key]) => key).sort()).toEqual(leaves(EN as unknown as Tree).map(([key]) => key).sort());
  });

  it('the Turkish sentences that ask for something use the polite plural (owner answer 4)', () => {
    const asks = [...Object.values(TR.version.checks.FLAG), ...Object.values(TR.version.checks.NOT_CHECKED), TR.errors.PHOTO_DUPLICATE, TR.errors.PRODUCT_SIZE_REQUIRED, TR.errors.PHOTO_SET_REQUIRED, TR.start.need.photos, TR.start.need.size];
    for (const sentence of asks) expect(sentence).toMatch(/(ın|in|un|ün|ir|siniz)\.$/);
    for (const [key, value] of leaves(TR as unknown as Tree)) expect(value, key).not.toMatch(/\b(yükle|seç|dene|kaldır|ekle|kontrol et|başvur)\.$/);
  });
});

describe('photoModelErrorText: every code has its own sentence (OC-00 rule 19)', () => {
  const text = (key: string, options?: Record<string, unknown>) => photoModelText(i18n, key, options);
  const error = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'English message for developers', details });
  const CODES: [number, string][] = [
    [400, 'PHOTO_SLOTS_INVALID'], [400, 'PHOTO_SLOTS_MISSING'], [409, 'PHOTO_SET_EXISTS'], [403, 'PHOTO_SET_NOT_UPLOADER'], [404, 'PHOTO_SET_NOT_FOUND'], [409, 'PHOTO_SET_FULL'], [409, 'PHOTO_SET_BUSY'],
    [409, 'PHOTO_DUPLICATE'], [409, 'PHOTO_MODEL_WORKING'], [409, 'PHOTO_MODEL_CAP_REACHED'], [409, 'PHOTO_MODEL_RUN_ENDING'], [409, 'PHOTO_MODEL_IN_REVIEW'], [503, 'PHOTO_MODEL_UNAVAILABLE'], [403, 'PHOTO_MODEL_NOT_OPEN'],
    [503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED'], [503, 'PHOTO_MODEL_FILE_UNAVAILABLE'], [400, 'OBJECT_CAPTURE_CONSENT_REQUIRED'], [400, 'OBJECT_CAPTURE_CONSENT_OUTDATED'],
    [400, 'FRAMES_COUNT'], [400, 'IMAGE_FORMAT'], [400, 'IMAGE_INVALID'], [400, 'MULTIPART_LIMIT'], [400, 'MULTIPART_INVALID'], [413, 'PAYLOAD_TOO_LARGE'], [409, 'EVIDENCE_EXPIRED'],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE'], [503, 'EVIDENCE_BUSY'],
    [409, 'PRODUCT_SIZE_REQUIRED'], [409, 'PHOTO_SET_REQUIRED'], [409, 'PHOTO_SET_CONSENT_OUTDATED'], [409, 'PHOTO_MODEL_RUN_EXISTS'], [409, 'PHOTO_MODEL_DAY_LIMIT'], [409, 'PHOTO_MODEL_PRODUCT_LIMIT'],
    [409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING'], [503, 'PHOTO_MODEL_PAUSED'], [409, 'PHOTO_MODEL_NO_RUN'],
    [400, 'CONSENT_OUTDATED'], [400, 'CONSENT_TEXT_NOT_APPROVED'], [400, 'VALIDATION_FAILED'], [403, 'VENDOR_NOT_APPROVED'], [400, 'SURFACE_SPEC_INVALID'], [429, 'RATE_LIMITED'], [404, 'NOT_FOUND'], [403, 'FORBIDDEN'],
  ];

  const enErrors = EN.errors as unknown as Record<string, string & Record<string, string>>;
  const trErrors = TR.errors as unknown as Record<string, string & Record<string, string>>;
  it.each(CODES)('%i %s', (statusCode, code) => {
    const sentence = photoModelErrorText(text, 'en', error(statusCode, code));
    expect(sentence).toBe(enErrors[code]!.replace('{{min}}', '3').replace('{{max}}', '12'));
    expect(sentence).not.toContain('Code:');
    expect(sentence).not.toContain('English message');
    expect(sentence).not.toMatch(/\{\{|vendorPhotoModel/);
    expect(trErrors[code]).toBeTruthy();
  });

  it('PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE is gone: the API takes every FRAME correction (part 8)', () => {
    expect(enErrors.PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE).toBeUndefined();
    expect(trErrors.PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE).toBeUndefined();
    expect(enErrors.round!.PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE).toBeUndefined();
    expect(trErrors.round!.PHOTO_MODEL_FRAME_LAYER_UNAVAILABLE).toBeUndefined();
  });

  it('PHOTO_SET_IN_USE is gone: an idle run takes added photos as a round (part 9)', () => {
    expect(enErrors.PHOTO_SET_IN_USE).toBeUndefined();
    expect(trErrors.PHOTO_SET_IN_USE).toBeUndefined();
    expect((EN.slots.appendBlocked as Record<string, string>).IN_USE).toBeUndefined();
  });

  // Part 12: the round routes' codes, each with a sentence of its context (the same code means another thing on another route).
  const ROUND_CODES: ['round' | 'answers' | 'size' | 'append', number, string][] = [
    ['round', 400, 'ROUND_INVALID'], ['round', 400, 'LAYER_INVALID'], ['round', 400, 'LAYERS_MIXED'], ['round', 400, 'POINTS_COUNT'], ['round', 400, 'TEXT_INVALID'],
    ['round', 400, 'PHOTO_MARK_INVALID'], ['round', 400, 'RENDER_MARK_INVALID'], ['round', 400, 'COUNTS_INVALID'], ['round', 400, 'BASE_INVALID'],
    ['round', 409, 'PHOTO_MODEL_WORKING'], ['round', 409, 'PHOTO_MODEL_NO_RUN'], ['round', 409, 'PHOTO_MODEL_IN_REVIEW'],
    ['answers', 400, 'ANSWERS_INVALID'], ['answers', 400, 'BASE_INVALID'], ['answers', 400, 'QUESTION_UNKNOWN'], ['answers', 400, 'ANSWER_INVALID'],
    ['answers', 409, 'PHOTO_MODEL_WORKING'], ['answers', 409, 'PHOTO_MODEL_NO_RUN'], ['answers', 409, 'PHOTO_MODEL_IN_REVIEW'],
    ['size', 400, 'SIZE_ANSWER_INVALID'], ['size', 400, 'SIZE_INVALID'], ['size', 400, 'SIZE_SCAN_UNKNOWN'], ['size', 400, 'OPENING_SPEC_INVALID'], ['size', 409, 'PHOTO_MODEL_NOT_WAITING'], ['size', 409, 'PHOTO_MODEL_NO_RUN'],
    ['append', 409, 'PHOTO_MODEL_RUN_ENDING'], ['append', 409, 'PHOTO_MODEL_IN_REVIEW'],
  ];
  it.each(ROUND_CODES)('%s: %i %s has its own sentence', (context, statusCode, code) => {
    const sentence = photoModelErrorText(text, 'en', error(statusCode, code), context);
    expect(sentence).toBe(enErrors[context]![code]);
    expect(trErrors[context]![code]).toBeTruthy();
    expect(sentence).not.toMatch(/Code:|\{\{|vendorPhotoModel/);
  });

  it('the cap says which one was reached, in each context, never an amount', () => {
    for (const reason of ['ROUNDS', 'SPEND'] as const) {
      const failure = error(409, 'PHOTO_MODEL_CAP_REACHED', { reason, options: ['ACCEPT_EXISTING', 'ASK_TEAM'] });
      expect(photoModelErrorText(text, 'en', failure, 'round')).toBe(enErrors[`PHOTO_MODEL_CAP_REACHED_${reason}`]);
      expect(photoModelErrorText(text, 'en', failure, 'append')).toBe(enErrors.append![`PHOTO_MODEL_CAP_REACHED_${reason}`]);
      expect(photoModelErrorText(text, 'en', failure)).not.toMatch(/USD|\$|\d/);
    }
    // A reason this build does not know: the cap's general sentence.
    expect(photoModelErrorText(text, 'en', error(409, 'PHOTO_MODEL_CAP_REACHED', { reason: 'MOON' }), 'round')).toBe(enErrors.PHOTO_MODEL_CAP_REACHED);
  });

  it('the rating refusals are gone (a sentence may hold "1/2" or "%20"): no sentence for them, the neutral one with the code', () => {
    expect(enErrors.round!.TEXT_RATING).toBeUndefined();
    expect(enErrors.answers!.ANSWER_RATING).toBeUndefined();
    expect(photoModelErrorText(text, 'en', error(400, 'TEXT_RATING'), 'round')).toBe('This could not be done. Try again. (Code: TEXT_RATING)');
  });

  it('the sentences that can be told apart are: only codes that mean the same share one', () => {
    const sentences = CODES.map(([, code]) => enErrors[code]!);
    const shared = sentences.filter((sentence, index) => sentences.indexOf(sentence) !== index);
    // The consent text is "not published yet" under two codes (the photo routes' and the grant's).
    expect(shared).toEqual([EN.errors.CONSENT_TEXT_NOT_APPROVED]);
  });

  it('PHOTO_SLOTS_MISSING names the missing views from details.missing', () => {
    expect(photoModelErrorText(text, 'en', error(409, 'PHOTO_SLOTS_MISSING', { missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE'], ['NEW_SLOT']] }))).toBe('Missing view: Front left diagonal / Front right diagonal; Side. Add a photo of this view.');
    // OC-40: the group's older value is not named beside the two sides it stands for.
    expect(photoModelErrorText(text, 'en', error(409, 'PHOTO_SLOTS_MISSING', { missing: [['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']] }))).toBe('Missing view: Left side / Right side. Add a photo of this view.');
    expect(photoModelErrorText(text, 'en', error(409, 'PHOTO_SLOTS_MISSING', { missing: 'x' }))).toBe(EN.errors.PHOTO_SLOTS_MISSING);
  });

  it('PHOTO_MODEL_PREVIOUS_RUN_ENDING says when to try again, from details.retryAt', () => {
    const at = '2026-11-15T12:06:40.000Z';
    const sentence = photoModelErrorText(text, 'en', error(409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', { retryAt: at }));
    expect(sentence).toBe(`The product's previous model run is still closing. Try again after ${new Date(at).toLocaleString('en', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.`);
    expect(sentence).toMatch(/November/);
    expect(photoModelErrorText(text, 'en', error(409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', { retryAt: 'soon' }))).toBe(EN.errors.PHOTO_MODEL_PREVIOUS_RUN_ENDING);
  });

  it('an unknown code prints the neutral sentence with the code; a body without a code prints the status', () => {
    expect(photoModelErrorText(text, 'en', error(409, 'SOMETHING_NEW'))).toBe('This could not be done. Try again. (Code: SOMETHING_NEW)');
    expect(photoModelErrorText(text, 'en', error(502, 'ERROR'))).toBe('This could not be done. Try again. (Code: 502)');
    expect(photoModelErrorText(text, 'en', error(400, 'weird code <b>'))).toBe('This could not be done. Try again. (Code: 400)');
  });

  it('a request without an answer is the network\'s', () => {
    expect(photoModelErrorText(text, 'en', new TypeError('Failed to fetch'))).toBe(EN.errors.network);
  });
});
