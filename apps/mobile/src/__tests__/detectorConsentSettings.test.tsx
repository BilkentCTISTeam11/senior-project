import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { DetectorConsentSettings } from '../capture/DetectorConsentSettings';
import { purgeLocalForWithdrawal } from '../capture/detectorConsentPurge';
import { isWithdrawalInFlight } from '../capture/detectorState';
import { useConsentDeclines } from '../capture/consentDeclines';
import type * as Legal from '@keyif/legal';
import i18n from '../i18n';

// `mock`-prefixed so the factory may read it: the device class the capability check sees (A = iOS with the detector).
let mockClass: 'A' | 'B' = 'A';
// Pretends the lawyer approved the package texts (`draft: false`), to see the banner follow the flag.
let mockDraft = false;
jest.mock('@keyif/legal', () => {
  const actual = jest.requireActual<typeof Legal>('@keyif/legal');
  return { ...actual, getCurrentLegalDocument: (...args: Parameters<typeof actual.getCurrentLegalDocument>) => { const doc = actual.getCurrentLegalDocument(...args); return doc && mockDraft ? { ...doc, draft: true } : doc; } };
});
jest.mock('../capabilities', () => ({ get capabilityClass() { return mockClass; } }));
jest.mock('../api/client', () => ({ client: { POST: jest.fn() } }));
jest.mock('../capture/detectorConsentPurge', () => ({ purgeLocalForWithdrawal: jest.fn() }));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn() }));

const POST = client.POST as unknown as jest.Mock;
const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: null, textVersion: 1, ...extra });
const meWith = (consents: unknown[], features = ['ROOM_DETECTOR']) => ({ features, entitlements: { captureEnabled: true }, consents, consentRequirements: requirements });
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 202 } });
const fail = (status: number, code: string) => Promise.resolve({ error: { statusCode: status, code, message: code }, response: { ok: false, status } });

const show = async (consents: unknown[], features?: string[]) => {
  const data = meWith(consents, features);
  queryClient.setQueryData(['me'], data);
  return render(<DetectorConsentSettings me={data as never} />);
};

beforeEach(async () => {
  jest.clearAllMocks();
  mockClass = 'A';
  mockDraft = false;
  useConsentDeclines.getState().reset();
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
  (purgeLocalForWithdrawal as jest.Mock).mockResolvedValue(true);
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
});

// The `/me` entries set by `show` carry a 5-minute garbage-collection timer: cleared so Jest can exit.
afterEach(() => { queryClient.clear(); });

it('renders nothing for an account that is not flagged and holds no active row', async () => {
  const screen = await show([], []);
  expect(screen.queryByText('Object recognition')).toBeNull();
  const withdrawn = await show([row('DETECTOR', { withdrawnAt: '2026-11-12T10:00:00Z' })], []);
  expect(withdrawn.queryByText('Object recognition')).toBeNull();
});

