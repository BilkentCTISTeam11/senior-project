// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../api/client';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import { resources } from '../../../i18n/resources';
import { PhotoEncodeError, type EncodedPhoto } from '../../../vendor/photoEncode';
import { photoSetOf, type PhotoSet, type PhotoUpload } from '../../../vendor/photoModel.api';
import { PhotoSlotsCard, type PhotoSetUse } from './PhotoSlotsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const EN = en.vendorPhotoModel;
/** The shared texts of `@keyif/scene-schema` (its built dist), as the web's resources load them. */
const ADVICE = (resources.en.translation as unknown as { captureAdvice: { slot: Record<string, string>; slotHint: Record<string, string> } }).captureAdvice;
const SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM', 'CLOSEUP'] as const;

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
let encode: ReturnType<typeof vi.fn<(file: Blob) => Promise<EncodedPhoto>>>;
let upload: ReturnType<typeof vi.fn<(productId: string, mode: 'create' | 'replace' | 'append', photos: readonly PhotoUpload[], onProgress: (sent: number | null) => void) => Promise<unknown>>>;
const handlers = { onUploaded: vi.fn(), onConsentUnreleased: vi.fn(), onPendingChange: vi.fn() };

const body = () => host.textContent ?? '';
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name);
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
const slot = (name: string) => host.querySelector(`[data-photo-slot="${name}"]`)!;
const jpeg = (name: string) => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], name, { type: 'image/jpeg' });

/** Chooses files for a slot the way the browser does: the hidden input's `files`, then a change event. */
const choose = (name: string, files: File[]) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(`[data-testid="photo-file-${name}"]`)!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

const setWith = (slots: (string | null)[], extra: Record<string, unknown> = {}): PhotoSet =>
  photoSetOf({
    id: 'set-1', createdAt: '2026-11-15T09:00:00.000Z', expiresAt: '2026-12-15T09:00:00.000Z',
    photos: slots.map((s, index) => ({ index, slot: s, width: 2048, height: 1536 })), missing: [], maxPhotos: 12, ...extra,
  })!;

