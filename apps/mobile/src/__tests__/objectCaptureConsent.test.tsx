import AsyncStorage from '@react-native-async-storage/async-storage';
import { LEGAL_INDEX, getLegalDocument } from '@keyif/legal';
import type * as ReactModule from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RoleMore } from '../account/RoleMore';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import i18n from '../i18n';
import { ConsentCard } from '../legal/ConsentCard';
import { legalText } from '../legal/documents';
import { markdownBlocks, markdownSpans } from '../legal/markdownBlocks';
import {
  activeObjectCaptureGrant, currentObjectCaptureGrant, objectCaptureConsentState, readObjectCaptureDecline,
} from '../objectCapture/consent';
import { purgeLocalEvidence } from '../objectCapture/evidenceUpload';
import * as capture from '../objectCapture/objectCapture';
import type { StoredObjectCapture } from '../objectCapture/objectCapture';
import type { ScanProduct } from '../objectCapture/model';
import { ObjectCaptureScanScreen } from '../objectCapture/ScanScreen';
import { uploadObjectCapture } from '../objectCapture/upload';

// OC-06 06b: the consent text lookup and renderer, the consent step of the scan flow, and the withdrawal row of the More tab.

type Consent = { type: string; grantedAt: string; withdrawnAt: string | null; textVersion: number | null };
const mockPrincipal = { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor', email: 'store@example.com' };
const mockAccount: { data: { name: string; email: string; consents: Consent[]; objectCaptureConsent: { enabled: boolean; grantable: boolean; latest: number; required: number } }; isError: boolean; refetch: jest.Mock } = {
  data: { name: 'Store Owner', email: 'store@example.com', consents: [], objectCaptureConsent: { enabled: true, grantable: true, latest: 1, required: 1 } },
  isError: false, refetch: jest.fn(),
};
const mockProduct: ScanProduct = { id: '00000000-0000-4000-8000-000000000002', name: 'Chair', thumbnailUrl: null, asset: null };
const mockProducts = { data: { pages: [{ items: [mockProduct], page: 1, pageSize: 30, total: 1 }] }, isPending: false, isError: false,
  hasNextPage: false, isFetchingNextPage: false, fetchNextPage: jest.fn(), refetch: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
jest.mock('../auth/session', () => {
  const state = () => ({ status: 'authenticated', principal: mockPrincipal, logout: jest.fn() });
  return { useSession: Object.assign((selector: (value: ReturnType<typeof state>) => unknown) => selector(state()), { getState: state }) };
});
jest.mock('../api/client', () => ({ useMe: () => mockAccount, client: { POST: jest.fn(), GET: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(), fetchQuery: jest.fn() } }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { id: 'vendor', status: 'APPROVED' } }) }));
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => mockProducts, loadScanAsset: jest.fn() }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('../objectCapture/upload', () => ({ ...jest.requireActual('../objectCapture/upload'), uploadObjectCapture: jest.fn(), recoverSentUpload: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({
  ...jest.requireActual('../objectCapture/objectCapture'), getObjectCaptureSupport: jest.fn(),
  listObjectCaptures: jest.fn(), startObjectCapture: jest.fn(), reconstructObject: jest.fn(), reconstructObjectWithEvidence: jest.fn(),
  removeObjectCaptureEvidence: jest.fn(), cancelReconstruction: jest.fn(), discardObjectCapture: jest.fn(), useObjectReconstructionProgress: () => 0,
}));
jest.mock('../objectCapture/useEvidenceOutbox', () => ({ useEvidenceOutbox: () => null }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), purgeLocalEvidence: jest.fn(async () => {}) }));
jest.mock('../product/ar', () => ({ viewInAR: jest.fn(), cancelARQuickLook: jest.fn(), arErrorKey: () => 'ar.errors.interrupted' }));