describe('withdrawal never depends on the flag, the plan or the device (C2, C6)', () => {
  it.each([
    ['the flag is gone', { features: [] as string[], captureEnabled: true }],
    ['the plan lost the capture entitlement', { features: ['ROOM_DETECTOR'], captureEnabled: false }],
  ])('%s: the active rows are still listed, withdrawable and never grantable', async (_name, account) => {
    const data = { ...meWith([row('DETECTOR'), row('OBJECT_PHOTOS')], account.features), entitlements: { captureEnabled: account.captureEnabled } };
    queryClient.setQueryData(['me'], data);
    const screen = await render(<DetectorConsentSettings me={data as never} />);
    expect(screen.getByLabelText(/Object recognition\.[\s\S]*Withdraw/)).toBeTruthy();
    expect(screen.getByLabelText(/Object photos\.[\s\S]*Withdraw/)).toBeTruthy();
    // No row without an active consent, and nothing to allow.
    expect(screen.queryByText('3D model generation')).toBeNull();
    expect(screen.queryByText(/Allow$/)).toBeNull();
    POST.mockReturnValue(ok({ purge: 'done' }));
    await fireEvent.press(screen.getByLabelText(/Object photos\.[\s\S]*Withdraw/));
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}/withdraw', { params: { path: { type: 'OBJECT_PHOTOS' } } }));
  });
  it('an active row this account cannot use any more says so (no false "new text" claim)', async () => {
    const data = { ...meWith([row('DETECTOR', { textVersion: 0 })], []) };
    queryClient.setQueryData(['me'], data);
    const screen = await render(<DetectorConsentSettings me={data as never} />);
    expect(screen.getByText('Not in use on this account or device right now.')).toBeTruthy();
    expect(screen.queryByText('Your consent is needed again for the new text')).toBeNull();
  });
  it('a device without the detector (Android, class B) offers no grant at all, but still lets an active consent be withdrawn', async () => {
    mockClass = 'B';
    const none = await show([]);
    expect(none.queryByText('Object recognition')).toBeNull();
    const held = await show([row('DETECTOR', { textVersion: 0 })]);
    // Stale text on an unsupported device: withdraw only (no allow action), the other rows are hidden.
    expect(held.getByLabelText(/Object recognition\.[\s\S]*Withdraw/)).toBeTruthy();
    expect(held.queryByText('Object photos')).toBeNull();
    expect(held.queryByLabelText(/, Allow$/)).toBeNull();
  });
});

it('lists three rows (no TRAINING) with their state: given, grantable, and blocked by the prerequisite', async () => {
  const screen = await show([row('DETECTOR')]);
  expect(screen.getByLabelText(/Object recognition\. Given on [\s\S]*, Withdraw/)).toBeTruthy();
  expect(screen.getByLabelText('Object photos. Not given, Allow')).toBeTruthy();
  // GEN needs OBJECT_PHOTOS first: no action.
  expect(screen.getByText('3D model generation')).toBeTruthy();
  expect(screen.queryByLabelText('3D model generation. Not given, Allow')).toBeNull();
  expect(screen.queryByText(/training/i)).toBeNull();
});

it('a DETECTOR row without the photos consent says that recognition does not run (the detector needs both)', async () => {
  const screen = await show([row('DETECTOR')]);
  expect(screen.getByText('Object recognition does not run without the object photos consent.')).toBeTruthy();
  const both = await show([row('DETECTOR'), row('OBJECT_PHOTOS')]);
  expect(both.queryByText('Object recognition does not run without the object photos consent.')).toBeNull();
});

it('a row whose text was replaced offers Allow (the new text) and Withdraw (C4); a version beyond this build asks for an app update', async () => {
  const outdated = await show([row('DETECTOR', { textVersion: 0 })]);
  expect(outdated.getByText('Your consent is needed again for the new text')).toBeTruthy();
  expect(outdated.getByLabelText(/Object recognition\.[\s\S]*, Allow$/)).toBeTruthy();
  expect(outdated.getByLabelText('Object recognition: withdraw consent, Withdraw')).toBeTruthy();
  queryClient.setQueryData(['me'], { ...meWith([]), consentRequirements: { ...requirements, DETECTOR: 2 } });
  const update = await render(<DetectorConsentSettings me={queryClient.getQueryData(['me']) as never} />);
  expect(update.getByText('Update the app')).toBeTruthy();
});