const show = (props: { photoSet?: PhotoSet | null; consentGranted?: boolean; use?: PhotoSetUse; hasRun?: boolean } = {}, instance = i18n) =>
  act(async () =>
    root.render(
      <I18nextProvider i18n={instance}>
        <PhotoSlotsCard
          productId={P}
          photoSet={props.photoSet ?? null}
          consentGranted={props.consentGranted ?? true}
          use={props.use ?? null}
          hasRun={props.hasRun ?? false}
          {...handlers}
          encode={encode}
          upload={upload}
        />
      </I18nextProvider>,
    ),
  );

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  made = [];
  revoked = [];
  for (const handler of Object.values(handlers)) handler.mockReset();
  encode = vi.fn(async (file: Blob) => ({ blob: new Blob([file], { type: 'image/jpeg' }), quality: 0.9, width: 2048, height: 1536 }));
  upload = vi.fn(async () => ({}));
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:pick/${made.length + 1}`), made.at(-1)!)),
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

describe('PhotoSlotsCard: the slots', () => {
  it('every view a vendor can choose, each with its label and one sentence of what to shoot from the shared texts', async () => {
    await show();
    expect([...host.querySelectorAll('[data-photo-slot]')].map((li) => li.getAttribute('data-photo-slot'))).toEqual([...SLOTS]);
    for (const name of SLOTS) {
      expect(slot(name).querySelector('h3')!.textContent).toBe(ADVICE.slot[name]);
      expect(slot(name).textContent).toContain(ADVICE.slotHint[name]);
    }
  });

  it('says which are required, which one of two, which optional, and which are still missing', async () => {
    await show();
    expect(slot('FRONT').textContent).toContain(EN.slots.required);
    for (const side of ['SIDE_LEFT', 'SIDE_RIGHT']) expect(slot(side).textContent).toContain(EN.slots.oneOfSides);
    expect(slot('DIAGONAL_LEFT').textContent).toContain(EN.slots.oneOf);
    expect(slot('DIAGONAL_RIGHT').textContent).toContain(EN.slots.oneOf);
    for (const name of ['BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM']) expect(slot(name).textContent).toContain(EN.slots.optional);
    expect(slot('CLOSEUP').textContent).toContain(EN.slots.optional);
    const missing = () => [...host.querySelectorAll('[data-missing]')].map((li) => li.getAttribute('data-photo-slot'));
    expect(missing()).toEqual(['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT']);
    // A chosen photo fills its slot; one diagonal fills both.
    await choose('FRONT', [jpeg('a.jpg')]);
    await choose('DIAGONAL_RIGHT', [jpeg('b.jpg')]);
    expect(missing()).toEqual(['SIDE_LEFT', 'SIDE_RIGHT']);
    // Fewer than three is said first; with three, the missing view.
    expect(body()).toContain('Choose at least 3 photos.');
    await choose('BACK', [jpeg('c.jpg')]);
    expect(body()).toContain(EN.slots.reason.missing.replace('{{slots}}', `${ADVICE.slot.SIDE_LEFT} / ${ADVICE.slot.SIDE_RIGHT}`));
    await choose('SIDE_RIGHT', [jpeg('d.jpg')]);
    expect(missing()).toEqual([]);
  });

  it('a stored set: how many each slot holds, the total and the date the photos are deleted', async () => {
    await show({ photoSet: setWith(['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP', 'CLOSEUP']) });
    expect(host.querySelector('[data-testid="photo-slots"]')!.getAttribute('data-photo-mode')).toBe('append');
    expect(slot('CLOSEUP').textContent).toContain('Photos stored: 2');
    expect(slot('BACK').textContent).not.toContain('Photos stored');
    expect(body()).toContain('Photos in total: 5 / 12');
    expect(body()).toMatch(/The photos are deleted on .*2026 at the latest\./);
    expect(host.querySelectorAll('[data-missing]')).toHaveLength(0);
  });

  it('OC-40: a set stored with the older "side" keeps its row, which counts for the requirement and takes no new file', async () => {
    await show({ photoSet: setWith(['FRONT', 'DIAGONAL_LEFT', 'SIDE']) });
    expect(slot('SIDE').textContent).toContain('Photos stored: 1');
    expect(slot('SIDE').querySelector('input, button')).toBeNull();
    expect(slot('SIDE_LEFT').querySelector('input')).not.toBeNull();
    expect(host.querySelectorAll('[data-missing]')).toHaveLength(0);
  });

  it('a missing text never prints a key: a slot without a label is not offered, one without a hint shows its label alone', async () => {
    const bare = await captureTestI18n({ lng: 'en', missing: ['captureAdvice.slot.BACK', 'captureAdvice.slotHint.FRONT', 'vendorPhotoModel.slots.missing', 'vendorPhotoModel.slots.title', 'vendorPhotoModel.slots.reason.min'] });
    await show({}, bare);
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|captureAdvice\./);
    expect(host.querySelector('[data-photo-slot="BACK"]')).toBeNull();
    expect(slot('FRONT').querySelector('h3')!.textContent).toBe(ADVICE.slot.FRONT);
    expect(slot('FRONT').textContent).not.toContain(ADVICE.slotHint.FRONT);
  });
});

describe('PhotoSlotsCard: choosing and sending', () => {
  const chooseComplete = async () => {
    await choose('FRONT', [jpeg('front.jpg')]);
    await choose('DIAGONAL_LEFT', [jpeg('diag.jpg')]);
    await choose('SIDE_LEFT', [jpeg('side.jpg')]);
  };

  it('OC-37: the browser asks before chosen photos are lost to a reload; nothing is asked without them, or after the upload', async () => {
    const asked = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    await show();
    expect(asked()).toBe(false);
    await chooseComplete();
    expect(asked()).toBe(true);
    await act(async () => { (button(EN.slots.upload) as HTMLButtonElement).click(); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(asked()).toBe(false);
  });

  it('the upload waits for three photos with every required view, and for the consent', async () => {
    await show({ consentGranted: false });
    const send = () => button(EN.slots.upload) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    expect(host.querySelector('[data-testid="photo-upload-reason"]')!.textContent).toBe('Choose at least 3 photos.');
    await chooseComplete();
    expect(host.querySelector('[data-testid="photo-upload-reason"]')!.textContent).toBe(EN.slots.reason.consent);
    expect(send().disabled).toBe(true);
    await show({ consentGranted: true });
    expect(host.querySelector('[data-testid="photo-upload-reason"]')).toBeNull();
    expect(send().disabled).toBe(false);
    expect(handlers.onPendingChange).toHaveBeenLastCalledWith(true);
  });

  it('create: each photo encoded, then sent with its view, with the progress shown', async () => {
    let progress: (sent: number | null) => void = () => undefined;
    let finish: () => void = () => undefined;
    upload.mockImplementation((_id, _mode, _photos, onProgress) => {
      progress = onProgress;
      return new Promise((resolve) => { finish = () => resolve({}); });
    });
    await show();
    await chooseComplete();
    await click(button(EN.slots.upload));
    await flush();
    expect(encode).toHaveBeenCalledTimes(3);
    expect(upload).toHaveBeenCalledTimes(1);
    const [id, mode, photos] = upload.mock.calls[0]!;
    expect([id, mode]).toEqual([P, 'create']);
    expect(photos.map((photo) => photo.slot)).toEqual(['FRONT', 'DIAGONAL_LEFT', 'SIDE_LEFT']);
    await act(async () => progress(0.5));
    expect(host.querySelector('[data-testid="photo-progress"]')!.textContent).toContain('Uploading photos: 50%');
    expect(host.querySelector<HTMLProgressElement>('progress')!.value).toBe(50);
    await act(async () => progress(null));
    expect(host.querySelector('[data-testid="photo-progress"]')!.textContent).toContain(EN.slots.uploadingUnknown);
    await act(async () => finish());
    await flush();
    expect(body()).toContain(EN.slots.uploaded);
    expect(handlers.onUploaded).toHaveBeenCalledTimes(1);
    // The thumbnails of the sent photos are released.
    expect(revoked.sort()).toEqual([...made].sort());
    expect(handlers.onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it('removing a chosen photo revokes its thumbnail; leaving the page revokes the rest', async () => {
    await show();
    await choose('CLOSEUP', [jpeg('1.jpg'), jpeg('2.jpg'), jpeg('3.jpg')]);
    expect(slot('CLOSEUP').querySelectorAll('img')).toHaveLength(3);
    await click(button('Remove photo 2 of the Close detail view'));
    expect(revoked).toEqual(['blob:pick/2']);
    expect(slot('CLOSEUP').querySelectorAll('img')).toHaveLength(2);
    act(() => root.unmount());
    expect(revoked.sort()).toEqual(['blob:pick/1', 'blob:pick/2', 'blob:pick/3']);
    root = createRoot(host);
  });

  it('more than the set holds: the rest are not taken, and it says so', async () => {
    await show({ photoSet: setWith(Array.from({ length: 10 }, (_, i) => (i === 0 ? 'FRONT' : i === 1 ? 'SIDE' : i === 2 ? 'DIAGONAL_LEFT' : 'CLOSEUP'))) });
    await choose('BACK', [jpeg('1.jpg'), jpeg('2.jpg'), jpeg('3.jpg')]);
    expect(slot('BACK').querySelectorAll('img')).toHaveLength(2);
    expect(body()).toContain(EN.slots.full.replace('{{max}}', '12'));
  });

  it.each([
    ['UNREADABLE', 'side.jpg could not be opened. Choose a JPEG or PNG photo.'],
    ['NOT_JPEG', EN.slots.encode.NOT_JPEG.replace('{{name}}', 'side.jpg')],
    ['NOT_BASELINE', EN.slots.encode.NOT_BASELINE.replace('{{name}}', 'side.jpg')],
    ['TOO_LARGE', EN.slots.encode.TOO_LARGE.replace('{{name}}', 'side.jpg')],
  ] as const)('an encode failure (%s) names the photo, and nothing is sent', async (reason, sentence) => {
    encode.mockImplementation(async (file: Blob) => {
      if ((file as File).name === 'side.jpg') throw new PhotoEncodeError(reason);
      return { blob: new Blob(['x'], { type: 'image/jpeg' }), quality: 0.9, width: 1, height: 1 };
    });
    await show();
    await chooseComplete();
    await click(button(EN.slots.upload));
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(sentence);
    expect(upload).not.toHaveBeenCalled();
    // The choice stays, so the vendor can swap the one photo.
    expect(slot('SIDE_LEFT').querySelectorAll('img')).toHaveLength(1);
  });

  it('a refused upload says why in its own sentence, and reads the set again when the server\'s picture differs', async () => {
    upload.mockRejectedValue(new ApiError({ statusCode: 409, code: 'PHOTO_SET_EXISTS', message: 'x' }));
    await show();
    await chooseComplete();
    await click(button(EN.slots.upload));
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(en.vendorPhotoModel.errors.PHOTO_SET_EXISTS);
    expect(handlers.onUploaded).toHaveBeenCalledTimes(1);
    // A 400 is about the photos sent: nothing to read again.
    handlers.onUploaded.mockReset();
    upload.mockRejectedValue(new ApiError({ statusCode: 400, code: 'IMAGE_FORMAT', message: 'x' }));
    await click(button(EN.slots.upload));
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(en.vendorPhotoModel.errors.IMAGE_FORMAT);
    expect(handlers.onUploaded).not.toHaveBeenCalled();
  });

  it('the server says the consent text is not released: the page is told, the sentence is shown', async () => {
    upload.mockRejectedValue(new ApiError({ statusCode: 503, code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED', message: 'x' }));
    await show();
    await chooseComplete();
    await click(button(EN.slots.upload));
    await flush();
    expect(handlers.onConsentUnreleased).toHaveBeenCalledTimes(1);
    expect(body()).not.toMatch(/PHOTO_MODEL_CONSENT_TEXT_UNRELEASED/);
  });
});

describe('PhotoSlotsCard: append and replace', () => {
  const complete = ['FRONT', 'DIAGONAL_LEFT', 'SIDE'];

  it('append: chosen photos go behind the stored ones through the photos route', async () => {
    await show({ photoSet: setWith(complete) });
    await choose('CLOSEUP', [jpeg('c.jpg')]);
    await click(button(EN.slots.append));
    await flush();
    expect(upload.mock.calls[0]![1]).toBe('append');
    expect(upload.mock.calls[0]![2].map((photo) => photo.slot)).toEqual(['CLOSEUP']);
  });

  it('append to an idle run (ROUND): says first that it starts a round and counts against the rounds left, asks again, then sends', async () => {
    const onSent = vi.fn();
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <PhotoSlotsCard productId={P} photoSet={setWith(complete)} consentGranted use="ROUND" hasRun roundsLeft={4} onSent={onSent} {...handlers} encode={encode} upload={upload} />
        </I18nextProvider>,
      ),
    );
    // Before anything is chosen.
    expect(host.querySelector('[data-testid="append-round"]')!.textContent).toBe(EN.slots.appendRound_other.replace('{{count}}', '4'));
    await choose('CLOSEUP', [jpeg('c.jpg')]);
    await click(button(EN.slots.append));
    const dialog = host.querySelector('[data-testid="append-confirm"]')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain(EN.slots.appendRoundWarn);
    expect(upload).not.toHaveBeenCalled();
    await click(button(EN.slots.appendRoundConfirm));
    await flush();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![1]).toBe('append');
    // What was stored is handed on with the number of its first photo: behind the three stored ones.
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(onSent.mock.calls[0]![0]).toBe('append');
    expect(onSent.mock.calls[0]![2]).toBe(3);
  });

  it('append refused on the append route\'s own terms: the cap says which, an ended run says so', async () => {
    upload.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'PHOTO_MODEL_CAP_REACHED', message: 'x', details: { reason: 'ROUNDS', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] } }));
    await show({ photoSet: setWith(complete) });
    await choose('CLOSEUP', [jpeg('c.jpg')]);
    await click(button(EN.slots.append));
    await flush();
    expect(body()).toContain(EN.errors.append.PHOTO_MODEL_CAP_REACHED_ROUNDS);
  });

  it.each([['WORKING', EN.slots.appendBlocked.WORKING], ['CLOSED', EN.slots.appendBlocked.CLOSED]] as const)('append while a run cannot take photos (%s): refused with its sentence before anything is chosen', async (use, sentence) => {
    await show({ photoSet: setWith(complete), use, hasRun: true });
    expect(host.querySelector('[data-testid="photo-upload-reason"]')!.textContent).toBe(sentence);
    expect((button(`Choose a photo for the ${ADVICE.slot.CLOSEUP} view`) as HTMLButtonElement).disabled).toBe(true);
    expect((button(EN.slots.append) as HTMLButtonElement).disabled).toBe(true);
    // Replacing stays possible.
    expect((button(EN.slots.replaceStart) as HTMLButtonElement).disabled).toBe(false);
  });

  it('replace warns first that it ends the run, and sends nothing until confirmed', async () => {
    await show({ photoSet: setWith(complete), use: 'ROUND', hasRun: true });
    await click(button(EN.slots.replaceStart));
    expect(host.querySelector('[data-testid="photo-slots"]')!.getAttribute('data-photo-mode')).toBe('replace');
    expect(host.querySelector('[data-testid="replace-mode"]')!.textContent).toBe(`${EN.slots.replaceMode} ${EN.slots.replaceModeRun}`);
    await choose('FRONT', [jpeg('1.jpg')]);
    await choose('DIAGONAL_RIGHT', [jpeg('2.jpg')]);
    await choose('SIDE_LEFT', [jpeg('3.jpg')]);
    await click(button(EN.slots.replaceUpload));
    const dialog = host.querySelector('[data-testid="replace-confirm"]')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain(EN.slots.replaceWarnRun);
    expect(upload).not.toHaveBeenCalled();
    // Keeping the present photos sends nothing.
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === EN.slots.keep));
    expect(upload).not.toHaveBeenCalled();
    await click(button(EN.slots.replaceUpload));
    await click(button(EN.slots.replaceConfirm));
    await flush();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![1]).toBe('replace');
  });

  it('replace without a live run: the plain warning', async () => {
    await show({ photoSet: setWith(complete) });
    await click(button(EN.slots.replaceStart));
    expect(host.querySelector('[data-testid="replace-mode"]')!.textContent).toBe(EN.slots.replaceMode);
    for (const name of ['FRONT', 'DIAGONAL_LEFT', 'SIDE_LEFT']) await choose(name, [jpeg(`${name}.jpg`)]);
    await click(button(EN.slots.replaceUpload));
    expect(host.querySelector('[data-testid="replace-confirm"]')!.textContent).toContain(EN.slots.replaceWarn);
    // Back out of replacing: the stored set is shown again.
    await click(button(EN.slots.keep));
    await click(button(EN.slots.replaceCancel));
    expect(host.querySelector('[data-testid="photo-slots"]')!.getAttribute('data-photo-mode')).toBe('append');
  });

  it('every control is at least 44 px high by its class', async () => {
    await show({ photoSet: setWith(complete) });
    await choose('BACK', [jpeg('b.jpg')]);
    for (const control of host.querySelectorAll('button')) expect(control.className, control.textContent ?? '').toMatch(/min-h-11/);
  });
});
