// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import { photoModelOf } from '../../../vendor/photoModel.api';
import { PhotoModelRunCard } from './PhotoModelRunCard';

/** OC-24: while the DETAILED sentences are held back (OC-00 rule 29) no hint field or line shows and a start sends no hint. */
vi.mock('../../../lib/unreadSentences', async (original) => ({ ...(await original<object>()), DETAILED_ENGINE_SENTENCES_RELEASED: false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('OC-24 hint, flag off', () => {
  it('no field, no run line; the start is called with the engine alone', async () => {
    const onStart = vi.fn();
    const state = photoModelOf({
      run: { id: 'run-1', status: 'FAILED', engine: 'DETAILED', hint: 'krom ayak', canCancel: false, versions: [], questions: [], rounds: [] },
      engines: ['DETAILED', 'FAST'], canStart: true,
    });
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoModelRunCard state={state} needs={[]} starting={false} startError={null} onStart={onStart} cancelling={false} cancelError={null} onCancel={() => {}} />
      </I18nextProvider>,
    ));
    expect(host.querySelector('[data-testid="photo-model-hint-field"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-model-hint"]')).toBeNull();
    const start = [...host.querySelectorAll('button')].find((b) => b.textContent === en.vendorPhotoModel.start.button)!;
    await act(async () => start.click());
    expect(onStart).toHaveBeenCalledWith(null);
    expect(onStart.mock.calls[0]).toHaveLength(1);
  });
});