describe('withdrawal', () => {
  const open = async (consents: unknown[], rowLabel: RegExp | string) => {
    const screen = await show(consents);
    await fireEvent.press(screen.getByLabelText(rowLabel));
    return screen;
  };
  it('shows the verbatim T5 text of the type with Geri çek / Vazgeç', async () => {
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    const dialog = within(screen.getByTestId('consent-withdraw-dialog'));
    expect(dialog.getByText('Nesne tanıma iznini geri çek?')).toBeTruthy();
    expect(dialog.getByText('Odalarına daha önce eklenen eşya kutuları kalır; istersen odadan silebilirsin.')).toBeTruthy();
    expect(dialog.queryByText(/\[.*\]/)).toBeNull(); // no internal tag (Q4, L7) in what the person reads
    expect(dialog.getByText('Withdraw')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('consent-withdraw-cancel'));
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
    expect(POST).not.toHaveBeenCalled();
  });
  it.each([
    ['DETECTOR', /Object recognition\./, 'Nesne tanıma iznini geri çek?', 'DETECTOR,OBJECT_PHOTOS,OBJECT_PHOTOS_GEN'],
    ['OBJECT_PHOTOS', /Object photos\./, 'Nesne fotoğrafı iznini geri çek?', 'OBJECT_PHOTOS,OBJECT_PHOTOS_GEN'],
    ['OBJECT_PHOTOS_GEN', /3D model generation\./, '3B model iznini geri çek?', 'OBJECT_PHOTOS_GEN'],
  ] as const)('%s: marks the cache, calls the API, then purges the phone, then shows the T5 result', async (type, label, title, cascade) => {
    const order: string[] = [];
    const withdrawnInCache = () => (queryClient.getQueryData(['me']) as { consents: { type: string; withdrawnAt: string | null }[] }).consents.filter((c) => c.withdrawnAt).map((c) => c.type).sort().join(',');
    (purgeLocalForWithdrawal as jest.Mock).mockImplementation(async () => { order.push('purge'); return true; });
    POST.mockImplementation(() => { order.push(`api:${withdrawnInCache()}`); return ok({ purge: 'done' }); });
    const screen = await open([row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')], label);
    expect(within(screen.getByTestId('consent-withdraw-dialog')).getByText(title)).toBeTruthy();
    expect(within(screen.getByTestId('consent-withdraw-dialog')).queryByText('TASLAK — avukat onayı gerekir.')).toBeNull();
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByTestId('consent-withdraw-result')).toBeTruthy());
    expect(purgeLocalForWithdrawal).toHaveBeenCalledWith('customer', type);
    expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}/withdraw', { params: { path: { type } } });
    // The cascade is already marked in the cache when the API call runs (a running upload stops first); the phone purge follows the answer.
    expect(order).toEqual([`api:${cascade.split(',').sort().join(',')}`, 'purge']);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    expect(screen.getByText("İznin geri çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi.")).toBeTruthy();
  });
  it('TalkBack: the withdrawal result is a live region and is also spoken explicitly on Android (the dialog closes at the same time)', async () => {
    const original = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const speak = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    try {
      POST.mockReturnValue(ok({ purge: 'done' }));
      const screen = await open([row('DETECTOR')], /Object recognition\./);
      await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
      await waitFor(() => expect(screen.getByTestId('consent-withdraw-result')).toBeTruthy());
      expect(screen.getByTestId('consent-withdraw-result').props.accessibilityLiveRegion).toBe('polite');
      await waitFor(() => expect(speak).toHaveBeenCalledWith("İznin geri çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi."));
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
      speak.mockRestore();
    }
  });
  it('pending: shows the verbatim T5 retry message', async () => {
    POST.mockReturnValue(ok({ purge: 'pending' }));
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByText('İznin geri çekildi. Bazı dosyalar şu an silinemedi; kısa süre içinde yeniden denenecek.')).toBeTruthy());
  });
  it('an API failure keeps the dialog for a retry, leaves the phone data alone and refetches /me (no snapshot restore)', async () => {
    POST.mockReturnValue(fail(500, 'BOOM'));
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(screen.getByText('The consent could not be withdrawn. Try again.')).toBeTruthy());
    expect(screen.getByTestId('consent-withdraw-dialog')).toBeTruthy();
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    expect(screen.queryByTestId('consent-withdraw-result')).toBeNull();
    expect(isWithdrawalInFlight()).toBe(false);
  });
  it('a sign-out during the API call stops before the phone purge', async () => {
    POST.mockImplementation(async () => {
      useSession.setState({ principal: { id: 'other', role: 'END_USER', email: 'o@test.local' } });
      return { data: { purge: 'done' }, response: { ok: true, status: 202 } };
    });
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    await fireEvent.press(screen.getByTestId('consent-withdraw-confirm'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(purgeLocalForWithdrawal).not.toHaveBeenCalled();
  });
  it('an outdated active row can still be withdrawn', async () => {
    const screen = await show([row('DETECTOR', { textVersion: 0 })]);
    await fireEvent.press(screen.getByLabelText('Object recognition: withdraw consent, Withdraw'));
    expect(screen.getByTestId('consent-withdraw-dialog')).toBeTruthy();
  });
  it('the OBJECT_PHOTOS dialog says that object recognition stops too', async () => {
    const screen = await open([row('DETECTOR'), row('OBJECT_PHOTOS')], /Object photos\./);
    expect(within(screen.getByTestId('consent-withdraw-dialog')).getByText('Nesne tanıma da çalışmaz: nesne fotoğrafı izni olmadan eşyalar otomatik tanınmaz.')).toBeTruthy();
  });
  it('the dialog banner follows the package draft flag', async () => {
    // The shipped texts are released (2026-12-20); a draft text brings the banner back.
    mockDraft = true;
    const screen = await open([row('DETECTOR')], /Object recognition\./);
    expect(screen.getByTestId('consent-withdraw-draft')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('consent-withdraw-cancel'));
    mockDraft = false;
    await fireEvent.press(screen.getByLabelText(/Object recognition\./));
    expect(screen.queryByTestId('consent-withdraw-draft')).toBeNull();
  });
});

