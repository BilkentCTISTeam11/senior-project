// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import { ReviewImage } from '../../../components/capture/ReviewImage';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import { encodeProductPhoto } from '../../../vendor/photoEncode';
import { photoModelOf, photoSetOf, type PhotoUpload } from '../../../vendor/photoModel.api';
import { PhotoModelAnswers } from './PhotoModelAnswers';
import { answerLine } from './PhotoModelHistory';
import { photoModelText } from './photoModelText';
import { PhotoSlotsCard } from './PhotoSlotsCard';

/** The minors of the review of the committed vendor page, each with the test that fails without its fix. */
const mocks = vi.hoisted(() => ({ apiBlob: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), apiBlob: mocks.apiBlob }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EN = en.vendorPhotoModel;
let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  made = [];
  revoked = [];
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:m/${made.length + 1}`), made.at(-1)!)),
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
  vi.useRealTimers();
});

describe('allow-lists', () => {
  it('a question\'s params keep only `count` and the six millimetre figures', () => {
    const state = photoModelOf({
      run: { id: 'r', status: 'READY', canCancel: true, versions: [], rounds: [], questions: [
        { id: 'q', versionId: null, source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: [], photoIndex: null, text: null, params: { scanLongMm: 1200, declaredHeightMm: 800, count: 2, costUsd: 0.4, secret: 7, flag: true } },
      ] },
    });
    expect(state.run!.questions[0]!.params).toEqual({ scanLongMm: 1200, declaredHeightMm: 800, count: 2 });
  });

  it('a model-written choice never becomes part of a key; a check\'s choice code is looked up', () => {
    const looked: string[] = [];
    const text = (key: string, options?: Record<string, unknown>) => (looked.push(key), photoModelText(i18n, key, options));
    expect(answerLine(text, { questionId: 'q', code: 'MODEL_X', kind: 'CHOICE', answer: { choice: 'title' }, text: 'Which?', fromModel: true })).toBe('Which? Answer: title');
    expect(looked.some((key) => key.startsWith('answers.option'))).toBe(false);
    looked.length = 0;
    answerLine(text, { questionId: 'q', code: 'SIZE_MISMATCH', kind: 'CHOICE', answer: { choice: 'KEEP_ENTERED' }, text: null, fromModel: false });
    expect(looked).toContain('answers.option.SIZE_MISMATCH.KEEP_ENTERED');
  });

  it('a CHECK question this build has no sentence for is listed read-only under the neutral line', async () => {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoModelAnswers
          questions={[{ id: 'q', versionId: 'v', source: 'CHECK', code: 'NEW_CHECK', kind: 'YES_NO', options: [], choices: [], photoIndex: null, text: null, params: {} }]}
          versionId="v" roundsLeft={3} disabledReason={null} onSend={vi.fn()}
        />
      </I18nextProvider>,
    ));
    const item = host.querySelector('[data-question="q"]')!;
    expect(item.textContent).toContain(EN.version.questions.unknown);
    expect(item.textContent).toContain(EN.answers.unanswerable);
    expect(item.querySelectorAll('button')).toHaveLength(0);
  });
});

describe('the slots card', () => {
  const set = (count: number) => photoSetOf({ id: 'set-1', photos: Array.from({ length: count }, (_, index) => ({ index, slot: ['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP', 'CLOSEUP'][index] ?? 'CLOSEUP', width: 1, height: 1 })), missing: [], maxPhotos: 12 })!;
  const choose = (name: string, files: File[]) => act(async () => {
    const input = host.querySelector<HTMLInputElement>(`[data-testid="photo-file-${name}"]`)!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'c.jpg', { type: 'image/jpeg' });
  const encode = vi.fn(async (file: Blob) => ({ blob: new Blob([file], { type: 'image/jpeg' }), quality: 0.9, width: 2048, height: 1536 }));

  it('append: the numbers of the sent photos come from the server\'s set after the upload, not from the page\'s old copy', async () => {
    const onSent = vi.fn<(mode: string, photos: readonly PhotoUpload[], first: number) => void>();
    // The page saw 3 photos; another member added one meanwhile: the server's set has 5 after this append.
    const upload = vi.fn(async () => set(5) && { id: 'set-1', photos: Array.from({ length: 5 }, (_, index) => ({ index, slot: 'FRONT', width: 1, height: 1 })), missing: [], maxPhotos: 12 });
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoSlotsCard productId="22222222-2222-4222-8222-222222222222" photoSet={set(3)} consentGranted use={null} hasRun={false} onUploaded={vi.fn()} onConsentUnreleased={vi.fn()} onSent={onSent} encode={encode} upload={upload} />
      </I18nextProvider>,
    ));
    await choose('CLOSEUP', [jpeg()]);
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === EN.slots.append)!.click());
    await flush();
    expect(onSent.mock.calls[0]![2]).toBe(4);
  });

  it('a chosen file\'s thumbnail is a small preview where the browser can make one, never the original file', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn());
    const small = new Blob(['thumb'], { type: 'image/jpeg' });
    const thumbnail = vi.fn(async () => small);
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoSlotsCard productId="22222222-2222-4222-8222-222222222222" photoSet={null} consentGranted use={null} hasRun={false} onUploaded={vi.fn()} onConsentUnreleased={vi.fn()} encode={encode} thumbnail={thumbnail} upload={vi.fn()} />
      </I18nextProvider>,
    ));
    const file = jpeg();
    await choose('FRONT', [file]);
    await flush();
    expect(thumbnail).toHaveBeenCalledWith(file);
    expect((URL.createObjectURL as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([blob]) => blob)).toEqual([small]);
    expect(host.querySelector('[data-photo-slot="FRONT"] img')!.getAttribute('src')).toBe('blob:m/1');
  });
});

describe('the encoder releases the canvas when it fails', () => {
  it('a canvas that cannot draw: the encode throws and the canvas is zeroed', async () => {
    const canvases: HTMLCanvasElement[] = [];
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const element = create(tag);
      if (tag === 'canvas') {
        canvases.push(element as HTMLCanvasElement);
        (element as HTMLCanvasElement).getContext = (() => null) as never;
      }
      return element;
    }) as typeof document.createElement);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    await expect(encodeProductPhoto(new Blob(['x']))).rejects.toBeTruthy();
    expect(canvases.length).toBeGreaterThan(0);
    for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
    vi.restoreAllMocks();
  });
});

describe('a review image held as a blob honours the throttle', () => {
  it('429 with Retry-After: its own sentence, and the retry waits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    mocks.apiBlob.mockImplementation(async () => { throw new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' }, { retryAfterSeconds: 5 }); });
    await act(async () => root.render(<I18nextProvider i18n={i18n}><ReviewImage identity="a:front" alt="x" source={{ apiPath: '/admin/assets/a/photo-model/renders/front' }} /></I18nextProvider>));
    await flush();
    const failed = host.querySelector('[data-review-image-failed]')!;
    expect(failed.getAttribute('data-rate-limited')).toBe('true');
    expect(failed.textContent).toContain(en.captureReview.rateLimited);
    expect(failed.querySelector('button')!.disabled).toBe(true);
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(host.querySelector<HTMLButtonElement>('[data-review-image-failed] button')!.disabled).toBe(false);
  });
});

describe('PhotoModelLink on the model page', () => {
  it('is 44 px high: the model page no longer narrows it', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(`${process.cwd()}/src/pages/vendor/VendorModelPage.tsx`, 'utf8');
    expect(source).toMatch(/<PhotoModelLink productId=\{product\.data\.id\} \/>/);
    expect(readFileSync(`${process.cwd()}/src/pages/vendor/photoModel/PhotoModelLink.tsx`, 'utf8')).toContain('min-h-11');
  });
});
