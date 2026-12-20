// @vitest-environment jsdom
import { getLegalDocument } from '@keyif/legal';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import { meQueryKey, type Me } from '../../../auth/auth.api';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import en from '../../../i18n/locales/en.json';
import { type ConsentText, photoConsentAgain, photoConsentState, photoConsentText, useGrantPhotoConsent } from '../../../vendor/photoConsent';
import { PhotoConsentStep } from './PhotoConsentStep';
import { PhotoModelLink } from './PhotoModelLink';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EN = en.vendorPhotoModel;
let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const body = () => host.textContent ?? '';
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
// React Query tells its observers on a timer (`notifyManager`), so a flush includes a macrotask turn.
const flush = () => act(async () => { for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  mocks.api.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('photoConsentText: the legal package\'s text, as it is', () => {
  it('version 2 in the page\'s language with the package\'s hash and draft flag; Turkish for any other language', () => {
    const shown = photoConsentText(2, 'en-GB')!;
    const document = getLegalDocument('OBJECT_CAPTURE', 2, 'en')!;
    expect(shown).toEqual({ version: 2, locale: 'en', sha256: document.sha256, markdown: document.markdown, draft: document.draft });
    expect(photoConsentText(2, 'de')!.locale).toBe('tr');
    expect(photoConsentText(99, 'tr')).toBeNull();
  });
});

describe('OC-28 §10: OBJECT_CAPTURE text v3 (way B, a non-material change)', () => {
  it('this build holds v3 (tr, en), released (2026-12-20) with its own hash; the library line in the safer wording', () => {
    for (const language of ['tr', 'en']) {
      const v3 = photoConsentText(3, language)!;
      expect(v3).toMatchObject({ version: 3, locale: language, draft: false });
      expect(v3.sha256).not.toBe(photoConsentText(2, language)!.sha256);
    }
    expect(photoConsentText(3, 'en')!.markdown).toContain('is removed before it is sent.');
    expect(photoConsentText(3, 'tr')!.markdown).toContain('gönderilmeden önce silinir.');
  });
  it('a v2 grant with /me latest 3 is granted (the server says CURRENT, or by its version without the field): no re-consent', () => {
    const policy = { enabled: true, grantable: true, latest: 3, required: 1 };
    const grant = { type: 'OBJECT_CAPTURE', grantedAt: '2026-11-01T00:00:00.000Z', withdrawnAt: null, textVersion: 2 };
    expect(photoConsentState({ consents: [grant], objectCaptureConsent: { ...policy, productPhotos: 'CURRENT' } } as never, true)).toBe('granted');
    expect(photoConsentState({ consents: [grant], objectCaptureConsent: policy } as never, true)).toBe('granted');
    expect(photoConsentAgain({ consents: [grant], objectCaptureConsent: { ...policy, productPhotos: 'CURRENT' } } as never)).toBe(false);
  });
});

describe('photoConsentState', () => {
  const policy = (extra: Partial<NonNullable<Me['objectCaptureConsent']>> = {}) => ({ enabled: true, grantable: true, latest: 2, required: 1, ...extra });
  const grant = (textVersion: number | null, withdrawnAt: string | null = null) => ({ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-01T00:00:00.000Z', withdrawnAt, textVersion });
  it.each([
    ['loading', undefined, true],
    ['granted', { consents: [grant(2)], objectCaptureConsent: policy() }, true],
    ['granted', { consents: [grant(1), grant(3)], objectCaptureConsent: policy({ latest: 3 }) }, true],
    ['ask', { consents: [grant(1)], objectCaptureConsent: policy() }, true],
    ['ask', { consents: [grant(2, '2026-11-02T00:00:00.000Z')], objectCaptureConsent: policy() }, true],
    ['unreleased', { consents: [], objectCaptureConsent: policy({ latest: 1 }) }, true],
    ['unreleased', { consents: [], objectCaptureConsent: policy({ grantable: false }) }, true],
    ['unreleased', { consents: [], objectCaptureConsent: policy() }, false],
    ['off', { consents: [], objectCaptureConsent: policy({ enabled: false }) }, true],
    ['off', { consents: [] }, true],
  ] as const)('%s', (expected, me, hasText) => {
    expect(photoConsentState(me as Pick<Me, 'consents' | 'objectCaptureConsent'> | undefined, hasText)).toBe(expected);
  });
  it('a grant the server refused does not count: ask again (or the feature\'s own state); another grant of the same version does', () => {
    const refused = ['2026-11-01T00:00:00.000Z'];
    const newer = { ...grant(2), grantedAt: '2026-11-15T00:00:00.000Z' };
    expect(photoConsentState({ consents: [grant(2)], objectCaptureConsent: policy() } as never, true, refused)).toBe('ask');
    expect(photoConsentState({ consents: [grant(2)], objectCaptureConsent: policy({ grantable: false }) } as never, true, refused)).toBe('unreleased');
    expect(photoConsentState({ consents: [grant(2), newer], objectCaptureConsent: policy() } as never, true, refused)).toBe('granted');
  });
  it('C2: the server\'s `productPhotos` decides when it is sent; OUTDATED asks again with the "again" line', () => {
    const at = (productPhotos: 'CURRENT' | 'OUTDATED' | 'NONE', extra = {}) => ({ consents: [grant(2)], objectCaptureConsent: policy({ productPhotos, ...extra }) }) as never;
    // A version-2 grant the server does not count (another wording, a locale not released): not granted, asked again.
    expect(photoConsentState(at('OUTDATED'), true)).toBe('ask');
    expect(photoConsentAgain(at('OUTDATED'))).toBe(true);
    expect(photoConsentState(at('OUTDATED', { grantable: false }), true)).toBe('unreleased');
    expect(photoConsentState(at('NONE'), true)).toBe('ask');
    expect(photoConsentAgain(at('NONE'))).toBe(false);
    expect(photoConsentState(at('CURRENT'), true)).toBe('granted');
    // The server's state replaces the session's refused grants: CURRENT stands, and "again" follows the server alone.
    expect(photoConsentState(at('CURRENT'), true, ['2026-11-01T00:00:00.000Z'])).toBe('granted');
    expect(photoConsentAgain(at('CURRENT'), ['2026-11-01T00:00:00.000Z'])).toBe(false);
    // A server without the field: the session's refused grants, as before.
    expect(photoConsentAgain({ consents: [grant(2)], objectCaptureConsent: policy() } as never, ['x'])).toBe(true);
  });
});

describe('PhotoConsentStep (the phone\'s ConsentCard is the reference)', () => {
  const draft = photoConsentText(2, 'en')!;
  const released: ConsentText = { ...draft, draft: false };
  const show = (state: Parameters<typeof PhotoConsentStep>[0]['state'], consent: ConsentText | null = draft, extra: { busy?: boolean; error?: string | null; onGrant?: (shown: ConsentText) => void } = {}) =>
    act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoConsentStep state={state} consent={consent} busy={extra.busy ?? false} error={extra.error ?? null} onGrant={extra.onGrant ?? vi.fn()} />
      </I18nextProvider>,
    ));

  it('shows the legal text as it is, with the draft note while it is a draft', async () => {
    await show('ask');
    const text = host.querySelector('[data-testid="photo-consent-text"]')!;
    expect(text.getAttribute('lang')).toBe('en');
    // The first heading of the document, rendered from the package's markdown: nothing of it is our own wording.
    const heading = draft.markdown.split('\n').find((line) => line.startsWith('#'))!.replace(/^#+\s*/, '');
    expect(text.textContent).toContain(heading);
    expect(host.querySelector('[data-testid="photo-consent-draft"]')!.textContent).toBe(EN.consent.draft);
    await show('ask', released);
    expect(host.querySelector('[data-testid="photo-consent-draft"]')).toBeNull();
  });

  it('the checkbox gates the grant; grant and decline are two equal choices', async () => {
    const onGrant = vi.fn();
    await show('ask', draft, { onGrant });
    const grant = button(EN.consent.grant)!;
    const decline = button(EN.consent.decline)!;
    expect(grant.disabled).toBe(true);
    expect(decline.disabled).toBe(false);
    expect(grant.className).toBe(decline.className);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(grant.disabled).toBe(false);
    await act(async () => grant.click());
    expect(onGrant).toHaveBeenCalledWith(draft);
  });

  it('a decline is stored nowhere: one line, and the text can be shown again', async () => {
    await show('ask');
    await act(async () => button(EN.consent.decline)!.click());
    expect(body()).toContain(EN.consent.declined);
    expect(host.querySelector('[data-testid="photo-consent-text"]')).toBeNull();
    await act(async () => button(EN.consent.showAgain)!.click());
    expect(host.querySelector('[data-testid="photo-consent-text"]')).not.toBeNull();
  });

  it.each([['unreleased', EN.consent.unreleased], ['off', EN.consent.off]] as const)('%s is a state of the feature, not an error: one calm line, no button', async (state, sentence) => {
    await show(state);
    expect(host.querySelector('[role="status"]')!.textContent).toBe(sentence);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelectorAll('button, input')).toHaveLength(0);
  });

  it('granted: one line; a failed grant: an alert', async () => {
    await show('granted');
    expect(body()).toBe(`${EN.consent.title}${EN.consent.granted}`);
    await show('ask', draft, { error: 'Refused.' });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Refused.');
  });
});

describe('useGrantPhotoConsent', () => {
  it('sends the version, the text\'s hash and its locale, and the account carries the grant at once', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<Partial<Me>>(meQueryKey, { consents: [{ type: 'OBJECT_CAPTURE', grantedAt: 'x', withdrawnAt: null, textVersion: 1 }] });
    mocks.api.mockResolvedValue({ created: true, grantedAt: '2026-11-15T10:00:00.000Z', textVersion: 2 });
    let grant: ReturnType<typeof useGrantPhotoConsent> | undefined;
    function Probe() {
      grant = useGrantPhotoConsent();
      return null;
    }
    await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
    const shown = photoConsentText(2, 'tr')!;
    await act(async () => grant!.mutate(shown));
    await flush();
    expect(mocks.api).toHaveBeenCalledWith('/vendor/consents/object-capture/grant', {
      method: 'POST',
      body: { textVersion: 2, textSha256: shown.sha256, locale: 'tr', client: 'web' },
    });
    expect(client.getQueryData<Me>(meQueryKey)!.consents).toEqual([{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-15T10:00:00.000Z', withdrawnAt: null, textVersion: 2 }]);
    client.clear();
  });
});

describe('PhotoModelLink: only where the server opens the feature for this vendor', () => {
  const P = '22222222-2222-4222-8222-222222222222';
  const mount = async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <MemoryRouter>
            <PhotoModelLink productId={P} />
          </MemoryRouter>
        </I18nextProvider>
      </QueryClientProvider>,
    ));
    await flush();
    return client;
  };

  it('the link once the run\'s read answers; nothing before', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mocks.api.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const client = await mount();
    expect(host.innerHTML).toBe('');
    await act(async () => answer({ run: null, roundsLeft: 6, canStart: true }));
    await flush();
    const link = host.querySelector('a')!;
    expect(link.getAttribute('href')).toBe(`/vendor/products/${P}/photo-model`);
    expect(link.textContent).toBe(EN.link);
    expect(mocks.api).toHaveBeenCalledWith(`/vendor/products/${P}/photo-model`);
    client.clear();
  });

  it.each([[403, 'PHOTO_MODEL_NOT_OPEN'], [503, 'PHOTO_MODEL_UNAVAILABLE'], [500, 'ERROR']])('%i %s: nothing at all, not even the feature\'s name', async (statusCode, code) => {
    mocks.api.mockRejectedValue(new ApiError({ statusCode, code, message: code }));
    const client = await mount();
    expect(host.innerHTML).toBe('');
    client.clear();
  });
});