it('grants a missing consent from the same card the capture screen uses', async () => {
  POST.mockReturnValue(ok({ type: 'OBJECT_PHOTOS', textVersion: 1, grantedAt: '2026-11-14T10:00:00Z', created: true }));
  const screen = await show([row('DETECTOR')]);
  await fireEvent.press(screen.getByLabelText('Object photos. Not given, Allow'));
  await fireEvent.press(screen.getByTestId('consent-settings-card-allow'));
  await waitFor(() => expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}', expect.objectContaining({ params: { path: { type: 'OBJECT_PHOTOS' } } })));
});

describe('re-granting (C4)', () => {
  it('"Not now" in the settings card, or on the capture screen, never blocks allowing again from Settings', async () => {
    const screen = await show([row('DETECTOR', { textVersion: 0 })]);
    const allow = screen.getByLabelText(/Object recognition\.[\s\S]*, Allow$/);
    await fireEvent.press(allow);
    await fireEvent.press(screen.getByTestId('consent-settings-card-decline'));
    // The capture screen's decline set (in-memory) is irrelevant here too.
    useConsentDeclines.getState().decline('customer:DETECTOR:1');
    await fireEvent.press(screen.getByLabelText(/Object recognition\.[\s\S]*, Allow$/));
    expect(screen.getByTestId('consent-settings-card-allow')).toBeTruthy();
  });
  it('a stale row is re-granted with the current text (the old row is replaced in the cache)', async () => {
    POST.mockReturnValue(ok({ type: 'DETECTOR', textVersion: 1, grantedAt: '2026-11-15T10:00:00Z', created: true }));
    const screen = await show([row('DETECTOR', { textVersion: 0 })]);
    await fireEvent.press(screen.getByLabelText(/Object recognition\.[\s\S]*, Allow$/));
    await fireEvent.press(screen.getByTestId('consent-settings-card-allow'));
    await waitFor(() => expect(POST).toHaveBeenCalledWith('/api/v1/users/me/consents/{type}', expect.objectContaining({ params: { path: { type: 'DETECTOR' } } })));
    const cached = queryClient.getQueryData(['me']) as { consents: { type: string; textVersion: number }[] };
    expect(cached.consents.filter((c) => c.type === 'DETECTOR')).toEqual([expect.objectContaining({ textVersion: 1 })]);
  });
});