const captureId = '00000000-0000-4000-8000-000000000001';
const frames = [{ uri: 'file:///c/Evidence/00.jpg', bytes: 300_000 }, { uri: 'file:///c/Evidence/01.jpg', bytes: 310_000 }];
const model = { uri: 'file:///c/Models/model.usdz', bytes: 2_097_152 };
const grantRow = (overrides: Partial<Consent> = {}): Consent => ({ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-14T09:00:00.000Z', withdrawnAt: null, textVersion: 1, ...overrides });
const index = (locale: string) => LEGAL_INDEX.find((entry) => entry.type === 'OBJECT_CAPTURE' && entry.version === 1 && entry.locale === locale)!;
const originalOS = Platform.OS;
const wrap = (screen: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{screen}</SafeAreaProvider>;

beforeEach(async () => {
  jest.clearAllMocks(); await AsyncStorage.clear();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  await i18n.changeLanguage('en');
  mockPrincipal.id = 'user'; mockPrincipal.role = 'VENDOR_USER';
  mockAccount.data.consents = [];
  mockAccount.data.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue('supported');
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([]);
  jest.mocked(capture.startObjectCapture).mockResolvedValue({ captureId, imageCount: 24 });
  jest.mocked(capture.reconstructObject).mockResolvedValue(model);
  jest.mocked(capture.reconstructObjectWithEvidence).mockResolvedValue({ ...model, evidence: frames, evidenceUserId: 'user', evidenceConsentVersion: '1' });
  jest.mocked(capture.removeObjectCaptureEvidence).mockResolvedValue(undefined);
  jest.mocked(uploadObjectCapture).mockReturnValue({ promise: new Promise(() => {}), cancel: jest.fn() });
  jest.mocked(client.POST).mockResolvedValue({ response: { ok: true }, data: { created: true, grantedAt: '2026-11-14T09:00:00.000Z', textVersion: 1 } } as never);
  // The grant is on the server: the refreshed account carries it.
  jest.mocked(queryClient.invalidateQueries).mockImplementation(async () => {});
});
afterEach(() => Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }));

describe('consent state', () => {
  const me = (consents: Consent[], flags: Partial<typeof mockAccount.data.objectCaptureConsent> = {}) => ({
    consents, objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 2, ...flags },
  });
  it('finds the newest active grant and accepts it only from the required version up', () => {
    const account = me([grantRow({ textVersion: 1 }), grantRow({ textVersion: 2, withdrawnAt: '2026-11-14T10:00:00Z' }), grantRow({ type: 'CAPTURE', textVersion: 9 })]);
    expect(activeObjectCaptureGrant(account)).toEqual({ textVersion: 1, grantedAt: '2026-11-14T09:00:00.000Z' });
    expect(currentObjectCaptureGrant(account)).toBeNull();
    expect(currentObjectCaptureGrant(me([grantRow({ textVersion: 1 })], { required: 1 }))).toBe(1);
    expect(activeObjectCaptureGrant(undefined)).toBeNull();
  });
  it('asks before the first scan, and again when the required version is above the granted one', () => {
    expect(objectCaptureConsentState(me([]), null, true)).toBe('ask');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 1 })]), null, true)).toBe('ask');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 2 })]), null, true)).toBe('granted');
  });
  it('remembers a decline for its text version only', () => {
    expect(objectCaptureConsentState(me([]), 2, true)).toBe('declined');
    expect(objectCaptureConsentState(me([]), 1, true)).toBe('ask');
  });
  it('is off while the feature is dark, for an older server, or when this build lacks the text', () => {
    expect(objectCaptureConsentState(me([], { enabled: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(me([], { grantable: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(me([grantRow({ textVersion: 2 })], { grantable: false }), null, true)).toBe('off');
    expect(objectCaptureConsentState(undefined, null, true)).toBe('off');
    expect(objectCaptureConsentState({ consents: [] } as never, null, true)).toBe('off');
    expect(objectCaptureConsentState(me([]), null, false)).toBe('off');
  });
});

describe('legal text lookup', () => {
  it('returns the entry of the app language with the index hash of that entry', () => {
    for (const locale of ['tr', 'en'] as const) {
      const text = legalText('OBJECT_CAPTURE', 1, locale)!;
      expect(text).toMatchObject({ version: 1, locale, sha256: index(locale).sha256, draft: index(locale).draft });
      expect(text.markdown).toBe(getLegalDocument('OBJECT_CAPTURE', 1, locale)!.markdown);
    }
    expect(legalText('OBJECT_CAPTURE', 1, 'en-GB')!.locale).toBe('en');
  });
  it('falls back to Turkish, with the Turkish hash and locale, when the language has no document', () => {
    expect(legalText('PRIVACY', 1, 'en')).toMatchObject({ locale: 'tr', sha256: LEGAL_INDEX.find((entry) => entry.type === 'PRIVACY' && entry.locale === 'tr')!.sha256 });
    expect(legalText('OBJECT_CAPTURE', 1, 'de')!.locale).toBe('tr');
  });
  it('is null for a version this build does not hold', () => {
    expect(legalText('OBJECT_CAPTURE', 99, 'tr')).toBeNull();
  });
});

describe('markdown', () => {
  it('reads headings, paragraphs, nested list items and bold or code spans', () => {
    expect(markdownBlocks('# Title\n\nA paragraph\nover two lines.\n\n- **Bold:** item\n  - nested `code`\n- wrapped\n  line')).toEqual([
      { kind: 'heading', level: 1, spans: [{ text: 'Title' }] },
      { kind: 'paragraph', spans: [{ text: 'A paragraph over two lines.' }] },
      { kind: 'item', depth: 0, spans: [{ text: 'Bold:', bold: true }, { text: ' item' }] },
      { kind: 'item', depth: 1, spans: [{ text: 'nested ' }, { text: 'code', code: true }] },
      { kind: 'item', depth: 0, spans: [{ text: 'wrapped' }, { text: ' line' }] },
    ]);
    expect(markdownSpans('a * b ** c')).toEqual([{ text: 'a * b ** c' }]);
  });
  it.each(LEGAL_INDEX.map((entry) => [entry.type, entry.locale, entry.version] as const))('drops no word of %s (%s) v%s', (type, locale, version) => {
    const markdown = getLegalDocument(type, version, locale)!.markdown;
    const words = (value: string) => value.replace(/\*\*|`/g, '').replace(/^#+\s|^\s*-\s/gm, ' ').split(/\s+/).filter(Boolean);
    const shown = markdownBlocks(markdown).map((block) => block.spans.map((span) => span.text).join('')).join(' ');
    expect(words(shown)).toEqual(words(markdown));
  });
});

describe('ConsentCard', () => {
  it('shows the text as it is, marks a draft, and enables the grant only after the box is ticked', async () => {
    const text = legalText('OBJECT_CAPTURE', 1, 'en')!;
    const onGrant = jest.fn(), onDecline = jest.fn();
    const screen = await render(<ConsentCard text={text} busy={false} error={null} onGrant={onGrant} onDecline={onDecline}
      labels={{ checkbox: 'I allow', grant: 'Allow', decline: 'Without', draft: 'Draft text' }} />);
    expect(screen.getByRole('header', { name: 'Scan photos (optional)' })).toBeTruthy();
    expect(screen.getByText('Draft text')).toBeTruthy();
    const grant = screen.getByRole('button', { name: 'Allow' });
    expect(grant.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(grant); expect(onGrant).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'I allow' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow' })); expect(onGrant).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Without' })); expect(onDecline).toHaveBeenCalledTimes(1);
  });
});

describe('the consent step of the scan flow', () => {
  const choose = async () => {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    const select = i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' });
    await waitFor(() => expect(screen.getByRole('button', { name: select })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: select }));
    return screen;
  };
  it('asks before the first scan and grants exactly the text that was shown', async () => {
    jest.mocked(queryClient.invalidateQueries).mockImplementation(async () => { mockAccount.data.consents = [grantRow()]; });
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Scan photos' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start product scan' })).toBeNull();
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and continue' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(client.POST).toHaveBeenCalledTimes(1);
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 1, textSha256: index('en').sha256, locale: 'en', client: 'mobile' } });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });

    // With the grant, the reconstruction selects frames for this user and the upload carries them.
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObjectWithEvidence).toHaveBeenCalledWith(captureId, { userId: 'user', consentVersion: 1 });
    expect(capture.reconstructObject).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0]).toMatchObject({ captureId, evidence: { userId: 'user', consentVersion: 1, frames: 2 } });
  });
  it('sends the Turkish text’s hash and locale when the app is in Turkish', async () => {
    await i18n.changeLanguage('tr');
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('objectCapture.consent.grant') }));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/grant',
      { body: { textVersion: 1, textSha256: index('tr').sha256, locale: 'tr', client: 'mobile' } }));
  });
  it('declining is an equal choice: the scan goes on without frames, and the choice is remembered for this user and version', async () => {
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue without allowing' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(client.POST).not.toHaveBeenCalled();
    expect(await readObjectCaptureDecline('user')).toBe(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObject).toHaveBeenCalledWith(captureId);
    expect(capture.reconstructObjectWithEvidence).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toBeUndefined();
    await screen.unmount();

    // The next scan does not ask again; another user of the phone, or a new text version, is asked.
    const again = await choose();
    await waitFor(() => expect(again.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(again.queryByTestId('object-capture-consent')).toBeNull();
    await again.unmount();
    mockAccount.data.objectCaptureConsent = { enabled: true, grantable: true, latest: 2, required: 2 };
    const newer = await choose();
    // This build holds no version 2 text, so there is nothing to show: the step is skipped, not failed.
    await waitFor(() => expect(newer.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    await newer.unmount();
    mockAccount.data.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
    mockPrincipal.id = 'second-user';
    const other = await choose();
    await waitFor(() => expect(other.getByTestId('object-capture-consent')).toBeTruthy());
  });
  it('keeps the step and offers both choices when the grant fails', async () => {
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: false, status: 400 }, error: { statusCode: 400, code: 'CONSENT_TEXT_NOT_APPROVED', message: 'x' } } as never);
    const screen = await choose();
    await waitFor(() => expect(screen.getByTestId('object-capture-consent')).toBeTruthy());
    await fireEvent.press(screen.getByRole('checkbox', { name: i18n.t('objectCapture.consent.checkbox') }));
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and continue' }));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.consent.grantFailed'))).toBeTruthy());
    expect(screen.getByTestId('object-capture-consent')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue without allowing' })).toBeTruthy();
  });
  it.each([['evidence storage is off', { enabled: false }], ['the text is not grantable', { grantable: false }]])('shows no step and selects no frames while %s', async (_name, flags) => {
    mockAccount.data.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1, ...flags };
    mockAccount.data.consents = [grantRow()];
    const screen = await choose();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(screen.queryByTestId('object-capture-consent')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.reconstructObjectWithEvidence).not.toHaveBeenCalled();
  });
  it('deletes another user’s frames when their capture is resumed, and sends the model without them', async () => {
    const saved: StoredObjectCapture = { captureId, imageCount: 0, hasModel: true, bytes: model.bytes, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', evidenceUserId: 'first-user', evidenceConsentVersion: '1' },
      evidenceCount: 2, evidence: frames };
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved]);
    // The signed-in user declined; the native side still reports the first user's frames.
    await AsyncStorage.setItem('keyif.object-capture.consent-declined.user', '1');
    jest.mocked(capture.reconstructObject).mockResolvedValue({ ...model, evidence: frames, evidenceUserId: 'first-user', evidenceConsentVersion: '1' });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).toHaveBeenCalledWith(captureId);
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toBeUndefined();
  });
  it('keeps a consenting user’s own frames on resume', async () => {
    mockAccount.data.consents = [grantRow()];
    const saved: StoredObjectCapture = { captureId, imageCount: 0, hasModel: true, bytes: model.bytes, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', evidenceUserId: 'user', evidenceConsentVersion: '1' },
      evidenceCount: 2, evidence: frames };
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved]);
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
    expect(capture.removeObjectCaptureEvidence).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
    expect(jest.mocked(uploadObjectCapture).mock.calls[0]![0].evidence).toEqual({ userId: 'user', consentVersion: 1, frames: 2 });
  });
  it('does not offer a capture whose model is sent and whose frames still wait, and removes orphaned frames', async () => {
    const waiting = '00000000-0000-4000-8000-00000000000a', orphan = '00000000-0000-4000-8000-00000000000b';
    const trimmed = (id: string): StoredObjectCapture => ({ captureId: id, imageCount: 0, hasModel: false, bytes: 600_000, createdAt: '2026-11-14T10:00:00Z',
      meta: { productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor', evidenceUserId: 'user', evidenceConsentVersion: '1' }, evidenceCount: 2, evidence: frames });
    await AsyncStorage.setItem(`keyif.object-capture.uploaded.${waiting}`, JSON.stringify({ assetId: '00000000-0000-4000-8000-000000000003', productId: mockProduct.id,
      evidence: { state: 'PENDING', attempts: 2, firstAt: Date.now(), userId: 'user', consentVersion: 1 } }));
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([trimmed(waiting), trimmed(orphan)]);
    jest.mocked(capture.discardObjectCapture).mockResolvedValue(undefined);
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Select product: Chair' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Continue scanning Chair' })).toBeNull();
    expect(capture.discardObjectCapture).toHaveBeenCalledTimes(1);
    expect(capture.discardObjectCapture).toHaveBeenCalledWith(orphan);
    expect(await AsyncStorage.getItem(`keyif.object-capture.uploaded.${waiting}`)).not.toBeNull();
  });
});

describe('the scan photos row of the More tab', () => {
  it('is hidden while the feature is dark and nothing is granted, and for other roles', async () => {
    mockAccount.data.objectCaptureConsent = { enabled: false, grantable: false, latest: 1, required: 1 };
    const screen = await render(wrap(<RoleMore />));
    expect(screen.queryByText('Scan photos consent')).toBeNull();
    await screen.unmount();
    mockAccount.data.objectCaptureConsent = { enabled: true, grantable: true, latest: 1, required: 1 };
    mockAccount.data.consents = [grantRow()];
    mockPrincipal.role = 'ADMIN';
    const admin = await render(wrap(<RoleMore />));
    expect(admin.queryByText('Scan photos consent')).toBeNull();
  });
  it('shows the state without a button when nothing is granted', async () => {
    const screen = await render(wrap(<RoleMore />));
    expect(screen.getByText('Scan photos consent')).toBeTruthy();
    expect(screen.getByText(i18n.t('objectCapture.consent.rowOff'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull();
  });
  it('withdraws after a confirmation: the server route, then the frames on this phone', async () => {
    mockAccount.data.consents = [grantRow()];
    // A grant can always be taken back, also while the feature is off (a suspended vendor).
    mockAccount.data.objectCaptureConsent = { enabled: false, grantable: false, latest: 1, required: 1 };
    const order: string[] = [];
    jest.mocked(client.POST).mockImplementation((async () => { order.push('route'); return { response: { ok: true }, data: { withdrawn: true, expiredSets: 1 } }; }) as never);
    jest.mocked(purgeLocalEvidence).mockImplementation(async () => { order.push('phone'); });
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    expect(screen.getByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeTruthy();
    expect(client.POST).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(purgeLocalEvidence).toHaveBeenCalledWith('user'));
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/consents/object-capture/withdraw');
    expect(order).toEqual(['route', 'phone']);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    await waitFor(() => expect(screen.queryByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeNull());
  });
  it('keeps the frames on the phone and the dialog open when the server refuses', async () => {
    mockAccount.data.consents = [grantRow()];
    jest.mocked(client.POST).mockResolvedValue({ response: { ok: false, status: 500 }, error: { statusCode: 500, code: 'INTERNAL', message: 'x' } } as never);
    const screen = await render(wrap(<RoleMore />));
    await fireEvent.press(screen.getByRole('button', { name: /^Scan photos consent/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    expect(purgeLocalEvidence).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t('objectCapture.consent.withdrawConfirm'))).toBeTruthy();
  });
});
